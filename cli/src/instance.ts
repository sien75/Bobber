// Instance directories and config. One instance = one blueprint dir + one daemon + one store.
import { type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface InstanceConfig {
  blueprint: string; // absolute path of the blueprint dir
  port: number;
  agentDefaults: { cmd: string; cwd: string };
  agentProfiles?: Record<string, { cmd?: string; cwd?: string; model?: string; configOptions?: Record<string, string> }>;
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
  return {
    dir,
    config: join(dir, "config.json"),
    db: join(dir, "bobber.sqlite"),
    files: join(dir, "files"),
    logs: join(dir, "logs"),
    configDir: join(dir, "config"),
    stateDir: join(dir, "state"),
    workspaceDir: join(dir, "workspace"),
    pid: join(dir, "daemon.pid"),
    daemonLog: join(dir, "logs", "daemon.log"),
    agentLog: (agent: string) => join(dir, "logs", `agent-${agent}.log`),
    triggerLog: (trigger: string) => join(dir, "logs", `trigger-${trigger}.log`),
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
  const raw = JSON.parse(readFileSync(p.config, "utf8")) as Record<string, any>;
  if (!raw.blueprint && typeof raw.sop === "string") {
    raw.blueprint = raw.sop;
  }
  return raw as InstanceConfig;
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

export function createInstance(
  name: string,
  blueprint: string,
  opts: { port?: number; cmd?: string; cwd?: string } = {},
): InstanceConfig {
  if (!validName(name)) throw new Error(`invalid instance name: ${name}`);
  const p = paths(name);
  if (existsSync(p.config)) throw new Error(`instance already exists: ${name}`);
  const blueprintDir = resolve(blueprint);
  if (!existsSync(join(blueprintDir, "sop.md"))) throw new Error(`no sop.md in ${blueprintDir}`);
  mkdirSync(p.files, { recursive: true });
  mkdirSync(p.logs, { recursive: true });
  mkdirSync(p.configDir, { recursive: true });
  mkdirSync(p.stateDir, { recursive: true });
  mkdirSync(p.workspaceDir, { recursive: true });
  const exampleConfigDir = join(blueprintDir, "config.example");
  if (existsSync(exampleConfigDir)) {
    cpSync(exampleConfigDir, p.configDir, { recursive: true, force: false, errorOnExist: false });
  }
  const cfg: InstanceConfig = {
    blueprint: blueprintDir,
    port: opts.port ?? nextPort(),
    agentDefaults: { cmd: opts.cmd ?? "agy acp", cwd: resolve(opts.cwd ?? p.workspaceDir) },
    idleRetire: "24h",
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
