// Trigger runner. All triggers are dynamic rows in the `triggers` table; the daemon executes them.
import type { Database } from "bun:sqlite";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, watch, type FSWatcher } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline";
import { normalizeGroupId, now, type TriggerRow } from "./db.ts";
import { killProcessGroup, parseDuration, paths } from "./instance.ts";

export type TriggerType = TriggerRow["type"];
export const TRIGGER_TYPES: TriggerType[] = ["cron", "interval", "stream", "webhook", "watch"];

export function validateSpec(type: string, spec: any): void {
  if (!TRIGGER_TYPES.includes(type as TriggerType)) throw new Error(`invalid trigger type: ${type}`);
  if (!spec || typeof spec !== "object") throw new Error("trigger spec must be an object");
  if (spec.to !== undefined && (typeof spec.to !== "string" || !spec.to.trim())) throw new Error("missing target role");
  if (type !== "interval" && spec.checkEvery !== undefined) throw new Error("--check-every requires --type interval");
  if (type === "cron") parseCron(String(spec.expr ?? ""));
  if (type === "interval") {
    const every = parseDuration(spec.every);
    const check = spec.checkEvery === undefined ? every : parseDuration(spec.checkEvery);
    if (!Number.isFinite(every) || check < 1 || check > every || check > 2_147_483_647)
      throw new Error("interval requires 1ms <= check interval <= --every and a timer of at most 2147483647ms");
    if ((spec.command !== undefined && spec.text !== undefined) ||
        typeof (spec.command ?? spec.text) !== "string" || !(spec.command ?? spec.text).trim())
      throw new Error("interval trigger needs exactly one of --command or --text");
  }
  if (type === "stream") {
    if (!spec.command || typeof spec.command !== "string" || !spec.command.trim())
      throw new Error("stream trigger needs spec.command");
  }
  if ((type === "webhook" || type === "watch") && !spec.path) throw new Error(`${type} trigger needs spec.path`);
}

export interface TriggerEvent {
  content: string;
  summary?: string;
}

const ENVELOPE_KEYS = new Set(["event", "content", "summary"]);

/**
 * Parse one stdout line (or single-line JSON envelope) from a trigger:
 * - Blank line -> null
 * - JSON string literal -> { content: unescaped }
 * - JSON object whose keys are a subset of {event, content, summary} -> { content, summary? }
 * - Anything else (including arbitrary NDJSON) -> { content: raw trimmed line }
 */
export function parseStreamEvent(rawLine: string): TriggerEvent | null {
  const line = rawLine.trim();
  if (!line) return null;
  if (line.startsWith('"') && line.endsWith('"')) {
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed === "string") {
        const content = parsed.trim();
        return content ? { content } : null;
      }
    } catch {}
  }
  if (line.startsWith("{")) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed);
        const isEnvelope =
          keys.length > 0 &&
          keys.every((k) => ENVELOPE_KEYS.has(k)) &&
          (typeof parsed.event === "string" || typeof parsed.content === "string") &&
          (parsed.summary === undefined || typeof parsed.summary === "string");
        if (isEnvelope) {
          const rawContent = typeof parsed.event === "string" ? parsed.event : parsed.content;
          const content = String(rawContent).trim();
          if (!content) return null;
          const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
          return summary ? { content, summary } : { content };
        }
      }
    } catch {}
  }
  return { content: line };
}

/**
 * Parse one stdout line from a `stream` trigger:
 * - Blank line -> null
 * - JSON string literal -> unescaped string
 * - `{"event": "..."}` / `{"content": "..."}` envelope -> unescaped string
 * - Anything else (including arbitrary NDJSON) -> raw trimmed line
 */
export function parseStreamLine(rawLine: string): string | null {
  return parseStreamEvent(rawLine)?.content ?? null;
}

// ---- cron (5 fields: minute hour day-of-month month day-of-week) ----
type CronField = Set<number>;
export function parseCron(expr: string): CronField[] {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`invalid cron expression: "${expr}" (need 5 fields)`);
  const ranges: [number, number][] = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7],
  ];
  return parts.map((p, i) => {
    const [lo, hi] = ranges[i]!;
    const set: CronField = new Set();
    for (const item of p.split(",")) {
      const [rangePart, stepPart] = item.split("/");
      const step = stepPart ? Number(stepPart) : 1;
      let a: number, b: number;
      if (rangePart === "*") [a, b] = [lo, hi];
      else if (rangePart!.includes("-")) [a, b] = rangePart!.split("-").map(Number) as [number, number];
      else [a, b] = [Number(rangePart), stepPart ? hi : Number(rangePart)];
      if ([a, b, step].some((n) => !Number.isInteger(n)) || a < lo || b > hi || step < 1)
        throw new Error(`invalid cron field "${item}"`);
      for (let v = a; v <= b; v += step) set.add(i === 4 && v === 7 ? 0 : v);
    }
    return set;
  });
}

export function cronMatches(fields: CronField[], d: Date): boolean {
  return (
    fields[0]!.has(d.getMinutes()) &&
    fields[1]!.has(d.getHours()) &&
    fields[2]!.has(d.getDate()) &&
    fields[3]!.has(d.getMonth() + 1) &&
    fields[4]!.has(d.getDay())
  );
}

type StreamEntry = {
  proc: ChildProcess | null;
  stopped: boolean;
  backoffMs: number;
  restartTimer: ReturnType<typeof setTimeout> | null;
};

// ---- runner ----
export class TriggerRunner {
  private timers = new Map<string, ReturnType<typeof setInterval>>();
  private watchers = new Map<string, FSWatcher>();
  private streams = new Map<string, StreamEntry>();
  private intervalProcs = new Map<string, ChildProcess>();
  private cronTimer: ReturnType<typeof setInterval> | null = null;
  // A dispatched turn can outlive a timer reload. Keep its completion separate from child processes.
  private pending = new Map<string, (success: boolean) => void>();

  constructor(
    private db: Database,
    private cwd: () => string,
    private fire: (name: string, text: string, groupId: string | null, summary?: string,
                   to?: string, onComplete?: (success: boolean) => void) => void,
    private log: (s: string) => void,
    private opts: { instance?: string; triggerLog?: (name: string) => string } = {},
  ) {}

  private appendTriggerLog(name: string, chunk: string) {
    const file = this.opts.triggerLog?.(name);
    if (!file || !chunk) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, chunk);
    } catch {}
  }

  private logTriggerLine(name: string, msg: string) {
    this.appendTriggerLog(name, `[${new Date().toISOString()}] ${msg}\n`);
  }

  list(): TriggerRow[] {
    return this.db.query(`SELECT * FROM triggers ORDER BY name`).all() as TriggerRow[];
  }

  add(name: string, type: string, spec: any, createdBy: string, groupId?: string | null) {
    if (!/^[a-zA-Z0-9][\w-]*$/.test(name)) throw new Error(`invalid trigger name: ${name}`);
    validateSpec(type, spec);
    const gid = normalizeGroupId(groupId);
    if (spec.to && !gid) throw new Error("--to requires --group");
    this.db.run(
      `INSERT INTO triggers (name, type, spec, created_by, enabled, group_id) VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT(name) DO UPDATE SET type = excluded.type, spec = excluded.spec,
         last_success_at = CASE WHEN type = excluded.type AND spec = excluded.spec AND group_id IS excluded.group_id
                                THEN last_success_at ELSE NULL END,
         created_by = excluded.created_by, enabled = 1, group_id = excluded.group_id`,
      [name, type, JSON.stringify(spec), createdBy, gid],
    );
    this.reload();
  }

  remove(name: string) {
    const r = this.db.run(`DELETE FROM triggers WHERE name = ?`, [name]);
    if (!r.changes) throw new Error(`unknown trigger: ${name}`);
    this.pending.delete(name);
    this.reload();
  }

  removeGroup(groupId: string): string[] {
    const g = normalizeGroupId(groupId);
    if (!g) return [];
    const rows = this.db.query(`SELECT name FROM triggers WHERE group_id = ?`).all(g) as { name: string }[];
    if (!rows.length) return [];
    this.db.run(`DELETE FROM triggers WHERE group_id = ?`, [g]);
    for (const { name } of rows) this.pending.delete(name);
    this.reload();
    return rows.map((r) => r.name);
  }

  /** Webhook lookup: returns trigger name for a path, if any. */
  webhookFor(path: string): string | null {
    const clean = path.replace(/^\/+/, "");
    for (const t of this.list()) {
      if (t.type === "webhook" && t.enabled && String(JSON.parse(t.spec).path).replace(/^\/+/, "") === clean)
        return t.name;
    }
    return null;
  }

  fireNow(name: string, text: string, summary?: string, onComplete?: (success: boolean) => void) {
    const row = this.db.query("SELECT group_id, spec FROM triggers WHERE name = ? AND enabled = 1").get(name) as TriggerRow | null;
    if (!row) return onComplete?.(false);
    try {
      this.db.run("UPDATE triggers SET last_fired_at = ? WHERE name = ?", [now(), name]);
      this.fire(name, text, row.group_id, summary, JSON.parse(row.spec).to, onComplete);
    } catch (e) {
      onComplete?.(false);
      this.log(`trigger ${name} dispatch failed: ${e}`);
    }
  }

  private startInterval(t: TriggerRow, spec: any) {
    validateSpec(t.type, spec);
    const every = parseDuration(spec.every);
    const checked = spec.checkEvery !== undefined;
    const tick = () => {
      const { name } = t;
      if (this.pending.has(name) || this.intervalProcs.has(name)) return;
      if (checked) {
        const row = this.db.query("SELECT last_success_at FROM triggers WHERE name = ? AND enabled = 1").get(name) as TriggerRow | null;
        if (!row || (row.last_success_at && Date.now() - Date.parse(row.last_success_at) < every)) return;
      }
      const finish = (success: boolean) => {
        if (this.pending.get(name) !== finish) return;
        this.pending.delete(name);
        if (success) this.db.run(
          "UPDATE triggers SET last_success_at = ? WHERE name = ? AND spec = ? AND group_id IS ?",
          [now(), name, t.spec, t.group_id],
        );
      };
      if (checked) this.pending.set(name, finish);
      try {
        if (spec.command) this.runCommand(name, spec.command, checked ? finish : undefined);
        else this.fireNow(name, spec.text, undefined, checked ? finish : undefined);
      } catch (e) {
        finish(false);
        this.log(`trigger ${name} failed: ${e}`);
      }
    };
    this.timers.set(t.name, setInterval(tick, checked ? parseDuration(spec.checkEvery) : every));
    if (checked) tick();
  }

  reload() {
    this.stop();
    const rows = this.list().filter((t) => t.enabled);
    const crons: { name: string; fields: CronField[]; text: string; summary?: string }[] = [];
    for (const t of rows) {
      const spec = JSON.parse(t.spec);
      try {
        if (t.type === "interval") {
          this.startInterval(t, spec);
        } else if (t.type === "stream") {
          this.startStream(t.name, spec.command);
        } else if (t.type === "cron") {
          crons.push({
            name: t.name,
            fields: parseCron(spec.expr),
            text: spec.text || `cron trigger ${t.name} fired`,
            summary: typeof spec.summary === "string" ? spec.summary : undefined,
          });
        } else if (t.type === "watch") {
          const p = isAbsolute(spec.path) ? spec.path : resolve(this.cwd(), spec.path);
          let debounce: ReturnType<typeof setTimeout> | null = null;
          const changed = new Set<string>();
          const w = watch(p, { recursive: true }, (_ev, file) => {
            if (file) changed.add(String(file));
            if (debounce) clearTimeout(debounce);
            debounce = setTimeout(() => {
              const files = [...changed].slice(0, 20).join(", ");
              changed.clear();
              this.fireNow(t.name, `files changed under ${p}: ${files}`);
            }, 1000);
          });
          this.watchers.set(t.name, w);
        }
      } catch (e) {
        this.log(`trigger ${t.name} failed to start: ${(e as Error).message}`);
      }
    }
    if (crons.length) {
      let last = -1;
      this.cronTimer = setInterval(() => {
        const d = new Date();
        const minute = Math.floor(d.getTime() / 60_000);
        if (minute === last) return;
        last = minute;
        for (const c of crons) if (cronMatches(c.fields, d)) this.fireNow(c.name, c.text, c.summary);
      }, 5_000);
    }
  }

  private triggerEnv(name: string): NodeJS.ProcessEnv {
    const base: NodeJS.ProcessEnv = {
      ...process.env,
      BOBBER_INSTANCE: this.opts.instance ?? "",
      BOBBER_TRIGGER: name,
      BOBBER_AGENT: "",
    };
    if (this.opts.instance) {
      const p = paths(this.opts.instance);
      mkdirSync(p.knowledgeDir, { recursive: true });
      mkdirSync(p.workspaceDir, { recursive: true });
      mkdirSync(p.stateDir, { recursive: true });
      base.BOBBER_INSTANCE_DIR = p.dir;
      base.BOBBER_KNOWLEDGE_DIR = p.knowledgeDir;
      base.BOBBER_WORKSPACE_DIR = p.workspaceDir;
      base.BOBBER_STATE_DIR = p.stateDir;
    }
    return base;
  }

  private startStream(name: string, command: string) {
    const entry: StreamEntry = { proc: null, stopped: false, backoffMs: 1000, restartTimer: null };
    this.streams.set(name, entry);

    const launch = () => {
      if (entry.stopped) return;
      const startedAt = Date.now();
      this.logTriggerLine(name, `starting stream: ${command}`);
      const proc = spawn("sh", ["-c", command], {
        cwd: this.cwd(),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: this.triggerEnv(name),
      });
      entry.proc = proc;

      const rl = createInterface({ input: proc.stdout! });
      rl.on("line", (rawLine) => {
        if (entry.stopped) return;
        const ev = parseStreamEvent(rawLine);
        if (ev) this.fireNow(name, ev.content, ev.summary);
      });
      proc.stderr?.on("data", (d) => this.appendTriggerLog(name, String(d)));

      const scheduleRestart = (why: string) => {
        if (entry.stopped) return;
        if (Date.now() - startedAt >= 10_000) entry.backoffMs = 1000;
        const delay = entry.backoffMs;
        entry.backoffMs = Math.min(entry.backoffMs * 2, 30_000);
        const msg = `trigger ${name} stream ${why}; restarting in ${delay}ms`;
        this.log(msg);
        this.logTriggerLine(name, msg);
        entry.restartTimer = setTimeout(() => {
          entry.restartTimer = null;
          launch();
        }, delay);
        entry.restartTimer.unref();
      };

      proc.on("error", (e) => {
        entry.proc = null;
        scheduleRestart(`spawn error: ${e.message}`);
      });
      proc.on("close", (code, signal) => {
        rl.close();
        entry.proc = null;
        scheduleRestart(`exited (code=${code}, signal=${signal})`);
      });
    };

    launch();
  }

  private runCommand(name: string, command: string, finish?: (success: boolean) => void) {
    const p = spawn("sh", ["-c", command], {
      cwd: this.cwd(),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: this.triggerEnv(name),
    });
    this.intervalProcs.set(name, p);
    let out = "";
    let err = "";
    p.stdout?.on("data", (d) => (out += d));
    p.stderr?.on("data", (d) => {
      const s = String(d);
      err += s;
      this.appendTriggerLog(name, s);
    });
    p.on("error", (e) => {
      if (this.intervalProcs.get(name) !== p) return;
      this.intervalProcs.delete(name);
      finish?.(false);
      const msg = `trigger ${name} spawn error: ${e.message}`;
      this.log(msg);
      this.logTriggerLine(name, msg);
    });
    p.on("close", (code) => {
      if (this.intervalProcs.get(name) !== p) return;
      this.intervalProcs.delete(name);
      if (code !== 0) {
        const msg = `trigger ${name} command exited ${code}: ${err.trim().slice(0, 500)}`;
        this.log(msg);
        this.logTriggerLine(name, msg);
        if (finish) return finish(false);
      }
      const ev = parseStreamEvent(out);
      if (ev) this.fireNow(name, ev.content, ev.summary, finish);
      else finish?.(true);
    });
  }

  stop(): number[] {
    const pids: number[] = [];
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    for (const entry of this.streams.values()) {
      entry.stopped = true;
      if (entry.restartTimer) {
        clearTimeout(entry.restartTimer);
        entry.restartTimer = null;
      }
      const pid = killProcessGroup(entry.proc);
      if (pid) pids.push(pid);
      entry.proc = null;
    }
    this.streams.clear();
    for (const [name, p] of this.intervalProcs) {
      this.pending.delete(name);
      const pid = killProcessGroup(p);
      if (pid) pids.push(pid);
    }
    this.intervalProcs.clear();
    if (this.cronTimer) clearInterval(this.cronTimer);
    this.cronTimer = null;
    return pids;
  }
}
