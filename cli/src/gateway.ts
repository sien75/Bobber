// Unified Bobber HTTP + WebSocket gateway on port 7500+ routing instances by /instance/<name>/ and monitor by /monitor/<name>.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  archiveGroup,
  createFolder,
  createGroup,
  deleteFolder,
  deleteGroup,
  moveGroupToFolder,
  openDb,
  renameFolder,
  reorderFolders,
  reorderGroups,
  setGroupTag,
  setGroupTitle,
} from "./db.ts";
import { listHubInstances, renderGroupDetailPage, renderHubPage } from "./hub-views.ts";
import { bobberHome, listGroupKinds, listInstances, paths, readBlueprintBrief, readConfig, readGroupKindRouter, readPid, resolveDefaultGroupKind } from "./instance.ts";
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
  .sub code { background: var(--surface); border: 1px solid var(--line); padding: 1px 6px; border-radius: 0; font-size: 12.5px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 16px; }
  .card {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    border: 1px solid var(--line);
    border-radius: 0;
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
    border-radius: 0;
    border: 1px solid var(--line);
    background: var(--down-bg);
    color: var(--muted);
    white-space: nowrap;
  }
  .badge.up { color: var(--ok); background: var(--ok-bg); border-color: var(--ok-line); }
  .brief { color: var(--muted); font-size: 13px; margin-bottom: 10px; min-height: 20px; }
  .path { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); margin-bottom: 14px; }
  .actions { display: flex; justify-content: flex-end; align-items: center; margin-top: 8px; }
  .card-enter {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 28px;
    border: 1px solid var(--line);
    border-radius: 0;
    color: var(--text);
    background: var(--bg);
    text-decoration: none;
    font-size: 15px;
    line-height: 1;
    transition: background .15s, border-color .15s, color .15s;
  }
  .card-enter:hover { background: var(--accent); border-color: var(--accent); color: #ffffff; }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    font-size: 13px;
    font-weight: 500;
    padding: 7px 12px;
    border-radius: 0;
    border: 1px solid var(--line);
    color: var(--text);
    background: var(--bg);
    transition: background .15s, border-color .15s;
  }
  .btn:hover { background: var(--surface); border-color: #cbd5e1; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
  .btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  .empty { color: var(--muted); padding: 24px; border: 1px dashed var(--line); border-radius: 0; background: var(--surface); }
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
    height: 40px;
    padding: 0 14px;
    border-bottom: 1px solid var(--line);
    background: var(--surface);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
  }
  .mon-top-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex-shrink: 0; }
  .mon-top-left .name { font-size: 14.5px; font-weight: 600; }
  .mon-top-right { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: nowrap; }
  .mon-top .btn {
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    font-weight: 500;
    padding: 3px 8px;
  }
  .mon-top .btn:hover { background: #e2e8f0; color: var(--text); }
  .mon-top .btn.primary { background: transparent; color: var(--accent); }
  .mon-top .btn.primary:hover { background: #eff6ff; color: var(--accent-hover); }
  .mon-top .btn.active-toggle { background: #e2e8f0; color: var(--text); }
  .mon-top #ws-status { border: none; background: transparent; padding: 0 4px; border-radius: 0; font-size: 12px; }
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
    grid-template-columns: 248px minmax(0, 1fr) 880px;
    grid-template-rows: minmax(0, 1fr);
    width: 100vw;
  }
  main.mon-body.hide-sidebar { grid-template-columns: 0px minmax(0, 1fr) 880px; }
  main.mon-body.hide-inspector { grid-template-columns: 248px minmax(0, 1fr) 0px; }
  main.mon-body.hide-sidebar.hide-inspector { grid-template-columns: 0px minmax(0, 1fr) 0px; }
  main.mon-body.hide-sidebar .chat-sidebar { display: none; }
  main.mon-body.hide-inspector .inspector-pane { display: none; }
  .mon-body .chat-sidebar {
    height: 100%;
    min-height: 0;
    max-height: none;
    overflow-y: auto;
    overflow-x: hidden;
    position: relative;
    border-right: 1px solid var(--line);
    background: #f8fafc;
    padding: 12px 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .sidebar-toolbar {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .sidebar-search {
    flex: 1;
    min-width: 0;
    padding: 4px 7px;
    border: 1px solid var(--line);
    background: #ffffff;
    font-size: 12px;
    color: var(--text);
    outline: none;
    font-family: inherit;
  }
  .sidebar-search:focus { border-color: var(--accent); }
  .sidebar-toolbar .mini-btn {
    border: none;
    background: transparent;
    color: var(--muted);
    padding: 4px 5px;
    font-size: 11.5px;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .sidebar-toolbar .mini-btn:hover { background: #e2e8f0; color: var(--text); }
  .tree-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
    flex: 1;
    min-height: 0;
  }
  .tree-folder {
    display: flex;
    flex-direction: column;
    gap: 4px;
    border: none;
    background: transparent;
    flex-shrink: 0;
  }
  .tree-folder + .tree-folder {
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .tree-folder.drop-over { outline: 1px dashed #475569; background: #f1f5f9; }
  .tree-folder-head {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    width: fit-content;
    max-width: 100%;
    gap: 6px;
    padding: 2px 4px 2px 0;
    cursor: pointer;
    user-select: none;
    background: transparent;
    color: var(--muted);
    font-size: 11.5px;
    font-weight: 400;
    min-width: 0;
  }
  .tree-folder-head:hover { color: var(--text); }
  .tree-folder-left { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
  .tree-caret {
    width: 16px;
    height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--muted);
  }
  .tree-folder-head:hover .tree-caret { color: var(--text); }
  .tree-folder-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tree-folder-cnt { font-size: 11px; color: #94a3b8; font-weight: 500; flex-shrink: 0; }
  .tree-group-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0 0 0 13px;
  }
  .tree-group-list .group-card {
    padding: 5px 8px;
    border: 1px solid transparent;
    border-radius: 0;
    background: transparent;
    cursor: pointer;
    box-shadow: none;
    min-width: 0;
  }
  .tree-group-list .group-card:hover,
  .tree-group-list .group-card.active {
    background: #ffffff;
    border-color: #e2e8f0;
    box-shadow: none;
  }
  .tree-group-list .group-card.has-tag {
    background: transparent;
    border-left: 3px solid var(--tag-color);
    padding-left: 6px;
  }
  .tree-group-list .group-card.has-tag:hover {
    background: var(--tag-bg);
    border-color: transparent;
    border-left: 3px solid var(--tag-color);
  }
  .tree-group-list .group-card.has-tag.active {
    background: var(--tag-bg);
    border-color: transparent;
    border-left: 3px solid var(--tag-color);
  }
  .tree-group-list .group-card.active .group-item-name { color: #0f172a; font-weight: 400; }
  .tree-group-list .group-item-name {
    font-size: 12.5px;
    font-weight: 400;
    line-height: 1.4;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
  }
  .tree-group-list .group-item-title-wrap {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .tree-group-list .group-item-title-text {
    flex: 1;
    min-width: 0;
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tree-group-list .group-item-badges { flex-shrink: 0; }
  .blueprint-pane {
    height: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--line);
    background: #ffffff;
    overflow: hidden;
  }
  .blueprint-frame {
    flex: 1;
    width: 100%;
    height: 100%;
    border: none;
    background: #ffffff;
  }
  .inspector-pane {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: #ffffff;
    position: relative;
    font-family: ui-rounded, "SF Pro Rounded", "PingFang SC", "Hiragino Sans GB", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .inspector-pane, .inspector-pane *, .chat-sidebar, .chat-sidebar *:not(.running-dot):not(.done-unread-cnt):not(.group-tag-dot):not(.idle-dot), .blueprint-pane, .mon-top, .mon-top * { border-radius: 0 !important; }
  .inspector-head {
    padding: 10px 16px;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex-shrink: 0;
  }
  .inspector-head-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .inspector-head-sub {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 22px;
  }
  .inspector-title-wrap { position: relative; min-width: 0; flex: 1; }
  .inspector-title {
    font-size: 14.5px;
    font-weight: 600;
    line-height: 1.35;
    color: var(--text);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .title-popover {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 1200;
    min-width: 240px;
    max-width: min(560px, 72vw);
    padding: 8px 10px;
    background: #ffffff;
    border: 1px solid var(--line);
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--text);
    word-break: break-word;
  }
  .title-popover[hidden] { display: none; }
  .title-popover-meta {
    margin-top: 4px;
    font-size: 11px;
    color: var(--muted);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .inspector-sub { font-size: 11.5px; color: var(--muted); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .enter-group-btn {
    display: inline-flex;
    align-items: center;
    padding: 4px 8px;
    border: none;
    background: transparent;
    color: var(--accent);
    text-decoration: none;
    font-size: 12px;
    font-weight: 500;
    line-height: 1.55;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background .15s, color .15s;
  }
  .enter-group-btn:hover { background: #eff6ff; color: var(--accent-hover); }
  .enter-group-btn[hidden] { display: none; }
  .inspector-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .board-section .mini-btn {
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    padding: 4px 8px;
  }
  .board-section .mini-btn:hover:not(:disabled) { background: #e2e8f0; color: var(--text); }
  .board-section .mini-btn.danger { background: transparent; color: #dc2626; }
  .board-section .mini-btn.danger:hover:not(:disabled) { background: #fee2e2; color: #b91c1c; }
  .board-section .mini-btn.ok { background: transparent; color: var(--ok, #15803d); }
  .board-section .mini-btn.ok:hover:not(:disabled) { background: var(--ok-bg, #dcfce7); color: var(--ok, #15803d); }
  .confirm-popover {
    position: fixed; z-index: 2000; width: 240px;
    background: #fff; border: 1px solid var(--line); border-radius: 0;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14); padding: 10px 12px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .confirm-popover, .confirm-popover * { border-radius: 0 !important; }
  .confirm-popover-text { font-size: 12px; color: var(--text); line-height: 1.45; }
  .confirm-popover-actions { display: flex; justify-content: flex-end; gap: 6px; }
  .tag-shape-row { display: flex; align-items: center; gap: 6px; }
  .tag-shape-btn {
    appearance: none; border: 1px solid var(--line); background: #fff;
    width: 28px; height: 28px; padding: 0; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
  }
  .tag-shape-btn:hover { background: #f1f5f9; }
  .tag-shape-btn.active { background: #dbeafe; border-color: rgba(37, 99, 235, 0.45); }
  .group-tag-shape { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .sidebar-modal-backdrop {
    position: absolute; inset: 0; z-index: 1800;
    background: rgba(15, 23, 42, 0.22);
    display: flex; align-items: center; justify-content: center; padding: 16px;
  }
  .sidebar-modal {
    width: 100%; max-width: 340px;
    background: #ffffff; border: 1px solid var(--line); border-radius: 0;
    box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18);
    padding: 14px 16px; display: flex; flex-direction: column; gap: 10px;
  }
  .sidebar-modal, .sidebar-modal * { border-radius: 0 !important; }
  .sidebar-modal-title { font-size: 13px; font-weight: 600; color: var(--text); }
  .sidebar-modal-text { font-size: 12.5px; color: #334155; line-height: 1.5; word-break: break-word; }
  .sidebar-modal-input {
    width: 100%; border: 1px solid var(--line); padding: 6px 9px;
    font-size: 12.5px; font-family: inherit; color: var(--text); background: #fff;
  }
  .sidebar-modal-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 2px; }
  .board-section .mini-btn:disabled { opacity: 0.38; cursor: not-allowed; color: var(--muted); }
  .board-section .mini-btn.primary { background: var(--accent); color: #ffffff; }
  .board-section .mini-btn.primary:hover { background: var(--accent-hover); color: #ffffff; }
  .toolbar-sep { color: #cbd5e1; font-size: 12px; user-select: none; margin: 0 2px; }
  .triage-section, .board-section { display: flex; flex-direction: column; gap: 10px; }
  .triage-section { flex: 1; min-height: 0; overflow: hidden; }
  .triage-section *:not(.bubble-cnt-badge) { border-radius: 0 !important; }
  .triage-section .mini-btn {
    border: none;
    background: transparent;
    color: var(--muted);
    padding: 4px 8px;
  }
  .triage-section .mini-btn:hover { background: #e2e8f0; color: var(--text); }
  .bubble-trash-row {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-auto-flow: column;
    grid-template-rows: repeat(auto-fill, 118px);
    grid-auto-columns: 270px;
    gap: 8px 10px;
    overflow-x: auto;
    overflow-y: hidden;
    align-content: start;
    padding-bottom: 4px;
  }
  .bubble-card.ignored {
    width: 270px;
    height: 118px;
    opacity: 0.72;
  }
  .bubble-card.ignored .bubble-title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .board-section { flex-shrink: 0; height: min(500px, 55vh); padding-top: 12px; border-top: 1px solid rgba(15, 23, 42, 0.1); }
  .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .sec-head-left { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .sec-title { font-size: 14px; font-weight: 600; color: var(--text); margin: 0; }
  .sec-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .bubble-columns {
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: stretch;
    gap: 10px;
    overflow-x: auto;
    overflow-y: hidden;
    padding-bottom: 4px;
  }
  .bubble-col {
    flex: 0 0 auto;
    width: 270px;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .bubble-col + .bubble-col {
    width: 281px;
    border-left: 1px solid rgba(15, 23, 42, 0.08);
    padding-left: 10px;
  }
  .bubble-col.drop-over { background: rgba(37, 99, 235, 0.06); }
  .bubble-card {
    flex-shrink: 0;
    background: #ffffff;
    border: 1px solid rgba(15, 23, 42, 0.08);
    border-radius: 0;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    cursor: pointer;
    box-shadow: none;
    transition: background .12s, border-color .12s;
  }
  .bubble-card:hover { background: #f1f5f9; border-color: rgba(15, 23, 42, 0.14); }
  .bubble-card.active { background: #dbeafe; border-color: rgba(37, 99, 235, 0.35); box-shadow: none; }
  .bubble-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
  .bubble-title { font-size: 13px; font-weight: 550; color: var(--text); line-height: 1.35; min-width: 0; }
  .bubble-cnt-badge {
    width: 18px; height: 18px; padding: 0; border-radius: 50% !important;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 10.5px; font-weight: 600; line-height: 1; flex-shrink: 0;
    background: #f1f5f9; color: #64748b; border: 1px solid #e2e8f0;
  }
  .bubble-sum { font-size: 12px; color: #475569; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .bubble-actions { display: flex; align-items: center; gap: 4px; padding-top: 4px; border-top: 1px dashed var(--line); }
  .bubble-suggest-btn {
    appearance: none; border: none; background: transparent; padding: 2px 4px;
    font-size: 11.5px; font-family: inherit; color: var(--text); cursor: pointer;
    text-align: left; min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .bubble-suggest-btn:hover { background: #eef2f7; }
  .bubble-suggest-btn.is-new { color: var(--accent, #2563eb); font-weight: 600; }
  .bubble-suggest-btn.is-new:hover { background: #eff6ff; }
  .bubble-ignore-btn {
    appearance: none; border: none; background: transparent; padding: 2px 6px;
    font-size: 11.5px; font-family: inherit; color: var(--muted); cursor: pointer; flex-shrink: 0;
  }
  .bubble-ignore-btn:hover { background: #fee2e2; color: #dc2626; }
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
  .mini-btn.ok { color: var(--ok, #15803d); border-color: var(--ok-line, #bbf7d0); background: var(--ok-bg, #dcfce7); }
  .mini-btn.ok:hover { background: #bbf7d0; }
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
  .folder-actions { display: inline-flex; align-items: center; gap: 4px; opacity: 0; transition: opacity .12s; }
  .folder-block:hover .folder-actions { opacity: 1; }
  .folders-row { flex: 1; min-height: 0; display: flex; align-items: stretch; gap: 10px; overflow-x: auto; overflow-y: hidden; padding-bottom: 6px; }
  .folders-row .folder-block { flex: 0 0 auto; width: 270px; height: 100%; min-height: 0; background: transparent; border: none; padding: 0; border-radius: 0; display: flex; flex-direction: column; gap: 8px; }
  .folders-row .folder-block + .folder-block { width: 281px; border-left: 1px solid rgba(15, 23, 42, 0.08); padding-left: 10px; }
  .folders-row .folder-block.drop-over { background: rgba(37, 99, 235, 0.06); }
  .group-grid {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 270px;
  }
  .group-grid.archived-grid {
    display: grid;
    grid-auto-flow: column;
    grid-template-rows: repeat(auto-fill, 38px);
    grid-auto-columns: 270px;
    gap: 6px 10px;
    width: 100%;
    height: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    align-content: start;
  }
  .group-grid .group-card { flex-shrink: 0; border-radius: 0; border: 1px solid rgba(15, 23, 42, 0.08); background: #ffffff; box-shadow: none; padding: 0 8px 0 16px; justify-content: center; }
  .group-grid .group-card:hover { background: #f1f5f9; border-color: rgba(15, 23, 42, 0.14); }
  .group-grid .group-card.active { background: #dbeafe; border-color: rgba(37, 99, 235, 0.35); box-shadow: none; }
  .group-grid .group-card.bubble-linked-hover {
    background: #dbeafe;
    border-color: rgba(37, 99, 235, 0.45);
    animation: linked-pulse 1.5s ease-in-out infinite;
  }
  @keyframes linked-pulse {
    0%, 100% { background: #dbeafe; border-color: rgba(37, 99, 235, 0.45); }
    50% { background: #eff6ff; border-color: rgba(37, 99, 235, 0.18); }
  }
  .group-grid .group-card { height: 38px; box-sizing: border-box; overflow: hidden; }
  .group-grid .group-item-name { font-size: 12.5px; font-weight: 450; }
  .group-grid .group-card.active .group-item-name { font-weight: 550; }
  .group-grid .group-item-name > span:first-child {
    display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.35;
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
  .group-card.drop-before { box-shadow: inset 0 2px 0 0 var(--accent) !important; }
  .group-card.drop-after { box-shadow: inset 0 -2px 0 0 var(--accent) !important; }
  .group-card-snippet { font-size: 11.5px; color: #475569; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .group-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--muted); }
  .group-card-ops { display: inline-flex; gap: 4px; opacity: 0; transition: opacity .12s; }
  .group-card:hover .group-card-ops, .group-card.active .group-card-ops { opacity: 1; }
  .group-card { position: relative; }
  .group-card-ops { display: none; }
  .card-menu-btn {
    position: absolute; top: 50%; transform: translateY(-50%); right: 2px;
    appearance: none; border: none; background: transparent;
    font-size: 16px; line-height: 1; padding: 2px 4px; border-radius: 0;
    color: var(--muted); cursor: pointer; opacity: 0; transition: opacity .12s;
  }
  .group-card:hover .card-menu-btn { opacity: 1; background: var(--surface); color: var(--text); }
  .card-menu-btn:hover { background: #e2e8f0; }
  .card-menu {
    position: fixed; z-index: 2000; min-width: 200px;
    background: #fff; border: 1px solid var(--line); border-radius: 0;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.15); padding: 6px; display: flex; flex-direction: column; gap: 4px;
  }
  .card-menu, .card-menu * { border-radius: 0 !important; }
  .card-menu-input-row { display: flex; align-items: center; gap: 4px; }
  .card-menu-input {
    flex: 1; min-width: 0; border: 1px solid var(--line); padding: 4px 7px;
    font-size: 12px; font-family: inherit; color: var(--text); background: #fff;
  }
  .card-menu-sep { border-top: 1px solid var(--line); margin: 2px 0; }
  .card-menu-item {
    appearance: none; border: none; background: none; text-align: left;
    padding: 6px 10px; font-size: 12.5px; border-radius: 0; cursor: pointer; font-family: inherit; color: var(--text);
  }
  .card-menu-item:hover { background: var(--surface); }
  .card-menu-item.danger { color: #dc2626; }
  .card-menu-item.danger:hover { background: #fee2e2; }
  .card-menu-item.ok { color: var(--ok, #15803d); }
  .card-menu-item.ok:hover { background: var(--ok-bg, #dcfce7); }
  .chat-compose {
    padding: 10px 14px;
    border-top: 1px solid var(--line);
    background: var(--bg);
    display: flex;
    gap: 8px;
    align-items: stretch;
    flex-shrink: 0;
  }
  .chat-compose input,
  .chat-compose textarea {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    line-height: 1.45;
    font-family: inherit;
    resize: none;
  }
  .chat-compose textarea:disabled {
    background: var(--surface);
    color: var(--muted);
    cursor: not-allowed;
    opacity: 0.72;
  }
  .chat-compose-side {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 6px;
    flex-shrink: 0;
  }
  .chat-compose-side .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .detail-toggle-btn {
    appearance: none;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--text);
    font-size: 11.5px;
    padding: 4px 8px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
  }
  .detail-toggle-btn:hover { background: #eef2f7; }
  .token-brief { margin-top: 6px; font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .mon-tabs { display: inline-flex; align-items: center; gap: 4px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 2px; }
  .mon-tab { border: 0; border-radius: 6px; background: transparent; color: var(--muted); font-size: 12px; font-weight: 500; padding: 4px 10px; cursor: pointer; font-family: inherit; transition: background .12s, color .12s; }
  .mon-tab:hover { color: var(--text); }
  .mon-tab.active { background: #ffffff; color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06); }
  .tok-pill { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; padding: 1px 7px; border-radius: 999px; background: #f1f5f9; color: #475569; border: 1px solid #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
  .tok-pill.est { border-style: dashed; color: #64748b; }
  .usage-pane { flex: 1; min-height: 0; overflow-y: auto; padding: 18px 20px; width: 100%; box-sizing: border-box; background: var(--bg); }
  .usage-pane[hidden] { display: none; }
  .flow-pane[hidden], .chat-main[hidden], .chat-sidebar[hidden], .chat-compose[hidden] { display: none; }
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
  .folder-title { font-size: 11px; font-weight: 600; color: var(--accent, #2563eb); display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .folder-title.muted { color: var(--muted); }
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
  .flow-item.running .flow-lane-id { color: #1d4ed8; }
  .flow-status { font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 999px; }
  .flow-status.running { background: #dbeafe; color: #1d4ed8; }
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
  .role-pill.ghost { border-style: dashed; }
  .role-pill.pulse { animation: flow-pulse 1.4s ease-in-out infinite; }
  .thinking-row .msg-bubble { background: #f8fafc; border-style: dashed; border-color: #cbd5e1; color: var(--muted); font-size: 12.5px; }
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
  .group-item-badges { display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; flex-shrink: 0; min-width: 8px; }
  .group-item-badges .group-tag-shape { width: 18px; height: 18px; }
  .group-item-badges .badge {
    width: 18px;
    height: 18px;
    padding: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 10.5px;
    font-weight: 600;
    line-height: 1;
  }
  .group-item-meta { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
  .badge.running-cnt { background: #dbeafe; color: #1d4ed8; border: 1px solid #bfdbfe; }
  .group-tag-dot {
    display: inline-block;
    border-radius: 50% !important;
    flex-shrink: 0;
  }
  .group-item-badges .running-dot-slot {
    width: 18px;
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .group-item-badges .running-dot {
    width: 8px;
    height: 8px;
    border-radius: 50% !important;
    background: #94a3b8;
    border: none;
    display: inline-block;
    flex-shrink: 0;
    animation: gray-breathe 2.2s ease-in-out infinite;
  }
  .group-item-badges .idle-dot {
    width: 8px;
    height: 8px;
    border-radius: 50% !important;
    background: #cbd5e1;
    border: none;
    display: inline-block;
    flex-shrink: 0;
  }
  @keyframes gray-breathe {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.3; transform: scale(0.88); }
  }
  .badge.done-unread-cnt {
    width: auto;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px !important;
    background: #94a3b8;
    color: #ffffff;
    border: none;
    font-size: 10.5px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }
  .badge.done-unread-cnt.running-pulse {
    animation: gray-breathe 2.2s ease-in-out infinite;
  }
  .badge.idle-cnt { background: #f1f5f9; color: #94a3b8; }
  .chat-main { display: flex; flex-direction: column; min-width: 0; background: #ffffff; }
  .chat-feed {
    padding: 16px;
    overflow-y: auto;
    max-height: 620px;
    display: flex;
    flex-direction: column;
    gap: 14px;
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
  .msg-row { display: flex; flex-direction: column; max-width: 82%; min-width: 0; }
  .msg-row.inbound { align-self: flex-start; align-items: flex-start; }
  .msg-row.agent { align-self: flex-start; align-items: flex-start; }
  .msg-row.inbound.left { align-self: flex-start; align-items: flex-start; }
  .msg-row.user-right { align-self: flex-end; align-items: flex-end; }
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
    padding: 12px 18px;
    font-size: 14.5px;
    line-height: 1.7;
    max-width: 100%;
    min-width: 0;
    overflow-wrap: anywhere;
    word-break: break-word;
    border: 1px solid var(--line);
    background: #ffffff;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  }
  .msg-row.inbound .msg-bubble { background: #eff6ff; border-color: #bfdbfe; }
  .msg-row.agent:not(.decision-row):not(.thinking-row) { max-width: 100%; width: 100%; }
  .msg-row.agent:not(.decision-row):not(.thinking-row) .msg-bubble {
    background: transparent;
    border: none;
    box-shadow: none;
    padding: 4px 2px 6px;
  }
  .msg-summary {
    font-weight: 400;
    white-space: pre-wrap;
    color: var(--text);
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .mention-tag {
    display: inline-block;
    padding: 0 5px;
    border-radius: 4px;
    background: #eff6ff;
    color: #1d4ed8;
    font-weight: 600;
    font-size: 0.94em;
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
  .md-body p { margin: 0 0 8px; }
  .md-body p:last-child { margin-bottom: 0; }
  .md-body h1, .md-body h2, .md-body h3, .md-body h4 { margin: 8px 0 4px; font-weight: 600; color: var(--text); line-height: 1.35; }
  .md-body h1 { font-size: 16px; }
  .md-body h2 { font-size: 15px; }
  .md-body h3, .md-body h4 { font-size: 14.5px; }
  .md-body ul, .md-body ol { margin: 6px 0 8px; padding-left: 22px; }
  .md-body li { margin: 3px 0; }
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
  .decision-text {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    color: var(--text);
  }
  .decision-row .msg-bubble { background: #f8fafc; border-color: #e2e8f0; box-shadow: none; font-size: 12px; }
  .decision-row .decision-text { color: var(--muted); }
  .decision-row .role-pill { background: #f1f5f9 !important; color: #64748b !important; border-color: #e2e8f0 !important; }
  .anchor-flash { animation: anchorFlash 0.7s ease-out; }
  @keyframes anchorFlash {
    0%, 40% { background: #fefce8; border-color: #fde68a; }
  }
  .msg-summary .msg-toggle { display: inline; padding: 0; }
  .detail-modal {
    position: absolute; inset: 0; z-index: 1000;
    background: rgba(15, 23, 42, 0.45);
    display: flex; align-items: center; justify-content: center;
  }
  .detail-modal[hidden] { display: none; }
  .detail-card {
    width: min(720px, 92vw); max-height: 80vh;
    background: #fff; border-radius: 12px;
    display: flex; flex-direction: column;
    box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25);
  }
  .detail-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 12px 16px; border-bottom: 1px solid var(--line); font-weight: 600;
  }
  .detail-close { appearance: none; border: none; background: none; font-size: 20px; cursor: pointer; color: var(--muted); }
  .detail-body { padding: 14px 16px; overflow-y: auto; font-size: 13px; line-height: 1.6; }
  .detail-label { font-size: 11.5px; color: var(--muted); margin: 8px 0 4px; }
  .detail-label:first-child { margin-top: 0; }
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
          <a class="card-enter" href="/monitor/${encoded}" title="进入运行时" aria-label="进入运行时">→</a>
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

export const MONITOR_MD_JS = String.raw`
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
      out = out.replace(/(^|[^\w/])(@[a-zA-Z][\w-]*)/g, '$1<span class="mention-tag">$2</span>');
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
  let userRole = "";
  let groupKinds: string[] = [];
  try {
    const cfg = readConfig(name);
    port = cfg.port ?? 0;
    blueprint = cfg.blueprint ?? "";
    if (blueprint) {
      brief = readBlueprintBrief(blueprint);
      groupKinds = listGroupKinds(blueprint);
      const defKind = resolveDefaultGroupKind(blueprint);
      userRole = defKind ? (readGroupKindRouter(blueprint, defKind)?.userRole || "") : "";
    }
  } catch {}
  const encoded = encodeURIComponent(name);
  const live = buildLiveSequences(name);

  const seqUpdated = live.updatedAt ? `更新于 ${escHtml(live.updatedAt)}` : "";
  const briefTitle = [brief, blueprint].filter(Boolean).join("\n");

  const payload = {
    instanceName: name,
    encodedName: encoded,
    port,
    isUp: !!pid,
    userRole,
    groupKinds,
    live,
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>运行时 · ${escHtml(name)} · :${gwPort}</title>
  <style>${LIGHT_THEME_CSS}</style>
</head>
<body class="monitor-page">
  <header class="mon-top">
    <div class="mon-top-left">
      <button type="button" class="btn btn-sm" id="toggle-sidebar-btn" title="展开/收起左侧目录">☰</button>
      <a class="back" href="/">← 首页</a>
      <span class="name">${escHtml(name)}</span>
    </div>
    <div class="mon-top-right">
      <span class="badge ${pid ? "" : "down"}" id="ws-status" title="${escHtml(briefTitle)}">${pid ? `实时连接中… · :${port}` : `○ 实例未运行 · :${port}`}</span>
      <button type="button" class="btn btn-sm" id="seq-refresh">刷新</button>
      <a class="btn primary btn-sm" id="open-blueprint-ext" href="/instance/${encoded}/" target="_blank" rel="noopener noreferrer" title="在新标签页全屏打开当前蓝图">独立打开 ↗</a>
      <button type="button" class="btn btn-sm" id="toggle-inspector-btn" title="展开/收起右侧对话面板">对话 ▸</button>
    </div>
  </header>

  <main class="mon-body" id="mon-body">
    <aside class="chat-sidebar" id="chat-sidebar"></aside>
    <section class="blueprint-pane" id="blueprint-pane">
      <iframe class="blueprint-frame" id="blueprint-frame" title="蓝图视图"></iframe>
    </section>
    <section class="inspector-pane" id="inspector-pane">
      <div class="inspector-head">
        <div class="inspector-head-top">
          <div class="inspector-title-wrap" id="inspector-title-wrap">
            <div class="inspector-title" id="inspector-title">选择左侧分组</div>
            <div class="title-popover" id="inspector-title-popover" hidden></div>
          </div>
          <div class="mon-tabs" id="mon-tabs" title="切换右侧视图">
            <button type="button" class="mon-tab active" data-pane="detail">对话详情</button>
            <button type="button" class="mon-tab" data-pane="usage">Token 消耗</button>
          </div>
        </div>
        <div class="inspector-head-sub">
          <div class="inspector-sub" id="inspector-sub"></div>
          <a class="enter-group-btn" id="enter-group-btn" href="#" target="_blank" rel="noopener noreferrer" hidden>独立打开 ↗</a>
        </div>
      </div>
      <div class="inspector-body">
        <section class="flow-pane" id="flow-pane">
          <div class="flow-body" id="flow-body"></div>
        </section>
        <div class="chat-main" id="chat-main" hidden>
          <div class="chat-feed" id="chat-feed"></div>
        </div>
        <section class="usage-pane" id="usage-pane" hidden></section>
      </div>
      <form class="chat-compose" id="chat-compose" hidden>
        <textarea id="chat-compose-input" rows="3" placeholder="直接向当前分组发送指令…（可用 @角色名 指定成员；Enter 发送，Shift+Enter 换行）"></textarea>
        <div class="chat-compose-side">
          <button type="button" class="detail-toggle-btn" id="copy-context-btn" title="复制当前分组上下文（嵌入 agy 时同步发送到宿主）">复制上下文</button>
          <button type="button" class="detail-toggle-btn" id="detail-view-toggle">展示详情</button>
          <button type="submit" class="btn primary btn-sm" id="chat-compose-submit">发送</button>
        </div>
      </form>
    </section>
  </main>

  <script id="monitor-data" type="application/json">${safeJsonScript(payload)}</script>
  <script type="module">
    const data = JSON.parse(document.getElementById("monitor-data").textContent || "{}");

    const sidebarEl = document.getElementById("chat-sidebar");
    const inspectorTitleWrapEl = document.getElementById("inspector-title-wrap");
    const inspectorTitleEl = document.getElementById("inspector-title");
    const inspectorTitlePopoverEl = document.getElementById("inspector-title-popover");
    const inspectorSubEl = document.getElementById("inspector-sub");
    const enterGroupBtnEl = document.getElementById("enter-group-btn");
    if (inspectorTitleWrapEl && inspectorTitlePopoverEl) {
      inspectorTitleWrapEl.addEventListener("mouseenter", () => {
        if (inspectorTitlePopoverEl.textContent.trim()) inspectorTitlePopoverEl.hidden = false;
      });
      inspectorTitleWrapEl.addEventListener("mouseleave", () => {
        inspectorTitlePopoverEl.hidden = true;
      });
    }
    const flowBodyEl = document.getElementById("flow-body");
    const feedEl = document.getElementById("chat-feed");
    const composeFormEl = document.getElementById("chat-compose");
    const composeInputEl = document.getElementById("chat-compose-input");
    const composeSubmitEl = document.getElementById("chat-compose-submit");
    const copyContextBtn = document.getElementById("copy-context-btn");
    const detailToggleBtn = document.getElementById("detail-view-toggle");
    const wsStatusEl = document.getElementById("ws-status");
    const refreshBtn = document.getElementById("seq-refresh");
    const monBodyEl = document.getElementById("mon-body");
    const flowPaneEl = document.getElementById("flow-pane");
    const chatMainEl = document.getElementById("chat-main");
    const usagePaneEl = document.getElementById("usage-pane");
    const tabsEl = document.getElementById("mon-tabs");
    const blueprintFrameEl = document.getElementById("blueprint-frame");
    const openBlueprintExtEl = document.getElementById("open-blueprint-ext");
    const toggleSidebarBtn = document.getElementById("toggle-sidebar-btn");
    const toggleInspectorBtn = document.getElementById("toggle-inspector-btn");

    let liveState = data.live || { groups: [], folders: [], profiles: [], usageSummary: null };
    const initTab = new URLSearchParams(location.search).get("tab");
    const DETAIL_VIEW_KEY = "bobber:detail-view:" + (data.encodedName || data.name || "default");
    const COLLAPSED_FOLDERS_KEY = "bobber:collapsed-folders:" + (data.encodedName || data.name || "default");
    let savedDetailView = null;
    try {
      const v = localStorage.getItem(DETAIL_VIEW_KEY);
      if (v === "chat" || v === "flow") savedDetailView = v;
    } catch {}
    let collapsedFolders = new Set();
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS_KEY) || "[]");
      if (Array.isArray(raw)) collapsedFolders = new Set(raw.map(String));
    } catch {}
    function saveCollapsedFolders() {
      try { localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify([...collapsedFolders])); } catch {}
    }
    let inspectorMode = initTab === "usage" ? "usage" : "detail";
    let detailView = initTab === "chat" ? "chat" : (initTab === "flow" ? "flow" : (savedDetailView || "chat"));
    let selectedGroupId = new URLSearchParams(location.search).get("group") || null;
    let isOverviewSelected = !selectedGroupId && new URLSearchParams(location.search).get("view") === "overview";
    let sidebarQuery = "";
    let showArchived = false;
    let draggingGroupId = null;
    let highlightRunId = null;
    let currentBlueprintSrc = "";
    let feedPinnedToBottom = true;
    let flowPinnedToBottom = true;
    let programScrollingFeed = false;
    let programScrollingFlow = false;

    if (toggleSidebarBtn && monBodyEl) {
      toggleSidebarBtn.addEventListener("click", () => {
        monBodyEl.classList.toggle("hide-sidebar");
      });
    }
    if (toggleInspectorBtn && monBodyEl) {
      toggleInspectorBtn.addEventListener("click", () => {
        const hidden = monBodyEl.classList.toggle("hide-inspector");
        toggleInspectorBtn.textContent = hidden ? "◂ 对话" : "对话 ▸";
      });
    }
    if (composeInputEl && composeFormEl) {
      composeInputEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
          ev.preventDefault();
          composeFormEl.requestSubmit();
        }
      });
    }

    function syncBlueprintFrame(group) {
      const base = "/instance/" + data.encodedName + "/";
      let extHref = base;
      let embedSrc = base + "?embed=1";
      if (!isOverviewSelected && group && !group.isUngrouped && group.id) {
        let qs = "group=" + encodeURIComponent(group.id);
        if (group.folderId) qs += "&folder=" + encodeURIComponent(group.folderId);
        extHref = base + "?" + qs;
        embedSrc = base + "?" + qs + "&embed=1";
      }
      if (openBlueprintExtEl) openBlueprintExtEl.href = extHref;
      if (blueprintFrameEl && currentBlueprintSrc !== embedSrc) {
        currentBlueprintSrc = embedSrc;
        blueprintFrameEl.src = embedSrc;
      }
    }

    function scrollElToBottom(el, setProgramFlag) {
      if (!el) return;
      const run = () => {
        setProgramFlag(true);
        el.scrollTop = el.scrollHeight;
        requestAnimationFrame(() => setProgramFlag(false));
      };
      run();
      requestAnimationFrame(run);
    }

    if (feedEl) {
      feedEl.addEventListener("scroll", () => {
        if (programScrollingFeed) return;
        feedPinnedToBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight <= 40;
      }, { passive: true });
    }
    if (flowBodyEl) {
      flowBodyEl.addEventListener("scroll", () => {
        if (programScrollingFlow) return;
        flowPinnedToBottom = flowBodyEl.scrollHeight - flowBodyEl.scrollTop - flowBodyEl.clientHeight <= 40;
      }, { passive: true });
    }

    function fmtTok(n) {
      const v = Number(n || 0);
      if (v >= 1000000) return (v / 1000000).toFixed(2) + "M";
      if (v >= 1000) return (v / 1000).toFixed(1) + "k";
      return String(v);
    }

    function applyPanes() {
      if (sidebarEl) sidebarEl.hidden = false;
      if (flowPaneEl) flowPaneEl.hidden = !(inspectorMode === "detail" && detailView === "flow");
      if (chatMainEl) chatMainEl.hidden = !(inspectorMode === "detail" && detailView === "chat");
      if (usagePaneEl) usagePaneEl.hidden = inspectorMode !== "usage";
      if (tabsEl) {
        tabsEl.querySelectorAll(".mon-tab").forEach((b) => {
          const k = b.dataset.pane;
          b.classList.toggle("active", k === inspectorMode);
        });
      }
      if (detailToggleBtn) {
        detailToggleBtn.textContent = detailView === "flow" ? "展示详情" : "展示缩略";
      }
      if (inspectorMode === "usage") renderUsagePane();
      updateComposeVisibility();
      if (inspectorMode === "detail" && detailView === "flow" && flowBodyEl && flowPinnedToBottom) {
        scrollElToBottom(flowBodyEl, (v) => { programScrollingFlow = v; });
      } else if (inspectorMode === "detail" && detailView === "chat" && feedEl && !highlightRunId && feedPinnedToBottom) {
        scrollElToBottom(feedEl, (v) => { programScrollingFeed = v; });
      }
    }

    if (tabsEl) {
      tabsEl.addEventListener("click", (e) => {
        const btn = e.target.closest(".mon-tab");
        const key = btn && btn.dataset.pane;
        if (!key || !["detail", "usage"].includes(key)) return;
        inspectorMode = key;
        applyPanes();
      });
    }
    if (detailToggleBtn) {
      detailToggleBtn.addEventListener("click", () => {
        detailView = detailView === "flow" ? "chat" : "flow";
        inspectorMode = "detail";
        try {
          localStorage.setItem(DETAIL_VIEW_KEY, detailView);
        } catch {}
        applyPanes();
      });
    }
    let currentGroup = null;
    function updateComposeVisibility() {
      if (!composeFormEl) return;
      const showBar = inspectorMode !== "usage" && !!currentGroup;
      composeFormEl.hidden = !showBar;
      const canSend =
        showBar &&
        !String(currentGroup.id || "").startsWith("__bubble_") &&
        !currentGroup.isUngrouped &&
        !currentGroup.archived &&
        !currentGroup.retired;
      if (composeInputEl) {
        composeInputEl.disabled = !canSend;
        composeInputEl.placeholder = canSend
          ? "直接向当前分组发送指令…（Enter 发送，Shift+Enter 换行）"
          : "当前选中项不可直接发送指令";
      }
      if (composeSubmitEl) composeSubmitEl.disabled = !canSend;
    }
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

    const USER_ROLE = data.userRole || "";
    function displayActor(actor) {
      const raw = String(actor || "");
      if (raw === "user" || raw.startsWith("user:")) return USER_ROLE || "user";
      const s = raw.startsWith("agent:") ? raw.slice(6) : raw;
      const m = /^([a-zA-Z][\\w-]*)-\\d+$/.exec(s);
      return m ? m[1] : s;
    }

    function appendTextWithMentions(el, text) {
      const str = String(text || "");
      const re = /(@[a-zA-Z][\\w-]*)/g;
      let last = 0;
      let m;
      while ((m = re.exec(str)) !== null) {
        if (m.index > last) el.appendChild(document.createTextNode(str.slice(last, m.index)));
        const tag = document.createElement("span");
        tag.className = "mention-tag";
        tag.textContent = m[1];
        el.appendChild(tag);
        last = re.lastIndex;
      }
      if (last < str.length) el.appendChild(document.createTextNode(str.slice(last)));
    }

    function roleStyle(actor) {
      const name = actor.startsWith("agent:") ? actor.slice(6) : actor;
      const prefix = name.split("-")[0];
      return ROLE_COLORS[prefix] || ["#f1f5f9", "#334155", "#cbd5e1"];
    }

    function fmtTime(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return ts;
      const pad = (n) => String(n).padStart(2, "0");
      return pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    function setGroupUrl(gid) {
      try {
        const u = new URL(location.href);
        if (gid) u.searchParams.set("group", gid);
        else u.searchParams.delete("group");
        history.replaceState(null, "", u);
      } catch {}
    }

    function openDetailModal(info) {
      let ov = document.getElementById("detail-modal");
      if (!ov) {
        ov = document.createElement("div");
        ov.id = "detail-modal";
        ov.className = "detail-modal";
        ov.hidden = true;
        ov.innerHTML = '<div class="detail-card"><div class="detail-head"><span class="detail-title"></span><button type="button" class="detail-close">×</button></div><div class="detail-body md-body"></div></div>';
        (document.getElementById("inspector-pane") || document.body).appendChild(ov);
        const close = () => { ov.hidden = true; };
        ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
        ov.querySelector(".detail-close").addEventListener("click", close);
        document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
      }
      ov.querySelector(".detail-title").textContent = info.title || "";
      const body = ov.querySelector(".detail-body");
      body.innerHTML = "";
      for (const sec of info.sections || []) {
        if (!sec.text) continue;
        if (sec.label) {
          const lb = document.createElement("div");
          lb.className = "detail-label";
          lb.textContent = sec.label;
          body.appendChild(lb);
        }
        const box = document.createElement("div");
        box.innerHTML = renderMarkdown(sec.text);
        body.appendChild(box);
      }
      ov.hidden = false;
    }

    function makeExpandBtn(onClick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "msg-toggle";
      btn.textContent = "...展开";
      btn.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
      return btn;
    }

    function renderDecisionRow(m) {
      const row = document.createElement("div");
      row.className = "msg-row agent decision-row";
      row.setAttribute("data-msg-id", String(m.id));
      const meta = document.createElement("div");
      meta.className = "msg-meta";
      const pill = document.createElement("span");
      pill.className = "role-pill";
      pill.style.background = "#f1f5f9";
      pill.style.color = "#334155";
      pill.style.borderColor = "#cbd5e1";
      pill.textContent = m.from;
      meta.appendChild(pill);
      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";
      let action = "";
      if (m.to === "stop") action = "结束本轮";
      else if (m.to === "user") action = "交付给 @" + (USER_ROLE || "user") + "（等你回复）";
      else if (m.to === "super") action = "升级给 super";
      else if (m.to.startsWith("agent:")) action = "交付给 @" + displayActor(m.to);
      else action = "→ " + m.to;
      const reason = (m.reason || "").trim();
      const instr = m.from === "super" ? (m.content || "").trim() : "";
      const text = document.createElement("div");
      text.className = "decision-text";
      text.textContent = action + (reason ? " · " + reason : "") + (instr ? " · 指令: " + instr : "");
      bubble.appendChild(text);
      const btnWrap = document.createElement("div");
      btnWrap.hidden = true;
      btnWrap.appendChild(makeExpandBtn(() => openDetailModal({
        title: m.from + " · " + action,
        sections: [{ label: "判断依据", text: reason }, { label: "指令", text: instr }],
      })));
      bubble.appendChild(btnWrap);
      requestAnimationFrame(() => {
        if (text.scrollHeight > text.clientHeight + 1) btnWrap.hidden = false;
      });
      row.append(meta, bubble);
      return row;
    }

    function renderThinkingRow(lane) {
      const step = lane && Array.isArray(lane.steps)
        ? lane.steps.slice().reverse().find((s) => s.type === "node" && s.current)
        : null;
      if (!step) return null;
      const row = document.createElement("div");
      row.className = "msg-row agent thinking-row";
      row.setAttribute("data-run-id", String(lane.runId));
      const meta = document.createElement("div");
      meta.className = "msg-meta";
      const pill = document.createElement("span");
      pill.className = "role-pill pulse" + (step.ghost ? " ghost" : "");
      const [bg, fg, bd] = nodeColors(step.kind, step.actor);
      pill.style.background = bg;
      pill.style.color = fg;
      pill.style.borderColor = bd;
      pill.textContent = step.kind === "agent" ? displayActor(step.actor) : step.actor;
      meta.appendChild(pill);
      if (step.ts) {
        const timeSpan = document.createElement("span");
        timeSpan.textContent = fmtTime(step.ts);
        meta.appendChild(timeSpan);
      }
      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";
      bubble.textContent = step.ghost ? "等待路由决策中…" : "思考处理中…";
      row.append(meta, bubble);
      return row;
    }

    function renderSystemLine(m) {
      const div = document.createElement("div");
      div.className = "sys-line";
      let actionText = "";
      if (m.from === "system" && m.to === "stop") {
        actionText = "daemon 重启，本轮已中断";
      } else if (m.to === "stop") {
        actionText = m.from + " 结束本轮";
      } else if (m.to === "user") {
        actionText = m.from + " 交付给 @" + (USER_ROLE || "user") + "（等你回复）";
      } else if (m.to === "super") {
        actionText = m.from + " 升级给 super";
      } else if (m.to.startsWith("agent:")) {
        actionText = m.from + " 交付给 @" + displayActor(m.to);
      } else {
        actionText = m.from + " → " + m.to;
      }
      div.textContent = actionText;
      return div;
    }

${MONITOR_MD_JS}

    function renderBubble(m, isInbound) {
      const isUser = String(m.from || "").startsWith("user:");
      const row = document.createElement("div");
      row.className = "msg-row " + (isInbound ? "inbound" : "agent") + (isUser ? " user-right" : (isInbound ? " left" : ""));
      row.setAttribute("data-msg-id", String(m.id));

      const meta = document.createElement("div");
      meta.className = "msg-meta";
      const pill = document.createElement("span");
      pill.className = "role-pill";
      if (isInbound) {
        pill.style.background = "#dbeafe";
        pill.style.color = "#1e40af";
        pill.textContent = isUser ? "@" + displayActor(m.from) : m.from;
        pill.title = m.from;
      } else {
        const [bg, fg, bd] = roleStyle(m.from);
        pill.style.background = bg;
        pill.style.color = fg;
        pill.style.borderColor = bd;
        pill.textContent = m.from.startsWith("agent:") ? displayActor(m.from) : m.from;
        pill.title = m.from.startsWith("agent:") ? m.from.slice(6) : m.from;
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

      const fullText = cleanedContent || summary || "(empty)";
      const bodyEl = document.createElement("div");
      bodyEl.className = "msg-body md-body";
      bodyEl.innerHTML = renderMarkdown(fullText);
      bubble.appendChild(bodyEl);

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
        await showSidebarModal({ title: "提示", message: json.error || "操作失败 (HTTP " + res.status + ")", showCancel: false });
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
      const g = isOverviewSelected ? null : (groups.find((x) => x.id === selectedGroupId) || groups[0] || null);
      syncBlueprintFrame(g);

      if (!feedEl) return;

      if (!g) {
        currentGroup = null;
        if (inspectorTitleEl) inspectorTitleEl.textContent = isOverviewSelected ? "全部总览" : "选择左侧分组";
        if (inspectorTitlePopoverEl) { inspectorTitlePopoverEl.replaceChildren(); inspectorTitlePopoverEl.hidden = true; }
        if (inspectorSubEl) inspectorSubEl.textContent = isOverviewSelected ? "在左侧选择一个分组即可进入群聊" : "";
        if (enterGroupBtnEl) enterGroupBtnEl.hidden = true;
        updateComposeVisibility();
        const empty = document.createElement("div");
        empty.className = "placeholder";
        empty.textContent = isOverviewSelected
          ? "当前展示全部总览 · 点击左侧任意分组可查看群聊与流程"
          : "暂无运行消息记录 · 发送请求或触发事件后将实时展示";
        feedEl.replaceChildren(empty);
        renderFlow(null);
        return;
      }
      currentGroup = g;

      const subMeta =
        g.runCount + " 轮 · " + g.hopCount + " 条 · " + g.duration + (g.tokenTotal > 0 ? " · " + (g.tokenEstimated ? "~" : "") + fmtTok(g.tokenTotal) + " tok" : "");
      const fullTitleText = g.isUngrouped ? "其他 · 未分组消息" : g.label;
      if (inspectorTitleEl) {
        inspectorTitleEl.textContent = fullTitleText;
      }
      if (inspectorTitlePopoverEl) {
        inspectorTitlePopoverEl.replaceChildren();
        const tDiv = document.createElement("div");
        tDiv.textContent = fullTitleText;
        inspectorTitlePopoverEl.appendChild(tDiv);
        const metaParts = [];
        if (!g.isUngrouped && g.id) metaParts.push("group: " + g.id);
        if (g.folderId) metaParts.push("folder: " + g.folderId);
        if (metaParts.length) {
          const mDiv = document.createElement("div");
          mDiv.className = "title-popover-meta";
          mDiv.textContent = metaParts.join(" · ");
          inspectorTitlePopoverEl.appendChild(mDiv);
        }
      }
      if (inspectorSubEl) {
        inspectorSubEl.textContent = subMeta;
      }
      if (enterGroupBtnEl) {
        if (!g.isUngrouped && g.id) {
          let href = "/instance/" + data.encodedName + "/?group=" + encodeURIComponent(g.id);
          if (g.folderId) href += "&folder=" + encodeURIComponent(g.folderId);
          enterGroupBtnEl.href = href;
          enterGroupBtnEl.hidden = false;
        } else {
          enterGroupBtnEl.hidden = true;
        }
      }
      updateComposeVisibility();

      const lanesRes = buildLanes(g);
      const laneByRun = new Map(lanesRes.lanes.map((l) => [l.runId, l]));
      const runningRunKey = lanesRes.lanes.filter((l) => l.status === "running").map((l) => l.runId).join(",");

      const prevChatGroup = feedEl.getAttribute("data-group");
      const chatGroupChanged = prevChatGroup !== String(g.id);
      if (chatGroupChanged) feedPinnedToBottom = true;
      const feedSig = String(g.id) + ":" + (g.messages ? g.messages.length : 0) + ":" + (g.lastTs || "") + ":" + expandedMsgs.size + ":" + (highlightRunId || "") + ":" + runningRunKey;
      if (feedEl.getAttribute("data-sig") !== feedSig) {
        const prevFeedScrollTop = feedEl.scrollTop;
        const shouldPin = chatGroupChanged || feedPinnedToBottom;
        const nodes = [];
        let lastRunId = null;
        const appendThinkingIfRunning = (rid) => {
          if (rid === null || rid === undefined) return;
          const lane = laneByRun.get(rid);
          if (lane && lane.status === "running") {
            const tr = renderThinkingRow(lane);
            if (tr) nodes.push(tr);
          }
        };
        for (const m of g.messages || []) {
          if (m.from === "router" || m.from === "super") continue;
          if (m.runId !== null && m.runId !== lastRunId) {
            appendThinkingIfRunning(lastRunId);
            lastRunId = m.runId;
            const div = document.createElement("div");
            div.className = "run-divider" + (highlightRunId === m.runId ? " highlight" : "");
            div.setAttribute("data-run-id", String(m.runId));
            div.textContent = "Run #" + m.runId + " · " + fmtTime(m.ts);
            nodes.push(div);
          }
          if (m.from === "system") {
            nodes.push(renderSystemLine(m));
          } else if (m.from.startsWith("agent:")) {
            nodes.push(renderBubble(m, false));
          } else {
            nodes.push(renderBubble(m, true));
          }
        }
        appendThinkingIfRunning(lastRunId);
        if (!nodes.length) {
          const empty = document.createElement("div");
          empty.className = "placeholder";
          empty.textContent = "该分组暂无消息记录 · 可在下方输入框直接发送指令启动";
          nodes.push(empty);
        }
        feedEl.setAttribute("data-group", String(g.id));
        feedEl.setAttribute("data-sig", feedSig);
        feedEl.replaceChildren(...nodes);
        if (shouldPin && !highlightRunId) {
          scrollElToBottom(feedEl, (v) => { programScrollingFeed = v; });
        } else if (!chatGroupChanged) {
          feedEl.scrollTop = prevFeedScrollTop;
        }
      }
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
            actor: (first.from === "user" || first.from.startsWith("user:")) ? "@" + displayActor(first.from) : first.from,
            ts: first.ts,
            summary: sum,
            msgId: first.id,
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
            } else if (m.to === "user") {
              if (steps.length) steps.push({ type: "edge", reason: reasonText, ts: m.ts });
              steps.push({
                type: "node",
                kind: "source",
                actor: "@" + (USER_ROLE || "user"),
                ts: m.ts,
                summary: "",
                waiting: false,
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
              target.msgId = m.id;
              target.doneTs = m.ts;
            } else {
              steps.push({
                type: "node",
                kind: "agent",
                actor,
                ts: m.ts,
                summary: sum,
                msgId: m.id,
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
        } else if (last.to !== "stop" && last.to !== "bubble" && last.to !== "user") {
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

        const pathActors = steps.filter((s) => s.type === "node").map((s) => (s.kind === "agent" ? displayActor(s.actor) : s.actor));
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
        if (typeof a.runId === "number" && typeof b.runId === "number") return a.runId - b.runId;
        return a.lastMs - b.lastMs;
      });
      return { total: lanes.length, runningCount, lanes };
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
        nameEl.textContent = s.kind === "agent" ? displayActor(s.actor) : s.actor;
        nameEl.style.cursor = "pointer";
        nameEl.title = "点击查看对应对话";
        nameEl.addEventListener("click", () => {
          highlightRunId = lane.runId;
          inspectorMode = "detail";
          detailView = "chat";
          applyPanes();
          renderSelectedGroup();
          let target = s.msgId ? feedEl && feedEl.querySelector('[data-msg-id="' + s.msgId + '"]') : null;
          if (!target) target = feedEl && feedEl.querySelector('[data-run-id="' + lane.runId + '"]');
          if (target) {
            target.scrollIntoView({ block: "center" });
            const hl = target.querySelector(".msg-bubble") || target;
            hl.classList.remove("anchor-flash");
            void hl.offsetWidth;
            hl.classList.add("anchor-flash");
          }
        });

        nodeRow.append(nameEl);
        const nodeTime = s.doneTs || s.ts;
        if (nodeTime) {
          const timeEl = document.createElement("span");
          timeEl.className = "flow-time";
          timeEl.textContent = fmtTime(nodeTime);
          nodeRow.append(timeEl);
        }
        detail.appendChild(nodeRow);
      }

      return detail;
    }

    function renderFlow(g) {
      if (!flowBodyEl) return;
      const flowSig = g ? String(g.id) + ":" + (g.messages ? g.messages.length : 0) + ":" + (g.lastTs || "") + ":" + (g.retired ? 1 : 0) : "empty";
      if (flowBodyEl.getAttribute("data-sig") === flowSig) return;
      const res = buildLanes(g);

      const lanes = res.lanes;
      if (!lanes.length) {
        const empty = document.createElement("div");
        empty.className = "placeholder";
        empty.style.margin = "14px";
        empty.textContent = "该执行组暂无可展示的 Run";
        flowBodyEl.replaceChildren(empty);
        return;
      }

      const prevScrollGroup = flowBodyEl.getAttribute("data-group");
      const flowGroupChanged = prevScrollGroup !== String(g.id);
      if (flowGroupChanged) flowPinnedToBottom = true;
      const shouldPinFlow = flowGroupChanged || flowPinnedToBottom;
      const pageItems = lanes;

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

        top.append(left, right);
        item.append(top, buildFlowStepsEl(lane));

        list.appendChild(item);
      }

      flowBodyEl.setAttribute("data-group", String(g.id));
      flowBodyEl.setAttribute("data-sig", flowSig);
      flowBodyEl.replaceChildren(list);
      if (shouldPinFlow) scrollElToBottom(flowBodyEl, (v) => { programScrollingFlow = v; });
    }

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

    function fitFolderRows() {}
    window.addEventListener("resize", fitFolderRows);

    function showSidebarModal(opts) {
      return new Promise((resolve) => {
        const host = sidebarEl || document.body;
        const old = document.getElementById("sidebar-modal-backdrop");
        if (old) old.remove();
        const backdrop = document.createElement("div");
        backdrop.id = "sidebar-modal-backdrop";
        backdrop.className = "sidebar-modal-backdrop";
        if (host === document.body) backdrop.style.position = "fixed";

        const box = document.createElement("div");
        box.className = "sidebar-modal";

        if (opts.title) {
          const t = document.createElement("div");
          t.className = "sidebar-modal-title";
          t.textContent = opts.title;
          box.appendChild(t);
        }
        if (opts.message) {
          const m = document.createElement("div");
          m.className = "sidebar-modal-text";
          m.textContent = opts.message;
          box.appendChild(m);
        }

        let inputEl = null;
        if (opts.input !== undefined) {
          inputEl = document.createElement("input");
          inputEl.type = "text";
          inputEl.className = "sidebar-modal-input";
          inputEl.value = opts.input || "";
          if (opts.placeholder) inputEl.placeholder = opts.placeholder;
          box.appendChild(inputEl);
        }

        const fieldEls = {};
        if (Array.isArray(opts.fields)) {
          for (const f of opts.fields) {
            if (f.type === "shape") {
              const row = document.createElement("div");
              row.className = "tag-shape-row";
              const holder = { value: f.value || "" };
              const btns = [];
              const syncActive = () => {
                btns.forEach(({ key, btn }) => btn.classList.toggle("active", holder.value === key));
              };
              for (const s of GROUP_TAG_SHAPES) {
                const b = document.createElement("button");
                b.type = "button";
                b.className = "tag-shape-btn" + (holder.value === s.key ? " active" : "");
                b.title = s.label;
                b.appendChild(makeShapeIcon(s.key, 14));
                b.addEventListener("click", () => {
                  holder.value = holder.value === s.key ? "" : s.key;
                  syncActive();
                });
                btns.push({ key: s.key, btn: b });
                row.appendChild(b);
              }
              const clr = document.createElement("button");
              clr.type = "button";
              clr.className = "mini-btn";
              clr.textContent = "无";
              clr.addEventListener("click", () => {
                holder.value = "";
                syncActive();
              });
              row.appendChild(clr);
              fieldEls[f.name] = holder;
              box.appendChild(row);
            } else if (f.type === "select") {
              const sel = document.createElement("select");
              sel.className = "sidebar-modal-input";
              for (const o of f.options || []) {
                const opt = document.createElement("option");
                opt.value = o.value;
                opt.textContent = o.label;
                if (o.value === f.value) opt.selected = true;
                sel.appendChild(opt);
              }
              fieldEls[f.name] = sel;
              box.appendChild(sel);
            } else {
              const inp = document.createElement("input");
              inp.type = "text";
              inp.className = "sidebar-modal-input";
              inp.value = f.value || "";
              if (f.placeholder) inp.placeholder = f.placeholder;
              fieldEls[f.name] = inp;
              if (!inputEl) inputEl = inp;
              box.appendChild(inp);
            }
          }
        }

        const acts = document.createElement("div");
        acts.className = "sidebar-modal-actions";
        const hasFields = Array.isArray(opts.fields) && opts.fields.length > 0;
        const readResult = () => {
          if (hasFields) {
            const out = {};
            for (const [k, el] of Object.entries(fieldEls)) out[k] = el.value;
            return out;
          }
          return inputEl ? inputEl.value : true;
        };
        const cancelResult = () => (hasFields || inputEl ? null : false);
        const finish = (val) => {
          backdrop.remove();
          document.removeEventListener("keydown", onKey, true);
          resolve(val);
        };
        const onKey = (ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            finish(cancelResult());
          } else if (ev.key === "Enter" && !ev.isComposing) {
            ev.preventDefault();
            finish(readResult());
          }
        };

        if (opts.showCancel !== false) {
          const cBtn = document.createElement("button");
          cBtn.type = "button";
          cBtn.className = "mini-btn";
          cBtn.textContent = opts.cancelText || "取消";
          cBtn.addEventListener("click", () => finish(cancelResult()));
          acts.appendChild(cBtn);
        }

        const okBtn = document.createElement("button");
        okBtn.type = "button";
        okBtn.className = "mini-btn " + (opts.danger ? "danger" : "primary");
        okBtn.textContent = opts.confirmText || "确定";
        okBtn.addEventListener("click", () => finish(readResult()));
        acts.appendChild(okBtn);
        box.appendChild(acts);
        backdrop.appendChild(box);
        backdrop.addEventListener("click", (ev) => {
          if (ev.target === backdrop) finish(cancelResult());
        });
        document.addEventListener("keydown", onKey, true);
        host.appendChild(backdrop);
        if (inputEl) {
          inputEl.focus();
          inputEl.select();
        } else {
          okBtn.focus();
        }
      });
    }

    const GROUP_TAG_SHAPES = [
      { key: "circle", label: "红色", color: "#ef4444", bg: "rgba(239, 68, 68, 0.08)", hoverBg: "rgba(239, 68, 68, 0.14)", activeBg: "rgba(239, 68, 68, 0.13)" },
      { key: "star", label: "橙色", color: "#f59e0b", bg: "rgba(245, 158, 11, 0.09)", hoverBg: "rgba(245, 158, 11, 0.16)", activeBg: "rgba(245, 158, 11, 0.14)" },
      { key: "triangle", label: "绿色", color: "#10b981", bg: "rgba(16, 185, 129, 0.08)", hoverBg: "rgba(16, 185, 129, 0.15)", activeBg: "rgba(16, 185, 129, 0.13)" },
      { key: "square", label: "蓝色", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.10)", hoverBg: "rgba(56, 189, 248, 0.18)", activeBg: "rgba(56, 189, 248, 0.16)" },
      { key: "diamond", label: "紫色", color: "#8b5cf6", bg: "rgba(139, 92, 246, 0.08)", hoverBg: "rgba(139, 92, 246, 0.15)", activeBg: "rgba(139, 92, 246, 0.13)" },
    ];
    const GROUP_TAG_MAP = new Map(GROUP_TAG_SHAPES.map((s) => [s.key, s]));

    function setBadgeCount(el, n) {
      el.textContent = n > 99 ? "99+" : String(n);
    }

    function makeShapeIcon(key, size) {
      const spec = GROUP_TAG_MAP.get(key);
      if (!spec) return null;
      const d = size ? Math.max(6, Math.round(size * 0.58)) : 7;
      const dot = document.createElement("span");
      dot.className = "group-tag-dot";
      dot.title = spec.label;
      dot.style.width = d + "px";
      dot.style.height = d + "px";
      dot.style.background = spec.color;
      return dot;
    }

    function openConfirmPopover(anchor, message, confirmLabel, onConfirm, confirmCls) {
      const old = document.getElementById("confirm-popover");
      if (old) old.remove();
      const pop = document.createElement("div");
      pop.id = "confirm-popover";
      pop.className = "confirm-popover";
      const txt = document.createElement("div");
      txt.className = "confirm-popover-text";
      txt.textContent = message;
      const acts = document.createElement("div");
      acts.className = "confirm-popover-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "mini-btn";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        pop.remove();
      });
      const okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "mini-btn " + (confirmCls || "danger");
      okBtn.textContent = confirmLabel || "确认";
      okBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        pop.remove();
        await onConfirm();
      });
      acts.append(cancelBtn, okBtn);
      pop.append(txt, acts);
      document.body.appendChild(pop);
      const r = anchor.getBoundingClientRect();
      const topPos = r.bottom + 6 + pop.offsetHeight > window.innerHeight - 8 ? Math.max(8, r.top - pop.offsetHeight - 6) : r.bottom + 6;
      pop.style.top = topPos + "px";
      pop.style.left = Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth)) + "px";
      const close = (ev) => {
        if (pop.contains(ev.target)) return;
        pop.remove();
        document.removeEventListener("click", close, true);
      };
      setTimeout(() => document.addEventListener("click", close, true), 0);
    }

    function openCardMenu(anchorOrEv, items) {
      const old = document.getElementById("card-menu");
      if (old) old.remove();
      const menu = document.createElement("div");
      menu.id = "card-menu";
      menu.className = "card-menu";
      let focusInput = null;
      for (const it of items) {
        if (it.type === "sep") {
          const sep = document.createElement("div");
          sep.className = "card-menu-sep";
          menu.appendChild(sep);
          continue;
        }
        if (it.type === "input") {
          const row = document.createElement("div");
          row.className = "card-menu-input-row";
          const inp = document.createElement("input");
          inp.type = "text";
          inp.className = "card-menu-input";
          inp.value = it.value || "";
          if (it.placeholder) inp.placeholder = it.placeholder;
          const saveBtn = document.createElement("button");
          saveBtn.type = "button";
          saveBtn.className = "mini-btn primary";
          saveBtn.textContent = "保存";
          const submitVal = async () => {
            const v = inp.value.trim();
            menu.remove();
            if (v && v !== (it.value || "")) await it.onSave(v);
          };
          inp.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter" && !ev.isComposing) {
              ev.preventDefault();
              submitVal();
            } else if (ev.key === "Escape") {
              ev.preventDefault();
              menu.remove();
            }
          });
          saveBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            submitVal();
          });
          row.append(inp, saveBtn);
          menu.appendChild(row);
          if (!focusInput) focusInput = inp;
          continue;
        }
        if (it.type === "shapes") {
          const row = document.createElement("div");
          row.className = "tag-shape-row";
          for (const s of GROUP_TAG_SHAPES) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "tag-shape-btn" + (it.value === s.key ? " active" : "");
            b.title = s.label;
            b.appendChild(makeShapeIcon(s.key, 14));
            b.addEventListener("click", async (e) => {
              e.stopPropagation();
              menu.remove();
              await it.onSelect(it.value === s.key ? null : s.key);
            });
            row.appendChild(b);
          }
          const clr = document.createElement("button");
          clr.type = "button";
          clr.className = "mini-btn";
          clr.textContent = "无";
          clr.addEventListener("click", async (e) => {
            e.stopPropagation();
            menu.remove();
            if (it.value) await it.onSelect(null);
          });
          row.appendChild(clr);
          menu.appendChild(row);
          continue;
        }
        const b = document.createElement("button");
        b.type = "button";
        b.className = "card-menu-item" + (it.danger ? " danger" : it.ok ? " ok" : "");
        b.textContent = it.label;
        b.addEventListener("click", async (e) => {
          e.stopPropagation();
          menu.remove();
          await it.fn();
        });
        menu.appendChild(b);
      }
      document.body.appendChild(menu);
      if (anchorOrEv && typeof anchorOrEv.clientX === "number") {
        const topPos = Math.min(window.innerHeight - menu.offsetHeight - 8, anchorOrEv.clientY);
        const leftPos = Math.min(window.innerWidth - menu.offsetWidth - 8, anchorOrEv.clientX);
        menu.style.top = Math.max(8, topPos) + "px";
        menu.style.left = Math.max(8, leftPos) + "px";
      } else {
        const r = anchorOrEv.getBoundingClientRect();
        menu.style.top = (r.bottom + 4) + "px";
        menu.style.left = Math.max(8, r.right - menu.offsetWidth) + "px";
      }
      if (focusInput) {
        focusInput.focus();
        focusInput.select();
      }
      const close = (ev) => {
        if (ev && ev.target instanceof Node && menu.contains(ev.target)) return;
        menu.remove();
        document.removeEventListener("click", close, true);
        document.removeEventListener("contextmenu", close, true);
        window.removeEventListener("blur", close);
        document.removeEventListener("keydown", onKey, true);
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") close();
      };
      setTimeout(() => {
        document.addEventListener("click", close, true);
        document.addEventListener("contextmenu", close, true);
        window.addEventListener("blur", close);
        document.addEventListener("keydown", onKey, true);
      }, 0);
    }

    function renderSidebar() {
      const groups = liveState.groups || [];
      const folders = liveState.folders || [];

      const named = groups.filter((g) => !g.isUngrouped);
      const activeGroups = named.filter((g) => !g.retired && !g.archived);
      const retiredGroups = named.filter((g) => g.retired || g.archived);
      const ungrouped = groups.filter((g) => g.isUngrouped);

      if (!isOverviewSelected && (!selectedGroupId || !groups.some((g) => g.id === selectedGroupId))) {
        const first = activeGroups[0] || retiredGroups[0] || groups[0];
        selectedGroupId = first ? first.id : null;
      }
      if (!isOverviewSelected && selectedGroupId) {
        markGroupDoneSeen(groups.find((g) => g.id === selectedGroupId));
      }

      const prevScrollTop = sidebarEl ? sidebarEl.scrollTop : 0;
      const rootFrag = document.createDocumentFragment();

      // ---- 1. Top Toolbar: Search + Borderless Actions in One Row ----
      const toolbar = document.createElement("div");
      toolbar.className = "sidebar-toolbar";

      const searchInp = document.createElement("input");
      searchInp.type = "search";
      searchInp.className = "sidebar-search";
      searchInp.placeholder = "搜索";
      searchInp.value = sidebarQuery;
      searchInp.addEventListener("input", () => {
        sidebarQuery = searchInp.value;
        const pos = searchInp.selectionStart;
        renderSidebar();
        const nextInp = sidebarEl && sidebarEl.querySelector(".sidebar-search");
        if (nextInp) {
          nextInp.focus();
          if (pos != null) try { nextInp.setSelectionRange(pos, pos); } catch {}
        }
      });
      toolbar.appendChild(searchInp);

      const selGroup = selectedGroupId ? groups.find((g) => g.id === selectedGroupId && !g.isUngrouped) : null;

      const addFolderBtn = document.createElement("button");
      addFolderBtn.type = "button";
      addFolderBtn.className = "mini-btn";
      addFolderBtn.textContent = "+分类";
      addFolderBtn.title = "新建分类";
      addFolderBtn.addEventListener("click", async () => {
        const nameVal = await showSidebarModal({
          title: "新建分类",
          input: "",
          placeholder: "输入新分类名称（如：收件箱 / websdk / portal）",
          confirmText: "创建分类",
        });
        if (nameVal && nameVal.trim()) {
          await postMonitorJson("folders", { action: "create", name: nameVal.trim() });
        }
      });

      const addGroupBtn = document.createElement("button");
      addGroupBtn.type = "button";
      addGroupBtn.className = "mini-btn";
      addGroupBtn.textContent = "+分组";
      addGroupBtn.title = "新建分组";
      addGroupBtn.addEventListener("click", async () => {
        const defaultFolderId = selGroup && selGroup.folderId ? selGroup.folderId : "";
        const res = await showSidebarModal({
          title: "新建分组",
          confirmText: "创建分组",
          fields: [
            { name: "title", placeholder: "分组标题（必填）", value: "" },
            { name: "id", placeholder: "英文短名（可选）", value: "" },
            {
              name: "folderId",
              type: "select",
              value: defaultFolderId,
              options: [{ value: "", label: "默认分类" }, ...folders.map((f) => ({ value: f.id, label: f.name }))],
            },
          ],
        });
        if (res && res.title && res.title.trim()) {
          await postMonitorJson("groups", {
            action: "create",
            title: res.title.trim(),
            id: (res.id || "").trim() || undefined,
            folderId: res.folderId || null,
          });
        }
      });

      toolbar.append(addFolderBtn, addGroupBtn);
      if (retiredGroups.length) {
        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "mini-btn";
        archBtn.textContent = showArchived ? "返回" : "归档";
        archBtn.title = (showArchived ? "返回活跃分组" : "查看已归档分组") + " (" + retiredGroups.length + ")";
        archBtn.addEventListener("click", () => {
          showArchived = !showArchived;
          renderSidebar();
        });
        toolbar.appendChild(archBtn);
      }
      rootFrag.appendChild(toolbar);

      // ---- 3. Vertical Folder + Group Tree ----
      const treeList = document.createElement("div");
      treeList.className = "tree-list";
      const q = sidebarQuery.trim().toLowerCase();
      const matchQuery = (g) => {
        if (!q) return true;
        return String(g.label || "").toLowerCase().includes(q) || String(g.id || "").toLowerCase().includes(q);
      };

      const folderIds = new Set(folders.map((f) => f.id));
      const makeGroupBtn = (g, folderOpts) => {
        const card = document.createElement("div");
        card.className =
          "group-card group-item" +
          (!isOverviewSelected && g.id === selectedGroupId ? " active" : "") +
          (g.retired || g.archived ? " retired" : "");
        card.setAttribute("data-group-id", g.id);
        card.draggable = !g.isUngrouped;
        if (!g.isUngrouped) {
          card.addEventListener("dragstart", (ev) => {
            draggingGroupId = g.id;
            if (ev.dataTransfer) {
              ev.dataTransfer.setData("text/bobber-group", g.id);
              ev.dataTransfer.effectAllowed = "move";
            }
          });
          card.addEventListener("dragend", () => {
            draggingGroupId = null;
            document.querySelectorAll(".group-card.drop-before, .group-card.drop-after").forEach((el) => {
              el.classList.remove("drop-before", "drop-after");
            });
          });
          card.addEventListener("dragover", (ev) => {
            if (!ev.dataTransfer) return;
            if (folderOpts && !(g.retired || g.archived) && ev.dataTransfer.types.includes("text/bobber-group") && draggingGroupId !== g.id) {
              ev.preventDefault();
              const rect = card.getBoundingClientRect();
              const before = ev.clientY < rect.top + rect.height / 2;
              card.classList.toggle("drop-before", before);
              card.classList.toggle("drop-after", !before);
            }
          });
          card.addEventListener("dragleave", () => card.classList.remove("drop-over", "drop-before", "drop-after"));
          card.addEventListener("drop", async (ev) => {
            card.classList.remove("drop-over", "drop-before", "drop-after");
            const gid = ev.dataTransfer && ev.dataTransfer.getData("text/bobber-group");
            if (gid && gid !== g.id && folderOpts && !(g.retired || g.archived)) {
              ev.preventDefault();
              ev.stopPropagation();
              const rect = card.getBoundingClientRect();
              const before = ev.clientY < rect.top + rect.height / 2;
              const baseIds = folderOpts.items.filter((x) => !x.isUngrouped && x.id !== gid).map((x) => x.id);
              const targetIdx = baseIds.indexOf(g.id);
              if (targetIdx === -1) return;
              baseIds.splice(before ? targetIdx : targetIdx + 1, 0, gid);
              const dragged = activeGroups.find((x) => x.id === gid);
              const targetFid = folderOpts.folderId || null;
              const currentFid = dragged && dragged.folderId && folderIds.has(dragged.folderId) ? dragged.folderId : null;
              const payload = currentFid !== targetFid
                ? { action: "reorder", ids: baseIds, groupId: gid, folderId: targetFid }
                : { action: "reorder", ids: baseIds };
              await postMonitorJson("groups", payload);
            }
          });
        }

        const nameRow = document.createElement("div");
        nameRow.className = "group-item-name";
        const titleWrap = document.createElement("span");
        titleWrap.className = "group-item-title-wrap";
        const nameSpan = document.createElement("span");
        nameSpan.className = "group-item-title-text";
        nameSpan.textContent = g.label;
        titleWrap.append(nameSpan);
        card.title = !g.isUngrouped && g.label !== g.id ? g.label + "\\n" + g.id : g.label;
        const lanesRes = buildLanes(g);
        const running = lanesRes.runningCount;
        const seenMs = seenDoneMap[g.id] || 0;
        const unreadDone = g.id === selectedGroupId && !isOverviewSelected
          ? 0
          : lanesRes.lanes.filter((l) => l.status === "done" && l.lastMs > seenMs).length;
        nameRow.append(titleWrap);

        const tagSpec = g.tag ? GROUP_TAG_MAP.get(g.tag) : null;
        if (tagSpec) {
          card.classList.add("has-tag");
          card.style.setProperty("--tag-color", tagSpec.color);
          card.style.setProperty("--tag-bg", tagSpec.bg);
          card.style.setProperty("--tag-hover-bg", tagSpec.hoverBg);
          card.style.setProperty("--tag-active-bg", tagSpec.activeBg);
        }

        if (unreadDone > 0) {
          const badges = document.createElement("span");
          badges.className = "group-item-badges";
          const badge = document.createElement("span");
          badge.className = "badge done-unread-cnt" + (running > 0 ? " running-pulse" : "");
          setBadgeCount(badge, unreadDone);
          badge.title = "未读 " + unreadDone + " 条" + (running > 0 ? " · 进行中 " + running + " 轮" : "");
          badges.append(badge);
          nameRow.append(badges);
        } else if (running > 0) {
          const badges = document.createElement("span");
          badges.className = "group-item-badges";
          const dotSpan = document.createElement("span");
          dotSpan.className = "running-dot";
          dotSpan.title = "进行中 " + running + " 轮";
          badges.append(dotSpan);
          nameRow.append(badges);
        }
        card.append(nameRow);

        if (!g.isUngrouped) {
          card.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const isArch = !!(g.retired || g.archived);
            const items = [
              {
                type: "input",
                value: g.label,
                placeholder: "分组标题",
                onSave: async (nextTitle) => {
                  await postMonitorJson("groups", { action: "rename", groupId: g.id, title: nextTitle });
                },
              },
              {
                type: "shapes",
                value: g.tag || "",
                onSelect: async (nextTag) => {
                  await postMonitorJson("groups", { action: "tag", groupId: g.id, tag: nextTag });
                },
              },
              { type: "sep" },
              {
                label: isArch ? "恢复" : "归档",
                ok: !isArch,
                fn: async () => {
                  await postMonitorJson("groups", { action: "archive", groupId: g.id, archived: !isArch });
                },
              },
            ];
            if (!isArch && g.hopCount === 0) {
              items.push({
                label: "删除",
                danger: true,
                fn: async () => {
                  const ok = await showSidebarModal({
                    title: "删除分组",
                    message: "确定删除分组「" + g.label + "」？",
                    confirmText: "确认删除",
                    danger: true,
                  });
                  if (!ok) return;
                  if (selectedGroupId === g.id) selectedGroupId = null;
                  await postMonitorJson("groups", { action: "delete", groupId: g.id });
                },
              });
            }
            openCardMenu(ev, items);
          });
        }
        card.addEventListener("click", (ev) => {
          if (ev.target.closest("button, select, input")) return;
          isOverviewSelected = false;
          selectedGroupId = g.id;
          highlightRunId = null;
          feedPinnedToBottom = true;
          flowPinnedToBottom = true;
          markGroupDoneSeen(g);
          flowPage = 1;
          setGroupUrl(g.id);
          renderSidebar();
          scrollElToBottom(feedEl, (v) => { programScrollingFeed = v; });
        });
        return card;
      };

      const tagRank = (g) => {
        const idx = GROUP_TAG_SHAPES.findIndex((s) => s.key === g.tag);
        return idx >= 0 ? idx : GROUP_TAG_SHAPES.length;
      };

      const renderFolderBlock = (opts) => {
        const filtered = opts.items.filter(matchQuery).slice().sort((a, b) => tagRank(a) - tagRank(b));
        if (q && !filtered.length) return null;
        const colKey = opts.folderId || "__default__";
        const isCollapsed = !q && collapsedFolders.has(colKey);

        const sec = document.createElement("div");
        sec.className = "tree-folder" + (!isCollapsed && filtered.length ? " is-open" : "");
        sec.setAttribute("data-col-key", colKey);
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
        head.className = "tree-folder-head";
        head.title = opts.name + " (" + filtered.length + ")";
        const left = document.createElement("span");
        left.className = "tree-folder-left";
        const caret = document.createElement("span");
        caret.className = "tree-caret";
        caret.innerHTML = isCollapsed
          ? '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M1.75 3.5h4.2l1.4 1.6h6.9v7.65H1.75V3.5z"/></svg>'
          : '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M1.75 3.5h4.2l1.4 1.6h6.4v2H3.1l-1.35 5.65V3.5z"/><path d="M3.1 7.1h11.15l-1.2 5.65H1.75L3.1 7.1z"/></svg>';
        const titleEl = document.createElement("span");
        titleEl.className = "tree-folder-name";
        titleEl.textContent = opts.name;
        left.append(caret, titleEl);
        const cntEl = document.createElement("span");
        cntEl.className = "tree-folder-cnt";
        cntEl.textContent = String(filtered.length);
        head.append(left, cntEl);
        head.addEventListener("click", () => {
          if (collapsedFolders.has(colKey)) collapsedFolders.delete(colKey);
          else collapsedFolders.add(colKey);
          saveCollapsedFolders();
          renderSidebar();
        });

        if (opts.editableFolder) {
          const f = opts.editableFolder;
          head.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openCardMenu(ev, [
              {
                type: "input",
                value: f.name,
                placeholder: "分类名称",
                onSave: async (nn) => {
                  await postMonitorJson("folders", { action: "rename", id: f.id, name: nn });
                },
              },
              { type: "sep" },
              {
                label: "删类",
                danger: true,
                fn: async () => {
                  const ok = await showSidebarModal({
                    title: "删除分类",
                    message: "确定删除分类「" + f.name + "」？其中的分组会移回默认分类。",
                    confirmText: "确认删除",
                    danger: true,
                  });
                  if (!ok) return;
                  await postMonitorJson("folders", { action: "delete", id: f.id });
                },
              },
            ]);
          });
        }

        sec.appendChild(head);
        if (!isCollapsed && filtered.length) {
          const list = document.createElement("div");
          list.className = "tree-group-list";
          filtered.forEach((g) => list.appendChild(makeGroupBtn(g, opts)));
          sec.appendChild(list);
        }
        return sec;
      };

      if (showArchived) {
        const archItems = retiredGroups.filter(matchQuery);
        const archList = document.createElement("div");
        archList.className = "tree-group-list archived-standalone";
        archItems.forEach((g) => archList.appendChild(makeGroupBtn(g, null)));
        if (!archItems.length) {
          const emp = document.createElement("div");
          emp.className = "meta";
          emp.style.padding = "8px 4px";
          emp.textContent = "暂无已归档分组";
          treeList.appendChild(emp);
        } else {
          treeList.appendChild(archList);
        }
      } else {
        folders.forEach((f) => {
          const items = activeGroups.filter((g) => g.folderId === f.id);
          const blk = renderFolderBlock({
            folderId: f.id,
            name: f.name,
            items,
            droppable: true,
            editableFolder: f,
            muted: false,
          });
          if (blk) treeList.appendChild(blk);
        });

        const defaultItems = [...activeGroups.filter((g) => !g.folderId || !folderIds.has(g.folderId)), ...ungrouped];
        if (defaultItems.length || !folders.length) {
          const blk = renderFolderBlock({
            folderId: null,
            name: "默认分类",
            items: defaultItems,
            droppable: true,
            editableFolder: null,
            muted: true,
          });
          if (blk) treeList.appendChild(blk);
        }
      }

      rootFrag.appendChild(treeList);
      if (sidebarEl) {
        sidebarEl.replaceChildren(rootFrag);
        sidebarEl.scrollTop = prevScrollTop;
      }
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

      usagePaneEl.innerHTML =
        '<div style="margin-bottom:12px">' +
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

    if (composeInputEl && composeFormEl) {
      composeInputEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
          ev.preventDefault();
          composeFormEl.requestSubmit();
        }
      });
    }
    if (composeFormEl) {
      composeFormEl.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (!composeInputEl || composeInputEl.disabled || !selectedGroupId || isOverviewSelected) return;
        const text = composeInputEl.value.trim();
        if (!text) return;
        composeInputEl.value = "";
        feedPinnedToBottom = true;
        flowPinnedToBottom = true;
        await postMonitorJson("emit", { group: selectedGroupId, text });
      });
    }

    function buildGroupContextText(g) {
      if (!g) return "";
      const inst = data.instanceName || decodeURIComponent(data.encodedName || "");
      const gid = g.isUngrouped ? "" : String(g.id || "");
      const label = g.isUngrouped ? "未分组消息" : String(g.label || gid || "未命名分组");
      const metaParts = [];
      if (gid) metaParts.push("group=" + gid);
      if (g.folderId) metaParts.push("folder=" + g.folderId);
      const lines = [
        "[Bobber 上下文]",
        "- 实例: " + inst,
        "- 分组: " + label + (metaParts.length ? " (" + metaParts.join(", ") + ")" : ""),
        "- 页面: " + location.origin + "/monitor/" + data.encodedName + (gid ? "?group=" + encodeURIComponent(gid) : ""),
      ];
      if (gid) {
        lines.push('- 回复命令: bobber emit "<回复内容>" --instance ' + inst + " --group " + gid);
      }
      lines.push('- 查库命令: bobber sql "<SQL>" --instance ' + inst);
      const msgs = Array.isArray(g.messages) ? g.messages : [];
      const recent = msgs.slice(-5);
      if (recent.length) {
        lines.push("- 最近消息:");
        recent.forEach((m, idx) => {
          const from = displayActor(m.from);
          const to = displayActor(m.to);
          const body = String(m.summary || m.content || "").replace(/\\s+/g, " ").trim();
          const clipped = body.length > 160 ? body.slice(0, 160) + "…" : body;
          lines.push("  " + (idx + 1) + ". [" + from + " → " + to + "] " + clipped);
        });
      }
      return lines.join("\\n");
    }

    async function copyPlainText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {}
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    }

    if (copyContextBtn) {
      let copyResetTimer = null;
      copyContextBtn.addEventListener("click", async () => {
        if (!currentGroup) return;
        const text = buildGroupContextText(currentGroup);
        if (!text) return;
        const inst = data.instanceName || decodeURIComponent(data.encodedName || "");
        const gid = currentGroup.isUngrouped ? "" : String(currentGroup.id || "");
        const label = currentGroup.isUngrouped ? "未分组消息" : String(currentGroup.label || gid || "");
        let notifiedParent = false;
        try {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({
              type: "bobber:context",
              instance: inst,
              groupId: gid,
              label,
              text,
            }, "*");
            notifiedParent = true;
          }
        } catch {}
        const copied = await copyPlainText(text);
        copyContextBtn.textContent = notifiedParent ? "已发送/复制 ✓" : (copied ? "已复制 ✓" : "复制失败");
        if (copyResetTimer) clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          copyContextBtn.textContent = "复制上下文";
        }, 1600);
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
          if (ts.includes("messages") || ts.includes("agents") || ts.includes("groups") || ts.includes("token_usage") || ts.includes("folders")) {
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

    applyPanes();
    renderSidebar();
    applyPanes();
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
          if (pathname === "/hub" || pathname === "/hub/") {
            return new Response(renderHubPage(url.searchParams.get("instance")), {
              headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
            });
          }
          if (pathname === "/__hub/state") {
            const instances = listHubInstances();
            const reqInst = url.searchParams.get("instance");
            const selectedInstance =
              (reqInst && instances.find((i) => i.name === reqInst)?.name) ||
              instances.find((i) => i.isUp)?.name ||
              instances[0]?.name ||
              "";
            let live = null;
            if (selectedInstance) {
              try {
                live = buildLiveSequences(selectedInstance);
              } catch {}
            }
            return json({ instances, selectedInstance, live });
          }
          const groupDetailMatch = /^\/group\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/(.+)$/.exec(pathname);
          if (groupDetailMatch) {
            const name = decodeURIComponent(groupDetailMatch[1]!);
            const gid = decodeURIComponent(groupDetailMatch[2]!);
            if (!listInstances().includes(name)) {
              return new Response(`instance not found: ${name}`, { status: 404 });
            }
            return new Response(renderGroupDetailPage(name, gid), {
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
              } else if (act === "reorder" && Array.isArray(body.ids)) {
                const ids = body.ids.map(String);
                const gid = body.groupId ? String(body.groupId) : "";
                const hasFolder = Object.prototype.hasOwnProperty.call(body, "folderId");
                const fid = body.folderId ? String(body.folderId) : null;
                await callDaemonOrLocal(
                  name,
                  "group/order",
                  gid && hasFolder ? { ids, group: gid, folder: fid ?? "none" } : { ids },
                  (db) => {
                    if (gid && hasFolder) moveGroupToFolder(db, gid, fid);
                    reorderGroups(db, ids);
                  },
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
                    kind: body.kind ? String(body.kind) : null,
                  },
                  (db) => {
                    createGroup(db, {
                      id: body.id ? String(body.id) : undefined,
                      title: String(body.title ?? ""),
                      folderId: body.folderId ? String(body.folderId) : null,
                      kind: body.kind ? String(body.kind) : null,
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
              } else if (act === "tag") {
                const tagVal = body.tag ? String(body.tag) : null;
                await callDaemonOrLocal(
                  name,
                  "group/tag",
                  { group: String(body.groupId ?? ""), tag: tagVal ?? "none" },
                  (db) => {
                    setGroupTag(db, String(body.groupId ?? ""), tagVal);
                  },
                );
              } else if (act === "reorder" && Array.isArray(body.ids)) {
                const ids = body.ids.map(String);
                const gid = body.groupId ? String(body.groupId) : "";
                const hasFolder = Object.prototype.hasOwnProperty.call(body, "folderId");
                const fid = body.folderId ? String(body.folderId) : null;
                await callDaemonOrLocal(
                  name,
                  "group/order",
                  gid && hasFolder ? { ids, group: gid, folder: fid ?? "none" } : { ids },
                  (db) => {
                    if (gid && hasFolder) moveGroupToFolder(db, gid, fid);
                    reorderGroups(db, ids);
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
