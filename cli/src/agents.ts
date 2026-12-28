// Agent lifecycle: rows in the `agents` table, ACP processes started lazily, one prompt at a time per agent.
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AcpAgent } from "./acp.ts";
import { getGroupKind, normalizeGroupId, now, type AgentRow } from "./db.ts";
import {
  groupKindPath,
  listGroupKinds,
  parseBlueprintDoc,
  paths,
  readKnowledgeContextFiles,
  readGroupKindRouter,
  resolveGroupKindForId,
  type InstanceConfig,
} from "./instance.ts";
import type { TokenUsage } from "./llm.ts";
import { agentBootstrap, type Profile } from "./prompts.ts";

function loadProfilesFromDir(dir: string, kind: string): Profile[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^[\w-]+\.md$/.test(f) && f !== "router.md")
    .sort()
    .map((f) => {
      const parsed = parseBlueprintDoc(readFileSync(join(dir, f), "utf8"));
      const text = parsed.body;
      const first = text.split("\n").find((l) => l.trim()) ?? "";
      return {
        name: f.slice(0, -3),
        text,
        brief: first.replace(/^#+\s*/, "").trim(),
        kind,
        contextFiles: parsed.contextFiles,
      };
    });
}

export function loadProfiles(blueprintDir: string, kind?: string): Profile[] {
  if (kind) {
    const dir = join(blueprintDir, groupKindPath(blueprintDir, kind));
    const roles = join(dir, "roles");
    return loadProfilesFromDir(existsSync(roles) ? roles : dir, kind);
  }
  const kinds = listGroupKinds(blueprintDir);
  return kinds.flatMap((k) => loadProfiles(blueprintDir, k));
}

export class AgentManager {
  private procs = new Map<string, AcpAgent>();
  private procProfileText = new Map<string, string>();
  private procConfigKey = new Map<string, string>();
  private procTurns = new Map<string, number>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(
    private db: Database,
    private instance: string,
    private cfg: () => InstanceConfig,
    private logFor: (name: string) => string,
    private onChange: (table: string) => void,
  ) {}

  profiles(kind?: string): Profile[] {
    return loadProfiles(this.cfg().blueprint, kind);
  }

  get(name: string): AgentRow | null {
    return (this.db.query(`SELECT * FROM agents WHERE name = ?`).get(name) as AgentRow) ?? null;
  }

  list(all = false): AgentRow[] {
    return this.db
      .query(`SELECT * FROM agents ${all ? "" : "WHERE status = 'active'"} ORDER BY created_at`)
      .all() as AgentRow[];
  }

  add(opts: {
    profile: string;
    name?: string;
    cmd?: string;
    cwd?: string;
    model?: string | null;
    createdBy: string;
    groupId?: string | null;
    groupKind?: string | null;
  }): AgentRow {
    const groupId = normalizeGroupId(opts.groupId);
    const bp = this.cfg().blueprint;
    const kind =
      opts.groupKind ||
      (groupId ? resolveGroupKindForId(bp, groupId, getGroupKind(this.db, groupId)) : null);
    const kindProfiles = kind ? this.profiles(kind) : [];
    const profile =
      kindProfiles.find((p) => p.name === opts.profile) ??
      this.profiles().find((p) => p.name === opts.profile);
    if (!profile) {
      const where = `${groupKindPath(bp, kind || "<kind>")}/roles/${opts.profile}.md`;
      throw new Error(`unknown profile: ${opts.profile} (expected ${where} in blueprint dir)`);
    }
    let name = opts.name;
    if (name) {
      if (!/^[a-zA-Z0-9][\w-]*$/.test(name)) throw new Error(`invalid agent name: ${name}`);
      if (this.get(name)) throw new Error(`agent already exists: ${name}`);
    } else {
      let n = 1;
      while (this.get(`${opts.profile}-${n}`)) n++;
      name = `${opts.profile}-${n}`;
    }
    const cfg = this.cfg();
    const d = cfg.agentDefaults;
    const profOverride = cfg.agentProfiles?.[opts.profile];
    const cmd = opts.cmd || profOverride?.cmd || d.cmd;
    const cwd = opts.cwd || profOverride?.cwd || d.cwd;
    const model = opts.model || profOverride?.model || null;
    const ts = now();
    this.db.run(
      `INSERT INTO agents (name, profile, cmd, cwd, status, created_by, created_at, last_active_at, group_id, model)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
      [name, opts.profile, cmd, cwd, opts.createdBy, ts, ts, groupId, model],
    );
    this.onChange("agents");
    return this.get(name)!;
  }

  retire(name: string) {
    const row = this.get(name);
    if (!row) throw new Error(`unknown agent: ${name}`);
    this.stopProc(name);
    if (row.status !== "retired") {
      this.db.run(`UPDATE agents SET status = 'retired' WHERE name = ?`, [name]);
      this.onChange("agents");
    }
  }

  retireGroup(groupId: string): string[] {
    const g = normalizeGroupId(groupId);
    if (!g) return [];
    const rows = this.db
      .query(`SELECT name FROM agents WHERE group_id = ? AND status = 'active'`)
      .all(g) as { name: string }[];
    for (const r of rows) this.retire(r.name);
    return rows.map((r) => r.name);
  }

  /** Queue a prompt for an agent; agents handle one prompt at a time. */
  prompt(name: string, message: string): Promise<string> {
    return this.promptWithMeta(name, message).then((r) => r.reply);
  }

  /** Queue a prompt for an agent and return reply + usage metadata. */
  promptWithMeta(
    name: string,
    message: string,
  ): Promise<{ reply: string; usage: TokenUsage | null; model?: string; profile: string; cmd: string; latencyMs: number; promptText: string }> {
    const prev = this.queues.get(name) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(() => this.runPrompt(name, message));
    this.queues.set(name, run);
    return run;
  }

  private async runPrompt(
    name: string,
    message: string,
  ): Promise<{ reply: string; usage: TokenUsage | null; model?: string; profile: string; cmd: string; latencyMs: number; promptText: string }> {
    this.markBusy(name, true);
    try {
      return await this.runPromptInner(name, message);
    } finally {
      this.markBusy(name, false);
    }
  }

  private resolveProfileContext(profile: Profile, groupTag?: string): { instanceContext: string; key: string } {
    const instPaths = paths(this.instance);
    const instanceContext = readKnowledgeContextFiles(instPaths.knowledgeDir, profile.contextFiles ?? []);
    const key = [profile.text, instanceContext, groupTag ?? ""].filter(Boolean).join("\n\0");
    return { instanceContext, key };
  }

  private async runPromptInner(
    name: string,
    message: string,
  ): Promise<{ reply: string; usage: TokenUsage | null; model?: string; profile: string; cmd: string; latencyMs: number; promptText: string }> {
    const row = this.get(name);
    if (!row || row.status !== "active") throw new Error(`agent not active: ${name}`);
    const bp = this.cfg().blueprint;
    const kind = row.group_id
      ? resolveGroupKindForId(bp, row.group_id, getGroupKind(this.db, row.group_id))
      : null;
    const kindProfiles = kind ? this.profiles(kind) : this.profiles();
    const profile =
      kindProfiles.find((p) => p.name === row.profile) ??
      this.profiles().find((p) => p.name === row.profile);
    if (!profile) throw new Error(`profile file missing: ${groupKindPath(bp, kind || "<kind>")}/roles/${row.profile}.md`);
    let proc = this.procs.get(name);
    const rt = this.resolveRuntime(row.profile);
    const nextCfgKey = this.configKey(rt);
    if (this.syncRowConfig(row, rt)) this.onChange("agents");
    const instPaths = paths(this.instance);
    const groupSpec = kind ? readGroupKindRouter(bp, kind) : null;
    const isGroupChat = !!row.group_id && !!groupSpec;
    const userRole = groupSpec?.userRole?.trim() || "user";
    const teammates = isGroupChat
      ? kindProfiles
          .filter((p) => p.name !== row.profile)
          .map((p) => ({ name: p.name, brief: p.brief }))
      : [];
    const groupTag = isGroupChat ? `group:${kind}:${userRole}:${teammates.map((t) => t.name).join(",")}` : "";
    const { instanceContext, key: effectiveProfileText } = this.resolveProfileContext(profile, groupTag);
    const maxTurns = this.cfg().maxSessionTurns ?? 0;
    if (
      proc &&
      proc.alive &&
      (this.procProfileText.get(name) !== effectiveProfileText ||
        this.procConfigKey.get(name) !== nextCfgKey ||
        (maxTurns > 0 && (this.procTurns.get(name) ?? 0) >= maxTurns))
    ) {
      this.stopProc(name);
      proc = undefined;
    }
    let text = message;
    if (!proc || !proc.alive) {
      mkdirSync(instPaths.knowledgeDir, { recursive: true });
      mkdirSync(instPaths.workspaceDir, { recursive: true });
      mkdirSync(instPaths.stateDir, { recursive: true });
      proc = new AcpAgent({
        cmd: rt.cmd,
        cwd: rt.cwd,
        model: rt.model ?? undefined,
        configOptions: rt.configOptions,
        env: {
          BOBBER_INSTANCE: this.instance,
          BOBBER_AGENT: name,
          BOBBER_GROUP: row.group_id ?? "",
          BOBBER_INSTANCE_DIR: instPaths.dir,
          BOBBER_KNOWLEDGE_DIR: instPaths.knowledgeDir,
          BOBBER_WORKSPACE_DIR: instPaths.workspaceDir,
          BOBBER_STATE_DIR: instPaths.stateDir,
        },
        logFile: this.logFor(name),
      });
      this.procs.set(name, proc);
      this.procProfileText.set(name, effectiveProfileText);
      this.procConfigKey.set(name, nextCfgKey);
      this.procTurns.set(name, 0);
      try {
        await proc.start();
      } catch (e) {
        proc.stop();
        this.procs.delete(name);
        this.procProfileText.delete(name);
        this.procConfigKey.delete(name);
        this.procTurns.delete(name);
        throw e;
      }
      // ACP has no system prompt; the bootstrap goes in front of the first prompt of each session.
      text = `${agentBootstrap(name, profile.text, instanceContext || undefined, isGroupChat ? { teammates, userRole } : null)}\n\n# Task\n${message}`;
    }
    this.touch(name);
    try {
      const res = await proc.promptWithMeta(text);
      return {
        reply: res.reply,
        usage: res.usage,
        model: res.model ?? (rt.model || undefined),
        profile: row.profile,
        cmd: rt.cmd,
        latencyMs: res.latencyMs,
        promptText: text,
      };
    } finally {
      if (proc.alive) this.procTurns.set(name, (this.procTurns.get(name) ?? 0) + 1);
      this.touch(name);
    }
  }

  private touch(name: string) {
    this.db.run(`UPDATE agents SET last_active_at = ? WHERE name = ?`, [now(), name]);
  }

  /** Retire active agents idle for longer than maxIdleMs (and not busy). */
  retireIdle(maxIdleMs: number): string[] {
    if (maxIdleMs <= 0) return [];
    const cutoff = Date.now() - maxIdleMs;
    const retired: string[] = [];
    for (const a of this.list()) {
      if (Date.parse(a.last_active_at) < cutoff && !this.isBusy(a.name)) {
        this.retire(a.name);
        retired.push(a.name);
      }
    }
    return retired;
  }

  private busy = new Set<string>();
  isBusy(name: string): boolean {
    return this.busy.has(name);
  }
  markBusy(name: string, b: boolean) {
    if (b) this.busy.add(name);
    else this.busy.delete(name);
  }

  private resolveRuntime(profile: string): {
    cmd: string;
    cwd: string;
    model: string | null;
    configOptions?: Record<string, string>;
  } {
    const cfg = this.cfg();
    const d = cfg.agentDefaults;
    const prof = cfg.agentProfiles?.[profile];
    return {
      cmd: prof?.cmd || d.cmd,
      cwd: prof?.cwd || d.cwd,
      model: prof?.model || null,
      configOptions: prof?.configOptions,
    };
  }

  private configKey(rt: { cmd: string; cwd: string; model: string | null; configOptions?: Record<string, string> }): string {
    const sortedOpts = rt.configOptions
      ? Object.fromEntries(Object.entries(rt.configOptions).sort(([a], [b]) => a.localeCompare(b)))
      : null;
    return JSON.stringify({ cmd: rt.cmd, cwd: rt.cwd, model: rt.model, configOptions: sortedOpts });
  }

  private syncRowConfig(row: AgentRow, rt: { cmd: string; cwd: string; model: string | null }): boolean {
    if (row.cmd === rt.cmd && row.cwd === rt.cwd && (row.model ?? null) === rt.model) return false;
    this.db.run(`UPDATE agents SET cmd = ?, cwd = ?, model = ? WHERE name = ?`, [rt.cmd, rt.cwd, rt.model, row.name]);
    return true;
  }

  /** Sync active agent rows with current config and stop idle ACP processes whose profile text or runtime config changed. */
  reloadProfiles(): string[] {
    let dbChanged = false;
    for (const row of this.list()) {
      if (this.syncRowConfig(row, this.resolveRuntime(row.profile))) dbChanged = true;
    }
    if (dbChanged) this.onChange("agents");

    const byName = new Map(this.profiles().map((p) => [p.name, this.resolveProfileContext(p).key]));
    const refreshed: string[] = [];
    for (const name of [...this.procs.keys()]) {
      if (this.isBusy(name)) continue;
      const row = this.get(name);
      const nextText = row ? byName.get(row.profile) : undefined;
      const nextCfgKey = row ? this.configKey(this.resolveRuntime(row.profile)) : undefined;
      if (nextText === undefined || this.procProfileText.get(name) !== nextText || !row || this.procConfigKey.get(name) !== nextCfgKey) {
        this.stopProc(name);
        refreshed.push(name);
      }
    }
    return refreshed;
  }

  private stopProc(name: string): number | null {
    const p = this.procs.get(name);
    this.procProfileText.delete(name);
    this.procConfigKey.delete(name);
    this.procTurns.delete(name);
    if (!p) return null;
    const pid = p.stop();
    this.procs.delete(name);
    return pid;
  }

  stopAll(): number[] {
    const pids: number[] = [];
    for (const name of [...this.procs.keys()]) {
      const pid = this.stopProc(name);
      if (pid) pids.push(pid);
    }
    return pids;
  }
}
