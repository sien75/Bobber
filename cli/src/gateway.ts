// Unified Bobber HTTP + WebSocket gateway on port 7500+ routing instances by /instance/<name>/ and monitor by /monitor/<name>.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  archiveGroup,
  createFolder,
  createGroup,
  deleteFolder,
  deleteGroup,
  getBubble,
  moveGroupToFolder,
  normalizeGroupId,
  now,
  openDb,
  recordTriageDecision,
  renameFolder,
  reorderFolders,
  setGroupTitle,
  type BubbleCandidate,
} from "./db.ts";
import { bobberHome, listInstances, paths, readBlueprintBrief, readConfig, readPid } from "./instance.ts";
import { truncate } from "./prompts.ts";
import { buildLiveSequences, readInstanceTokenBrief } from "./monitor.ts";

export interface GatewayInfo {
  pid: number;
  port: number;
  startedAt?: string;
}

interface ProxyWsData {
  targetUrl: string;
  upstream: WebSocket | null;
  queue: Array<string | ArrayBuffer | Uint8Array>;
}

export function gatewayInfoPath(): string {
  return join(bobberHome(), "gateway.json");
}

export function gatewayLogPath(): string {
  return join(bobberHome(), "gateway.log");
}

export function readGateway(): GatewayInfo | null {
  const p = gatewayInfoPath();
  if (!existsSync(p)) return null;
  try {
    const info = JSON.parse(readFileSync(p, "utf8")) as GatewayInfo;
    if (!info?.pid || !info?.port) return null;
    process.kill(info.pid, 0);
    return info;
  } catch {
    return null;
  }
}

export function writeGatewayInfo(info: GatewayInfo) {
  mkdirSync(bobberHome(), { recursive: true });
  const p = gatewayInfoPath();
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info, null, 2) + "\n");
  renameSync(tmp, p);
}

export async function probeGatewayHealth(port: number): Promise<GatewayInfo | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/__gateway/health`, {
      signal: AbortSignal.timeout(400),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; pid?: number; port?: number };
    if (data?.ok && data?.pid && data?.port) {
      return { pid: data.pid, port: data.port };
    }
  } catch {}
  return null;
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

const LIGHT_THEME_CSS = `
  :root {
    --bg: #ffffff;
    --surface: #f8fafc;
    --panel: #ffffff;
    --line: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --accent: #2563eb;
    --accent-hover: #1d4ed8;
    --ok: #15803d;
    --ok-bg: #dcfce7;
    --ok-line: #bbf7d0;
    --down-bg: #f1f5f9;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 14px/1.55 "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: var(--text);
    background: var(--bg);
    min-height: 100vh;
  }
  main { max-width: 960px; margin: 0 auto; padding: 40px 24px; }
  h1 { margin: 0 0 6px; font-size: 26px; font-weight: 600; letter-spacing: -0.01em; }
  .sub { color: var(--muted); margin: 0 0 24px; }
  .sub code { background: var(--surface); border: 1px solid var(--line); padding: 1px 6px; border-radius: 6px; font-size: 12.5px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 16px; }
  .card {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 18px;
    background: var(--panel);
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    transition: border-color .15s, box-shadow .15s;
  }
  .card:hover { border-color: #cbd5e1; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06); }
  .card.down { background: var(--surface); }
  .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
  .name { font-size: 16px; font-weight: 600; color: var(--text); }
  .badge {
    font-size: 11.5px;
    font-weight: 500;
    padding: 2px 9px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--down-bg);
    color: var(--muted);
    white-space: nowrap;
  }
  .badge.up { color: var(--ok); background: var(--ok-bg); border-color: var(--ok-line); }
  .brief { color: var(--muted); font-size: 13px; margin-bottom: 10px; min-height: 20px; }
  .path { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); margin-bottom: 14px; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    font-size: 13px;
    font-weight: 500;
    padding: 7px 12px;
    border-radius: 8px;
    border: 1px solid var(--line);
    color: var(--text);
    background: var(--bg);
    transition: background .15s, border-color .15s;
  }
  .btn:hover { background: var(--surface); border-color: #cbd5e1; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
  .btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  .empty { color: var(--muted); padding: 24px; border: 1px dashed var(--line); border-radius: 12px; background: var(--surface); }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 24px;
    flex-wrap: wrap;
  }
  .topbar-left { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .back { text-decoration: none; color: var(--muted); font-size: 13px; }
  .back:hover { color: var(--text); }
  .placeholder {
    min-height: 200px;
    border: 1px dashed var(--line);
    border-radius: 10px;
    background: var(--surface);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--muted);
    font-size: 13.5px;
    padding: 20px;
    text-align: center;
  }
  .section {
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel);
    padding: 20px;
    margin-bottom: 20px;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
    flex-wrap: wrap;
  }
  .section-title { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  .section-title h2 { margin: 0; font-size: 17px; font-weight: 600; }
  .meta { color: var(--muted); font-size: 12px; }
  .btn-sm { font-size: 12px; padding: 5px 10px; cursor: pointer; font-family: inherit; }
  .seq-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  body.monitor-page { height: 100vh; overflow: hidden; display: flex; flex-direction: column; }
  .mon-top {
    height: 52px;
    padding: 0 18px;
    border-bottom: 1px solid var(--line);
    background: var(--surface);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    flex-shrink: 0;
  }
  .mon-top-left { display: flex; align-items: center; gap: 12px; min-width: 0; flex-shrink: 0; }
  .mon-top-left .name { font-size: 16px; font-weight: 600; }
  .mon-top-right { display: flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: nowrap; }
  .mon-brief {
    color: var(--muted);
    font-size: 12.5px;
    max-width: 420px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  main.mon-body {
    flex: 1;
    min-height: 0;
    max-width: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: minmax(420px, 1.618fr) minmax(360px, 1fr);
    grid-template-rows: minmax(0, 1fr);
    width: 100vw;
  }
  .mon-body .chat-sidebar {
    height: 100%;
    min-height: 0;
    max-height: none;
    overflow-y: auto;
    border-right: 1px solid var(--line);
    background: #f8fafc;
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .inspector-pane {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: #ffffff;
  }
  .inspector-head {
    padding: 10px 16px;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    flex-shrink: 0;
  }
  .inspector-title-wrap { min-width: 0; flex: 1; }
  .inspector-title { font-size: 14.5px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .inspector-sub { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
  .inspector-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .triage-section, .board-section { display: flex; flex-direction: column; gap: 10px; }
  .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .sec-head-left { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .sec-title { font-size: 14px; font-weight: 600; color: var(--text); margin: 0; }
  .sec-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .search-input {
    border: 1px solid var(--line);
    border-radius: 7px;
    padding: 4px 10px;
    font-size: 12px;
    font-family: inherit;
    background: #ffffff;
    color: var(--text);
    width: 150px;
  }
  .bubble-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 10px;
  }
  .bubble-card {
    background: #ffffff;
    border: 1px solid #dbeafe;
    border-left: 3px solid var(--accent);
    border-radius: 10px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    transition: border-color .12s, box-shadow .12s, transform .12s;
  }
  .bubble-card:hover { border-color: #93c5fd; box-shadow: 0 3px 10px rgba(37, 99, 235, 0.08); }
  .bubble-card.active { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.16); }
  .bubble-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
  .bubble-title { font-size: 13.5px; font-weight: 600; color: var(--text); line-height: 1.35; }
  .bubble-meta { font-size: 11px; color: var(--muted); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .bubble-sum { font-size: 12px; color: #334155; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .bubble-cands { display: flex; flex-wrap: wrap; gap: 5px; }
  .cand-pill {
    appearance: none;
    border: 1px solid #bfdbfe;
    background: #eff6ff;
    color: #1d4ed8;
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11.5px;
    font-weight: 500;
    font-family: inherit;
    cursor: pointer;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cand-pill:hover { background: #dbeafe; border-color: #93c5fd; }
  .bubble-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 2px; border-top: 1px dashed var(--line); }
  .mini-select, .mini-input {
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 3px 6px;
    font-size: 11.5px;
    font-family: inherit;
    background: #ffffff;
    color: var(--text);
  }
  .mini-btn {
    appearance: none;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--text);
    border-radius: 6px;
    padding: 3px 8px;
    font-size: 11.5px;
    font-family: inherit;
    cursor: pointer;
  }
  .mini-btn:hover { background: #eef2f7; border-color: #cbd5e1; }
  .mini-btn.primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
  .mini-btn.danger { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
  .mini-btn.danger:hover { background: #fee2e2; }
  .inline-form {
    background: #ffffff;
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 10px 12px;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .folder-block {
    background: #ffffff;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: border-color .12s, background .12s;
  }
  .folder-block.drop-over { border-color: var(--accent); background: #eff6ff; }
  .folder-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0; }
  .folder-actions { display: inline-flex; align-items: center; gap: 4px; opacity: 0.78; }
  .folder-block:hover .folder-actions { opacity: 1; }
  .group-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
    gap: 8px;
  }
  .group-card {
    text-align: left;
    border: 1px solid var(--line);
    background: #fafbfd;
    border-radius: 8px;
    padding: 9px 10px;
    cursor: pointer;
    font-family: inherit;
    color: var(--text);
    display: flex;
    flex-direction: column;
    gap: 5px;
    transition: background .12s, border-color .12s, box-shadow .12s;
  }
  .group-card:hover { background: #ffffff; border-color: #cbd5e1; }
  .group-card.active { background: #ffffff; border-color: var(--accent); box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.14); }
  .group-card.retired { opacity: 0.68; }
  .group-card.drop-over { border-color: var(--accent); background: #eff6ff; }
  .group-card-snippet { font-size: 11.5px; color: #475569; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .group-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--muted); }
  .group-card-ops { display: inline-flex; gap: 4px; opacity: 0; transition: opacity .12s; }
  .group-card:hover .group-card-ops, .group-card.active .group-card-ops { opacity: 1; }
  .chat-compose {
    padding: 10px 14px;
    border-top: 1px solid var(--line);
    background: var(--bg);
    display: flex;
    gap: 8px;
    align-items: center;
    flex-shrink: 0;
  }
  .chat-compose input {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 13px;
    font-family: inherit;
  }
  .token-brief { margin-top: 6px; font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .mon-tabs { display: inline-flex; align-items: center; gap: 4px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 2px; }
  .mon-tab { border: 0; border-radius: 6px; background: transparent; color: var(--muted); font-size: 12px; font-weight: 500; padding: 4px 10px; cursor: pointer; font-family: inherit; transition: background .12s, color .12s; }
  .mon-tab:hover { color: var(--text); }
  .mon-tab.active { background: #ffffff; color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06); }
  .tok-pill { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; padding: 1px 7px; border-radius: 999px; background: #f1f5f9; color: #475569; border: 1px solid #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
  .tok-pill.est { border-style: dashed; color: #64748b; }
  .usage-pane { flex: 1; min-height: 0; overflow-y: auto; padding: 18px 20px; width: 100%; box-sizing: border-box; background: var(--bg); }
  .usage-pane[hidden] { display: none; }
  .flow-pane[hidden], .chat-main[hidden], .chat-sidebar[hidden] { display: none; }
  .usage-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .usage-kpi { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
  .usage-kpi-label { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .usage-kpi-val { font-size: 22px; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--ink); }
  .usage-kpi-sub { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .usage-grid { display: flex; flex-direction: column; gap: 16px; }
  .usage-card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; min-width: 0; overflow-x: auto; }
  .usage-group-block { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; background: #fafbfc; }
  .usage-group-block:last-child { margin-bottom: 0; }
  .usage-group-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; flex-wrap: wrap; }
  .usage-group-title { font-weight: 600; font-size: 13.5px; color: var(--ink); }
  .usage-group-meta { font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .folder-head { display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 6px 8px 4px; }
  .folder-toggle { border: 0; background: transparent; padding: 0; font-size: 11px; font-weight: 600; color: var(--accent, #2563eb); cursor: pointer; display: flex; align-items: center; gap: 4px; font-family: inherit; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .folder-toggle.muted { color: var(--muted); }
  .usage-card h3 { margin: 0 0 12px; font-size: 14px; font-weight: 600; color: var(--ink); }
  .usage-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .usage-table th { text-align: left; color: var(--muted); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  .usage-table td { padding: 8px; border-bottom: 1px solid #f1f5f9; vertical-align: middle; overflow-wrap: anywhere; }
  .usage-table tr:last-child td { border-bottom: 0; }
  .usage-table td.num, .usage-table th.num { text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
  .usage-bar-wrap { height: 6px; background: #f1f5f9; border-radius: 999px; overflow: hidden; margin-top: 4px; }
  .usage-bar { height: 100%; background: var(--accent, #2563eb); border-radius: 999px; }
  @media (max-width: 900px) { .usage-grid { grid-template-columns: 1fr; } }
  .mon-body .chat-main { flex: 1; height: 100%; min-height: 0; overflow: hidden; }
  .mon-body .chat-feed { flex: 1; min-height: 0; max-height: none; overflow-y: auto; }
  .flow-pane {
    flex: 1;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: #f8fafc;
  }
  .flow-head {
    padding: 10px 16px;
    border-bottom: 1px solid var(--line);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: var(--bg);
    flex-shrink: 0;
    flex-wrap: wrap;
  }
  .flow-head-left { display: flex; align-items: baseline; gap: 10px; }
  .flow-head-title { font-size: 14px; font-weight: 600; }
  .flow-filters { display: flex; align-items: center; gap: 4px; }
  .flow-filter-btn {
    appearance: none;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--muted);
    border-radius: 999px;
    padding: 3px 10px;
    font-size: 11.5px;
    font-family: inherit;
    cursor: pointer;
    transition: background .12s, color .12s, border-color .12s;
  }
  .flow-filter-btn:hover { color: var(--text); border-color: #cbd5e1; }
  .flow-filter-btn.active { background: var(--accent); border-color: var(--accent); color: #ffffff; font-weight: 600; }
  .flow-body { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; }
  .flow-list { display: flex; flex-direction: column; padding: 6px 12px; }
  .flow-item {
    width: 100%;
    text-align: left;
    border: none;
    border-bottom: 1px dashed var(--line);
    background: transparent;
    padding: 12px 8px;
    font-family: inherit;
    color: var(--text);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .flow-item:last-child { border-bottom: none; }
  .flow-item-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 2px 4px;
  }
  .flow-item-left { display: flex; align-items: center; gap: 6px; }
  .flow-item-right { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; }
  .flow-item-path {
    font-size: 11.5px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .flow-item-summary {
    font-size: 12px;
    color: #334155;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .flow-lane-id { font-size: 12.5px; font-weight: 600; color: var(--text); }
  .flow-item.running .flow-lane-id { color: #15803d; }
  .flow-status { font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 999px; }
  .flow-status.running { background: #dcfce7; color: #15803d; }
  .flow-status.done { background: #f1f5f9; color: #64748b; }
  .flow-status.interrupted { background: #fef3c7; color: #b45309; }
  .flow-status.stale { background: #f1f5f9; color: #64748b; }
  .flow-pagination {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px 14px;
    border-top: 1px solid var(--line);
    background: #f8fafc;
  }
  .flow-page-info { font-size: 12px; color: var(--muted); }
  .flow-page-btn {
    appearance: none;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--text);
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 12px;
    font-family: inherit;
    cursor: pointer;
    transition: background .12s, border-color .12s;
  }
  .flow-page-btn:hover:not(:disabled) { background: var(--surface); border-color: #cbd5e1; }
  .flow-page-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .flow-detail {
    display: flex;
    flex-direction: column;
    padding: 4px 4px 2px 6px;
    align-items: flex-start;
  }
  .flow-step-node {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 4px;
  }
  .flow-name {
    display: inline-block;
    padding: 3px 10px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    border: 1px solid transparent;
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .flow-name.ghost { border-style: dashed; }
  .flow-name.pulse { animation: flow-pulse 1.4s ease-in-out infinite; }
  @keyframes flow-pulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.45); opacity: 1; }
    50% { box-shadow: 0 0 0 5px rgba(37, 99, 235, 0); opacity: 0.78; }
  }
  .flow-time { font-size: 11px; color: var(--muted); white-space: nowrap; }
  .flow-step-edge {
    display: flex;
    align-items: stretch;
    gap: 12px;
    padding: 2px 0 2px 16px;
    width: 100%;
  }
  .flow-v-arrow {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 12px;
    flex-shrink: 0;
  }
  .flow-v-line { width: 2px; flex: 1; min-height: 22px; background: #cbd5e1; }
  .flow-v-head {
    width: 0;
    height: 0;
    border-left: 5px solid transparent;
    border-right: 5px solid transparent;
    border-top: 6px solid #94a3b8;
  }
  .flow-step-reason {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    line-height: 1.5;
    color: #475569;
    padding: 4px 0 8px;
    word-break: break-word;
    white-space: pre-wrap;
  }
  .run-divider.highlight {
    color: #1d4ed8;
    font-weight: 600;
    background: #eff6ff;
    padding: 3px 8px;
    border-radius: 6px;
    transition: background 0.3s;
  }
  @media (max-width: 960px) {
    body.monitor-page { height: auto; overflow: auto; }
    .mon-top { height: auto; padding: 10px 14px; flex-wrap: wrap; }
    .mon-top-right { flex-wrap: wrap; }
    .mon-brief { max-width: 100%; }
    .mon-body { grid-template-columns: 1fr; height: auto; width: 100%; }
    .mon-body .chat-sidebar { border-right: none; border-bottom: 1px solid var(--line); max-height: none; }
    .inspector-pane { min-height: 70vh; }
  }
  .chat-layout {
    display: grid;
    grid-template-columns: 230px 1fr;
    border: 1px solid var(--line);
    border-radius: 10px;
    overflow: hidden;
    background: var(--bg);
    min-height: 420px;
  }
  @media (max-width: 720px) {
    .chat-layout { grid-template-columns: 1fr; }
    .chat-sidebar { border-right: none !important; border-bottom: 1px solid var(--line); max-height: 220px; }
  }
  .chat-sidebar {
    border-right: 1px solid var(--line);
    background: var(--surface);
    padding: 12px 10px;
    overflow-y: auto;
    max-height: 680px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .sidebar-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 0 8px 6px;
  }
  .sidebar-list { display: flex; flex-direction: column; gap: 4px; }
  .sidebar-divider { border-top: 1px solid var(--line); padding-top: 12px; }
  .group-item {
    appearance: none;
    width: 100%;
    text-align: left;
    border: 1px solid transparent;
    background: transparent;
    border-radius: 8px;
    padding: 8px 10px;
    cursor: pointer;
    font-family: inherit;
    color: var(--text);
    transition: background .12s, border-color .12s;
  }
  .group-item:hover { background: #eef2f7; }
  .group-item.active { background: #ffffff; border-color: var(--line); box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05); }
  .group-item.retired { opacity: 0.72; }
  .group-item-name { font-size: 13px; font-weight: 600; display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .group-item-badges { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .group-item-meta { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
  .badge.running-cnt { background: #dcfce7; color: #15803d; border: 1px solid #bbf7d0; }
  .badge.done-unread-cnt { background: #f1f5f9; color: #64748b; border: 1px solid #e2e8f0; }
  .badge.idle-cnt { background: #f1f5f9; color: #94a3b8; }
  .chat-main { display: flex; flex-direction: column; min-width: 0; background: #ffffff; }
  .chat-head {
    padding: 12px 16px;
    border-bottom: 1px solid var(--line);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    background: var(--bg);
  }
  .chat-head-title { font-size: 14px; font-weight: 600; }
  .chat-head-agents { display: flex; gap: 6px; flex-wrap: wrap; }
  .chat-feed {
    padding: 16px;
    overflow-y: auto;
    max-height: 620px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    background: #fafbfd;
  }
  .run-divider {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 6px 0 2px;
    color: var(--muted);
    font-size: 11.5px;
  }
  .run-divider::before, .run-divider::after { content: ""; flex: 1; height: 1px; background: var(--line); }
  .sys-line {
    text-align: center;
    color: var(--muted);
    font-size: 12px;
    padding: 2px 10px;
    line-height: 1.45;
  }
  .sys-line .sys-note {
    display: block;
    margin-top: 2px;
    color: #475569;
    font-size: 12px;
  }
  .msg-row { display: flex; flex-direction: column; max-width: 88%; min-width: 0; }
  .msg-row.inbound { align-self: flex-end; align-items: flex-end; }
  .msg-row.agent { align-self: flex-start; align-items: flex-start; }
  .msg-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--muted);
    margin-bottom: 4px;
  }
  .role-pill {
    font-size: 11px;
    font-weight: 600;
    padding: 1px 8px;
    border-radius: 999px;
    border: 1px solid transparent;
  }
  .msg-bubble {
    border-radius: 10px;
    padding: 10px 13px;
    font-size: 13px;
    line-height: 1.55;
    max-width: 100%;
    min-width: 0;
    overflow-wrap: anywhere;
    word-break: break-word;
    border: 1px solid var(--line);
    background: #ffffff;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  }
  .msg-row.inbound .msg-bubble { background: #eff6ff; border-color: #bfdbfe; }
  .msg-summary {
    font-weight: 600;
    color: var(--text);
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .msg-body {
    color: #334155;
    min-width: 0;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .msg-body.is-secondary {
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px dashed rgba(148, 163, 184, 0.35);
  }
  .msg-body.is-secondary h1,
  .msg-body.is-secondary h2,
  .msg-body.is-secondary h3,
  .msg-body.is-secondary h4 { color: #475569; }
  .msg-body.is-secondary code { color: #475569; }
  .md-body p { margin: 0 0 6px; }
  .md-body p:last-child { margin-bottom: 0; }
  .md-body h1, .md-body h2, .md-body h3, .md-body h4 { margin: 8px 0 4px; font-weight: 600; color: var(--text); line-height: 1.35; }
  .md-body h1 { font-size: 15px; }
  .md-body h2 { font-size: 14px; }
  .md-body h3, .md-body h4 { font-size: 13.5px; }
  .md-body ul, .md-body ol { margin: 4px 0 6px; padding-left: 20px; }
  .md-body li { margin: 2px 0; }
  .md-body blockquote { margin: 6px 0; padding: 2px 10px; border-left: 3px solid #cbd5e1; color: var(--muted); }
  .md-body hr { border: none; border-top: 1px solid var(--line); margin: 8px 0; }
  .md-body code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    background: var(--surface);
    border: 1px solid var(--line);
    padding: 1px 4px;
    border-radius: 4px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .md-body pre {
    margin: 6px 0;
    padding: 8px 10px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow-x: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .md-body pre code { border: none; background: transparent; padding: 0; font-size: 12px; line-height: 1.45; }
  .md-body a { color: var(--accent); text-decoration: underline; }
  .msg-toggle {
    appearance: none;
    border: none;
    background: none;
    color: var(--accent);
    font-size: 12px;
    padding: 4px 0 0;
    cursor: pointer;
    font-family: inherit;
  }
`;

export function renderIndex(gwPort: number): string {
  const items = listInstances().map((name) => {
    const pid = readPid(name);
    let port = 0;
    let brief = "";
    try {
      const cfg = readConfig(name);
      port = cfg.port ?? 0;
      if (typeof cfg.blueprint === "string" && cfg.blueprint) {
        brief = readBlueprintBrief(cfg.blueprint);
      }
    } catch {
      brief = "Invalid config";
    }
    return { name, up: !!pid, pid, port, brief };
  });

  const upCount = items.filter((it) => it.up).length;

  const fmtTok = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const cards = items.length
    ? items.map((it) => {
        const encoded = encodeURIComponent(it.name);
        const tb = readInstanceTokenBrief(it.name);
        const tokenLine = tb && tb.totalTokens > 0
          ? `<div class="token-brief">今日 ${fmtTok(tb.todayTokens)} tok · 累计 ${fmtTok(tb.totalTokens)} tok</div>`
          : "";
        return `
      <div class="card ${it.up ? "up" : "down"}">
        <div>
          <div class="row">
            <span class="name">${escHtml(it.name)}</span>
            <span class="badge ${it.up ? "up" : "down"}">${it.up ? `up · :${it.port}` : `down · :${it.port}`}</span>
          </div>
          <div class="brief">${escHtml(it.brief || "No blueprint brief")}</div>
          <div class="path">/instance/${escHtml(it.name)}/</div>
          ${tokenLine}
        </div>
        <div class="actions">
          <a class="btn primary" href="/instance/${encoded}/" target="_blank" rel="noopener noreferrer">进入实例</a>
          <a class="btn" href="/monitor/${encoded}">运行时监控</a>
        </div>
      </div>`;
      }).join("")
    : `<div class="empty">No Bobber instances found. Run <code>bobber create &lt;name&gt; --blueprint &lt;dir&gt;</code>.</div>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bobber · :${gwPort}</title>
  <style>${LIGHT_THEME_CSS}</style>
</head>
<body>
  <main>
    <h1>Bobber</h1>
    <p class="sub">共 ${items.length} 个实例 · ${upCount} 运行中 · <code>http://127.0.0.1:${gwPort}/instance/&lt;name&gt;/</code></p>
    <div class="grid">${cards}</div>
  </main>
</body>
</html>`;
}

function safeJsonScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

const MONITOR_MD_JS = String.raw`
    function escHtml(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function renderInlineMd(s) {
      const codes = [];
      let out = s.replace(/\x60([^\x60\n]+)\x60/g, (_, c) => {
        const idx = codes.push("<code>" + c + "</code>") - 1;
        return "\x00C" + idx + "\x00";
      });
      out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
        return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
      });
      out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      out = out.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
      return out.replace(/\x00C(\d+)\x00/g, (_, i) => codes[Number(i)] || "");
    }

    function renderMarkdown(src) {
      const blocks = [];
      let text = escHtml(String(src ?? "").replace(/\r\n/g, "\n"));
      text = text.replace(/\x60\x60\x60[^\n]*\n([\s\S]*?)\x60\x60\x60/g, (_, code) => {
        const idx = blocks.push("<pre><code>" + code.replace(/\n$/, "") + "</code></pre>") - 1;
        return "\n\x00B" + idx + "\x00\n";
      });
      const lines = text.split("\n");
      const html = [];
      let listType = null;
      let para = [];
      const flushPara = () => {
        if (para.length) {
          html.push("<p>" + para.map(renderInlineMd).join("<br>") + "</p>");
          para = [];
        }
      };
      const closeList = () => {
        if (listType) { html.push("</" + listType + ">"); listType = null; }
      };
      for (const line of lines) {
        const bm = /^\x00B(\d+)\x00$/.exec(line.trim());
        if (bm) {
          flushPara(); closeList();
          html.push(blocks[Number(bm[1])] || "");
          continue;
        }
        if (!line.trim()) {
          flushPara(); closeList();
          continue;
        }
        if (/^(?:---|\*\*\*|___)$/.test(line.trim())) {
          flushPara(); closeList();
          html.push("<hr>");
          continue;
        }
        const hm = /^(#{1,4})\s+(.+)$/.exec(line);
        if (hm) {
          flushPara(); closeList();
          const lvl = hm[1].length;
          html.push("<h" + lvl + ">" + renderInlineMd(hm[2]) + "</h" + lvl + ">");
          continue;
        }
        const qm = /^&gt;\s?(.*)$/.exec(line);
        if (qm) {
          flushPara(); closeList();
          html.push("<blockquote>" + renderInlineMd(qm[1]) + "</blockquote>");
          continue;
        }
        const ulm = /^[-*]\s+(.+)$/.exec(line);
        if (ulm) {
          flushPara();
          if (listType !== "ul") { closeList(); html.push("<ul>"); listType = "ul"; }
          html.push("<li>" + renderInlineMd(ulm[1]) + "</li>");
          continue;
        }
        const olm = /^\d+\.\s+(.+)$/.exec(line);
        if (olm) {
          flushPara();
          if (listType !== "ol") { closeList(); html.push("<ol>"); listType = "ol"; }
          html.push("<li>" + renderInlineMd(olm[1]) + "</li>");
          continue;
        }
        closeList();
        para.push(line);
      }
      flushPara(); closeList();
      return html.join("");
    }
`;

export function renderMonitor(name: string, gwPort: number): string {
  const pid = readPid(name);
  let port = 0;
  let blueprint = "";
  let brief = "";
  try {
    const cfg = readConfig(name);
    port = cfg.port ?? 0;
    blueprint = cfg.blueprint ?? "";
    if (blueprint) {
      brief = readBlueprintBrief(blueprint);
    }
  } catch {}
  const encoded = encodeURIComponent(name);
  const live = buildLiveSequences(name);

  const seqUpdated = live.updatedAt ? `更新于 ${escHtml(live.updatedAt)}` : "";
  const briefTitle = [brief, blueprint].filter(Boolean).join("\n");

  const payload = {
    encodedName: encoded,
    port,
    isUp: !!pid,
    live,
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>运行时监控 · ${escHtml(name)} · :${gwPort}</title>
  <style>${LIGHT_THEME_CSS}</style>
</head>
<body class="monitor-page">
  <header class="mon-top">
    <div class="mon-top-left">
      <a class="back" href="/">← 返回首页</a>
      <span class="name">${escHtml(name)}</span>
    </div>
    <div class="mon-top-right">
      <span class="badge ${pid ? "" : "down"}" id="ws-status" title="${escHtml(briefTitle)}">${pid ? `实时连接中… · :${port}` : `○ 实例未运行 · :${port}`}</span>
      <button type="button" class="btn btn-sm" id="seq-refresh">刷新</button>
      <a class="btn primary btn-sm" href="/instance/${encoded}/" target="_blank" rel="noopener noreferrer">进入实例</a>
    </div>
  </header>

  <main class="mon-body" id="mon-body">
    <aside class="chat-sidebar" id="chat-sidebar"></aside>
    <section class="inspector-pane" id="inspector-pane">
      <div class="inspector-head">
        <div class="inspector-title-wrap">
          <div class="inspector-title" id="inspector-title">选择左侧气泡或需求</div>
          <div class="inspector-sub" id="inspector-sub"></div>
        </div>
        <div class="mon-tabs" id="mon-tabs" title="切换右侧视图">
          <button type="button" class="mon-tab active" data-pane="flow">缩略流程</button>
          <button type="button" class="mon-tab" data-pane="chat">详细对话</button>
          <button type="button" class="mon-tab" data-pane="usage">Token 消耗</button>
        </div>
      </div>
      <div class="inspector-body">
        <section class="flow-pane" id="flow-pane">
          <div class="flow-head" id="flow-head"></div>
          <div class="flow-body" id="flow-body"></div>
        </section>
        <div class="chat-main" id="chat-main" hidden>
          <div class="chat-head" id="chat-head"></div>
          <div class="chat-feed" id="chat-feed"></div>
          <form class="chat-compose" id="chat-compose" hidden>
            <input type="text" id="chat-compose-input" placeholder="直接向当前需求组发送指令…" />
            <button type="submit" class="btn primary btn-sm">发送</button>
          </form>
        </div>
        <section class="usage-pane" id="usage-pane" hidden></section>
      </div>
    </section>
  </main>

  <script id="monitor-data" type="application/json">${safeJsonScript(payload)}</script>
  <script type="module">
    const data = JSON.parse(document.getElementById("monitor-data").textContent || "{}");

    const sidebarEl = document.getElementById("chat-sidebar");
    const inspectorTitleEl = document.getElementById("inspector-title");
    const inspectorSubEl = document.getElementById("inspector-sub");
    const flowHeadEl = document.getElementById("flow-head");
    const flowBodyEl = document.getElementById("flow-body");
    const headEl = document.getElementById("chat-head");
    const feedEl = document.getElementById("chat-feed");
    const composeFormEl = document.getElementById("chat-compose");
    const composeInputEl = document.getElementById("chat-compose-input");
    const wsStatusEl = document.getElementById("ws-status");
    const refreshBtn = document.getElementById("seq-refresh");
    const monBodyEl = document.getElementById("mon-body");
    const flowPaneEl = document.getElementById("flow-pane");
    const chatMainEl = document.getElementById("chat-main");
    const usagePaneEl = document.getElementById("usage-pane");
    const tabsEl = document.getElementById("mon-tabs");

    let liveState = data.live || { groups: [], folders: [], bubbles: [], profiles: [], decisionCount: 0, usageSummary: null };
    const initTab = new URLSearchParams(location.search).get("tab");
    let inspectorMode = initTab === "usage" ? "usage" : initTab === "chat" ? "chat" : "flow";
    let selectedGroupId = new URLSearchParams(location.search).get("group") || null;
    let selectedBubbleId = null;
    let searchQuery = "";
    let showArchived = false;
    let showNewFolderForm = false;
    let showNewGroupForm = false;
    let inlineNewGroupForBubble = null;
    let highlightRunId = null;

    function fmtTok(n) {
      const v = Number(n || 0);
      if (v >= 1000000) return (v / 1000000).toFixed(2) + "M";
      if (v >= 1000) return (v / 1000).toFixed(1) + "k";
      return String(v);
    }

    function applyPanes() {
      if (sidebarEl) sidebarEl.hidden = false;
      if (flowPaneEl) flowPaneEl.hidden = inspectorMode !== "flow";
      if (chatMainEl) chatMainEl.hidden = inspectorMode !== "chat";
      if (usagePaneEl) usagePaneEl.hidden = inspectorMode !== "usage";
      if (tabsEl) {
        tabsEl.querySelectorAll(".mon-tab").forEach((b) => {
          const k = b.dataset.pane;
          b.classList.toggle("active", k === inspectorMode);
        });
      }
      if (inspectorMode === "usage") renderUsagePane();
    }

    if (tabsEl) {
      tabsEl.addEventListener("click", (e) => {
        const btn = e.target.closest(".mon-tab");
        const key = btn && btn.dataset.pane;
        if (!key || !["flow", "chat", "usage"].includes(key)) return;
        inspectorMode = key;
        applyPanes();
      });
    }
    let currentGroup = null;
    const FLOW_PAGE_SIZE = 10;
    let flowPage = 1;
    const expandedMsgs = new Set();

    const ROLE_COLORS = {
      pm: ["#eff6ff", "#1d4ed8", "#bfdbfe"],
      dev: ["#f0fdf4", "#15803d", "#bbf7d0"],
      review: ["#fefce8", "#a16207", "#fde68a"],
      test: ["#f5f3ff", "#6d28d9", "#ddd6fe"],
      deliver: ["#ecfeff", "#0e7490", "#a5f3fc"],
      classifier: ["#f8fafc", "#475569", "#cbd5e1"],
    };

    function roleStyle(actor) {
      const name = actor.startsWith("agent:") ? actor.slice(6) : actor;
      const prefix = name.split("-")[0];
      return ROLE_COLORS[prefix] || ["#f1f5f9", "#334155", "#cbd5e1"];
    }

    function fmtTime(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return ts;
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    }

    function setGroupUrl(gid) {
      try {
        const u = new URL(location.href);
        if (gid) u.searchParams.set("group", gid);
        else u.searchParams.delete("group");
        history.replaceState(null, "", u);
      } catch {}
    }

    function renderSystemLine(m) {
      const div = document.createElement("div");
      div.className = "sys-line";
      let actionText = "";
      if (m.from === "system" && m.to === "stop") {
        actionText = "daemon 重启，本轮已中断";
      } else if (m.to === "stop") {
        actionText = m.from + " 结束本轮";
      } else if (m.to === "super") {
        actionText = m.from + " 升级给 super";
      } else if (m.to.startsWith("agent:")) {
        actionText = m.from + " 交付给 " + m.to.slice(6);
      } else {
        actionText = m.from + " → " + m.to;
      }
      div.textContent = actionText + " (" + fmtTime(m.ts) + ")";
      if (m.reason) div.title = m.reason;
      if (m.from === "super" && m.content) {
        const note = document.createElement("span");
        note.className = "sys-note";
        note.textContent = "指令: " + m.content;
        div.appendChild(note);
      }
      return div;
    }

${MONITOR_MD_JS}

    function renderBubble(m, isInbound) {
      const row = document.createElement("div");
      row.className = "msg-row " + (isInbound ? "inbound" : "agent");

      const meta = document.createElement("div");
      meta.className = "msg-meta";
      const pill = document.createElement("span");
      pill.className = "role-pill";
      if (isInbound) {
        pill.style.background = "#dbeafe";
        pill.style.color = "#1e40af";
        pill.textContent = m.from;
      } else {
        const [bg, fg, bd] = roleStyle(m.from);
        pill.style.background = bg;
        pill.style.color = fg;
        pill.style.borderColor = bd;
        pill.textContent = m.from.startsWith("agent:") ? m.from.slice(6) : m.from;
      }
      const timeSpan = document.createElement("span");
      timeSpan.textContent = fmtTime(m.ts);
      meta.append(pill, timeSpan);
      if (m.tokens && m.tokens > 0) {
        const tokSpan = document.createElement("span");
        tokSpan.className = "tok-pill" + (m.tokenSource === "estimated" ? " est" : "");
        tokSpan.textContent = (m.tokenSource === "estimated" ? "~" : "") + fmtTok(m.tokens) + " tok";
        tokSpan.title = "Input: " + (m.inputTokens || 0) + " / Output: " + (m.outputTokens || 0) + (m.model ? " / " + m.model : "") + (m.latencyMs ? " / " + m.latencyMs + "ms" : "") + " (" + (m.tokenSource || "") + ")";
        meta.appendChild(tokSpan);
      }

      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";

      const rawContent = (m.content || "").trim();
      const summary = (m.summary || "").trim();
      let cleanedContent = rawContent;
      if (summary && cleanedContent) {
        const lines = cleanedContent.split(/\\r?\\n/);
        for (let i = lines.length - 1; i >= 0; i--) {
          const match = /^\\s*\\[summary\\]\\s*(.*)$/i.exec(lines[i]);
          if (match) {
            if (match[1].trim() === summary) {
              lines.splice(i, 1);
              cleanedContent = lines.join("\\n").trim();
            }
            break;
          }
        }
      }

      if (summary) {
        const sumEl = document.createElement("div");
        sumEl.className = "msg-summary";
        sumEl.textContent = summary;
        bubble.appendChild(sumEl);
      }

      const showBody = summary ? Boolean(cleanedContent && cleanedContent !== summary) : true;
      const bodyText = showBody ? (cleanedContent || "(empty)") : "";
      if (showBody) {
        const bodyEl = document.createElement("div");
        bodyEl.className = "msg-body md-body" + (summary ? " is-secondary" : "");
        const isLong = bodyText.length > 800;
        const expanded = expandedMsgs.has(m.id);
        const visibleText = isLong && !expanded ? bodyText.slice(0, 800) + "…" : bodyText;
        bodyEl.innerHTML = renderMarkdown(visibleText);
        bubble.appendChild(bodyEl);

        if (isLong) {
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "msg-toggle";
          toggle.textContent = expanded ? "收起" : "展开全部 (" + bodyText.length + " 字)";
          toggle.addEventListener("click", () => {
            if (expandedMsgs.has(m.id)) expandedMsgs.delete(m.id);
            else expandedMsgs.add(m.id);
            renderSelectedGroup();
          });
          bubble.appendChild(toggle);
        }
      }

      row.append(meta, bubble);
      return row;
    }

    async function postMonitorJson(subpath, payload) {
      const res = await fetch("/monitor/" + data.encodedName + "/" + subpath, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        alert(json.error || "操作失败 (HTTP " + res.status + ")");
        return null;
      }
      if (json.live) {
        liveState = json.live;
        renderSidebar();
      } else {
        await fetchSequences();
      }
      return json;
    }

    function renderSelectedGroup() {
      const groups = liveState.groups || [];
      const bubbles = liveState.bubbles || [];
      const b = selectedBubbleId ? bubbles.find((x) => x.id === selectedBubbleId) : null;
      const g = b
        ? {
            id: "__bubble_" + b.id,
            label: "气泡 #" + b.id + " · " + b.title,
            isUngrouped: false,
            archived: false,
            retired: false,
            runCount: (b.runIds || []).length,
            hopCount: (b.messages || []).length,
            duration: "",
            agents: b.suggestedProfile ? [b.suggestedProfile] : [],
            tokenTotal: 0,
            tokenEstimated: false,
            runTokens: {},
            messages: b.messages || [],
          }
        : groups.find((x) => x.id === selectedGroupId) || groups[0];

      if (!headEl || !feedEl) return;

      if (!g) {
        currentGroup = null;
        if (inspectorTitleEl) inspectorTitleEl.textContent = "选择左侧气泡或需求";
        if (inspectorSubEl) inspectorSubEl.textContent = "";
        if (composeFormEl) composeFormEl.hidden = true;
        headEl.replaceChildren();
        const empty = document.createElement("div");
        empty.className = "placeholder";
        empty.textContent = "暂无运行消息记录 · 发送请求或触发事件后将实时展示";
        feedEl.replaceChildren(empty);
        renderFlow(null);
        return;
      }
      currentGroup = g;

      const subMeta = b
        ? "待归类气泡 · 来源 " + (b.source || "unknown") + " · " + (b.runIds || []).length + " 条入站"
        : g.runCount + " 轮 · " + g.hopCount + " 条 · " + g.duration + (g.tokenTotal > 0 ? " · " + (g.tokenEstimated ? "~" : "") + fmtTok(g.tokenTotal) + " tok" : "");
      if (inspectorTitleEl) {
        inspectorTitleEl.textContent = g.isUngrouped ? "其他 · 未分组消息" : g.label;
      }
      if (inspectorSubEl) {
        inspectorSubEl.textContent = (!b && !g.isUngrouped && g.label !== g.id ? g.id + " · " : "") + subMeta;
      }
      if (composeFormEl) {
        composeFormEl.hidden = Boolean(b || g.isUngrouped || g.archived || g.retired);
      }

      const titleWrap = document.createElement("div");
      const title = document.createElement("span");
      title.className = "chat-head-title";
      title.textContent = b
        ? "待归类预览 · " + b.title
        : g.isUngrouped
          ? "其他 · 未分组消息"
          : "执行组 · " + g.label + (g.label !== g.id ? " (" + g.id + ")" : "");
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.style.marginLeft = "10px";
      meta.textContent = subMeta;
      titleWrap.append(title, meta);

      const agentsWrap = document.createElement("div");
      agentsWrap.className = "chat-head-agents";
      (g.agents || []).forEach((a) => {
        const [bg, fg, bd] = roleStyle(a);
        const badge = document.createElement("span");
        badge.className = "role-pill";
        badge.style.background = bg;
        badge.style.color = fg;
        badge.style.borderColor = bd;
        badge.textContent = a;
        agentsWrap.appendChild(badge);
      });
      headEl.replaceChildren(titleWrap, agentsWrap);

      const wasNearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 80;
      const nodes = [];
      let lastRunId = null;
      for (const m of g.messages || []) {
        if (m.runId !== null && m.runId !== lastRunId) {
          lastRunId = m.runId;
          const div = document.createElement("div");
          div.className = "run-divider" + (highlightRunId === m.runId ? " highlight" : "");
          div.setAttribute("data-run-id", String(m.runId));
          div.textContent = "Run #" + m.runId + " · " + fmtTime(m.ts);
          nodes.push(div);
        }
        if (m.from === "router" || m.from === "super" || m.from === "system") {
          nodes.push(renderSystemLine(m));
        } else if (m.from.startsWith("agent:")) {
          nodes.push(renderBubble(m, false));
        } else {
          nodes.push(renderBubble(m, true));
        }
      }
      if (!nodes.length) {
        const empty = document.createElement("div");
        empty.className = "placeholder";
        empty.textContent = "该需求暂无消息记录 · 可在下方输入框直接发送指令启动";
        nodes.push(empty);
      }
      feedEl.replaceChildren(...nodes);
      if (wasNearBottom && !highlightRunId) feedEl.scrollTop = feedEl.scrollHeight;
      renderFlow(g);
    }

    function clipText(s, maxLen) {
      const clean = String(s || "").replace(/\\s+/g, " ").trim();
      if (!clean) return "";
      return clean.length > maxLen ? clean.slice(0, maxLen) + "…" : clean;
    }

    function firstLine(s) {
      const lines = String(s || "").split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
      return lines[0] || "";
    }

    function nodeSummary(m) {
      return clipText((m.summary || "").trim() || firstLine(m.content), 80);
    }

    function nodeColors(kind, actor) {
      if (kind === "source") return ["#dbeafe", "#1e40af", "#93c5fd"];
      if (kind === "stop") return ["#f1f5f9", "#64748b", "#cbd5e1"];
      if (kind === "ghost") return ["#eff6ff", "#1d4ed8", "#93c5fd"];
      return roleStyle(actor);
    }

    function edgeReason(m, prevSummary) {
      const parts = [];
      if (prevSummary) parts.push(prevSummary);
      if (m.from === "super") {
        const sText = (m.content || "").trim() || (m.reason || "").trim();
        if (sText) parts.push("[super] " + sText);
      }
      return parts.join("\\n");
    }

    function buildLanes(g) {
      if (!g || !Array.isArray(g.messages)) return { total: 0, runningCount: 0, lanes: [] };
      const byRun = new Map();
      for (const m of g.messages) {
        if (m.runId === null || m.runId === undefined) continue;
        let arr = byRun.get(m.runId);
        if (!arr) {
          arr = [];
          byRun.set(m.runId, arr);
        }
        arr.push(m);
      }

      const now = Date.now();
      const staleMs = 2 * 60 * 60 * 1000;
      const lanes = [];

      for (const [runId, msgs] of byRun.entries()) {
        if (!msgs.length) continue;
        const steps = [];
        let prevSummary = "";
        let latestSummary = "";

        const first = msgs[0];
        if (first.from !== "router" && first.from !== "super") {
          const sum = (first.summary || "").trim() || clipText(firstLine(first.content), 120);
          prevSummary = sum;
          if (sum) latestSummary = sum;
          steps.push({
            type: "node",
            kind: "source",
            actor: first.from,
            ts: first.ts,
            summary: sum,
            waiting: false,
            current: false,
            ghost: false,
          });
        }

        for (const m of msgs) {
          if (m.from === "router" || m.from === "super" || m.from === "system") {
            if (m.to === "super") {
              continue;
            }
            const reasonText = edgeReason(m, prevSummary);
            prevSummary = "";
            if (m.to.startsWith("agent:")) {
              if (steps.length) steps.push({ type: "edge", reason: reasonText, ts: m.ts });
              steps.push({
                type: "node",
                kind: "agent",
                actor: m.to.slice(6),
                ts: m.ts,
                summary: "",
                waiting: true,
                current: false,
                ghost: false,
              });
            } else if (m.to === "stop") {
              const isSys = m.from === "system";
              if (steps.length) {
                steps.push({ type: "edge", reason: isSys ? (reasonText || "daemon 重启，本轮已中断") : reasonText, ts: m.ts });
              }
              steps.push({
                type: "node",
                kind: "stop",
                actor: isSys ? "已中断" : "stop",
                ts: m.ts,
                summary: "",
                waiting: false,
                current: false,
                ghost: isSys,
              });
            }
          } else if (m.from.startsWith("agent:")) {
            const actor = m.from.slice(6);
            let target = null;
            for (let i = steps.length - 1; i >= 0; i--) {
              const s = steps[i];
              if (s.type === "node" && s.actor === actor && s.waiting) {
                target = s;
                break;
              }
            }
            const sum = (m.summary || "").trim() || clipText(firstLine(m.content), 120);
            prevSummary = sum;
            if (sum) latestSummary = sum;
            if (target) {
              target.waiting = false;
              target.summary = sum;
              target.doneTs = m.ts;
            } else {
              steps.push({
                type: "node",
                kind: "agent",
                actor,
                ts: m.ts,
                summary: sum,
                waiting: false,
                current: false,
                ghost: false,
              });
            }
          }
        }

        const last = msgs[msgs.length - 1];
        const lastMs = new Date(last.ts).getTime();
        let status = "done";
        if (last.to === "stop" && last.from === "system") {
          status = "interrupted";
        } else if (last.to !== "stop" && last.to !== "bubble") {
          if (g.retired || (Number.isFinite(lastMs) && now - lastMs > staleMs)) {
            status = "stale";
          } else {
            status = "running";
          }
        }

        if (status === "running") {
          if ((last.from === "router" || last.from === "super") && last.to.startsWith("agent:")) {
            for (let i = steps.length - 1; i >= 0; i--) {
              if (steps[i].type === "node") {
                steps[i].current = true;
                break;
              }
            }
          } else {
            if (steps.length) {
              steps.push({ type: "edge", reason: prevSummary || "等待路由决策", ts: last.ts });
            }
            steps.push({
              type: "node",
              kind: "ghost",
              actor: "待路由",
              ts: last.ts,
              summary: "",
              waiting: true,
              current: true,
              ghost: true,
            });
          }
        } else if (status === "stale") {
          if (steps.length) {
            steps.push({ type: "edge", reason: prevSummary || "超过 2 小时未结束", ts: last.ts });
          }
          steps.push({
            type: "node",
            kind: "stop",
            actor: "未结束",
            ts: last.ts,
            summary: "",
            waiting: false,
            current: false,
            ghost: true,
          });
        }

        const pathActors = steps.filter((s) => s.type === "node").map((s) => s.actor);
        lanes.push({
          runId,
          startTs: first.ts,
          lastTs: last.ts,
          lastMs: Number.isFinite(lastMs) ? lastMs : 0,
          status,
          pathText: pathActors.join(" → "),
          latestSummary,
          steps,
        });
      }

      const runningCount = lanes.filter((l) => l.status === "running").length;
      lanes.sort((a, b) => {
        const ar = a.status === "running" ? 0 : 1;
        const br = b.status === "running" ? 0 : 1;
        if (ar !== br) return ar - br;
        return b.lastMs - a.lastMs;
      });
      return { total: lanes.length, runningCount, lanes };
    }

    function renderFlowListHead(runningCount, totalCount) {
      if (!flowHeadEl) return;
      const left = document.createElement("div");
      left.className = "flow-head-left";
      const title = document.createElement("span");
      title.className = "flow-head-title";
      title.textContent = "执行进展";
      const meta = document.createElement("span");
      meta.className = "meta";
      if (totalCount) {
        meta.textContent = (runningCount > 0 ? "进行中 " + runningCount + " 轮 · " : "") + "共 " + totalCount + " 轮";
      }
      left.append(title, meta);
      flowHeadEl.replaceChildren(left);
    }

    function buildFlowStepsEl(lane) {
      const detail = document.createElement("div");
      detail.className = "flow-detail";

      for (const s of lane.steps) {
        if (s.type === "edge") {
          const edgeRow = document.createElement("div");
          edgeRow.className = "flow-step-edge";

          const vArrow = document.createElement("div");
          vArrow.className = "flow-v-arrow";
          const vLine = document.createElement("div");
          vLine.className = "flow-v-line";
          const vHead = document.createElement("div");
          vHead.className = "flow-v-head";
          vArrow.append(vLine, vHead);

          const reasonEl = document.createElement("div");
          reasonEl.className = "flow-step-reason";
          reasonEl.textContent = s.reason || "";

          edgeRow.append(vArrow, reasonEl);
          detail.appendChild(edgeRow);
          continue;
        }

        const nodeRow = document.createElement("div");
        nodeRow.className = "flow-step-node";

        const [bg, fg, bd] = nodeColors(s.kind, s.actor);
        const nameEl = document.createElement("div");
        nameEl.className = "flow-name" + (s.current ? " pulse" : "") + (s.ghost ? " ghost" : "");
        nameEl.style.background = bg;
        nameEl.style.color = fg;
        nameEl.style.borderColor = bd;
        nameEl.textContent = s.actor;

        const tsEl = document.createElement("span");
        tsEl.className = "flow-time";
        tsEl.textContent = fmtTime(s.doneTs || s.ts);

        nodeRow.append(nameEl, tsEl);
        detail.appendChild(nodeRow);
      }

      return detail;
    }

    function renderFlow(g) {
      if (!flowBodyEl) return;
      const res = buildLanes(g);

      renderFlowListHead(res.runningCount, res.lanes.length);

      const lanes = res.lanes;
      if (!lanes.length) {
        const empty = document.createElement("div");
        empty.className = "placeholder";
        empty.style.margin = "14px";
        empty.textContent = "该执行组暂无可展示的 Run";
        flowBodyEl.replaceChildren(empty);
        return;
      }

      const totalPages = Math.max(1, Math.ceil(lanes.length / FLOW_PAGE_SIZE));
      if (flowPage > totalPages) flowPage = totalPages;
      if (flowPage < 1) flowPage = 1;
      const startIdx = (flowPage - 1) * FLOW_PAGE_SIZE;
      const pageItems = lanes.slice(startIdx, startIdx + FLOW_PAGE_SIZE);

      const list = document.createElement("div");
      list.className = "flow-list";

      for (const lane of pageItems) {
        const item = document.createElement("div");
        item.className = "flow-item" + (lane.status === "running" ? " running" : "");

        const top = document.createElement("div");
        top.className = "flow-item-top";

        const left = document.createElement("div");
        left.className = "flow-item-left";
        const idSpan = document.createElement("span");
        idSpan.className = "flow-lane-id";
        idSpan.textContent = "Run #" + lane.runId;
        const statusSpan = document.createElement("span");
        statusSpan.className = "flow-status " + lane.status;
        statusSpan.textContent =
          lane.status === "running"
            ? "进行中"
            : lane.status === "done"
              ? "已完成"
              : lane.status === "interrupted"
                ? "已中断"
                : "疑似中断";
        left.append(idSpan, statusSpan);

        const right = document.createElement("div");
        right.className = "flow-item-right";
        const rt = g.runTokens && g.runTokens[String(lane.runId)];
        if (rt && rt.totalTokens > 0) {
          const tokBadge = document.createElement("span");
          tokBadge.className = "tok-pill" + (rt.estimated ? " est" : "");
          tokBadge.textContent = (rt.estimated ? "~" : "") + fmtTok(rt.totalTokens) + " tok";
          tokBadge.title = rt.hops.map((h) => "#" + (h.hop ?? "-") + " " + h.actor + ": " + fmtTok(h.totalTokens) + (h.model ? " (" + h.model + ")" : "")).join("\\n");
          right.appendChild(tokBadge);
        }
        const timeSpan = document.createElement("span");
        timeSpan.textContent = fmtTime(lane.startTs);
        right.append(timeSpan);

        top.append(left, right);
        item.append(top, buildFlowStepsEl(lane));
        item.style.cursor = "pointer";
        item.title = "点击查看 Run #" + lane.runId + " 详细对话";
        item.addEventListener("click", () => {
          highlightRunId = lane.runId;
          inspectorMode = "chat";
          applyPanes();
          renderSelectedGroup();
          const target = feedEl && feedEl.querySelector('[data-run-id="' + lane.runId + '"]');
          if (target) {
            target.classList.add("highlight");
            target.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        });

        list.appendChild(item);
      }

      if (totalPages > 1) {
        const pager = document.createElement("div");
        pager.className = "flow-pagination";

        const prevBtn = document.createElement("button");
        prevBtn.type = "button";
        prevBtn.className = "flow-page-btn";
        prevBtn.textContent = "上一页";
        prevBtn.disabled = flowPage <= 1;
        prevBtn.addEventListener("click", () => {
          if (flowPage > 1) {
            flowPage -= 1;
            renderFlow(currentGroup);
            flowBodyEl.scrollTop = 0;
          }
        });

        const info = document.createElement("span");
        info.className = "flow-page-info";
        info.textContent = "第 " + flowPage + " / " + totalPages + " 页 · 共 " + lanes.length + " 轮";

        const nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "flow-page-btn";
        nextBtn.textContent = "下一页";
        nextBtn.disabled = flowPage >= totalPages;
        nextBtn.addEventListener("click", () => {
          if (flowPage < totalPages) {
            flowPage += 1;
            renderFlow(currentGroup);
            flowBodyEl.scrollTop = 0;
          }
        });

        pager.append(prevBtn, info, nextBtn);
        flowBodyEl.replaceChildren(list, pager);
      } else {
        flowBodyEl.replaceChildren(list);
      }
    }

    const collapsedFolders = new Set();
    const SEEN_DONE_KEY = "bobber:seen-done:" + (data.encodedName || data.name || "default");
    let seenDoneMap = {};
    let hasSeenStore = false;
    try {
      const rawSeen = localStorage.getItem(SEEN_DONE_KEY);
      if (rawSeen !== null) {
        const parsed = JSON.parse(rawSeen);
        if (parsed && typeof parsed === "object") {
          seenDoneMap = parsed;
          hasSeenStore = true;
        }
      }
    } catch {}

    function saveSeenDoneMap() {
      try {
        localStorage.setItem(SEEN_DONE_KEY, JSON.stringify(seenDoneMap));
      } catch {}
    }

    function maxDoneMsInGroup(g) {
      let maxDone = 0;
      for (const l of buildLanes(g).lanes) {
        if (l.status === "done" && l.lastMs > maxDone) maxDone = l.lastMs;
      }
      return maxDone;
    }

    function markGroupDoneSeen(g) {
      if (!g) return;
      const maxDone = maxDoneMsInGroup(g);
      if (maxDone > (seenDoneMap[g.id] || 0)) {
        seenDoneMap[g.id] = maxDone;
        saveSeenDoneMap();
      }
    }

    if (!hasSeenStore && Array.isArray(liveState.groups)) {
      for (const g of liveState.groups) {
        const maxDone = maxDoneMsInGroup(g);
        if (maxDone > 0) seenDoneMap[g.id] = maxDone;
      }
      saveSeenDoneMap();
    }

    function renderSidebar() {
      const groups = liveState.groups || [];
      const folders = liveState.folders || [];
      const bubbles = liveState.bubbles || [];
      const profiles = liveState.profiles || [];
      const decisionCount = Number(liveState.decisionCount || 0);

      const named = groups.filter((g) => !g.isUngrouped);
      const activeGroups = named.filter((g) => !g.retired && !g.archived);
      const retiredGroups = named.filter((g) => g.retired || g.archived);
      const ungrouped = groups.filter((g) => g.isUngrouped);
      if (selectedBubbleId && !bubbles.some((b) => b.id === selectedBubbleId)) {
        selectedBubbleId = null;
      }
      if (!selectedGroupId || !groups.some((g) => g.id === selectedGroupId)) {
        const first = activeGroups[0] || retiredGroups[0] || groups[0];
        selectedGroupId = first ? first.id : null;
      }
      if (selectedGroupId && !selectedBubbleId) {
        markGroupDoneSeen(groups.find((g) => g.id === selectedGroupId));
      }

      const rootFrag = document.createDocumentFragment();

      // ---- 1. Upper Section: Pending Bubbles ----
      const triageSec = document.createElement("section");
      triageSec.className = "triage-section";
      const triageHead = document.createElement("div");
      triageHead.className = "sec-head";
      const triageHeadLeft = document.createElement("div");
      triageHeadLeft.className = "sec-head-left";
      const triageTitle = document.createElement("h3");
      triageTitle.className = "sec-title";
      triageTitle.textContent = "待归类气泡 (" + bubbles.length + ")";
      const memMeta = document.createElement("span");
      memMeta.className = "meta";
      memMeta.textContent = decisionCount > 0 ? "已记录 " + decisionCount + " 条归属参考" : "点击建议胶囊或拖拽到下方需求完成关联";
      triageHeadLeft.append(triageTitle, memMeta);
      triageHead.append(triageHeadLeft);
      triageSec.append(triageHead);

      if (!bubbles.length) {
        const emptyB = document.createElement("div");
        emptyB.className = "meta";
        emptyB.style.padding = "6px 2px";
        emptyB.textContent = "暂无待归类气泡";
        triageSec.append(emptyB);
      } else {
        const bGrid = document.createElement("div");
        bGrid.className = "bubble-grid";
        const groupLabelMap = new Map(activeGroups.map((g) => [g.id, g.label]));

        for (const b of bubbles) {
          const card = document.createElement("div");
          card.className = "bubble-card" + (selectedBubbleId === b.id ? " active" : "");
          card.draggable = true;
          card.addEventListener("dragstart", (ev) => {
            ev.dataTransfer && ev.dataTransfer.setData("text/bobber-bubble", String(b.id));
          });
          card.addEventListener("click", (ev) => {
            if (ev.target.closest("button, select, input, form")) return;
            selectedBubbleId = b.id;
            highlightRunId = null;
            flowPage = 1;
            renderSidebar();
          });

          const top = document.createElement("div");
          top.className = "bubble-card-top";
          const titleEl = document.createElement("div");
          titleEl.className = "bubble-title";
          titleEl.textContent = b.title;
          const cntBadge = document.createElement("span");
          cntBadge.className = "badge";
          cntBadge.textContent = (b.runIds || []).length + " 条";
          top.append(titleEl, cntBadge);

          const meta = document.createElement("div");
          meta.className = "bubble-meta";
          meta.textContent = [b.source || "event", fmtTime(b.updatedAt || b.ts), b.suggestedProfile ? "建议 " + b.suggestedProfile : ""]
            .filter(Boolean)
            .join(" · ");

          const sumEl = document.createElement("div");
          sumEl.className = "bubble-sum";
          sumEl.textContent = b.summary || "(无摘要)";

          card.append(top, meta, sumEl);

          const cands = (b.candidates || []).filter((c) => groupLabelMap.has(c.group));
          if (cands.length) {
            const candsWrap = document.createElement("div");
            candsWrap.className = "bubble-cands";
            cands.slice(0, 3).forEach((c) => {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "cand-pill";
              const pct = typeof c.score === "number" ? " " + Math.round(c.score * 100) + "%" : "";
              btn.textContent = "→ " + (groupLabelMap.get(c.group) || c.group) + pct;
              btn.title = c.reason || "点击关联到「" + (groupLabelMap.get(c.group) || c.group) + "」";
              btn.addEventListener("click", async () => {
                selectedBubbleId = null;
                selectedGroupId = c.group;
                await postMonitorJson("bubbles", { bubbleId: b.id, action: "assign", groupId: c.group });
              });
              candsWrap.appendChild(btn);
            });
            card.appendChild(candsWrap);
          }

          const actions = document.createElement("div");
          actions.className = "bubble-actions";

          if (activeGroups.length) {
            const sel = document.createElement("select");
            sel.className = "mini-select";
            sel.style.maxWidth = "130px";
            const opt0 = document.createElement("option");
            opt0.value = "";
            opt0.textContent = "关联到…";
            sel.appendChild(opt0);
            activeGroups.forEach((ag) => {
              const opt = document.createElement("option");
              opt.value = ag.id;
              opt.textContent = ag.label;
              sel.appendChild(opt);
            });
            sel.addEventListener("change", async () => {
              if (!sel.value) return;
              const gid = sel.value;
              selectedBubbleId = null;
              selectedGroupId = gid;
              await postMonitorJson("bubbles", { bubbleId: b.id, action: "assign", groupId: gid });
            });
            actions.appendChild(sel);
          }

          const newBtn = document.createElement("button");
          newBtn.type = "button";
          newBtn.className = "mini-btn primary";
          newBtn.textContent = "+ 新建需求";
          newBtn.addEventListener("click", () => {
            inlineNewGroupForBubble = inlineNewGroupForBubble === b.id ? null : b.id;
            renderSidebar();
          });

          const ignBtn = document.createElement("button");
          ignBtn.type = "button";
          ignBtn.className = "mini-btn danger";
          ignBtn.textContent = "忽略";
          ignBtn.addEventListener("click", async () => {
            if (selectedBubbleId === b.id) selectedBubbleId = null;
            await postMonitorJson("bubbles", { bubbleId: b.id, action: "ignore" });
          });

          actions.append(newBtn, ignBtn);
          card.appendChild(actions);

          if (inlineNewGroupForBubble === b.id) {
            const form = document.createElement("form");
            form.className = "inline-form";
            form.style.padding = "7px";
            const tInput = document.createElement("input");
            tInput.type = "text";
            tInput.className = "mini-input";
            tInput.style.flex = "1";
            tInput.style.minWidth = "110px";
            tInput.value = b.title;
            tInput.placeholder = "新需求名称";
            const fSel = document.createElement("select");
            fSel.className = "mini-select";
            const fOpt0 = document.createElement("option");
            fOpt0.value = "";
            fOpt0.textContent = "默认分类";
            fSel.appendChild(fOpt0);
            folders.forEach((f) => {
              const o = document.createElement("option");
              o.value = f.id;
              o.textContent = f.name;
              fSel.appendChild(o);
            });
            const pSel = document.createElement("select");
            pSel.className = "mini-select";
            const pOpt0 = document.createElement("option");
            pOpt0.value = "";
            pOpt0.textContent = "自动角色";
            pSel.appendChild(pOpt0);
            profiles.forEach((p) => {
              const o = document.createElement("option");
              o.value = p;
              o.textContent = p;
              if (b.suggestedProfile === p) o.selected = true;
              pSel.appendChild(o);
            });
            const okBtn = document.createElement("button");
            okBtn.type = "submit";
            okBtn.className = "mini-btn primary";
            okBtn.textContent = "确定";
            form.append(tInput, fSel, pSel, okBtn);
            form.addEventListener("submit", async (ev) => {
              ev.preventDefault();
              const titleVal = tInput.value.trim();
              if (!titleVal) return;
              inlineNewGroupForBubble = null;
              selectedBubbleId = null;
              const res = await postMonitorJson("bubbles", {
                bubbleId: b.id,
                action: "new_group",
                title: titleVal,
                folderId: fSel.value || null,
                profile: pSel.value || null,
              });
              if (res && res.result && res.result.groupId) {
                selectedGroupId = res.result.groupId;
                setGroupUrl(selectedGroupId);
              }
            });
            card.appendChild(form);
          }

          bGrid.appendChild(card);
        }
        triageSec.append(bGrid);
      }
      rootFrag.appendChild(triageSec);

      // ---- 2. Lower Section: Confirmed Folders & Requirements ----
      const boardSec = document.createElement("section");
      boardSec.className = "board-section";
      const boardHead = document.createElement("div");
      boardHead.className = "sec-head";
      const boardLeft = document.createElement("div");
      boardLeft.className = "sec-head-left";
      const boardTitle = document.createElement("h3");
      boardTitle.className = "sec-title";
      boardTitle.textContent = "已确定的分类与需求 (" + activeGroups.length + ")";
      boardLeft.appendChild(boardTitle);

      const boardActions = document.createElement("div");
      boardActions.className = "sec-actions";

      const searchEl = document.createElement("input");
      searchEl.type = "search";
      searchEl.className = "search-input";
      searchEl.placeholder = "过滤需求…";
      searchEl.value = searchQuery;
      searchEl.addEventListener("input", () => {
        searchQuery = searchEl.value;
        renderSidebar();
      });

      const addFolderBtn = document.createElement("button");
      addFolderBtn.type = "button";
      addFolderBtn.className = "mini-btn";
      addFolderBtn.textContent = "+ 分类";
      addFolderBtn.addEventListener("click", () => {
        showNewFolderForm = !showNewFolderForm;
        showNewGroupForm = false;
        renderSidebar();
      });

      const addGroupBtn = document.createElement("button");
      addGroupBtn.type = "button";
      addGroupBtn.className = "mini-btn primary";
      addGroupBtn.textContent = "+ 需求";
      addGroupBtn.addEventListener("click", () => {
        showNewGroupForm = !showNewGroupForm;
        showNewFolderForm = false;
        renderSidebar();
      });

      boardActions.append(searchEl, addFolderBtn, addGroupBtn);
      if (retiredGroups.length) {
        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "mini-btn";
        archBtn.textContent = (showArchived ? "隐藏" : "已归档") + " (" + retiredGroups.length + ")";
        archBtn.addEventListener("click", () => {
          showArchived = !showArchived;
          renderSidebar();
        });
        boardActions.appendChild(archBtn);
      }
      boardHead.append(boardLeft, boardActions);
      boardSec.appendChild(boardHead);

      if (showNewFolderForm) {
        const fForm = document.createElement("form");
        fForm.className = "inline-form";
        const fIn = document.createElement("input");
        fIn.type = "text";
        fIn.className = "mini-input";
        fIn.style.flex = "1";
        fIn.placeholder = "输入新分类名称（如：websdk / portal）";
        const fOk = document.createElement("button");
        fOk.type = "submit";
        fOk.className = "mini-btn primary";
        fOk.textContent = "创建分类";
        const fCancel = document.createElement("button");
        fCancel.type = "button";
        fCancel.className = "mini-btn";
        fCancel.textContent = "取消";
        fCancel.addEventListener("click", () => { showNewFolderForm = false; renderSidebar(); });
        fForm.append(fIn, fOk, fCancel);
        fForm.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          const nameVal = fIn.value.trim();
          if (!nameVal) return;
          showNewFolderForm = false;
          await postMonitorJson("folders", { action: "create", name: nameVal });
        });
        boardSec.appendChild(fForm);
      }

      if (showNewGroupForm) {
        const gForm = document.createElement("form");
        gForm.className = "inline-form";
        const gTitleIn = document.createElement("input");
        gTitleIn.type = "text";
        gTitleIn.className = "mini-input";
        gTitleIn.style.flex = "1";
        gTitleIn.placeholder = "需求标题（必填）";
        const gIdIn = document.createElement("input");
        gIdIn.type = "text";
        gIdIn.className = "mini-input";
        gIdIn.style.width = "130px";
        gIdIn.placeholder = "英文短名 (可选)";
        const gFolderSel = document.createElement("select");
        gFolderSel.className = "mini-select";
        const gOpt0 = document.createElement("option");
        gOpt0.value = "";
        gOpt0.textContent = "默认分类";
        gFolderSel.appendChild(gOpt0);
        folders.forEach((f) => {
          const o = document.createElement("option");
          o.value = f.id;
          o.textContent = f.name;
          gFolderSel.appendChild(o);
        });
        const gOk = document.createElement("button");
        gOk.type = "submit";
        gOk.className = "mini-btn primary";
        gOk.textContent = "创建需求";
        const gCancel = document.createElement("button");
        gCancel.type = "button";
        gCancel.className = "mini-btn";
        gCancel.textContent = "取消";
        gCancel.addEventListener("click", () => { showNewGroupForm = false; renderSidebar(); });
        gForm.append(gTitleIn, gIdIn, gFolderSel, gOk, gCancel);
        gForm.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          const titleVal = gTitleIn.value.trim();
          if (!titleVal) return;
          showNewGroupForm = false;
          await postMonitorJson("groups", {
            action: "create",
            title: titleVal,
            id: gIdIn.value.trim() || undefined,
            folderId: gFolderSel.value || null,
          });
        });
        boardSec.appendChild(gForm);
      }

      const qLower = searchQuery.trim().toLowerCase();
      const matchesFilter = (g) =>
        !qLower ||
        g.label.toLowerCase().includes(qLower) ||
        g.id.toLowerCase().includes(qLower);

      const makeGroupBtn = (g) => {
        const card = document.createElement("div");
        card.className =
          "group-card group-item" +
          (!selectedBubbleId && g.id === selectedGroupId ? " active" : "") +
          (g.retired || g.archived ? " retired" : "");
        card.draggable = !g.isUngrouped;
        if (!g.isUngrouped) {
          card.addEventListener("dragstart", (ev) => {
            ev.dataTransfer && ev.dataTransfer.setData("text/bobber-group", g.id);
          });
          card.addEventListener("dragover", (ev) => {
            if (ev.dataTransfer && ev.dataTransfer.types.includes("text/bobber-bubble")) {
              ev.preventDefault();
              card.classList.add("drop-over");
            }
          });
          card.addEventListener("dragleave", () => card.classList.remove("drop-over"));
          card.addEventListener("drop", async (ev) => {
            card.classList.remove("drop-over");
            const bid = ev.dataTransfer && ev.dataTransfer.getData("text/bobber-bubble");
            if (bid) {
              ev.preventDefault();
              ev.stopPropagation();
              selectedBubbleId = null;
              selectedGroupId = g.id;
              await postMonitorJson("bubbles", { bubbleId: Number(bid), action: "assign", groupId: g.id });
            }
          });
        }

        const nameRow = document.createElement("div");
        nameRow.className = "group-item-name";
        const nameSpan = document.createElement("span");
        nameSpan.textContent = g.label;
        if (!g.isUngrouped && g.label !== g.id) card.title = g.id;
        const lanesRes = buildLanes(g);
        const running = lanesRes.runningCount;
        const seenMs = seenDoneMap[g.id] || 0;
        const unreadDone = g.id === selectedGroupId && !selectedBubbleId
          ? 0
          : lanesRes.lanes.filter((l) => l.status === "done" && l.lastMs > seenMs).length;
        nameRow.append(nameSpan);
        if (running > 0 || unreadDone > 0) {
          const badges = document.createElement("span");
          badges.className = "group-item-badges";
          if (running > 0) {
            const cntSpan = document.createElement("span");
            cntSpan.className = "badge running-cnt";
            cntSpan.textContent = String(running);
            cntSpan.title = "进行中 " + running + " 轮（共 " + g.runCount + " 轮）";
            badges.append(cntSpan);
          }
          if (unreadDone > 0) {
            const doneSpan = document.createElement("span");
            doneSpan.className = "badge done-unread-cnt";
            doneSpan.textContent = String(unreadDone);
            doneSpan.title = "已完成未查看 " + unreadDone + " 轮";
            badges.append(doneSpan);
          }
          nameRow.append(badges);
        }

        const lastMsg = (g.messages || []).slice().reverse().find((m) => (m.summary || m.content || "").trim());
        const snippet = document.createElement("div");
        snippet.className = "group-card-snippet";
        snippet.textContent = lastMsg ? clipText(lastMsg.summary || lastMsg.content, 60) : (g.agents && g.agents.length ? g.agents.join(", ") : "暂无进展");

        const foot = document.createElement("div");
        foot.className = "group-card-foot";
        const metaSpan = document.createElement("span");
        metaSpan.textContent = fmtTime(g.lastTs) + (g.tokenTotal > 0 ? " · " + fmtTok(g.tokenTotal) + " tok" : "");
        foot.appendChild(metaSpan);

        if (!g.isUngrouped) {
          const ops = document.createElement("span");
          ops.className = "group-card-ops";

          const renBtn = document.createElement("button");
          renBtn.type = "button";
          renBtn.className = "mini-btn";
          renBtn.textContent = "改名";
          renBtn.addEventListener("click", async (ev) => {
            ev.stopPropagation();
            const nextTitle = prompt("输入新的需求标题", g.label);
            if (nextTitle && nextTitle.trim() && nextTitle.trim() !== g.label) {
              await postMonitorJson("groups", { action: "rename", groupId: g.id, title: nextTitle.trim() });
            }
          });

          const archBtn = document.createElement("button");
          archBtn.type = "button";
          archBtn.className = "mini-btn";
          archBtn.textContent = g.retired || g.archived ? "恢复" : "归档";
          archBtn.addEventListener("click", async (ev) => {
            ev.stopPropagation();
            await postMonitorJson("groups", {
              action: "archive",
              groupId: g.id,
              archived: !(g.retired || g.archived),
            });
          });

          ops.append(renBtn, archBtn);
          if (g.retired || g.archived || g.hopCount === 0) {
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "mini-btn danger";
            delBtn.textContent = "删";
            delBtn.addEventListener("click", async (ev) => {
              ev.stopPropagation();
              if (!confirm("确定删除需求「" + g.label + "」？")) return;
              if (selectedGroupId === g.id) selectedGroupId = null;
              await postMonitorJson("groups", { action: "delete", groupId: g.id });
            });
            ops.appendChild(delBtn);
          }
          foot.appendChild(ops);
        }

        card.append(nameRow, snippet, foot);
        card.addEventListener("click", (ev) => {
          if (ev.target.closest("button, select, input")) return;
          selectedBubbleId = null;
          selectedGroupId = g.id;
          highlightRunId = null;
          markGroupDoneSeen(g);
          flowPage = 1;
          setGroupUrl(g.id);
          renderSidebar();
          if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
        });
        return card;
      };

      const renderFolderBlock = (opts) => {
        const items = opts.items.filter(matchesFilter);
        if (qLower && !items.length) return null;
        const sec = document.createElement("div");
        sec.className = "folder-block";
        if (opts.droppable) {
          sec.addEventListener("dragover", (ev) => {
            if (ev.dataTransfer && ev.dataTransfer.types.includes("text/bobber-group")) {
              ev.preventDefault();
              sec.classList.add("drop-over");
            }
          });
          sec.addEventListener("dragleave", () => sec.classList.remove("drop-over"));
          sec.addEventListener("drop", async (ev) => {
            sec.classList.remove("drop-over");
            const gid = ev.dataTransfer && ev.dataTransfer.getData("text/bobber-group");
            if (gid) {
              ev.preventDefault();
              await postMonitorJson("groups", { action: "move", groupId: gid, folderId: opts.folderId });
            }
          });
        }

        const head = document.createElement("div");
        head.className = "folder-head";
        const isCollapsed = collapsedFolders.has(opts.collapseKey);
        const tog = document.createElement("button");
        tog.type = "button";
        tog.className = "folder-toggle" + (opts.muted ? " muted" : "");
        tog.textContent = (isCollapsed ? "▸ " : "▾ ") + opts.name + " (" + items.length + ")";
        tog.addEventListener("click", () => {
          if (collapsedFolders.has(opts.collapseKey)) collapsedFolders.delete(opts.collapseKey);
          else collapsedFolders.add(opts.collapseKey);
          renderSidebar();
        });
        head.appendChild(tog);

        if (opts.editableFolder) {
          const f = opts.editableFolder;
          const fActs = document.createElement("div");
          fActs.className = "folder-actions";
          const renF = document.createElement("button");
          renF.type = "button";
          renF.className = "mini-btn";
          renF.textContent = "改名";
          renF.addEventListener("click", async () => {
            const nn = prompt("输入新分类名称", f.name);
            if (nn && nn.trim() && nn.trim() !== f.name) {
              await postMonitorJson("folders", { action: "rename", id: f.id, name: nn.trim() });
            }
          });
          const delF = document.createElement("button");
          delF.type = "button";
          delF.className = "mini-btn danger";
          delF.textContent = "删";
          delF.addEventListener("click", async () => {
            if (!confirm("删除分类「" + f.name + "」？其中的需求会移回默认分类。")) return;
            await postMonitorJson("folders", { action: "delete", id: f.id });
          });
          fActs.append(renF, delF);
          head.appendChild(fActs);
        }

        sec.appendChild(head);
        if (!isCollapsed && items.length) {
          const grid = document.createElement("div");
          grid.className = "group-grid";
          items.forEach((g) => grid.appendChild(makeGroupBtn(g)));
          sec.appendChild(grid);
        }
        return sec;
      };

      const folderIds = new Set(folders.map((f) => f.id));
      folders.forEach((f) => {
        const blk = renderFolderBlock({
          collapseKey: f.id,
          folderId: f.id,
          name: f.name,
          items: activeGroups.filter((g) => g.folderId === f.id),
          droppable: true,
          editableFolder: f,
          muted: false,
        });
        if (blk) boardSec.appendChild(blk);
      });

      const defaultItems = [...activeGroups.filter((g) => !g.folderId || !folderIds.has(g.folderId)), ...ungrouped];
      if (defaultItems.length || !folders.length) {
        const blk = renderFolderBlock({
          collapseKey: "__default__",
          folderId: null,
          name: "默认分类",
          items: defaultItems,
          droppable: true,
          editableFolder: null,
          muted: true,
        });
        if (blk) boardSec.appendChild(blk);
      }

      if (showArchived && retiredGroups.length) {
        const blk = renderFolderBlock({
          collapseKey: "__retired__",
          folderId: null,
          name: "已归档 / 已退役",
          items: retiredGroups,
          droppable: false,
          editableFolder: null,
          muted: true,
        });
        if (blk) boardSec.appendChild(blk);
      }

      rootFrag.appendChild(boardSec);
      if (sidebarEl) sidebarEl.replaceChildren(rootFrag);
      renderSelectedGroup();
      if (inspectorMode === "usage") renderUsagePane();
    }

    function esc(s) {
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function renderUsagePane() {
      if (!usagePaneEl) return;
      const u = liveState.usageSummary;
      const groups = liveState.groups || [];
      const curG = groups.find((x) => x.id === selectedGroupId) || groups[0];
      if (!curG) {
        usagePaneEl.innerHTML = '<div class="placeholder" style="margin:24px auto;max-width:480px">暂无执行组 · 选择左侧执行组后将展示该组 Token 消耗</div>';
        return;
      }
      const gStat = (u && u.byGroup || []).find((x) => x.groupId === curG.id);
      if (!gStat || !gStat.calls) {
        usagePaneEl.innerHTML = '<div class="placeholder" style="margin:24px auto;max-width:480px">执行组「' + esc(curG.label) + '」暂无 Agent Token 消耗记录</div>';
        return;
      }

      const maxTok = Math.max(1, ...(gStat.items || []).map((it) => it.totalTokens || 0));
      const itemRows = (gStat.items || []).map((it) => {
        const pct = Math.round(((it.totalTokens || 0) / maxTok) * 100);
        return "<tr>" +
          "<td><strong>" + esc(it.actor) + "</strong>" + (it.estimated ? ' <span class="tok-pill est">估算</span>' : "") +
          '<div class="usage-bar-wrap"><div class="usage-bar" style="width:' + pct + '%"></div></div></td>' +
          "<td>" + esc(it.harness || "-") + "</td>" +
          "<td>" + esc(it.model) + "</td>" +
          '<td class="num">' + it.calls + "</td>" +
          '<td class="num">' + fmtTok(it.inputTokens) + "</td>" +
          '<td class="num">' + fmtTok(it.outputTokens) + "</td>" +
          '<td class="num">' + fmtTok(it.cacheReadTokens) + "</td>" +
          '<td class="num"><strong>' + fmtTok(it.totalTokens) + "</strong></td>" +
        "</tr>";
      }).join("");

      const byModelMap = {};
      for (const it of gStat.items || []) {
        const m = it.model || "(default)";
        if (!byModelMap[m]) byModelMap[m] = { model: m, calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
        byModelMap[m].calls += it.calls || 0;
        byModelMap[m].inputTokens += it.inputTokens || 0;
        byModelMap[m].outputTokens += it.outputTokens || 0;
        byModelMap[m].totalTokens += it.totalTokens || 0;
      }
      const modelRows = Object.values(byModelMap)
        .sort((a, b) => b.totalTokens - a.totalTokens)
        .map((m) =>
          "<tr><td>" + esc(m.model) + '</td><td class="num">' + m.calls + '</td><td class="num">' + fmtTok(m.inputTokens) + '</td><td class="num">' + fmtTok(m.outputTokens) + '</td><td class="num"><strong>' + fmtTok(m.totalTokens) + "</strong></td></tr>"
        ).join("");

      const subId = !curG.isUngrouped && curG.label !== curG.id ? " (" + esc(curG.id) + ")" : "";
      usagePaneEl.innerHTML =
        '<div style="margin-bottom:14px;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap">' +
          '<span style="font-size:15px;font-weight:600;color:var(--ink)">' + esc(curG.label) + subId + '</span>' +
          '<span class="meta">本组 Agent 消耗（不含 router / super）</span>' +
        '</div>' +
        '<div class="usage-kpis">' +
          '<div class="usage-kpi"><div class="usage-kpi-label">本组总 Token</div><div class="usage-kpi-val">' + (gStat.estimated ? "~" : "") + fmtTok(gStat.totalTokens) + '</div><div class="usage-kpi-sub">共 ' + gStat.calls + ' 次调用</div></div>' +
          '<div class="usage-kpi"><div class="usage-kpi-label">Input / Output</div><div class="usage-kpi-val">' + fmtTok(gStat.inputTokens) + ' / ' + fmtTok(gStat.outputTokens) + '</div><div class="usage-kpi-sub">输入与输出分布</div></div>' +
          '<div class="usage-kpi"><div class="usage-kpi-label">Cache 命中</div><div class="usage-kpi-val">' + fmtTok(gStat.cacheReadTokens) + '</div><div class="usage-kpi-sub">上下文缓存读取</div></div>' +
        '</div>' +
        '<div class="usage-grid">' +
          '<div class="usage-card"><h3>Agent & 模型消耗明细</h3><table class="usage-table"><thead><tr><th>Agent</th><th>Harness</th><th>Model</th><th class="num">调用</th><th class="num">Input</th><th class="num">Output</th><th class="num">Cache</th><th class="num">Total</th></tr></thead><tbody>' + itemRows + '</tbody></table></div>' +
          '<div class="usage-card"><h3>本组模型汇总</h3><table class="usage-table"><thead><tr><th>Model</th><th class="num">调用</th><th class="num">Input</th><th class="num">Output</th><th class="num">Total</th></tr></thead><tbody>' + modelRows + '</tbody></table></div>' +
        '</div>';
    }

    async function fetchSequences() {
      try {
        const res = await fetch("/monitor/" + data.encodedName + "/sequences", { cache: "no-store" });
        if (!res.ok) return;
        liveState = await res.json();
        renderSidebar();
      } catch {}
    }

    if (composeFormEl) {
      composeFormEl.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (!composeInputEl || !selectedGroupId || selectedBubbleId) return;
        const text = composeInputEl.value.trim();
        if (!text) return;
        composeInputEl.value = "";
        await postMonitorJson("emit", { group: selectedGroupId, text });
      });
    }

    if (refreshBtn) {
      refreshBtn.addEventListener("click", fetchSequences);
    }

    let refreshTimer = null;
    function scheduleRefresh() {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        fetchSequences();
      }, 150);
    }

    let wsBackoff = 2000;
    function connectWs() {
      if (!data.isUp) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(proto + "//" + location.host + "/instance/" + data.encodedName + "/__bobber/ws");
      ws.onopen = () => {
        wsBackoff = 2000;
        if (wsStatusEl) {
          wsStatusEl.textContent = "● 实时已连接 · :" + data.port;
          wsStatusEl.className = "badge up";
        }
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === "table" && msg.data && Array.isArray(msg.data.tables)) {
          const ts = msg.data.tables;
          if (ts.includes("messages") || ts.includes("agents") || ts.includes("groups") || ts.includes("token_usage") || ts.includes("folders") || ts.includes("bubbles") || ts.includes("triage_decisions")) {
            scheduleRefresh();
          }
        }
      };
      ws.onclose = () => {
        if (wsStatusEl) {
          wsStatusEl.textContent = "○ 未连接（重连中）· :" + data.port;
          wsStatusEl.className = "badge down";
        }
        setTimeout(connectWs, wsBackoff);
        wsBackoff = Math.min(wsBackoff * 2, 10000);
      };
    }

    renderSidebar();
    applyPanes();
    if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
    connectWs();
    setInterval(() => { if (currentGroup) renderFlow(currentGroup); }, 30000);
  </script>
</body>
</html>`;
}

function isAddrInUse(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === "EADDRINUSE" || /address already in use|port.*in use|EADDRINUSE/i.test(e?.message ?? "");
}

export async function runGateway(opts: { port?: number } = {}) {
  const startPort = opts.port ?? (Number(process.env.BOBBER_GATEWAY_PORT) || 7500);
  mkdirSync(bobberHome(), { recursive: true });

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

  let server!: ReturnType<typeof Bun.serve<ProxyWsData>>;
  const shutdown = () => {
    try {
      server?.stop(true);
    } catch {}
    try {
      const p = gatewayInfoPath();
      if (existsSync(p)) {
        const cur = JSON.parse(readFileSync(p, "utf8")) as GatewayInfo;
        if (cur?.pid === process.pid) rmSync(p, { force: true });
      }
    } catch {}
    process.exit(0);
  };

  for (let port = startPort; port <= startPort + 100; port++) {
    try {
      server = Bun.serve<ProxyWsData>({
        hostname: "127.0.0.1",
        port,
        async fetch(req, srv) {
          const url = new URL(req.url);
          const pathname = url.pathname;

          if (pathname === "/__gateway/health") {
            return json({ ok: true, pid: process.pid, port: server.port });
          }
          if (pathname === "/__gateway/shutdown" && req.method === "POST") {
            setTimeout(shutdown, 50);
            return json({ ok: true });
          }
          if (pathname === "/" || pathname === "") {
            return new Response(renderIndex(server.port ?? port), {
              headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
            });
          }

          const callDaemonOrLocal = async (
            name: string,
            daemonPath: string,
            body: unknown,
            localFn: (db: ReturnType<typeof openDb>) => void,
          ) => {
            if (readPid(name)) {
              try {
                const cfg = readConfig(name);
                const upstream = await fetch(`http://127.0.0.1:${cfg.port}/__bobber/api/${daemonPath}`, {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
                });
                const upJson: any = await upstream.json().catch(() => ({}));
                if (!upstream.ok || upJson?.error) {
                  throw new Error(upJson?.error || `daemon HTTP ${upstream.status}`);
                }
                return upJson;
              } catch (e) {
                throw e;
              }
            }
            const db = openDb(paths(name).db);
            try {
              localFn(db);
            } finally {
              db.close();
            }
            return { offline: true };
          };

          const folderMatch = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/folders$/.exec(pathname);
          if (folderMatch && req.method === "POST") {
            const name = decodeURIComponent(folderMatch[1]!);
            try {
              const body: any = await req.json().catch(() => ({}));
              const act = String(body.action ?? "");
              if (act === "create") {
                await callDaemonOrLocal(name, "folder/add", { name: String(body.name ?? "") }, (db) => {
                  createFolder(db, String(body.name ?? ""));
                });
              } else if (act === "rename") {
                await callDaemonOrLocal(
                  name,
                  "folder/rename",
                  { folder: String(body.id ?? ""), name: String(body.name ?? "") },
                  (db) => renameFolder(db, String(body.id ?? ""), String(body.name ?? "")),
                );
              } else if (act === "delete") {
                await callDaemonOrLocal(name, "folder/rm", { folder: String(body.id ?? "") }, (db) => {
                  deleteFolder(db, String(body.id ?? ""));
                });
              } else if (act === "reorder" && Array.isArray(body.ids)) {
                await callDaemonOrLocal(name, "folder/order", { folders: body.ids.map(String) }, (db) => {
                  reorderFolders(db, body.ids.map(String));
                });
              } else {
                return json({ error: "invalid folder action" }, 400);
              }
              return json({ ok: true, live: buildLiveSequences(name) });
            } catch (e) {
              return json({ error: (e as Error).message }, 400);
            }
          }

          const groupsMatch = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/groups$/.exec(pathname);
          if (groupsMatch && req.method === "POST") {
            const name = decodeURIComponent(groupsMatch[1]!);
            try {
              const body: any = await req.json().catch(() => ({}));
              const act = String(body.action ?? "");
              if (act === "create") {
                await callDaemonOrLocal(
                  name,
                  "group/create",
                  {
                    id: body.id ? String(body.id) : undefined,
                    title: String(body.title ?? ""),
                    folderId: body.folderId ? String(body.folderId) : null,
                  },
                  (db) => {
                    createGroup(db, {
                      id: body.id ? String(body.id) : undefined,
                      title: String(body.title ?? ""),
                      folderId: body.folderId ? String(body.folderId) : null,
                    });
                  },
                );
              } else if (act === "rename") {
                await callDaemonOrLocal(
                  name,
                  "group/title",
                  { group: String(body.groupId ?? ""), title: String(body.title ?? "") },
                  (db) => {
                    setGroupTitle(db, String(body.groupId ?? ""), String(body.title ?? ""));
                  },
                );
              } else if (act === "move") {
                await callDaemonOrLocal(
                  name,
                  "folder/mv",
                  { group: String(body.groupId ?? ""), folder: body.folderId ? String(body.folderId) : "none" },
                  (db) => {
                    moveGroupToFolder(db, String(body.groupId ?? ""), body.folderId ? String(body.folderId) : null);
                  },
                );
              } else if (act === "archive") {
                const archived = body.archived !== false;
                await callDaemonOrLocal(
                  name,
                  "group/archive",
                  { group: String(body.groupId ?? ""), archived },
                  (db) => {
                    archiveGroup(db, String(body.groupId ?? ""), archived);
                  },
                );
              } else if (act === "delete") {
                await callDaemonOrLocal(name, "group/delete", { group: String(body.groupId ?? "") }, (db) => {
                  deleteGroup(db, String(body.groupId ?? ""));
                });
              } else {
                return json({ error: "invalid group action" }, 400);
              }
              return json({ ok: true, live: buildLiveSequences(name) });
            } catch (e) {
              return json({ error: (e as Error).message }, 400);
            }
          }

          const moveMatch = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/groups\/folder$/.exec(pathname);
          if (moveMatch && req.method === "POST") {
            const name = decodeURIComponent(moveMatch[1]!);
            try {
              const body: any = await req.json().catch(() => ({}));
              await callDaemonOrLocal(
                name,
                "folder/mv",
                { group: String(body.groupId ?? ""), folder: body.folderId ? String(body.folderId) : "none" },
                (db) => {
                  moveGroupToFolder(db, String(body.groupId ?? ""), body.folderId ? String(body.folderId) : null);
                },
              );
              return json({ ok: true, live: buildLiveSequences(name) });
            } catch (e) {
              return json({ error: (e as Error).message }, 400);
            }
          }

          const bubblesMatch = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/bubbles$/.exec(pathname);
          if (bubblesMatch && req.method === "POST") {
            const name = decodeURIComponent(bubblesMatch[1]!);
            try {
              const body: any = await req.json().catch(() => ({}));
              const bubbleId = Number(body.bubbleId ?? body.id);
              const action = String(body.action ?? "") as "assign" | "new_group" | "ignore";
              if (!Number.isFinite(bubbleId) || bubbleId <= 0) return json({ error: "invalid bubbleId" }, 400);
              if (!["assign", "new_group", "ignore"].includes(action)) return json({ error: "invalid bubble action" }, 400);
              const result = await callDaemonOrLocal(
                name,
                "bubble/resolve",
                {
                  bubbleId,
                  action,
                  groupId: body.groupId ? String(body.groupId) : undefined,
                  title: body.title ? String(body.title) : undefined,
                  folderId: body.folderId ? String(body.folderId) : null,
                  profile: body.profile ? String(body.profile) : null,
                  wake: body.wake !== false,
                },
                (db) => {
                  const b = getBubble(db, bubbleId);
                  if (!b) throw new Error(`unknown bubble: ${bubbleId}`);
                  let candidates: BubbleCandidate[] = [];
                  try {
                    const p = JSON.parse(b.candidates || "[]");
                    if (Array.isArray(p)) candidates = p;
                  } catch {}
                  const aiTopGroup = candidates[0]?.group ?? null;
                  let runIds: number[] = [];
                  try {
                    const p = JSON.parse(b.run_ids || "[]");
                    if (Array.isArray(p)) runIds = p.map(Number).filter(Number.isFinite);
                  } catch {}
                  if (action === "ignore") {
                    db.run(`UPDATE bubbles SET status = 'ignored', updated_at = ? WHERE id = ?`, [now(), b.id]);
                    recordTriageDecision(db, {
                      source: b.source,
                      bubbleTitle: b.title,
                      eventExcerpt: truncate(b.summary, 240),
                      aiTopGroup,
                      action: "ignore",
                    });
                    return;
                  }
                  let targetGroupId: string;
                  let targetGroupTitle: string;
                  if (action === "new_group") {
                    const created = createGroup(db, {
                      id: body.groupId ? String(body.groupId) : undefined,
                      title: String(body.title ?? "").trim() || b.title,
                      folderId: body.folderId ? String(body.folderId) : null,
                    });
                    targetGroupId = created.id;
                    targetGroupTitle = created.title;
                  } else {
                    const gid = normalizeGroupId(String(body.groupId ?? ""), { stripNewPrefix: true });
                    if (!gid) throw new Error("missing groupId");
                    archiveGroup(db, gid, false);
                    const row = db.query(`SELECT title FROM groups WHERE id = ?`).get(gid) as { title: string } | null;
                    targetGroupId = gid;
                    targetGroupTitle = row?.title || gid;
                  }
                  for (const rid of runIds) {
                    db.run(`UPDATE messages SET group_id = ? WHERE run_id = ?`, [targetGroupId, rid]);
                    db.run(`UPDATE token_usage SET group_id = ? WHERE run_id = ?`, [targetGroupId, rid]);
                  }
                  db.run(
                    `UPDATE bubbles SET status = 'assigned', assigned_group_id = ?, updated_at = ? WHERE id = ?`,
                    [targetGroupId, now(), b.id],
                  );
                  recordTriageDecision(db, {
                    source: b.source,
                    bubbleTitle: b.title,
                    eventExcerpt: truncate(b.summary, 240),
                    aiTopGroup,
                    action,
                    chosenGroupId: targetGroupId,
                    chosenGroupTitle: targetGroupTitle,
                  });
                },
              );
              return json({ ok: true, result, live: buildLiveSequences(name) });
            } catch (e) {
              return json({ error: (e as Error).message }, 400);
            }
          }

          const emitMatch = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/emit$/.exec(pathname);
          if (emitMatch && req.method === "POST") {
            const name = decodeURIComponent(emitMatch[1]!);
            try {
              if (!readPid(name)) {
                return json({ error: `实例 "${name}" 未运行，请先执行 bobber up ${name}` }, 503);
              }
              const body: any = await req.json().catch(() => ({}));
              const cfg = readConfig(name);
              const upstream = await fetch(`http://127.0.0.1:${cfg.port}/__bobber/api/emit`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  from: "user:fe",
                  text: String(body.text ?? ""),
                  group: body.group ? String(body.group) : undefined,
                  summary: typeof body.summary === "string" ? body.summary : undefined,
                }),
              });
              const upJson: any = await upstream.json().catch(() => ({}));
              if (!upstream.ok || upJson?.error) {
                return json({ error: upJson?.error || `HTTP ${upstream.status}` }, 400);
              }
              return json({ ok: true, id: upJson.id, live: buildLiveSequences(name) });
            } catch (e) {
              return json({ error: (e as Error).message }, 400);
            }
          }

          const seqMatch = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/sequences$/.exec(pathname);
          if (seqMatch) {
            const name = seqMatch[1]!;
            try {
              readConfig(name);
            } catch {
              return new Response(`instance not found: ${name}`, { status: 404 });
            }
            return new Response(JSON.stringify(buildLiveSequences(name)), {
              headers: { "content-type": "application/json", "cache-control": "no-store" },
            });
          }

          const mon = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/?$/.exec(pathname);
          if (mon) {
            const name = mon[1]!;
            try {
              readConfig(name);
            } catch {
              return new Response(`instance not found: ${name}`, { status: 404 });
            }
            return new Response(renderMonitor(name, server.port ?? port), {
              headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
            });
          }

          const m = /^\/instance\/([a-zA-Z0-9][a-zA-Z0-9_-]*)(?:(\/.*))?$/.exec(pathname);
          if (!m) return new Response("not found", { status: 404 });

          const name = m[1]!;
          const rest = m[2];
          if (rest === undefined) {
            return Response.redirect(`/instance/${name}/${url.search}`, 302);
          }

          let cfg;
          try {
            cfg = readConfig(name);
          } catch {
            return new Response(`instance not found: ${name}`, { status: 404 });
          }
          if (!readPid(name)) {
            return new Response(`instance "${name}" is down. Run: bobber up ${name}\n`, {
              status: 503,
              headers: { "content-type": "text/plain; charset=utf-8" },
            });
          }

          const isWs = rest === "/__bobber/ws" || req.headers.get("upgrade")?.toLowerCase() === "websocket";
          if (isWs) {
            const targetUrl = `ws://127.0.0.1:${cfg.port}${rest}${url.search}`;
            if (srv.upgrade(req, { data: { targetUrl, upstream: null, queue: [] } })) {
              return undefined as any;
            }
            return new Response("websocket upgrade failed", { status: 400 });
          }

          const headers = new Headers(req.headers);
          headers.delete("host");
          const target = `http://127.0.0.1:${cfg.port}${rest}${url.search}`;
          const upstream = await fetch(target, {
            method: req.method,
            headers,
            body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
            redirect: "manual",
          });
          return new Response(upstream.body, {
            status: upstream.status,
            headers: upstream.headers,
          });
        },
        websocket: {
          open(ws) {
            const upstream = new WebSocket(ws.data.targetUrl);
            upstream.binaryType = "arraybuffer";
            ws.data.upstream = upstream;
            upstream.onopen = () => {
              const q = ws.data.queue;
              ws.data.queue = [];
              for (const msg of q) {
                try { upstream.send(msg); } catch {}
              }
            };
            upstream.onmessage = (ev) => {
              try { ws.send(ev.data as string | ArrayBuffer); } catch {}
            };
            upstream.onclose = () => {
              try { ws.close(); } catch {}
            };
            upstream.onerror = () => {
              try { ws.close(); } catch {}
            };
          },
          message(ws, msg) {
            const upstream = ws.data.upstream;
            if (upstream && upstream.readyState === WebSocket.OPEN) {
              upstream.send(msg as string | ArrayBuffer);
            } else {
              ws.data.queue.push(msg as string | Uint8Array);
            }
          },
          close(ws) {
            const upstream = ws.data.upstream;
            if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) {
              try { upstream.close(); } catch {}
            }
          },
        },
      });
      break;
    } catch (err) {
      if (isAddrInUse(err)) {
        const running = await probeGatewayHealth(port);
        if (running) {
          throw new Error(`gateway already running on port ${port} (pid ${running.pid})`);
        }
        if (port < startPort + 100) continue;
      }
      throw err;
    }
  }

  writeGatewayInfo({ pid: process.pid, port: server.port!, startedAt: new Date().toISOString() });
  console.log(`[gateway] started: http://127.0.0.1:${server.port} (pid ${process.pid})`);

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  return server;
}
