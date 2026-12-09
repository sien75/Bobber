// Runtime monitor live sequence builder for Bobber instances.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { loadProfiles } from "./agents.ts";
import type { BubbleCandidate, BubbleRow } from "./db.ts";
import { paths, readConfig } from "./instance.ts";

export interface MonitorChatMessage {
  id: number;
  runId: number | null;
  ts: string;
  from: string;
  to: string;
  summary: string;
  reason: string;
  content: string;
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  tokenSource?: string;
  model?: string | null;
  latencyMs?: number | null;
}

export interface RunHopTokenStat {
  hop: number | null;
  actor: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  latencyMs: number | null;
  source: string;
}

export interface RunTokenStat {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  estimated: boolean;
  hops: RunHopTokenStat[];
}

export interface MonitorFolder {
  id: string;
  name: string;
  sortOrder: number;
}

export interface MonitorBubble {
  id: number;
  ts: string;
  updatedAt: string;
  title: string;
  summary: string;
  source: string;
  candidates: BubbleCandidate[];
  folderId: string | null;
  suggestedProfile: string | null;
  runIds: number[];
  messages: MonitorChatMessage[];
}

export interface MonitorGroupSequence {
  id: string;
  label: string;
  folderId: string | null;
  tag: string | null;
  isUngrouped: boolean;
  archived: boolean;
  retired: boolean;
  runCount: number;
  hopCount: number;
  lastTs: string;
  duration: string;
  agents: string[];
  tokenTotal: number;
  tokenEstimated: boolean;
  runTokens: Record<string, RunTokenStat>;
  messages: MonitorChatMessage[];
}

export interface ActorTokenStat {
  actor: string;
  profile: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  estimated: boolean;
}

export interface ModelTokenStat {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface DailyTokenStat {
  day: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface GroupAgentModelStat {
  actor: string;
  profile: string | null;
  harness: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  estimated: boolean;
}

export interface GroupTokenStat {
  groupId: string;
  label: string;
  isUngrouped: boolean;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  estimated: boolean;
  items: GroupAgentModelStat[];
}

export interface UsageSummary {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  todayTokens: number;
  calls: number;
  estimatedCalls: number;
  byActor: ActorTokenStat[];
  byModel: ModelTokenStat[];
  byDay: DailyTokenStat[];
  byGroup: GroupTokenStat[];
}

export interface MonitorLiveSequences {
  updatedAt: string;
  folders: MonitorFolder[];
  groups: MonitorGroupSequence[];
  bubbles: MonitorBubble[];
  ignoredBubbles?: MonitorBubble[];
  profiles: string[];
  decisionCount: number;
  usageSummary: UsageSummary;
}

export function readInstanceTokenBrief(name: string): { todayTokens: number; totalTokens: number } | null {
  const dbPath = paths(name).db;
  if (!existsSync(dbPath)) return null;
  const db = new Database(dbPath, { readonly: true });
  try {
    const hasTable = db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'token_usage'`).get();
    if (!hasTable) return null;
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const row = db
      .query(
        `SELECT
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COALESCE(SUM(CASE WHEN substr(ts, 1, 10) = ? THEN total_tokens ELSE 0 END), 0) AS today_tokens
        FROM token_usage`,
      )
      .get(todayPrefix) as { total_tokens: number; today_tokens: number } | null;
    if (!row) return null;
    return { todayTokens: Number(row.today_tokens || 0), totalTokens: Number(row.total_tokens || 0) };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

function formatDuration(startTs: string, endTs: string): string {
  const ms = Math.max(0, new Date(endTs).getTime() - new Date(startTs).getTime());
  if (!Number.isFinite(ms)) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

interface MsgRow {
  id: number;
  ts: string;
  from: string;
  to: string;
  summary: string;
  reason: string;
  content: string;
  run_id?: number | null;
  group_id?: string | null;
}

export function buildLiveSequences(
  name: string,
  opts: { limitRuns?: number; maxMessages?: number } = {},
): MonitorLiveSequences {
  const cfg = readConfig(name);
  const profiles = loadProfiles(cfg.blueprint).map((p) => p.name);
  const rawLimit = opts.limitRuns ?? 50;
  const limitRuns = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));
  const rawMaxMsgs = opts.maxMessages ?? 200;
  const maxMessages = Math.max(20, Math.min(500, Number.isFinite(rawMaxMsgs) ? Math.floor(rawMaxMsgs) : 200));

  const dbPath = paths(name).db;
  const groups: MonitorGroupSequence[] = [];
  const folders: MonitorFolder[] = [];
  const bubbles: MonitorBubble[] = [];
  const ignoredBubbles: MonitorBubble[] = [];
  let decisionCount = 0;
  const emptyUsageSummary = (): UsageSummary => ({
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    todayTokens: 0,
    calls: 0,
    estimatedCalls: 0,
    byActor: [],
    byModel: [],
    byDay: [],
    byGroup: [],
  });
  let usageSummary = emptyUsageSummary();

  if (existsSync(dbPath)) {
    const db = new Database(dbPath, { readonly: true });
    try {
      const hasUsageTable = !!db
        .query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'token_usage'`)
        .get();
      const usageByMsgId = new Map<number, { tokens: number; inputTokens: number; outputTokens: number; source: string; model: string | null; latencyMs: number | null }>();
      const usageByRunId = new Map<number, RunTokenStat>();

      if (hasUsageTable) {
        const todayPrefix = new Date().toISOString().slice(0, 10);
        const tot = db
          .query(
            `SELECT
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
              COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
              COALESCE(SUM(CASE WHEN substr(ts, 1, 10) = ? THEN total_tokens ELSE 0 END), 0) AS today_tokens,
              COUNT(*) AS calls,
              COALESCE(SUM(CASE WHEN source = 'estimated' THEN 1 ELSE 0 END), 0) AS estimated_calls
            FROM token_usage`,
          )
          .get(todayPrefix) as any;

        const byActorRows = db
          .query(
            `SELECT
              actor,
              MAX(profile) AS profile,
              COUNT(*) AS calls,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
              COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              MAX(CASE WHEN source = 'estimated' THEN 1 ELSE 0 END) AS has_estimated
            FROM token_usage
            GROUP BY actor
            ORDER BY total_tokens DESC`,
          )
          .all() as any[];

        const byModelRows = db
          .query(
            `SELECT
              COALESCE(NULLIF(TRIM(model), ''), '(default)') AS model,
              COUNT(*) AS calls,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM token_usage
            GROUP BY COALESCE(NULLIF(TRIM(model), ''), '(default)')
            ORDER BY total_tokens DESC`,
          )
          .all() as any[];

        const byDayRows = db
          .query(
            `SELECT
              substr(ts, 1, 10) AS day,
              COUNT(*) AS calls,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM token_usage
            GROUP BY substr(ts, 1, 10)
            ORDER BY day DESC
            LIMIT 14`,
          )
          .all() as any[];

        const titleMapForUsage = new Map<string, string>();
        if (db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'groups'`).get()) {
          for (const t of db.query(`SELECT id, title FROM groups`).all() as { id: string; title: string }[]) {
            if (t.id && t.title) titleMapForUsage.set(t.id, t.title);
          }
        }

        const agentCmdMap = new Map<string, string>();
        for (const a of db.query(`SELECT name, cmd FROM agents`).all() as { name: string; cmd: string }[]) {
          agentCmdMap.set(`agent:${a.name}`, a.cmd);
        }
        const usageCols = db.query(`PRAGMA table_info(token_usage)`).all() as { name: string }[];
        const hasHarnessCol = usageCols.some((c) => c.name === "harness");
        const shortHarness = (cmd?: string | null) => {
          const s = String(cmd ?? "").trim();
          if (!s) return "-";
          if (/aiwork/i.test(s)) return "aiwork";
          if (/opencode/i.test(s)) return "opencode";
          if (/cursor/i.test(s)) return "cursor";
          if (/\bagy\b/i.test(s)) return "agy";
          if (/dsh-acp/i.test(s)) return "dsh";
          return (s.split(/\s+/)[0] ?? "").split("/").pop()?.replace(/\.sh$/i, "") || "-";
        };

        const byGroupRows = db
          .query(
            `SELECT
              COALESCE(NULLIF(TRIM(group_id), ''), '__ungrouped__') AS gid,
              actor,
              COALESCE(NULLIF(TRIM(profile), ''), REPLACE(actor, 'agent:', '')) AS role_name,
              ${hasHarnessCol ? "COALESCE(NULLIF(TRIM(harness), ''), '')" : "''"} AS harness,
              COALESCE(NULLIF(TRIM(model), ''), '(default)') AS model,
              COUNT(*) AS calls,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              MAX(CASE WHEN source = 'estimated' THEN 1 ELSE 0 END) AS has_estimated
            FROM token_usage
            WHERE actor NOT IN ('router', 'super')
            GROUP BY gid, actor, role_name, harness, COALESCE(NULLIF(TRIM(model), ''), '(default)')
            ORDER BY total_tokens DESC`,
          )
          .all() as any[];

        const groupMap = new Map<string, GroupTokenStat>();
        for (const r of byGroupRows) {
          const gid = String(r.gid);
          let g = groupMap.get(gid);
          if (!g) {
            const isUngrouped = gid === "__ungrouped__";
            g = {
              groupId: gid,
              label: isUngrouped ? "未分组" : (titleMapForUsage.get(gid) || gid),
              isUngrouped,
              calls: 0,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              totalTokens: 0,
              estimated: false,
              items: [],
            };
            groupMap.set(gid, g);
          }
          const roleName = String(r.role_name || "").replace(/-\d+$/, "");
          const harness = r.harness ? String(r.harness) : shortHarness(agentCmdMap.get(String(r.actor)));
          const existing = g.items.find((x) => x.actor === roleName && x.harness === harness && x.model === r.model);
          const calls = Number(r.calls || 0);
          const inputTokens = Number(r.input_tokens || 0);
          const outputTokens = Number(r.output_tokens || 0);
          const cacheReadTokens = Number(r.cache_read_tokens || 0);
          const totalTokens = Number(r.total_tokens || 0);
          const estimated = !!r.has_estimated;
          if (existing) {
            existing.calls += calls;
            existing.inputTokens += inputTokens;
            existing.outputTokens += outputTokens;
            existing.cacheReadTokens += cacheReadTokens;
            existing.totalTokens += totalTokens;
            if (estimated) existing.estimated = true;
          } else {
            g.items.push({
              actor: roleName,
              profile: roleName,
              harness,
              model: r.model,
              calls,
              inputTokens,
              outputTokens,
              cacheReadTokens,
              totalTokens,
              estimated,
            });
          }
          g.calls += calls;
          g.inputTokens += inputTokens;
          g.outputTokens += outputTokens;
          g.cacheReadTokens += cacheReadTokens;
          g.totalTokens += totalTokens;
          if (estimated) g.estimated = true;
        }
        const byGroup = [...groupMap.values()].sort((a, b) => b.totalTokens - a.totalTokens);

        usageSummary = {
          totalTokens: Number(tot?.total_tokens || 0),
          inputTokens: Number(tot?.input_tokens || 0),
          outputTokens: Number(tot?.output_tokens || 0),
          cacheReadTokens: Number(tot?.cache_read_tokens || 0),
          cacheWriteTokens: Number(tot?.cache_write_tokens || 0),
          todayTokens: Number(tot?.today_tokens || 0),
          calls: Number(tot?.calls || 0),
          estimatedCalls: Number(tot?.estimated_calls || 0),
          byActor: byActorRows.map((r) => ({
            actor: r.actor,
            profile: r.profile ?? null,
            calls: Number(r.calls || 0),
            inputTokens: Number(r.input_tokens || 0),
            outputTokens: Number(r.output_tokens || 0),
            cacheReadTokens: Number(r.cache_read_tokens || 0),
            cacheWriteTokens: Number(r.cache_write_tokens || 0),
            totalTokens: Number(r.total_tokens || 0),
            estimated: !!r.has_estimated,
          })),
          byModel: byModelRows.map((r) => ({
            model: r.model,
            calls: Number(r.calls || 0),
            inputTokens: Number(r.input_tokens || 0),
            outputTokens: Number(r.output_tokens || 0),
            totalTokens: Number(r.total_tokens || 0),
          })),
          byDay: byDayRows
            .map((r) => ({
              day: r.day,
              calls: Number(r.calls || 0),
              inputTokens: Number(r.input_tokens || 0),
              outputTokens: Number(r.output_tokens || 0),
              totalTokens: Number(r.total_tokens || 0),
            }))
            .reverse(),
          byGroup,
        };
      }
      const msgCols = db.query(`PRAGMA table_info(messages)`).all() as { name: string }[];
      const hasGroupId = msgCols.some((c) => c.name === "group_id");
      const runs = (
        hasGroupId
          ? db
              .query(
                `WITH run_meta AS (
                  SELECT
                    run_id,
                    COALESCE(NULLIF(TRIM(MAX(group_id)), ''), '__ungrouped__') AS gid,
                    MAX(id) AS max_id
                  FROM messages
                  WHERE run_id IS NOT NULL
                  GROUP BY run_id
                ),
                ranked AS (
                  SELECT
                    run_id,
                    gid,
                    ROW_NUMBER() OVER (PARTITION BY gid ORDER BY max_id DESC) AS rn
                  FROM run_meta
                )
                SELECT run_id FROM ranked WHERE rn <= ?`,
              )
              .all(limitRuns)
          : db
              .query(`SELECT run_id FROM messages WHERE run_id IS NOT NULL GROUP BY run_id ORDER BY MAX(id) DESC LIMIT ?`)
              .all(limitRuns)
      ) as { run_id: number }[];

      const retiredSet = new Set<string>();
      const agentCols = db.query(`PRAGMA table_info(agents)`).all() as { name: string }[];
      if (agentCols.some((c) => c.name === "group_id")) {
        const agentRows = db
          .query(
            `SELECT
              TRIM(group_id) AS gid,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_cnt,
              SUM(CASE WHEN status = 'retired' THEN 1 ELSE 0 END) AS retired_cnt
            FROM agents
            WHERE group_id IS NOT NULL AND TRIM(group_id) != ''
            GROUP BY TRIM(group_id)`,
          )
          .all() as { gid: string; active_cnt: number; retired_cnt: number }[];
        for (const a of agentRows) {
          if (a.active_cnt === 0 && a.retired_cnt > 0) {
            retiredSet.add(a.gid);
          }
        }
      }

      const titleMap = new Map<string, string>();
      const groupFolderMap = new Map<string, string>();
      const groupTagMap = new Map<string, string>();
      const groupArchivedSet = new Set<string>();
      const groupDefinedSet = new Set<string>();
      const groupOrderMap = new Map<string, number>();
      let hasArchivedCol = false;
      const definedGroups: { id: string; title: string; folder_id: string | null; tag: string | null; archived: number; updated_at: string }[] = [];
      const hasGroupsTable = db
        .query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'groups'`)
        .get();
      if (hasGroupsTable) {
        const gCols = db.query(`PRAGMA table_info(groups)`).all() as { name: string }[];
        const hasFolderCol = gCols.some((c) => c.name === "folder_id");
        const hasTagCol = gCols.some((c) => c.name === "tag");
        hasArchivedCol = gCols.some((c) => c.name === "archived");
        const hasSortOrderCol = gCols.some((c) => c.name === "sort_order");
        const titleRows = db
          .query(
            `SELECT rowid, id, title, ${hasFolderCol ? "folder_id" : "NULL AS folder_id"}, ${hasTagCol ? "tag" : "NULL AS tag"}, ${hasArchivedCol ? "COALESCE(archived, 0) AS archived" : "0 AS archived"}, updated_at FROM groups ORDER BY ${hasSortOrderCol ? "COALESCE(sort_order, 0) ASC, rowid ASC" : "rowid ASC"}`,
          )
          .all() as { rowid: number; id: string; title: string; folder_id: string | null; tag: string | null; archived: number; updated_at: string }[];
        let orderIdx = 0;
        for (const t of titleRows) {
          definedGroups.push(t);
          if (t.id) groupDefinedSet.add(t.id);
          if (t.id) groupOrderMap.set(t.id, orderIdx++);
          if (t.id && t.title) titleMap.set(t.id, t.title);
          if (t.id && t.folder_id) groupFolderMap.set(t.id, t.folder_id);
          if (t.id && t.tag) groupTagMap.set(t.id, t.tag);
          if (t.id && t.archived) groupArchivedSet.add(t.id);
        }
      }
      if (db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'folders'`).get()) {
        const fRows = db
          .query(`SELECT id, name, sort_order FROM folders ORDER BY sort_order ASC, updated_at ASC`)
          .all() as { id: string; name: string; sort_order: number }[];
        for (const f of fRows) {
          folders.push({ id: f.id, name: f.name, sortOrder: Number(f.sort_order || 0) });
        }
      }

      const stmt = db.query(
        hasGroupId
          ? `SELECT id, ts, "from", "to", summary, reason, content, run_id, group_id FROM messages WHERE run_id = ? ORDER BY id ASC`
          : `SELECT id, ts, "from", "to", summary, reason, content, run_id, NULL AS group_id FROM messages WHERE run_id = ? ORDER BY id ASC`,
      );

      const pendingBubbleRunIds = new Set<number>();
      if (db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bubbles'`).get()) {
        const mapBubbleRow = (b: BubbleRow, trackPending: boolean): MonitorBubble => {
          let candidates: BubbleCandidate[] = [];
          try {
            const p = JSON.parse(b.candidates || "[]");
            if (Array.isArray(p)) candidates = p;
          } catch {}
          let bRunIds: number[] = [];
          try {
            const p = JSON.parse(b.run_ids || "[]");
            if (Array.isArray(p)) bRunIds = p.map(Number).filter(Number.isFinite);
          } catch {}
          if (trackPending) {
            for (const rid of bRunIds) pendingBubbleRunIds.add(rid);
          }
          const bMsgs: MonitorChatMessage[] = [];
          for (const rid of bRunIds) {
            const rows = stmt.all(rid) as MsgRow[];
            for (const r of rows) {
              bMsgs.push({
                id: r.id,
                runId: r.run_id ?? null,
                ts: r.ts,
                from: r.from,
                to: r.to,
                summary: r.summary,
                reason: r.reason,
                content: r.content.length > 8000 ? r.content.slice(0, 8000) + "\n…(truncated)" : r.content,
              });
            }
          }
          return {
            id: b.id,
            ts: b.ts,
            updatedAt: b.updated_at,
            title: b.title,
            summary: b.summary,
            source: b.source,
            candidates,
            folderId: b.folder_id ?? null,
            suggestedProfile: b.suggested_profile ?? null,
            runIds: bRunIds,
            messages: bMsgs,
          };
        };
        const bRows = db
          .query(`SELECT * FROM bubbles WHERE status = 'pending' ORDER BY updated_at ASC, id ASC LIMIT 100`)
          .all() as BubbleRow[];
        for (const b of bRows) bubbles.push(mapBubbleRow(b, true));
        const ignRows = db
          .query(`SELECT * FROM bubbles WHERE status = 'ignored' ORDER BY updated_at DESC, id DESC LIMIT 20`)
          .all() as BubbleRow[];
        for (const b of ignRows) ignoredBubbles.push(mapBubbleRow(b, false));
      }
      if (db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'triage_decisions'`).get()) {
        const cntRow = db.query(`SELECT COUNT(*) AS cnt FROM triage_decisions`).get() as { cnt: number } | null;
        decisionCount = Number(cntRow?.cnt ?? 0);
      }

      const byGroup = new Map<string, { runId: number; rows: MsgRow[] }[]>();
      const runIds: number[] = [];
      for (const { run_id: runId } of runs) {
        const rows = stmt.all(runId) as MsgRow[];
        if (!rows.length) continue;
        const gid = rows.find((r) => r.group_id)?.group_id?.trim() || "__ungrouped__";
        if (gid === "__ungrouped__" && pendingBubbleRunIds.has(runId)) continue;
        runIds.push(runId);
        const arr = byGroup.get(gid) ?? [];
        arr.push({ runId, rows });
        byGroup.set(gid, arr);
      }

      if (hasUsageTable && runIds.length) {
        const placeholders = runIds.map(() => "?").join(",");
        const uRows = db
          .query(
            `SELECT run_id, hop, message_id, actor, model, input_tokens, output_tokens, cache_read_tokens, total_tokens, latency_ms, source
             FROM token_usage WHERE run_id IN (${placeholders}) ORDER BY id ASC`,
          )
          .all(...runIds) as any[];
        for (const u of uRows) {
          if (u.message_id != null) {
            usageByMsgId.set(Number(u.message_id), {
              tokens: Number(u.total_tokens || 0),
              inputTokens: Number(u.input_tokens || 0),
              outputTokens: Number(u.output_tokens || 0),
              source: u.source,
              model: u.model ?? null,
              latencyMs: u.latency_ms != null ? Number(u.latency_ms) : null,
            });
          }
          if (u.run_id != null) {
            const rid = Number(u.run_id);
            let stat = usageByRunId.get(rid);
            if (!stat) {
              stat = { totalTokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, estimated: false, hops: [] };
              usageByRunId.set(rid, stat);
            }
            const tot = Number(u.total_tokens || 0);
            const inp = Number(u.input_tokens || 0);
            const out = Number(u.output_tokens || 0);
            const cr = Number(u.cache_read_tokens || 0);
            stat.totalTokens += tot;
            stat.inputTokens += inp;
            stat.outputTokens += out;
            stat.cacheReadTokens += cr;
            if (u.source === "estimated") stat.estimated = true;
            stat.hops.push({
              hop: u.hop != null ? Number(u.hop) : null,
              actor: u.actor,
              model: u.model ?? null,
              inputTokens: inp,
              outputTokens: out,
              cacheReadTokens: cr,
              totalTokens: tot,
              latencyMs: u.latency_ms != null ? Number(u.latency_ms) : null,
              source: u.source,
            });
          }
        }
      }

      const firstTsMap = new Map<string, string>();
      for (const [gid, groupRuns] of byGroup.entries()) {
        const allRows = groupRuns.flatMap((r) => r.rows).sort((a, b) => a.id - b.id);
        const sliced = allRows.length > maxMessages ? allRows.slice(-maxMessages) : allRows;
        const firstTs = allRows[0]!.ts;
        const lastTs = allRows[allRows.length - 1]!.ts;
        firstTsMap.set(gid, firstTs);

        const agentSet = new Set<string>();
        for (const r of allRows) {
          if (r.from.startsWith("agent:")) agentSet.add(r.from.slice(6));
          if (r.to.startsWith("agent:")) agentSet.add(r.to.slice(6));
        }

        const runTokens: Record<string, RunTokenStat> = {};
        let tokenTotal = 0;
        let tokenEstimated = false;
        for (const gr of groupRuns) {
          const st = usageByRunId.get(gr.runId);
          if (st) {
            runTokens[String(gr.runId)] = st;
            tokenTotal += st.totalTokens;
            if (st.estimated) tokenEstimated = true;
          }
        }

        const folderIds = new Set(folders.map((f) => f.id));
        const rawFid = gid === "__ungrouped__" ? null : (groupFolderMap.get(gid) ?? null);
        const isArchived = gid !== "__ungrouped__" && groupArchivedSet.has(gid);
        const isRetired =
          gid === "__ungrouped__"
            ? false
            : hasArchivedCol && groupDefinedSet.has(gid)
              ? isArchived
              : isArchived || retiredSet.has(gid);
        groups.push({
          id: gid,
          label: gid === "__ungrouped__" ? "未分组" : (titleMap.get(gid) || gid),
          folderId: rawFid && folderIds.has(rawFid) ? rawFid : null,
          tag: gid === "__ungrouped__" ? null : (groupTagMap.get(gid) ?? null),
          isUngrouped: gid === "__ungrouped__",
          archived: isArchived,
          retired: isRetired,
          runCount: groupRuns.length,
          hopCount: allRows.length,
          lastTs,
          duration: formatDuration(firstTs, lastTs),
          agents: [...agentSet],
          tokenTotal,
          tokenEstimated,
          runTokens,
          messages: sliced.map((r) => {
            const mu = usageByMsgId.get(r.id);
            return {
              id: r.id,
              runId: r.run_id ?? null,
              ts: r.ts,
              from: r.from,
              to: r.to,
              summary: r.summary,
              reason: r.reason,
              content: r.content.length > 8000 ? r.content.slice(0, 8000) + "\n…(truncated)" : r.content,
              ...(mu
                ? {
                    tokens: mu.tokens,
                    inputTokens: mu.inputTokens,
                    outputTokens: mu.outputTokens,
                    tokenSource: mu.source,
                    model: mu.model,
                    latencyMs: mu.latencyMs,
                  }
                : {}),
            };
          }),
        });
      }

      const folderIds = new Set(folders.map((f) => f.id));
      for (const dg of definedGroups) {
        if (byGroup.has(dg.id)) continue;
        const isArchived = !!dg.archived;
        groups.push({
          id: dg.id,
          label: dg.title || dg.id,
          folderId: dg.folder_id && folderIds.has(dg.folder_id) ? dg.folder_id : null,
          tag: dg.tag ?? null,
          isUngrouped: false,
          archived: isArchived,
          retired: hasArchivedCol ? isArchived : isArchived || retiredSet.has(dg.id),
          runCount: 0,
          hopCount: 0,
          lastTs: dg.updated_at,
          duration: "0ms",
          agents: [],
          tokenTotal: 0,
          tokenEstimated: false,
          runTokens: {},
          messages: [],
        });
      }

      groups.sort((a, b) => {
        if (a.isUngrouped !== b.isUngrouped) return a.isUngrouped ? 1 : -1;
        const oa = groupOrderMap.get(a.id);
        const ob = groupOrderMap.get(b.id);
        if (oa !== undefined && ob !== undefined) return oa - ob;
        if (oa !== undefined) return -1;
        if (ob !== undefined) return 1;
        const fa = firstTsMap.get(a.id) ?? a.lastTs;
        const fb = firstTsMap.get(b.id) ?? b.lastTs;
        return fa.localeCompare(fb);
      });
    } finally {
      db.close();
    }
  }

  return { updatedAt: new Date().toISOString(), folders, groups, bubbles, ignoredBubbles, profiles, decisionCount, usageSummary };
}
