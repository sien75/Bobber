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

function sanitizeLabel(s: string): string {
  return s.replace(/[\r\n]+/g, " ").replace(/;/g, " ").trim();
}

function sanitizeEdgeText(s: string, maxLen = 44): string {
  const flat = s.replace(/[\r\n]+/g, " ").replace(/[:;]+/g, " ").replace(/\s+/g, " ").trim();
  if (!flat) return "event";
  return flat.length > maxLen ? flat.slice(0, maxLen - 1) + "…" : flat;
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
}

function buildSequenceMermaid(rows: MsgRow[]): string {
  const aliasMap = new Map<string, string>();
  const lines: string[] = ["sequenceDiagram"];

  const ensureAlias = (actor: string): string => {
    const existing = aliasMap.get(actor);
    if (existing) return existing;
    const alias = `p${aliasMap.size}`;
    aliasMap.set(actor, alias);
    lines.push(`  participant ${alias} as ${sanitizeLabel(actor)}`);
    return alias;
  };

  for (const r of rows) {
    ensureAlias(r.from);
    ensureAlias(r.to);
  }

  for (const r of rows) {
    const fromAlias = aliasMap.get(r.from)!;
    const toAlias = aliasMap.get(r.to)!;
    const arrow = r.to === "router" || r.to === "stop" ? "-->>" : "->>";
    const firstContentLine = r.content.split(/\r?\n/).find((l) => l.trim()) ?? "";
    const text = sanitizeEdgeText(r.summary.trim() || r.reason.trim() || firstContentLine);
    lines.push(`  ${fromAlias}${arrow}${toAlias}: ${text}`);
  }

  return lines.join("\n");
}

export function generateMonitorSequences(
  name: string,
  opts: { limit?: number } = {},
): NonNullable<MonitorReport["sequences"]> {
  readConfig(name);
  const rawLimit = opts.limit ?? 10;
  const limit = Math.max(1, Math.min(50, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 10));

  const dbPath = paths(name).db;
  const items: MonitorSequenceItem[] = [];

  if (existsSync(dbPath)) {
    const db = new Database(dbPath, { readonly: true });
    try {
      const runs = db
        .query(`SELECT run_id FROM messages WHERE run_id IS NOT NULL GROUP BY run_id ORDER BY run_id DESC LIMIT ?`)
        .all(limit) as { run_id: number }[];

      const stmt = db.query(
        `SELECT id, ts, "from", "to", summary, reason, content FROM messages WHERE run_id = ? ORDER BY id ASC`,
      );

      for (const { run_id: runId } of runs) {
        const rows = stmt.all(runId) as MsgRow[];
        if (!rows.length) continue;

        const firstFrom = rows[0]!.from;
        const firstNonRouterTo =
          rows.find((r) => r.to !== "router" && r.to !== "stop")?.to ??
          rows[rows.length - 1]!.to;
        const duration = formatDuration(rows[0]!.ts, rows[rows.length - 1]!.ts);
        const title = `#${runId} · ${firstFrom} → ${firstNonRouterTo} (${duration}, ${rows.length} 跳)`;

        items.push({
          title,
          kind: "mermaid",
          mermaid: buildSequenceMermaid(rows),
        });
      }
    } finally {
      db.close();
    }
  }

  const sequences = { updatedAt: new Date().toISOString(), items };
  const report = readMonitorReport(name);
  report.sequences = sequences;
  writeMonitorReport(name, report);
  return sequences;
}

export function buildArchPrompt(name: string): string {
  return `请为 Bobber 实例 "${name}" 生成一张简洁的实例架构图（用于只读监控展示，白底风格）：

1. 运行 \`bobber ls --json\` 找到实例 "${name}" 的 blueprint 目录，读取其中的 \`sop.md\` 和所有 \`agent-*.md\`，理解各角色职责和路由规则。
2. 查询实例数据库了解真实拓扑与调用关系（如将带编号的实例 \`foo-1\`、\`foo-2\` 合并为 \`foo\` 节点）：
   - \`bobber sql 'SELECT profile, status, COUNT(*) AS cnt FROM agents GROUP BY profile, status' --instance ${name}\`
   - \`bobber sql 'SELECT name, type, enabled FROM triggers' --instance ${name}\`
   - \`bobber sql 'SELECT "from", "to", COUNT(*) AS cnt FROM messages GROUP BY "from", "to" ORDER BY cnt DESC LIMIT 30' --instance ${name}\`
3. 整理一张简洁明了的白底架构图，清晰展示：触发源（triggers）、\`router\`、\`super\` 与各 agent 角色的关系（例如 \`router\` 向哪个 agent 派发什么任务、agent 负责做什么、结果回到哪）。
4. 写入监控报告：
   - **优先使用生图能力**：如果你具备生图能力，请生成一张干净的白底架构图（PNG/SVG 等），然后执行：
     \`bobber monitor set-arch ${name} --image <图片路径>\`
   - **无生图能力时降级为 Mermaid**：输出一段简洁的 Mermaid \`flowchart LR\`，然后通过标准输入执行：
     \`bobber monitor set-arch ${name} --mermaid -\`（或先保存为 \`.mmd\` 文件再传 \`--mermaid <文件路径>\`）`;
}

export function buildSequencePrompt(name: string): string {
  return `请为 Bobber 实例 "${name}" 生成/刷新运行时序图：

1. 直接执行以下命令从实例数据库提取最近运行的时序图并写入监控报告：
   \`bobber monitor gen ${name}\`
2. 执行完成后，告知我共生成了多少条时序图。`;
}
