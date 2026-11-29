// Trigger runner. All triggers are dynamic rows in the `triggers` table; the daemon executes them.
import type { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { watch, type FSWatcher } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { now, type TriggerRow } from "./db.ts";
import { parseDuration } from "./instance.ts";

export type TriggerType = TriggerRow["type"];
export const TRIGGER_TYPES: TriggerType[] = ["cron", "interval", "webhook", "watch"];

export function validateSpec(type: string, spec: any): void {
  if (!TRIGGER_TYPES.includes(type as TriggerType)) throw new Error(`invalid trigger type: ${type}`);
  if (!spec || typeof spec !== "object") throw new Error("trigger spec must be an object");
  if (type === "cron") parseCron(String(spec.expr ?? ""));
  if (type === "interval") {
    parseDuration(String(spec.every ?? ""));
    if (!spec.command) throw new Error("interval trigger needs spec.command");
  }
  if ((type === "webhook" || type === "watch") && !spec.path) throw new Error(`${type} trigger needs spec.path`);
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

// ---- runner ----
export class TriggerRunner {
  private timers = new Map<string, ReturnType<typeof setInterval>>();
  private watchers = new Map<string, FSWatcher>();
  private cronTimer: ReturnType<typeof setInterval> | null = null;
  private running = new Set<string>();

  constructor(
    private db: Database,
    private cwd: () => string,
    private fire: (name: string, text: string) => void,
    private log: (s: string) => void,
  ) {}

  list(): TriggerRow[] {
    return this.db.query(`SELECT * FROM triggers ORDER BY name`).all() as TriggerRow[];
  }

  add(name: string, type: string, spec: any, createdBy: string) {
    if (!/^[a-zA-Z0-9][\w-]*$/.test(name)) throw new Error(`invalid trigger name: ${name}`);
    validateSpec(type, spec);
    this.db.run(
      `INSERT INTO triggers (name, type, spec, created_by, enabled) VALUES (?, ?, ?, ?, 1)
       ON CONFLICT(name) DO UPDATE SET type = excluded.type, spec = excluded.spec,
         created_by = excluded.created_by, enabled = 1`,
      [name, type, JSON.stringify(spec), createdBy],
    );
    this.reload();
  }

  remove(name: string) {
    const r = this.db.run(`DELETE FROM triggers WHERE name = ?`, [name]);
    if (!r.changes) throw new Error(`unknown trigger: ${name}`);
    this.reload();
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

  fireNow(name: string, text: string) {
    this.db.run(`UPDATE triggers SET last_fired_at = ? WHERE name = ?`, [now(), name]);
    this.fire(name, text);
  }

  reload() {
    this.stop();
    const rows = this.list().filter((t) => t.enabled);
    const crons: { name: string; fields: CronField[]; text: string }[] = [];
    for (const t of rows) {
      const spec = JSON.parse(t.spec);
      try {
        if (t.type === "interval") {
          const ms = parseDuration(spec.every);
          this.timers.set(t.name, setInterval(() => this.runCommand(t.name, spec.command), ms));
        } else if (t.type === "cron") {
          crons.push({ name: t.name, fields: parseCron(spec.expr), text: spec.text || `cron trigger ${t.name} fired` });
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
        for (const c of crons) if (cronMatches(c.fields, d)) this.fireNow(c.name, c.text);
      }, 5_000);
    }
  }

  private runCommand(name: string, command: string) {
    if (this.running.has(name)) return; // previous run still going
    this.running.add(name);
    const p = spawn("sh", ["-c", command], { cwd: this.cwd(), env: process.env });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      this.running.delete(name);
      if (code !== 0) this.log(`trigger ${name} command exited ${code}: ${err.trim().slice(0, 500)}`);
      const text = out.trim();
      if (text) this.fireNow(name, text);
    });
  }

  stop() {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    if (this.cronTimer) clearInterval(this.cronTimer);
    this.cronTimer = null;
  }
}
