// SQLite store: built-in tables (agents / messages / triggers) + user business tables.
import { Database } from "bun:sqlite";

export const BUILTIN_TABLES = ["agents", "messages", "triggers"];

export interface AgentRow {
  name: string;
  profile: string;
  cmd: string;
  cwd: string;
  status: "active" | "retired";
  created_by: string;
  created_at: string;
  last_active_at: string;
  group_id: string | null;
  model: string | null;
}

export interface MessageRow {
  id: number;
  ts: string;
  from: string;
  to: string;
  content: string;
  summary: string;
  reason: string;
  /** Inbound emit id; all hops in that dispatch share it. */
  run_id: number | null;
  group_id: string | null;
}

export interface TriggerRow {
  name: string;
  type: "cron" | "interval" | "stream" | "webhook" | "watch";
  spec: string; // JSON
  created_by: string;
  enabled: number;
  last_fired_at: string | null;
  group_id: string | null;
}

export function normalizeGroupId(raw?: string | null, opts: { stripNewPrefix?: boolean } = {}): string | null {
  if (raw === undefined || raw === null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (opts.stripNewPrefix && s.startsWith("new:")) {
    s = s.slice(4).trim();
    if (!s) return null;
  }
  if (!/^[a-zA-Z0-9][\w.-]{0,63}$/.test(s)) {
    throw new Error(`invalid group_id: "${s}"`);
  }
  return s;
}

export function now(): string {
  return new Date().toISOString();
}

export function openDb(path: string): Database {
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      name TEXT PRIMARY KEY,
      profile TEXT NOT NULL,
      cmd TEXT NOT NULL,
      cwd TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL,
      group_id TEXT,
      model TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      "from" TEXT NOT NULL,
      "to" TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      run_id INTEGER,
      group_id TEXT
    );
    CREATE TABLE IF NOT EXISTS triggers (
      name TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      spec TEXT NOT NULL,
      created_by TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_fired_at TEXT,
      group_id TEXT
    );
  `);
  const ensureGroupId = (table: string) => {
    const cols = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === "group_id")) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN group_id TEXT`);
    }
  };
  const msgCols = db.query(`PRAGMA table_info(messages)`).all() as { name: string }[];
  if (!msgCols.some((c) => c.name === "run_id")) {
    db.exec(`ALTER TABLE messages ADD COLUMN run_id INTEGER`);
  }
  for (const t of ["agents", "messages", "triggers"]) ensureGroupId(t);
  const agentCols = db.query(`PRAGMA table_info(agents)`).all() as { name: string }[];
  if (!agentCols.some((c) => c.name === "model")) {
    db.exec(`ALTER TABLE agents ADD COLUMN model TEXT`);
  }
  return db;
}

const READ_RE = /^\s*(select|with|pragma|explain|values)\b/i;
const WRITE_TABLE_RE =
  /\b(?:insert(?:\s+or\s+\w+)?\s+into|replace\s+into|update(?:\s+or\s+\w+)?|delete\s+from|create\s+(?:temp\s+|temporary\s+)?table(?:\s+if\s+not\s+exists)?|drop\s+table(?:\s+if\s+exists)?|alter\s+table|create\s+(?:unique\s+)?index(?:\s+if\s+not\s+exists)?\s+\S+\s+on)\s+["`\[]?(\w+)/gi;

export function isRead(sql: string): boolean {
  return READ_RE.test(sql) && !/\b(insert|update|delete|drop|alter|create|replace)\b/i.test(stripStrings(sql));
}

function stripStrings(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

export function writtenTables(sql: string): string[] {
  const out = new Set<string>();
  const s = stripStrings(sql);
  for (const m of s.matchAll(WRITE_TABLE_RE)) out.add(m[1]!.toLowerCase());
  return [...out];
}

export interface SqlResult {
  rows?: unknown[];
  changes?: number;
  tables: string[];
}

/**
 * Execute SQL coming from outside the daemon (CLI / frontend).
 * Built-in tables are read-only here; they change only through daemon programs and dedicated commands.
 */
export function execExternalSql(db: Database, sql: string, params: unknown[] = []): SqlResult {
  if (isRead(sql)) {
    return { rows: db.query(sql).all(...(params as any[])), tables: [] };
  }
  const tables = writtenTables(sql);
  const forbidden = tables.filter((t) => BUILTIN_TABLES.includes(t));
  if (forbidden.length) {
    throw new Error(
      `built-in table(s) ${forbidden.join(", ")} are read-only via sql; use bobber agent/trigger commands`,
    );
  }
  if (tables.length === 0 && /\b(agents|messages|triggers)\b/i.test(stripStrings(sql))) {
    throw new Error("could not verify target table; built-in tables are read-only via sql");
  }
  const res = db.run(sql, params as any[]);
  return { changes: res.changes, tables };
}
