// Runtime monitor report store & generators for Bobber instances (state/monitor.json).
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { paths, readConfig } from "./instance.ts";

export type MonitorDiagram =
  | { kind: "image"; asset: string; updatedAt: string }
  | { kind: "mermaid"; mermaid: string; updatedAt: string };

export interface MonitorSequenceItem {
  title: string;
  kind: "image" | "mermaid";
  asset?: string;
  mermaid?: string;
}

export interface MonitorReport {
  arch?: MonitorDiagram;
  sequences?: {
    updatedAt: string;
    items: MonitorSequenceItem[];
  };
}

export interface MonitorChatMessage {
  id: number;
  runId: number | null;
  ts: string;
  from: string;
  to: string;
  summary: string;
  reason: string;
  content: string;
}

export interface MonitorGroupSequence {
  id: string;
  label: string;
  isUngrouped: boolean;
  runCount: number;
  hopCount: number;
  lastTs: string;
  duration: string;
  agents: string[];
  messages: MonitorChatMessage[];
}

export interface MonitorLiveSequences {
  updatedAt: string;
  groups: MonitorGroupSequence[];
}

const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif"]);

export function monitorJsonPath(name: string): string {
  return join(paths(name).stateDir, "monitor.json");
}

export function readMonitorReport(name: string): MonitorReport {
  const p = monitorJsonPath(name);
  if (!existsSync(p)) return {};
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as MonitorReport) : {};
  } catch {
    return {};
  }
}

export function writeMonitorReport(name: string, report: MonitorReport): void {
  const dir = paths(name).stateDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(monitorJsonPath(name), JSON.stringify(report, null, 2) + "\n");
}

export function setMonitorArchImage(name: string, srcPath: string): MonitorDiagram {
  readConfig(name);
  const abs = resolve(srcPath);
  if (!existsSync(abs)) throw new Error(`image file not found: ${srcPath}`);
  const ext = extname(abs).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    throw new Error(`unsupported image extension "${ext || "(none)"}"; allowed: ${[...ALLOWED_IMAGE_EXTS].join(", ")}`);
  }

  const stateDir = paths(name).stateDir;
  mkdirSync(stateDir, { recursive: true });
  for (const f of readdirSync(stateDir)) {
    if (f.startsWith("monitor-arch.")) {
      rmSync(join(stateDir, f), { force: true });
    }
  }

  const asset = `monitor-arch${ext}`;
  copyFileSync(abs, join(stateDir, asset));

  const report = readMonitorReport(name);
  const arch: MonitorDiagram = { kind: "image", asset, updatedAt: new Date().toISOString() };
  report.arch = arch;
  writeMonitorReport(name, report);
  return arch;
}

export function setMonitorArchMermaid(name: string, rawMermaid: string): MonitorDiagram {
  readConfig(name);
  const cleaned = rawMermaid
    .trim()
    .replace(/^```(?:mermaid|mmd)?\s*\r?\n?/i, "")
    .replace(/\r?\n?```\s*$/i, "")
    .trim();
  if (!cleaned) throw new Error("mermaid content is empty");

  const report = readMonitorReport(name);
  const arch: MonitorDiagram = { kind: "mermaid", mermaid: cleaned, updatedAt: new Date().toISOString() };
  report.arch = arch;
  writeMonitorReport(name, report);
  return arch;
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
  readConfig(name);
  const rawLimit = opts.limitRuns ?? 60;
  const limitRuns = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 60));
  const rawMaxMsgs = opts.maxMessages ?? 200;
  const maxMessages = Math.max(20, Math.min(500, Number.isFinite(rawMaxMsgs) ? Math.floor(rawMaxMsgs) : 200));

  const dbPath = paths(name).db;
  const groups: MonitorGroupSequence[] = [];

  if (existsSync(dbPath)) {
    const db = new Database(dbPath, { readonly: true });
    try {
      const msgCols = db.query(`PRAGMA table_info(messages)`).all() as { name: string }[];
      const hasGroupId = msgCols.some((c) => c.name === "group_id");
      const runs = db
        .query(`SELECT run_id FROM messages WHERE run_id IS NOT NULL GROUP BY run_id ORDER BY run_id DESC LIMIT ?`)
        .all(limitRuns) as { run_id: number }[];

      const stmt = db.query(
        hasGroupId
          ? `SELECT id, ts, "from", "to", summary, reason, content, run_id, group_id FROM messages WHERE run_id = ? ORDER BY id ASC`
          : `SELECT id, ts, "from", "to", summary, reason, content, run_id, NULL AS group_id FROM messages WHERE run_id = ? ORDER BY id ASC`,
      );

      const byGroup = new Map<string, { runId: number; rows: MsgRow[] }[]>();
      for (const { run_id: runId } of runs) {
        const rows = stmt.all(runId) as MsgRow[];
        if (!rows.length) continue;
        const gid = rows.find((r) => r.group_id)?.group_id?.trim() || "__ungrouped__";
        const arr = byGroup.get(gid) ?? [];
        arr.push({ runId, rows });
        byGroup.set(gid, arr);
      }

      for (const [gid, groupRuns] of byGroup.entries()) {
        const chronoRuns = [...groupRuns].reverse();
        const allRows = chronoRuns.flatMap((r) => r.rows);
        const sliced = allRows.length > maxMessages ? allRows.slice(-maxMessages) : allRows;
        const firstTs = allRows[0]!.ts;
        const lastTs = allRows[allRows.length - 1]!.ts;

        const agentSet = new Set<string>();
        for (const r of allRows) {
          if (r.from.startsWith("agent:")) agentSet.add(r.from.slice(6));
          if (r.to.startsWith("agent:")) agentSet.add(r.to.slice(6));
        }

        groups.push({
          id: gid,
          label: gid === "__ungrouped__" ? "未分组" : gid,
          isUngrouped: gid === "__ungrouped__",
          runCount: groupRuns.length,
          hopCount: allRows.length,
          lastTs,
          duration: formatDuration(firstTs, lastTs),
          agents: [...agentSet],
          messages: sliced.map((r) => ({
            id: r.id,
            runId: r.run_id ?? null,
            ts: r.ts,
            from: r.from,
            to: r.to,
            summary: r.summary,
            reason: r.reason,
            content: r.content.length > 8000 ? r.content.slice(0, 8000) + "\n…(truncated)" : r.content,
          })),
        });
      }

      groups.sort((a, b) => b.lastTs.localeCompare(a.lastTs));
    } finally {
      db.close();
    }
  }

  return { updatedAt: new Date().toISOString(), groups };
}

export function buildArchPrompt(name: string): string {
  return `请为 Bobber 实例 "${name}" 生成一张简洁的 Mermaid 实例架构图（用于只读监控展示）：

1. 运行 \`bobber ls --json\` 找到实例 "${name}" 的 blueprint 目录，读取其中的 \`sop.md\` 和所有 \`agent-*.md\`，理解各角色职责和路由规则。
2. 查询实例数据库了解真实拓扑与调用关系（如将带编号的实例 \`foo-1\`、\`foo-2\` 合并为 \`foo\` 节点）：
   - \`bobber sql 'SELECT profile, status, group_id, COUNT(*) AS cnt FROM agents GROUP BY profile, status, group_id' --instance ${name}\`
   - \`bobber sql 'SELECT name, type, enabled, group_id FROM triggers' --instance ${name}\`
   - \`bobber sql 'SELECT "from", "to", COUNT(*) AS cnt FROM messages GROUP BY "from", "to" ORDER BY cnt DESC LIMIT 30' --instance ${name}\`
3. 输出一段简洁明了的 Mermaid \`flowchart LR\`（清晰展示触发源 triggers、\`router\`、\`super\` 与各 agent 角色的关系，以及 \`group_id\` 分组与回归路径），并通过标准输入写入监控报告：
   \`bobber monitor set-arch ${name} --mermaid -\`（或先保存为 \`.mmd\` 文件再执行 \`bobber monitor set-arch ${name} --mermaid <文件路径>\`）`;
}
