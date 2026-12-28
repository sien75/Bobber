// Instance directories and config. One instance = one blueprint dir + one daemon + one store.
import { type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

export interface InstanceConfig {
  blueprint: string; // absolute path of the blueprint dir
  port: number;
  agentDefaults: { cmd: string; cwd: string };
  agentProfiles?: Record<string, {
    cmd?: string;
    cwd?: string;
    model?: string;
    configOptions?: Record<string, string>;
    maxSessionTurns?: number;
  }>;
  idleRetire: string; // e.g. "24h"; "0" disables
  maxSessionTurns?: number; // 0 or omitted disables automatic session rotation
}

export function bobberHome(): string {
  return process.env.BOBBER_HOME || join(homedir(), ".bobber");
}

export function instancesDir(): string {
  return join(bobberHome(), "instances");
}

export function instanceDir(name: string): string {
  return join(instancesDir(), name);
}

export function paths(name: string) {
  const dir = instanceDir(name);
  const storageDir = join(dir, "storage");
  return {
    dir,
    config: join(dir, "config.json"),
    knowledgeDir: join(dir, "knowledge"),
    workspaceDir: join(dir, "workspace"),
    storageDir,
    db: join(storageDir, "bobber.sqlite"),
    pid: join(storageDir, "daemon.pid"),
    files: join(storageDir, "files"),
    logs: join(storageDir, "logs"),
    stateDir: join(storageDir, "state"),
    daemonLog: join(storageDir, "logs", "daemon.log"),
    agentLog: (agent: string) => join(storageDir, "logs", `agent-${agent}.log`),
    triggerLog: (trigger: string) => join(storageDir, "logs", `trigger-${trigger}.log`),
  };
}

export function validName(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name);
}

export function listInstances(): string[] {
  if (!existsSync(instancesDir())) return [];
  return readdirSync(instancesDir()).filter((n) => existsSync(paths(n).config));
}

export function readConfig(name: string): InstanceConfig {
  const p = paths(name);
  if (!existsSync(p.config)) throw new Error(`instance not found: ${name}`);
  return JSON.parse(readFileSync(p.config, "utf8")) as InstanceConfig;
}

export function writeConfig(name: string, cfg: InstanceConfig) {
  writeFileSync(paths(name).config, JSON.stringify(cfg, null, 2) + "\n");
}

function activeGatewayPort(): number | null {
  try {
    const p = join(bobberHome(), "gateway.json");
    if (!existsSync(p)) return null;
    const info = JSON.parse(readFileSync(p, "utf8")) as { pid?: number; port?: number };
    if (!info?.pid || !info?.port) return null;
    process.kill(info.pid, 0);
    return info.port;
  } catch {
    return null;
  }
}

function nextPort(): number {
  const used = new Set(listInstances().map((n) => readConfig(n).port));
  const gwPort = activeGatewayPort();
  if (gwPort) used.add(gwPort);
  let port = 7501;
  while (used.has(port)) port++;
  return port;
}

export interface BlueprintDoc {
  body: string;
  contextFiles: string[];
  defaultFolder?: string;
  fallback?: string;
  userRole?: string;
  maxTurns?: number;
  isInbound?: boolean;
}

function unquote(v: string): string {
  const s = v.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

/** Parse optional YAML frontmatter from a blueprint markdown file. */
export function parseBlueprintDoc(raw: string): BlueprintDoc {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!m) return { body: raw.trim(), contextFiles: [] };

  const fm = m[1]!;
  const body = raw.slice(m[0].length).trim();
  const contextFiles: string[] = [];
  let defaultFolder: string | undefined;
  let fallback: string | undefined;
  let userRole: string | undefined;
  let maxTurns: number | undefined;
  let isInbound: boolean | undefined;
  let inContext = false;

  for (const rawLine of fm.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (inContext && /^-\s+/.test(trimmed)) {
      const item = unquote(trimmed.replace(/^-\s+/, ""));
      if (item) contextFiles.push(item);
      continue;
    }

    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) {
      inContext = false;
      continue;
    }

    const key = kv[1]!;
    const val = kv[2]!.trim();
    inContext = false;

    if (key === "context") {
      if (!val) {
        inContext = true;
      } else if (val.startsWith("[") && val.endsWith("]")) {
        for (const part of val.slice(1, -1).split(",")) {
          const item = unquote(part);
          if (item) contextFiles.push(item);
        }
      } else {
        const item = unquote(val);
        if (item) contextFiles.push(item);
      }
    } else if (key === "default_folder" || key === "defaultFolder") {
      defaultFolder = unquote(val);
    } else if (key === "fallback") {
      const fb = unquote(val);
      if (fb) fallback = fb;
    } else if (key === "user_role" || key === "userRole") {
      const ur = unquote(val);
      if (ur) userRole = ur;
    } else if (key === "max_turns" || key === "maxTurns") {
      const n = Number(unquote(val));
      if (Number.isInteger(n) && n > 0) maxTurns = n;
    } else if (key === "inbound") {
      if (unquote(val).toLowerCase() === "true") isInbound = true;
    }
  }

  return {
    body,
    contextFiles,
    ...(defaultFolder ? { defaultFolder } : {}),
    ...(fallback ? { fallback } : {}),
    ...(userRole ? { userRole } : {}),
    ...(maxTurns ? { maxTurns } : {}),
    ...(isInbound ? { isInbound } : {}),
  };
}

// A view-only inbox customizes the Hub without changing event routing.
// With a router it owns the same "inbox" kind as the legacy group directory.
export function groupKindPath(blueprintDir: string, kind: string): string {
  return kind === "inbox" && existsSync(join(blueprintDir, "inbox", "router.md"))
    ? "inbox" : "groups/" + kind;
}

export function listGroupKinds(blueprintDir: string): string[] {
  const groupsDir = join(blueprintDir, "groups");
  const kinds = (existsSync(groupsDir) ? readdirSync(groupsDir, { withFileTypes: true }) : [])
    .filter((d) => d.isDirectory() && existsSync(join(groupsDir, d.name, "router.md")))
    .map((d) => d.name);
  if (groupKindPath(blueprintDir, "inbox") === "inbox" && !kinds.includes("inbox")) kinds.push("inbox");
  return kinds.sort();
}

export function readGroupKindRouter(blueprintDir: string, kind: string): BlueprintDoc | null {
  if (!kind) return null;
  const p = join(blueprintDir, groupKindPath(blueprintDir, kind), "router.md");
  return existsSync(p) ? parseBlueprintDoc(readFileSync(p, "utf8")) : null;
}

export function resolveDefaultGroupKind(blueprintDir: string): string | null {
  const kinds = listGroupKinds(blueprintDir);
  if (!kinds.length) return null;
  if (kinds.includes("default")) return "default";
  return kinds[0]!;
}

export function resolveInboundGroupKind(blueprintDir: string): string | null {
  const kinds = listGroupKinds(blueprintDir);
  if (!kinds.length) return null;
  for (const k of kinds) {
    if (readGroupKindRouter(blueprintDir, k)?.isInbound) return k;
  }
  return resolveDefaultGroupKind(blueprintDir);
}

export function resolveGroupKindForId(blueprintDir: string, groupId: string, dbKind?: string | null): string | null {
  if (dbKind && readGroupKindRouter(blueprintDir, dbKind)) return dbKind;
  if (groupId && readGroupKindRouter(blueprintDir, groupId)) return groupId;
  return resolveDefaultGroupKind(blueprintDir);
}

export function readBlueprintBrief(blueprintDir: string): string {
  const readmePath = join(blueprintDir, "README.md");
  if (existsSync(readmePath)) {
    const lines = readFileSync(readmePath, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const quoteLine = lines.find((l) => l.startsWith(">"));
    if (quoteLine) return quoteLine.replace(/^>+\s*/, "").trim();
    const contentLine = lines.find((l) => !l.startsWith("#"));
    if (contentLine) return contentLine;
    if (lines[0]) return lines[0].replace(/^#+\s*/, "").trim();
  }
  const defKind = resolveDefaultGroupKind(blueprintDir);
  const doc = defKind ? readGroupKindRouter(blueprintDir, defKind)?.body : "";
  if (!doc) return "";
  return doc.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
}

/** Read declared relative files from $BOBBER_KNOWLEDGE_DIR safely within knowledgeDir and budget. */
export function readKnowledgeContextFiles(
  knowledgeDir: string | null | undefined,
  files: string[],
  maxChars = 24_000,
): string {
  if (!knowledgeDir || !files.length || !existsSync(knowledgeDir)) return "";
  const base = resolve(knowledgeDir);
  const parts: string[] = [];
  let total = 0;
  for (const rel of files) {
    const clean = rel.trim();
    if (!clean || isAbsolute(clean)) continue;
    const p = resolve(base, clean);
    if (p !== base && !p.startsWith(base + sep)) continue;
    if (!existsSync(p) || statSync(p).isDirectory()) continue;
    const text = readFileSync(p, "utf8").trim();
    if (!text) continue;
    const remaining = maxChars - total;
    if (remaining <= 0) break;
    const clipped = text.length > remaining ? text.slice(0, remaining) + "\n…(truncated)" : text;
    parts.push(`## ${clean}\n${clipped}`);
    total += clipped.length;
  }
  return parts.join("\n\n");
}

export function createInstance(
  name: string,
  blueprint: string,
  opts: { port?: number; cmd?: string; cwd?: string } = {},
): InstanceConfig {
  if (!validName(name)) throw new Error(`invalid instance name: ${name}`);
  const p = paths(name);
  if (existsSync(p.config)) throw new Error(`instance already exists: ${name}`);
  const blueprintDir = resolve(blueprint);
  if (listGroupKinds(blueprintDir).length === 0) {
    throw new Error(`no groups/<kind>/router.md or inbox/router.md in ${blueprintDir}`);
  }
  mkdirSync(p.storageDir, { recursive: true });
  mkdirSync(p.logs, { recursive: true });
  mkdirSync(p.stateDir, { recursive: true });
  mkdirSync(p.knowledgeDir, { recursive: true });
  mkdirSync(p.workspaceDir, { recursive: true });
  const exampleKnowledgeDir = join(blueprintDir, "knowledge.example");
  if (existsSync(exampleKnowledgeDir)) {
    cpSync(exampleKnowledgeDir, p.knowledgeDir, { recursive: true, force: false, errorOnExist: false });
  }
  const cfg: InstanceConfig = {
    blueprint: blueprintDir,
    port: opts.port ?? nextPort(),
    agentDefaults: { cmd: opts.cmd ?? "agy acp", cwd: resolve(opts.cwd ?? p.workspaceDir) },
    idleRetire: "24h",
    maxSessionTurns: 0,
  };
  writeConfig(name, cfg);
  return cfg;
}

export function removeInstance(name: string) {
  const dir = instanceDir(name);
  if (!existsSync(paths(name).config)) throw new Error(`instance not found: ${name}`);
  rmSync(dir, { recursive: true, force: true });
}

export function readPid(name: string): number | null {
  const p = paths(name).pid;
  if (!existsSync(p)) return null;
  const pid = Number(readFileSync(p, "utf8").trim());
  if (!pid) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

/** Resolve which instance a command targets. Inside an agent, BOBBER_INSTANCE is authoritative. */
export function resolveInstance(flag?: string): string {
  const env = process.env.BOBBER_INSTANCE;
  if (process.env.BOBBER_AGENT && env) return env;
  const name = flag || env;
  if (!name) throw new Error("no instance: pass --instance <name> or set BOBBER_INSTANCE");
  return name;
}

/** Load KEY=VALUE lines from ~/.bobber/.env into process.env (existing env wins). */
export function loadEnvFile(opts: { override?: boolean } = {}) {
  const p = join(bobberHome(), ".env");
  if (!existsSync(p)) return;
  for (const raw of readFileSync(p, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2]!.trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (opts.override ? v !== "" : process.env[m[1]!] === undefined || process.env[m[1]!] === "") process.env[m[1]!] = v;
  }
}

export function parseDuration(s: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/.exec(String(s).trim());
  if (!m) throw new Error(`invalid duration: ${s}`);
  const n = Number(m[1]);
  const unit = m[2] || "s";
  const mult = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit]!;
  return n * mult;
}

/**
 * Send SIGTERM to a child's POSIX process group (falling back to the process itself),
 * and schedule a SIGKILL fallback in case the daemon stays alive.
 */
export function killProcessGroup(proc: ChildProcess | null, forceKillAfterMs = 2000): number | null {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return null;
  const pid = proc.pid ?? null;
  if (!pid) return null;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGTERM");
    } catch {}
  }
  if (forceKillAfterMs > 0) {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }, forceKillAfterMs);
    timer.unref();
  }
  return pid;
}

function isPidOrGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
}

/** Poll until signaled process groups exit, sending SIGKILL to any survivors after maxWaitMs. */
export async function waitProcessGroupsDead(pids: number[], maxWaitMs = 500): Promise<void> {
  const targets = [...new Set(pids.filter((p) => p > 0))];
  if (!targets.length) return;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (targets.every((pid) => !isPidOrGroupAlive(pid))) return;
    await Bun.sleep(50);
  }
  for (const pid of targets) {
    if (!isPidOrGroupAlive(pid)) continue;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  }
}
