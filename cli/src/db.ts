// SQLite store: built-in tables (agents / messages / triggers) + user business tables.
import { Database } from "bun:sqlite";

export const BUILTIN_TABLES = [
  "agents",
  "messages",
  "triggers",
  "groups",
  "token_usage",
  "folders",
  "bubbles",
  "triage_decisions",
];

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

export interface GroupRow {
  id: string;
  title: string;
  folder_id?: string | null;
  archived?: number;
  sort_order?: number;
  updated_at: string;
}

export interface BubbleCandidate {
  group: string;
  score?: number;
  reason?: string;
}

export interface BubbleRow {
  id: number;
  ts: string;
  updated_at: string;
  title: string;
  summary: string;
  source: string;
  status: "pending" | "assigned" | "ignored";
  candidates: string; // JSON array of BubbleCandidate
  suggested_profile: string | null;
  run_ids: string; // JSON array of number
  assigned_group_id: string | null;
  folder_id?: string | null;
}

export interface TriageDecisionRow {
  id: number;
  ts: string;
  source: string;
  bubble_title: string;
  event_excerpt: string;
  ai_top_group: string | null;
  action: "assign" | "new_group" | "ignore";
  chosen_group_id: string | null;
  chosen_group_title: string | null;
}

export interface FolderRow {
  id: string;
  name: string;
  sort_order: number;
  updated_at: string;
}

export function listFolders(db: Database): FolderRow[] {
  return db
    .query(`SELECT id, name, sort_order, updated_at FROM folders ORDER BY sort_order ASC, updated_at ASC`)
    .all() as FolderRow[];
}

export function resolveFolderId(db: Database, idOrName: string): string {
  const key = String(idOrName ?? "").trim();
  if (!key) throw new Error("missing folder");
  const byId = db.query(`SELECT id FROM folders WHERE id = ?`).get(key) as { id: string } | null;
  if (byId) return byId.id;
  const byName = db.query(`SELECT id FROM folders WHERE name = ?`).all(key) as { id: string }[];
  if (byName.length === 1) return byName[0]!.id;
  if (byName.length > 1) throw new Error(`multiple folders named "${key}"; specify folder id`);
  throw new Error(`unknown folder: ${key}`);
}

export function createFolder(db: Database, name: string): FolderRow {
  const clean = String(name ?? "").trim();
  if (!clean) throw new Error("folder name is empty");
  const id = `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const maxRow = db.query(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM folders`).get() as { m: number } | null;
  const sortOrder = Number(maxRow?.m ?? -1) + 1;
  const ts = now();
  db.run(`INSERT INTO folders (id, name, sort_order, updated_at) VALUES (?, ?, ?, ?)`, [id, clean, sortOrder, ts]);
  return { id, name: clean, sort_order: sortOrder, updated_at: ts };
}

export function renameFolder(db: Database, id: string, name: string): void {
  const clean = String(name ?? "").trim();
  if (!clean) throw new Error("folder name is empty");
  db.run(`UPDATE folders SET name = ?, updated_at = ? WHERE id = ?`, [clean, now(), id]);
}

export function deleteFolder(db: Database, id: string): void {
  db.run(`UPDATE groups SET folder_id = NULL WHERE folder_id = ?`, [id]);
  db.run(`DELETE FROM folders WHERE id = ?`, [id]);
}

export function reorderFolders(db: Database, ids: string[]): void {
  const ts = now();
  const stmt = db.query(`UPDATE folders SET sort_order = ?, updated_at = ? WHERE id = ?`);
  ids.forEach((id, idx) => stmt.run(idx, ts, id));
}

export function moveGroupToFolder(db: Database, groupId: string, folderId: string | null): void {
  const id = normalizeGroupId(groupId, { stripNewPrefix: true });
  if (!id) throw new Error("missing group_id");
  const fid = folderId && String(folderId).trim() ? String(folderId).trim() : null;
  if (fid) {
    const exists = db.query(`SELECT 1 FROM folders WHERE id = ?`).get(fid);
    if (!exists) throw new Error(`unknown folder: ${fid}`);
  }
  const existing = db.query(`SELECT folder_id FROM groups WHERE id = ?`).get(id) as { folder_id: string | null } | null;
  const changedFolder = !existing || (existing.folder_id ?? null) !== fid;
  const maxRow = db.query(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM groups`).get() as { m: number } | null;
  const nextOrder = (maxRow?.m ?? -1) + 1;
  if (changedFolder) {
    db.run(
      `INSERT INTO groups (id, title, folder_id, sort_order, updated_at) VALUES (?, '', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET folder_id = excluded.folder_id, sort_order = excluded.sort_order, updated_at = excluded.updated_at`,
      [id, fid, nextOrder, now()],
    );
  } else {
    db.run(
      `INSERT INTO groups (id, title, folder_id, updated_at) VALUES (?, '', ?, ?)
       ON CONFLICT(id) DO UPDATE SET folder_id = excluded.folder_id, updated_at = excluded.updated_at`,
      [id, fid, now()],
    );
  }
}

export function reorderGroups(db: Database, ids: string[]): void {
  const ts = now();
  const stmt = db.query(
    `INSERT INTO groups (id, title, sort_order, updated_at) VALUES (?, '', ?, ?)
     ON CONFLICT(id) DO UPDATE SET sort_order = excluded.sort_order, updated_at = excluded.updated_at`,
  );
  ids.forEach((rawId, idx) => {
    const id = normalizeGroupId(rawId, { stripNewPrefix: true });
    if (id) stmt.run(id, idx, ts);
  });
}

export interface TokenUsageRow {
  id: number;
  ts: string;
  run_id: number | null;
  hop: number | null;
  message_id: number | null;
  group_id: string | null;
  actor: string;
  profile: string | null;
  harness: string | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
  latency_ms: number | null;
  source: string;
}

export function recordTokenUsage(
  db: Database,
  entry: {
    ts?: string;
    run_id?: number | null;
    hop?: number | null;
    message_id?: number | null;
    group_id?: string | null;
    actor: string;
    profile?: string | null;
    harness?: string | null;
    model?: string | null;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens?: number;
    cache_write_tokens?: number;
    total_tokens?: number;
    latency_ms?: number | null;
    source: string;
  },
): number {
  const input = Math.max(0, Math.round(entry.input_tokens || 0));
  const output = Math.max(0, Math.round(entry.output_tokens || 0));
  const cacheRead = Math.max(0, Math.round(entry.cache_read_tokens || 0));
  const cacheWrite = Math.max(0, Math.round(entry.cache_write_tokens || 0));
  const total = Math.max(0, Math.round(entry.total_tokens ?? input + output));
  const r = db.run(
    `INSERT INTO token_usage (
      ts, run_id, hop, message_id, group_id, actor, profile, harness, model,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
      latency_ms, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.ts ?? now(),
      entry.run_id ?? null,
      entry.hop ?? null,
      entry.message_id ?? null,
      entry.group_id ?? null,
      entry.actor,
      entry.profile ?? null,
      entry.harness ?? null,
      entry.model ?? null,
      input,
      output,
      cacheRead,
      cacheWrite,
      total,
      entry.latency_ms ?? null,
      entry.source,
    ],
  );
  return Number(r.lastInsertRowid);
}

export function setGroupTitle(db: Database, groupId: string, title: string): { id: string; title: string } {
  const id = normalizeGroupId(groupId, { stripNewPrefix: true });
  if (!id) throw new Error("missing group_id");
  const clean = String(title ?? "").trim();
  if (!clean) throw new Error("group title is empty");
  db.run(
    `INSERT INTO groups (id, title, archived, updated_at) VALUES (?, ?, 0, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`,
    [id, clean, now()],
  );
  return { id, title: clean };
}

export function createGroup(
  db: Database,
  opts: { id?: string; title: string; folderId?: string | null },
): GroupRow {
  const title = String(opts.title ?? "").trim();
  if (!title) throw new Error("group title is empty");
  const rawId = opts.id ? normalizeGroupId(opts.id, { stripNewPrefix: true }) : null;
  let id = rawId || `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  if (rawId) {
    const exists = db.query(`SELECT 1 FROM groups WHERE id = ?`).get(id);
    if (exists) throw new Error(`group already exists: ${id}`);
  } else {
    while (db.query(`SELECT 1 FROM groups WHERE id = ?`).get(id)) {
      id = `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    }
  }
  const fid = opts.folderId && String(opts.folderId).trim() ? String(opts.folderId).trim() : null;
  if (fid) {
    const exists = db.query(`SELECT 1 FROM folders WHERE id = ?`).get(fid);
    if (!exists) throw new Error(`unknown folder: ${fid}`);
  }
  const maxRow = db.query(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM groups`).get() as { m: number } | null;
  const sortOrder = (maxRow?.m ?? -1) + 1;
  const ts = now();
  db.run(
    `INSERT INTO groups (id, title, folder_id, archived, sort_order, updated_at) VALUES (?, ?, ?, 0, ?, ?)`,
    [id, title, fid, sortOrder, ts],
  );
  return { id, title, folder_id: fid, archived: 0, sort_order: sortOrder, updated_at: ts };
}

export function archiveGroup(db: Database, groupId: string, archived = true): void {
  const id = normalizeGroupId(groupId, { stripNewPrefix: true });
  if (!id) throw new Error("missing group_id");
  const flag = archived ? 1 : 0;
  db.run(
    `INSERT INTO groups (id, title, archived, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET archived = excluded.archived, updated_at = excluded.updated_at`,
    [id, id, flag, now()],
  );
}

export function setGroupTag(db: Database, groupId: string, tag: string | null): void {
  const id = normalizeGroupId(groupId, { stripNewPrefix: true });
  if (!id) throw new Error("missing group_id");
  const clean = tag ? tag.trim() : null;
  db.run(
    `INSERT INTO groups (id, title, tag, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET tag = excluded.tag, updated_at = excluded.updated_at`,
    [id, id, clean, now()],
  );
}

export function deleteGroup(db: Database, groupId: string): void {
  const id = normalizeGroupId(groupId, { stripNewPrefix: true });
  if (!id) throw new Error("missing group_id");
  db.run(`UPDATE messages SET group_id = NULL WHERE group_id = ?`, [id]);
  db.run(`UPDATE token_usage SET group_id = NULL WHERE group_id = ?`, [id]);
  db.run(`UPDATE bubbles SET assigned_group_id = NULL WHERE assigned_group_id = ?`, [id]);
  db.run(`DELETE FROM groups WHERE id = ?`, [id]);
}

export function listDefinedGroups(db: Database): GroupRow[] {
  return db
    .query(`SELECT id, title, folder_id, COALESCE(archived, 0) AS archived, updated_at FROM groups ORDER BY updated_at DESC`)
    .all() as GroupRow[];
}

export function createOrMergeBubble(
  db: Database,
  entry: {
    mergeBubbleId?: number | null;
    title: string;
    summary: string;
    source: string;
    candidates?: BubbleCandidate[];
    suggestedProfile?: string | null;
    runId: number;
  },
): BubbleRow {
  const ts = now();
  const candidatesJson = JSON.stringify(Array.isArray(entry.candidates) ? entry.candidates.slice(0, 5) : []);
  const title = String(entry.title || "").trim() || "待归类事项";
  const summary = String(entry.summary || "").trim();
  const source = String(entry.source || "").trim();
  const suggestedProfile = entry.suggestedProfile ? String(entry.suggestedProfile).trim() : null;

  if (entry.mergeBubbleId) {
    const existing = db
      .query(`SELECT * FROM bubbles WHERE id = ? AND status = 'pending'`)
      .get(entry.mergeBubbleId) as BubbleRow | null;
    if (existing) {
      let runIds: number[] = [];
      try {
        const parsed = JSON.parse(existing.run_ids || "[]");
        if (Array.isArray(parsed)) runIds = parsed.map(Number).filter(Number.isFinite);
      } catch {}
      if (!runIds.includes(entry.runId)) runIds.push(entry.runId);
      const nextSummary = summary || existing.summary;
      const nextCandidates = Array.isArray(entry.candidates) && entry.candidates.length ? candidatesJson : existing.candidates;
      const nextProfile = suggestedProfile || existing.suggested_profile;
      db.run(
        `UPDATE bubbles SET updated_at = ?, summary = ?, candidates = ?, suggested_profile = ?, run_ids = ? WHERE id = ?`,
        [ts, nextSummary, nextCandidates, nextProfile, JSON.stringify(runIds), existing.id],
      );
      return getBubble(db, existing.id)!;
    }
  }

  const r = db.run(
    `INSERT INTO bubbles (ts, updated_at, title, summary, source, status, candidates, suggested_profile, run_ids, assigned_group_id)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL)`,
    [ts, ts, title, summary, source, candidatesJson, suggestedProfile, JSON.stringify([entry.runId])],
  );
  return getBubble(db, Number(r.lastInsertRowid))!;
}

export function getBubble(db: Database, id: number): BubbleRow | null {
  return (db.query(`SELECT * FROM bubbles WHERE id = ?`).get(id) as BubbleRow) ?? null;
}

export function listBubbles(db: Database, status?: "pending" | "assigned" | "ignored"): BubbleRow[] {
  if (status) {
    return db.query(`SELECT * FROM bubbles WHERE status = ? ORDER BY updated_at DESC, id DESC`).all(status) as BubbleRow[];
  }
  return db.query(`SELECT * FROM bubbles ORDER BY updated_at DESC, id DESC`).all() as BubbleRow[];
}

export function recordTriageDecision(
  db: Database,
  entry: {
    source: string;
    bubbleTitle: string;
    eventExcerpt: string;
    aiTopGroup?: string | null;
    action: "assign" | "new_group" | "ignore";
    chosenGroupId?: string | null;
    chosenGroupTitle?: string | null;
  },
  maxKeep = 60,
): number {
  const r = db.run(
    `INSERT INTO triage_decisions (ts, source, bubble_title, event_excerpt, ai_top_group, action, chosen_group_id, chosen_group_title)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      now(),
      String(entry.source || "").slice(0, 120),
      String(entry.bubbleTitle || "").slice(0, 120),
      String(entry.eventExcerpt || "").slice(0, 260),
      entry.aiTopGroup ?? null,
      entry.action,
      entry.chosenGroupId ?? null,
      entry.chosenGroupTitle ?? null,
    ],
  );
  if (maxKeep > 0) {
    db.run(
      `DELETE FROM triage_decisions WHERE id NOT IN (SELECT id FROM triage_decisions ORDER BY id DESC LIMIT ?)`,
      [maxKeep],
    );
  }
  return Number(r.lastInsertRowid);
}

export function listRollingTriageDecisions(
  db: Database,
  activeGroupIds: Set<string>,
  limit = 25,
): TriageDecisionRow[] {
  const rows = db
    .query(`SELECT * FROM triage_decisions ORDER BY id DESC LIMIT 100`)
    .all() as TriageDecisionRow[];
  const valid = rows.filter((r) => {
    if (r.action === "ignore") return true;
    return !!r.chosen_group_id && activeGroupIds.has(r.chosen_group_id);
  });
  const corrections = valid.filter((r) => r.action === "ignore" || r.ai_top_group !== r.chosen_group_id);
  const confirmations = valid.filter((r) => r.action !== "ignore" && r.ai_top_group === r.chosen_group_id);
  const selected = [...corrections, ...confirmations].slice(0, limit);
  return selected.sort((a, b) => a.id - b.id);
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
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      folder_id TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bubbles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      candidates TEXT NOT NULL DEFAULT '[]',
      suggested_profile TEXT,
      run_ids TEXT NOT NULL DEFAULT '[]',
      assigned_group_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bubbles_status ON bubbles(status, updated_at);
    CREATE TABLE IF NOT EXISTS triage_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '',
      bubble_title TEXT NOT NULL DEFAULT '',
      event_excerpt TEXT NOT NULL DEFAULT '',
      ai_top_group TEXT,
      action TEXT NOT NULL,
      chosen_group_id TEXT,
      chosen_group_title TEXT
    );
    CREATE TABLE IF NOT EXISTS token_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      run_id INTEGER,
      hop INTEGER,
      message_id INTEGER,
      group_id TEXT,
      actor TEXT NOT NULL,
      profile TEXT,
      harness TEXT,
      model TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER,
      source TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_token_usage_run ON token_usage(run_id);
    CREATE INDEX IF NOT EXISTS idx_token_usage_actor ON token_usage(actor, ts);
    CREATE INDEX IF NOT EXISTS idx_token_usage_group ON token_usage(group_id);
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
  const groupCols = db.query(`PRAGMA table_info(groups)`).all() as { name: string }[];
  if (!groupCols.some((c) => c.name === "folder_id")) {
    db.exec(`ALTER TABLE groups ADD COLUMN folder_id TEXT`);
  }
  if (!groupCols.some((c) => c.name === "archived")) {
    db.exec(`ALTER TABLE groups ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`);
  }
  if (!groupCols.some((c) => c.name === "tag")) {
    db.exec(`ALTER TABLE groups ADD COLUMN tag TEXT`);
  }
  if (!groupCols.some((c) => c.name === "sort_order")) {
    db.exec(`ALTER TABLE groups ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`);
  }
  const usageCols = db.query(`PRAGMA table_info(token_usage)`).all() as { name: string }[];
  if (!usageCols.some((c) => c.name === "harness")) {
    db.exec(`ALTER TABLE token_usage ADD COLUMN harness TEXT`);
  }
  const bubbleCols = db.query(`PRAGMA table_info(bubbles)`).all() as { name: string }[];
  if (!bubbleCols.some((c) => c.name === "folder_id")) {
    db.exec(`ALTER TABLE bubbles ADD COLUMN folder_id TEXT`);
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
  if (tables.length === 0 && /\b(agents|messages|triggers|groups|token_usage|folders|bubbles|triage_decisions)\b/i.test(stripStrings(sql))) {
    throw new Error("could not verify target table; built-in tables are read-only via sql");
  }
  const res = db.run(sql, params as any[]);
  return { changes: res.changes, tables };
}
