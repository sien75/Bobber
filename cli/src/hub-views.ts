import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadProfiles } from "./agents.ts";
import { getGroupKind, openDb } from "./db.ts";
import { MONITOR_MD_JS } from "./gateway.ts";
import { groupKindPath, listInstances, paths, readBlueprintBrief, readConfig, readGroupKindRouter, readPid, resolveDefaultGroupKind, resolveGroupKindForId, resolveInboundGroupKind } from "./instance.ts";
import { buildLiveSequences, type MonitorLiveSequences } from "./monitor.ts";

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function safeJsonScript(data: unknown): string {
  return JSON.stringify(data).replace(/<\//g, "<\\/").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export interface HubInstanceSummary {
  name: string;
  encodedName: string;
  isUp: boolean;
  port: number;
  brief: string;
  inboxUrl: string | null;
}

export function inboxEntry(blueprint: string): string | null {
  for (const entry of ["inbox/views/index.html", "inbox/index.html"]) {
    if (statSync(join(blueprint, entry), { throwIfNoEntry: false })?.isFile()) return entry;
  }
  return null;
}

export function listHubInstances(): HubInstanceSummary[] {
  return listInstances().map((name) => {
    const isUp = !!readPid(name);
    let port = 0;
    let brief = "";
    let inboxUrl = null;
    try {
      const cfg = readConfig(name);
      port = cfg.port ?? 0;
      const entry = isUp && cfg.blueprint && inboxEntry(cfg.blueprint);
      if (entry) inboxUrl = `/instance/${encodeURIComponent(name)}/${entry}?embed=1`;
      if (cfg.blueprint) brief = readBlueprintBrief(cfg.blueprint);
    } catch {}
    return { name, encodedName: encodeURIComponent(name), isUp, port, brief, inboxUrl };
  });
}

export function resolveGroupIndexPath(instanceName: string, groupId: string): { kind: string | null; url: string | null } {
  if (!groupId || groupId === "__ungrouped__") return { kind: null, url: null };
  try {
    const cfg = readConfig(instanceName);
    const bp = cfg.blueprint;
    if (!bp) return { kind: null, url: null };
    let dbKind: string | null = null;
    try {
      const db = openDb(paths(instanceName).db);
      try {
        dbKind = getGroupKind(db, groupId);
      } finally {
        db.close();
      }
    } catch {}
    const kind = resolveGroupKindForId(bp, groupId, dbKind);
    if (!kind) return { kind: null, url: null };
    const path = groupKindPath(bp, kind);
    const dir = join(bp, path);
    const entry = existsSync(join(dir, "views/index.html")) ? "views/index.html" : "index.html";
    const candidate = join(dir, entry);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      const encInst = encodeURIComponent(instanceName);
      const kindUrl = path === "inbox" ? "inbox" : "groups/" + encodeURIComponent(kind);
      const encGid = encodeURIComponent(groupId);
      return {
        kind,
        url: `/instance/${encInst}/${kindUrl}/${entry}?group=${encGid}&embed=1`,
      };
    }
    return { kind, url: null };
  } catch {
    return { kind: null, url: null };
  }
}

const BASE_CSS = `
  :root {
    --bg: #ffffff;
    --surface: #f8fafc;
    --line: #e2e8f0;
    --line-strong: #cbd5e1;
    --text: #0f172a;
    --muted: #64748b;
    --accent: #2563eb;
    --accent-hover: #1d4ed8;
    --ok: #15803d;
    --ok-bg: #dcfce7;
    --down: #64748b;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
    font-size: 13px;
  }
  button {
    font-family: inherit;
    border-radius: 0;
  }
  .btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--muted);
    padding: 4px 8px;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
    line-height: 1.4;
    transition: background .12s, color .12s;
  }
  .btn:hover:not(:disabled) { background: var(--surface); color: var(--text); }
  .btn.primary {
    background: transparent;
    border: 0;
    color: var(--text);
    font-weight: 600;
  }
  .btn.primary:hover:not(:disabled) { background: var(--surface); color: var(--accent); }
  .btn:disabled { opacity: 0.35; cursor: not-allowed; }
`;

// Only explicit instance URLs should read group and message data.
export function hubState(selectedInstance?: string | null) {
  const instances = listHubInstances();
  const selected = instances.find(i => i.name === selectedInstance);
  let live: MonitorLiveSequences | null = null;
  if (selected) {
    try { live = buildLiveSequences(selected.name); } catch {}
  }
  return { instances, selectedInstance: selected?.name ?? "", live, chat: homeChat(selected, live) };
}

function renderInstanceList(instances: HubInstanceSummary[]): string {
  const rows = instances.map(inst => {
    const action = inst.isUp ? "down" : "up";
    const info = `<strong>${escHtml(inst.name)}</strong>
      <span class="brief">${escHtml(inst.brief)}</span>`;
    return `<li>
      ${inst.isUp
        ? `<a class="info" href="/hub?instance=${inst.encodedName}">${info}</a>`
        : `<div class="info">${info}</div>`}
      <span class="status ${inst.isUp ? "running" : ""}">${inst.isUp ? "运行中" : "已停止"}</span>
      <button class="btn" type="button" data-instance="${escHtml(inst.name)}" data-action="${action}">${inst.isUp ? "停止" : "启动"}</button>
    </li>`;
  }).join("");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bobber</title>
  <style>
    ${BASE_CSS}
    main { max-width: 1000px; margin: 0 auto; padding: clamp(20px, 5vw, 64px) 20px; }
    header, li { display: flex; align-items: center; gap: 24px; border-bottom: 1px solid var(--line); }
    header { justify-content: space-between; padding-bottom: 16px; }
    h1 { margin: 0; font-size: 18px; font-weight: 600; }
    h1 span { margin-left: 12px; color: var(--muted); font-size: 14px; font-weight: 400; }
    ul { margin: 0; padding: 0; }
    li { position: relative; padding: 18px 0; }
    .info { flex: 1; min-width: 0; overflow-wrap: anywhere; color: inherit; text-decoration: none; }
    .info strong { font-size: 15px; font-weight: 500; }
    .brief { display: block; margin-top: 5px; line-height: 1.6; color: var(--muted); }
    .brief:empty { display: none; }
    .status { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }
    .status::before { content: ""; width: 6px; height: 6px; background: #94a3b8; border-radius: 50%; }
    .running::before { background: var(--ok); }
    a.info::after { content: ""; position: absolute; inset: 0; }
    a.info:hover strong, [data-action=up] { color: var(--accent); }
    li button { position: relative; }
    [data-action=down]:hover { color: #dc2626; }
    #error { color: #b91c1c; }
    @media (max-width: 520px) {
      li { display: grid; grid-template-columns: 1fr auto; gap: 10px; }
      .info { grid-column: 1 / -1; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>Bobber<span>实例列表</span></h1>
      <button class="btn" id="refresh" type="button">刷新</button>
    </header>
    ${rows ? `<ul>${rows}</ul>` : '<p class="brief">暂无实例</p>'}
    <p role="alert" id="error"></p>
  </main>
  <script type="module">
    const error = document.getElementById("error");
    document.getElementById("refresh").onclick = () => location.reload();
    window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
    for (const button of document.querySelectorAll("[data-instance]")) {
      button.onclick = async () => {
        const { instance, action } = button.dataset;
        if (action === "down" && !confirm("停止实例「" + instance + "」？运行中的任务和事件监听将中断。")) return;
        error.textContent = "";
        const label = button.textContent;
        button.disabled = true;
        button.textContent = label + "中…";
        try {
          const response = await fetch("/__hub/instances/" + encodeURIComponent(instance) + "/" + action, {
            method: "POST", headers: { "X-Bobber-Action": "instance" }
          });
          const result = await response.json();
          if (!response.ok) throw Error(result.error || "请刷新后重试");
          location.reload();
        } catch (e) {
          error.textContent = label + "失败，" + e.message;
          button.textContent = label;
          button.disabled = false;
        }
      };
    }
  </script>
</body>
</html>`;
}

export function renderHubPage(selectedInstance?: string | null): string {
  const payload = hubState(selectedInstance);
  const { chat } = payload;
  if (!payload.selectedInstance) return renderInstanceList(payload.instances);

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bobber</title>
  <style>
    ${BASE_CSS}
    body {
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background: var(--bg);
    }
    .hub-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 18px;
      border-bottom: 1px solid var(--line);
      background: var(--bg);
      flex-shrink: 0;
    }
    .hub-header-left {
      display: flex;
      align-items: baseline;
      gap: 10px;
      min-width: 0;
    }
    .hub-brand {
      color: var(--muted);
      text-decoration: none;
      white-space: nowrap;
    }
    .hub-brand:hover { color: var(--accent); }
    .hub-sub {
      font-size: 12px;
      color: var(--muted);
    }
    #hub-instance {
      min-width: 0;
      max-width: 42vw;
      border: 0;
      background: transparent;
      font: inherit;
      color: var(--muted);
      cursor: pointer;
    }
    ${chat ? CHAT_CSS : ""}
    .hub-workspace { display: flex; flex: 1; min-height: 0; min-width: 0; overflow: hidden; }
    #hub-inbox {
      min-width: 0;
      width: 100%;
      flex: 1;
      min-height: 0;
      border: 0;
    }
    .hub-body[hidden] { display: none; }
    @media (max-width: 560px) {
      .hub-header { flex-wrap: wrap; padding: 6px 8px; gap: 4px; }
      .hub-header-right { flex-wrap: wrap; }
    }
    .hub-body {
      flex: 1;
      min-height: 0;
      padding: 16px 18px 20px;
      overflow-x: auto;
      overflow-y: hidden;
      scrollbar-width: thin;
      background: var(--bg);
      display: flex;
      flex-direction: column;
    }
    .folders-row {
      display: flex;
      align-items: stretch;
      flex: 1;
      min-height: 0;
      height: 100%;
      gap: 14px;
      width: max-content;
      min-width: 100%;
    }
    .folder-block {
      flex: 0 0 280px;
      width: 280px;
      height: 100%;
      min-height: 0;
      background: transparent;
      border: none;
      padding: 0;
      border-radius: 0;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .folder-block + .folder-block {
      width: 295px;
      flex: 0 0 295px;
      border-left: 1px solid var(--line);
      padding-left: 14px;
    }
    .folder-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 0 2px;
      flex-shrink: 0;
    }
    .folder-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .folder-count {
      margin-left: auto;
      font-size: 11px;
      color: var(--muted);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      flex-shrink: 0;
    }
    .group-grid {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      scrollbar-width: thin;
      display: flex;
      flex-direction: column;
      gap: 10px;
      width: 280px;
    }
    .group-card {
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 8px;
      height: 92px;
      border-radius: 0;
      border: 1px solid var(--line);
      background: var(--bg);
      padding: 12px 14px;
      transition: border-color .14s;
    }
    .group-card:hover {
      border-color: #94a3b8;
    }
    .group-card-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .group-item-name {
      flex: 1;
      min-width: 0;
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.4;
      color: var(--text);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .group-card-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 2px;
    }
    .group-card-stat {
      font-size: 11px;
      color: var(--muted);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .group-card-actions {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .group-card-actions.is-disabled {
      cursor: not-allowed;
    }
    .group-card-actions.is-disabled[data-tooltip]::after {
      content: attr(data-tooltip);
      position: absolute;
      right: 0;
      bottom: calc(100% + 6px);
      padding: 4px 8px;
      background: var(--text);
      color: var(--bg);
      font-size: 11px;
      line-height: 1.3;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0;
      transform: translateY(2px);
      transition: opacity .12s ease, transform .12s ease;
      z-index: 20;
    }
    .group-card-actions.is-disabled[data-tooltip]:hover::after,
    .group-card-actions.is-disabled[data-tooltip]:focus-within::after {
      opacity: 1;
      transform: translateY(0);
    }
    .group-copy-btn {
      flex-shrink: 0;
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--muted);
      padding: 3px 6px;
      font-size: 11.5px;
      cursor: pointer;
      white-space: nowrap;
      transition: background .12s, color .12s;
    }
    .group-copy-btn:hover:not(:disabled):not(.is-disabled) {
      background: var(--surface);
      color: var(--text);
    }
    .group-copy-btn:disabled,
    .group-copy-btn.is-disabled {
      opacity: 0.32;
      color: var(--muted);
      background: transparent;
      cursor: not-allowed;
    }
    .group-detail-btn {
      flex-shrink: 0;
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--muted);
      width: 24px;
      height: 24px;
      padding: 0;
      font-size: 14px;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background .12s, color .12s;
    }
    .group-detail-btn:hover:not(:disabled):not(.is-disabled) {
      background: var(--surface);
      color: var(--text);
    }
    .group-detail-btn:disabled,
    .group-detail-btn.is-disabled {
      opacity: 0.32;
      color: var(--muted);
      background: transparent;
      cursor: not-allowed;
    }
    .hub-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .group-card-title-row {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .group-tag-dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      flex-shrink: 0;
    }
    .card-more-btn {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--muted);
      width: 24px;
      height: 22px;
      padding: 0;
      font-size: 13px;
      line-height: 1;
      cursor: pointer;
      flex-shrink: 0;
    }
    .card-more-btn:hover {
      background: var(--surface);
      color: var(--text);
    }
    .ctx-menu {
      position: fixed;
      z-index: 1200;
      min-width: 196px;
      border: 1px solid var(--line-strong);
      background: var(--bg);
      box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ctx-menu-row {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .ctx-menu-input {
      flex: 1;
      min-width: 0;
      border: 1px solid var(--line-strong);
      border-radius: 0;
      padding: 4px 6px;
      font-size: 12px;
      font-family: inherit;
      color: var(--text);
      background: var(--bg);
    }
    .ctx-menu-sep {
      border-top: 1px solid var(--line);
      margin: 2px 0;
    }
    .tag-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 3px 2px;
    }
    .tag-btn {
      appearance: none;
      width: 22px;
      height: 22px;
      border: 1px solid var(--line);
      background: var(--bg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      padding: 0;
    }
    .tag-btn:hover { border-color: #94a3b8; }
    .tag-btn.active { border-color: var(--text); box-shadow: inset 0 0 0 1px var(--text); }
    .ctx-menu-item {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--text);
      text-align: left;
      padding: 5px 8px;
      font-size: 12px;
      cursor: pointer;
      width: 100%;
    }
    .ctx-menu-item:hover { background: var(--surface); }
    .ctx-menu-item.danger { color: #dc2626; }
    .ctx-menu-item.danger:hover { background: #fee2e2; }
    .modal-mask {
      position: fixed;
      inset: 0;
      z-index: 1300;
      background: rgba(15, 23, 42, 0.28);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .modal-mask[hidden] { display: none; }
    .modal-box {
      width: 100%;
      max-width: 380px;
      border: 1px solid var(--line-strong);
      background: var(--bg);
      padding: 16px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .modal-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
    }
    .modal-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .modal-field label {
      font-size: 11.5px;
      color: var(--muted);
    }
    .modal-field input,
    .modal-field select {
      border: 1px solid var(--line-strong);
      border-radius: 0;
      padding: 6px 8px;
      font-size: 12.5px;
      font-family: inherit;
      color: var(--text);
      background: var(--bg);
    }
    .modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 4px;
    }
    .empty-state {
      padding: 32px 16px;
      text-align: center;
      color: var(--muted);
      border: 1px dashed var(--line);
      background: var(--surface);
    }
  </style>
</head>
<body>
  <header class="hub-header">
    <div class="hub-header-left">
      <a class="hub-brand" href="/hub">← 实例列表</a>
      <span class="hub-sub" id="hub-sub"></span>
      <select aria-label="切换实例" id="hub-instance" hidden></select>
    </div>
    <div class="hub-header-right">
      <button type="button" class="btn" id="add-folder-btn">+ 分类</button>
      <button type="button" class="btn" id="add-group-btn">+ 分组</button>
      <button type="button" class="btn" id="toggle-archive-btn" hidden>归档</button>
      ${chat ? CHAT_TOGGLE : ""}
      <button type="button" class="btn" id="hub-refresh-btn">刷新</button>
    </div>
  </header>
  <div class="hub-workspace detail-body">
    <iframe id="hub-inbox" title="收件箱" hidden></iframe>
    <main class="hub-body" id="hub-body"></main>
    ${chat ? CHAT_PANE : ""}
  </div>
  <div class="modal-mask" id="hub-modal" hidden></div>

  <script id="hub-data" type="application/json">${safeJsonScript(payload)}</script>
  <script type="module">
    const state = JSON.parse(document.getElementById("hub-data").textContent || "{}");
    ${chat ? chatClient() : ""}
    const chat = state.chat ? await mountChat(state.chat, state.live, true) : null;
    const subEl = document.getElementById("hub-sub");
    const bodyEl = document.getElementById("hub-body");
    const inbox = document.getElementById("hub-inbox");
    const instanceSelect = document.getElementById("hub-instance");
    instanceSelect.onchange = () => selectInstance(instanceSelect.value);
    const refreshBtn = document.getElementById("hub-refresh-btn");
    const addFolderBtn = document.getElementById("add-folder-btn");
    const addGroupBtn = document.getElementById("add-group-btn");
    const toggleArchiveBtn = document.getElementById("toggle-archive-btn");
    const modalEl = document.getElementById("hub-modal");

    let showArchived = false;
    let openMenuEl = null;

    const GROUP_TAG_SHAPES = [
      { key: "circle", label: "红色", color: "#ef4444" },
      { key: "star", label: "橙色", color: "#f59e0b" },
      { key: "triangle", label: "绿色", color: "#10b981" },
      { key: "square", label: "蓝色", color: "#38bdf8" },
      { key: "diamond", label: "紫色", color: "#8b5cf6" },
    ];
    const GROUP_TAG_MAP = new Map(GROUP_TAG_SHAPES.map((s) => [s.key, s]));

    function closeContextMenu() {
      if (openMenuEl) {
        openMenuEl.remove();
        openMenuEl = null;
      }
    }
    document.addEventListener("click", (ev) => {
      if (openMenuEl && !openMenuEl.contains(ev.target)) closeContextMenu();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeContextMenu();
    });

    // A same-origin home opts into the Hub's native menus with stable IDs.
    // Keep mutations, archive semantics and dialogs in this window.
    let liveTimer;
    inbox.addEventListener("load", () => {
      const doc = inbox.contentDocument;
      if (!doc || !inbox.hasAttribute("src")) return;
      const name = state.selectedInstance;
      const tags = doc.createElement("style");
      tags.textContent = GROUP_TAG_SHAPES.map(s =>
        '[data-bobber-tag="' + s.key + '"] { box-shadow: inset 3px 0 ' + s.color + '; }'
      ).join("\\n");
      doc.head.append(tags);
      doc.addEventListener("pointerdown", closeContextMenu, true);
      doc.addEventListener("scroll", closeContextMenu, true);
      doc.addEventListener("keydown", ev => {
        if (ev.key === "Escape") closeContextMenu();
      });
      doc.addEventListener("contextmenu", ev => {
        const node = ev.composedPath().find(el => el.dataset?.bobberGroup || el.dataset?.bobberFolder);
        if (!node || name !== state.selectedInstance) return;
        const group = node.dataset.bobberGroup;
        const list = group ? state.live?.groups : state.live?.folders;
        const item = list?.find(row => row.id === (group || node.dataset.bobberFolder));
        if (!item) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const rect = inbox.getBoundingClientRect();
        const open = group ? openGroupMenu : openFolderMenu;
        open(rect.left + ev.clientX, rect.top + ev.clientY, item);
      }, true);
      // Share the blueprint's socket. Message updates leave the Inbox and menus intact.
      const api = inbox.contentWindow.bobber;
      let groupsChanged = false;
      const scheduleRefresh = () => {
        if (liveTimer) return;
        liveTimer = setTimeout(async () => {
          liveTimer = null;
          if (doc !== inbox.contentDocument) return;
          if (groupsChanged) {
            groupsChanged = false;
            await fetchInstanceLive(name);
            renderGroups();
          } else {
            chat?.refreshData();
          }
        }, 120);
      };
      api?.on("table", ({ tables }) => {
        if (tables.some(t => t === "groups" || t === "folders")) groupsChanged = true;
        if (groupsChanged || tables.includes("messages")) scheduleRefresh();
      });
      api?.on("open", scheduleRefresh);
      scheduleRefresh();
    });

    async function postMonitorApi(kind, payload) {
      const inst = currentInstanceObj();
      if (!inst) return false;
      const res = await fetch("/monitor/" + encodeURIComponent(inst.name) + "/" + kind, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => null);
      if (!res) {
        alert("连接失败，请刷新重试。");
        return false;
      }
      const out = await res.json().catch(() => null);
      if (!res.ok) {
        alert(out?.error || "操作失败，请刷新后重试。");
        return false;
      }
      if (out && out.live) {
        state.live = out.live;
        chat?.applyLive(out.live);
        renderGroups();
      } else {
        await refreshAll();
      }
      return true;
    }

    function openModal({ title, confirmText, fields = [], message }) {
      return new Promise((resolve) => {
        modalEl.replaceChildren();
        const box = document.createElement("form");
        box.className = "modal-box";

        const h = document.createElement("h3");
        h.className = "modal-title";
        h.textContent = title;
        box.appendChild(h);
        if (message) {
          const description = document.createElement("div");
          description.textContent = message;
          box.appendChild(description);
        }

        const inputs = new Map();
        for (const f of fields) {
          const wrap = document.createElement("div");
          wrap.className = "modal-field";
          const lbl = document.createElement("label");
          lbl.textContent = f.label;
          wrap.appendChild(lbl);
          let ctrl;
          if (f.type === "select") {
            ctrl = document.createElement("select");
            for (const opt of (f.options || [])) {
              const o = document.createElement("option");
              o.value = opt.value;
              o.textContent = opt.label;
              if (opt.value === f.value) o.selected = true;
              ctrl.appendChild(o);
            }
          } else {
            ctrl = document.createElement("input");
            ctrl.type = "text";
            ctrl.value = f.value || "";
            ctrl.placeholder = f.placeholder || "";
            if (f.required) ctrl.required = true;
          }
          inputs.set(f.name, ctrl);
          wrap.appendChild(ctrl);
          box.appendChild(wrap);
        }

        const actions = document.createElement("div");
        actions.className = "modal-actions";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn";
        cancelBtn.textContent = "取消";
        const okBtn = document.createElement("button");
        okBtn.type = "submit";
        okBtn.className = "btn primary";
        okBtn.textContent = confirmText || "确定";
        actions.appendChild(cancelBtn);
        actions.appendChild(okBtn);
        box.appendChild(actions);

        const finish = (val) => {
          modalEl.hidden = true;
          modalEl.replaceChildren();
          resolve(val);
        };
        cancelBtn.addEventListener("click", () => finish(null));
        modalEl.onclick = (ev) => {
          if (ev.target === modalEl) finish(null);
        };
        box.addEventListener("submit", (ev) => {
          ev.preventDefault();
          const out = {};
          for (const [k, el] of inputs.entries()) out[k] = el.value;
          finish(out);
        });

        modalEl.appendChild(box);
        modalEl.hidden = false;
        const first = inputs.values().next().value;
        if (first && first.focus) first.focus();
      });
    }

    function openFolderMenu(x, y, folder) {
      closeContextMenu();
      const menu = document.createElement("div");
      menu.className = "ctx-menu";

      const rename = document.createElement("button");
      rename.type = "button";
      rename.className = "ctx-menu-item";
      rename.textContent = "重命名";
      rename.addEventListener("click", async () => {
        closeContextMenu();
        const result = await openModal({
          title: "重命名文件夹",
          confirmText: "保存",
          fields: [{ name: "name", label: "文件夹名称", value: folder.name, required: true }],
        });
        const name = result?.name.trim();
        if (name && name !== folder.name) await updateFolder({ action: "rename", name });
      });

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "ctx-menu-item danger";
      remove.textContent = "删除文件夹";
      remove.addEventListener("click", async () => {
        closeContextMenu();
        const confirmed = await openModal({
          title: "删除文件夹「" + folder.name + "」？",
          message: "其中的组将移至未分类，消息会保留。",
          confirmText: "删除文件夹",
        });
        if (confirmed) await updateFolder({ action: "delete" });
      });

      async function updateFolder(change) {
        await postMonitorApi("folders", { id: folder.id, ...change });
      }

      menu.append(rename, remove);
      showContextMenu(menu, x, y);
      rename.focus({ preventScroll: true });
    }

    function openGroupMenu(x, y, g) {
      closeContextMenu();
      const menu = document.createElement("div");
      menu.className = "ctx-menu";

      const isArch = !!(g.archived || g.retired);

      const renameRow = document.createElement("div");
      renameRow.className = "ctx-menu-row";
      const inp = document.createElement("input");
      inp.className = "ctx-menu-input";
      inp.value = g.label || g.id || "";
      inp.placeholder = "分组标题";
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn";
      saveBtn.textContent = "保存";
      const doSave = async () => {
        const next = inp.value.trim();
        closeContextMenu();
        if (next && next !== g.label) {
          await postMonitorApi("groups", { action: "rename", groupId: g.id, title: next });
        }
      };
      saveBtn.addEventListener("click", doSave);
      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          doSave();
        }
      });
      renameRow.appendChild(inp);
      renameRow.appendChild(saveBtn);
      menu.appendChild(renameRow);

      const tagRow = document.createElement("div");
      tagRow.className = "tag-row";
      for (const s of GROUP_TAG_SHAPES) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "tag-btn" + (g.tag === s.key ? " active" : "");
        b.title = g.tag === s.key ? "清除" + s.label + "标签" : "标记为" + s.label;
        const dot = document.createElement("span");
        dot.className = "group-tag-dot";
        dot.style.background = s.color;
        b.appendChild(dot);
        b.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          closeContextMenu();
          await postMonitorApi("groups", { action: "tag", groupId: g.id, tag: g.tag === s.key ? null : s.key });
        });
        tagRow.appendChild(b);
      }
      menu.appendChild(tagRow);

      const sep = document.createElement("div");
      sep.className = "ctx-menu-sep";
      menu.appendChild(sep);

      const archItem = document.createElement("button");
      archItem.type = "button";
      archItem.className = "ctx-menu-item";
      archItem.textContent = isArch ? "取消归档（恢复）" : "归档该分组";
      archItem.addEventListener("click", async () => {
        closeContextMenu();
        await postMonitorApi("groups", { action: "archive", groupId: g.id, archived: !isArch });
      });
      menu.appendChild(archItem);

      if (!isArch && (g.hopCount || 0) === 0) {
        const delItem = document.createElement("button");
        delItem.type = "button";
        delItem.className = "ctx-menu-item danger";
        delItem.textContent = "删除分组";
        delItem.addEventListener("click", async () => {
          closeContextMenu();
          await postMonitorApi("groups", { action: "delete", groupId: g.id });
        });
        menu.appendChild(delItem);
      }

      showContextMenu(menu, x, y);
    }

    function showContextMenu(menu, x, y) {
      document.body.appendChild(menu);
      const rect = menu.getBoundingClientRect();
      const left = Math.min(x, window.innerWidth - rect.width - 8);
      const top = Math.min(y, window.innerHeight - rect.height - 8);
      menu.style.left = Math.max(8, left) + "px";
      menu.style.top = Math.max(8, top) + "px";
      openMenuEl = menu;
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

    function displayActor(actor) {
      const raw = String(actor || "");
      if (raw === "user" || raw.startsWith("user:")) return "user";
      return raw.startsWith("agent:") ? raw.slice(6) : raw;
    }

    function buildGroupContextText(instName, g) {
      const encInst = encodeURIComponent(instName);
      const gid = g.isUngrouped ? "" : String(g.id || "");
      const encGid = encodeURIComponent(gid);
      const label = g.isUngrouped ? "未分组消息" : String(g.label || gid || "未命名分组");
      const detailPath = gid ? "/group/" + encInst + "/" + encGid : "/hub?instance=" + encInst;
      const lines = [
        "[Bobber 上下文]",
        "- 实例: " + instName,
        "- 分组: " + label + (gid ? " (group=" + gid + (g.folderId ? ", folder=" + g.folderId : "") + ")" : ""),
        '- 右侧分屏展示: 请先调用 MCP 工具 bobber_bobber:open_bobber，参数 {"path": "' + detailPath + '"}，在右侧分屏打开该分组详情（蓝图 / 群聊 / Token）。',
      ];
      if (gid) {
        lines.push('- 回复该分组命令: bobber emit "<回复内容>" --instance ' + instName + " --group " + gid);
      }
      lines.push('- 查库命令: bobber sql "<SQL>" --instance ' + instName);
      const msgs = Array.isArray(g.messages) ? g.messages : [];
      const recent = msgs.slice(-5);
      if (recent.length) {
        lines.push("- 最近消息:");
        recent.forEach((m, idx) => {
          const from = displayActor(m.from);
          const to = displayActor(m.to);
          const body = String(m.summary || m.content || "").replace(/\\s+/g, " ").trim();
          lines.push("  " + (idx + 1) + ". [" + from + " → " + to + "] " + body);
        });
      }
      return lines.join("\\n");
    }

    function currentInstanceObj() {
      return (state.instances || []).find((i) => i.name === state.selectedInstance) || null;
    }

    function renderInstanceHeader() {
      const list = state.instances;
      instanceSelect.hidden = list.length < 2;
      subEl.hidden = !instanceSelect.hidden;
      subEl.textContent = state.selectedInstance;
      instanceSelect.replaceChildren(...list.map(inst =>
        new Option(inst.name + (inst.isUp ? "" : " · 已停止"), inst.name, false, inst.name === state.selectedInstance)));
      for (const option of instanceSelect.options) {
        option.disabled = !list[option.index].isUp;
      }
    }

    function renderGroups() {
      bodyEl.replaceChildren();
      const inst = currentInstanceObj();
      const url = inst?.inboxUrl;
      if (url && inbox.getAttribute("src") !== url) inbox.src = url;
      if (!url && inbox.hasAttribute("src")) inbox.removeAttribute("src");
      inbox.hidden = !url || showArchived;
      bodyEl.hidden = !inbox.hidden;
      if (!inst) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "暂无实例，请先创建一个 Bobber 应用实例。";
        bodyEl.appendChild(empty);
        return;
      }

      const live = state.live;
      const rawGroups = (live && Array.isArray(live.groups) ? live.groups : []).filter(
        (g) => !g.isUngrouped && !String(g.id || "").startsWith("__bubble_")
      );
      const activeGroups = rawGroups.filter((g) => !g.archived && !g.retired);
      const archivedGroups = rawGroups.filter((g) => g.archived || g.retired);
      if (toggleArchiveBtn) {
        toggleArchiveBtn.hidden = !url && archivedGroups.length === 0 && !showArchived;
        toggleArchiveBtn.textContent = showArchived ? "返回活跃" : ("归档 (" + archivedGroups.length + ")");
      }
      const allGroups = showArchived ? archivedGroups : activeGroups;
      if (!inbox.hidden) return;
      const folders = live && Array.isArray(live.folders) ? live.folders : [];

      if (!allGroups.length && (showArchived || !folders.length)) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = showArchived ? "暂无已归档分组。" : "该实例暂无分组记录。";
        bodyEl.appendChild(empty);
        return;
      }

      const byFolder = new Map();
      for (const f of folders) byFolder.set(f.id, []);
      const uncategorized = [];
      for (const g of allGroups) {
        if (g.folderId && byFolder.has(g.folderId)) {
          byFolder.get(g.folderId).push(g);
        } else {
          uncategorized.push(g);
        }
      }

      const sections = [];
      if (showArchived) {
        sections.push({ title: "已归档分组", groups: allGroups });
      } else {
        for (const f of folders) {
          const gs = byFolder.get(f.id) || [];
          sections.push({ title: f.name, groups: gs, folder: f });
        }
        if (uncategorized.length) {
          sections.push({ title: folders.length ? "未分类" : "全部分组", groups: uncategorized });
        }
      }

      const row = document.createElement("div");
      row.className = "folders-row";

      for (const sec of sections) {
        const block = document.createElement("section");
        block.className = "folder-block";

        const head = document.createElement("div");
        head.className = "folder-head";
        const titleSpan = document.createElement("span");
        titleSpan.className = "folder-title";
        titleSpan.textContent = sec.title;
        const cntSpan = document.createElement("span");
        cntSpan.className = "folder-count";
        cntSpan.textContent = String(sec.groups.length);
        head.appendChild(titleSpan);
        head.appendChild(cntSpan);
        if (sec.folder) {
          head.title = "右键设置文件夹";
          head.style.cursor = "context-menu";
          block.addEventListener("contextmenu", (ev) => {
            if (ev.target.closest(".group-card")) return;
            ev.preventDefault();
            openFolderMenu(ev.clientX, ev.clientY, sec.folder);
          });
          const settings = document.createElement("button");
          settings.type = "button";
          settings.className = "card-more-btn";
          settings.title = "文件夹设置";
          settings.setAttribute("aria-label", sec.title + " 文件夹设置");
          settings.textContent = "···";
          settings.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const r = settings.getBoundingClientRect();
            openFolderMenu(r.right - 196, r.bottom + 4, sec.folder);
          });
          head.appendChild(settings);
        }
        block.appendChild(head);

        const grid = document.createElement("div");
        grid.className = "group-grid";

        for (const g of sec.groups) {
          const card = document.createElement("div");
          card.className = "group-card";

          const top = document.createElement("div");
          top.className = "group-card-top";
          const titleRow = document.createElement("div");
          titleRow.className = "group-card-title-row";
          const tagSpec = g.tag ? GROUP_TAG_MAP.get(g.tag) : null;
          if (tagSpec) {
            card.style.borderLeft = "3px solid " + tagSpec.color;
          }
          const nameSpan = document.createElement("span");
          nameSpan.className = "group-item-name";
          const label = g.isUngrouped ? "未分组消息" : (g.label || g.id);
          nameSpan.textContent = label;
          nameSpan.title = label + (g.id && !g.isUngrouped ? " (" + g.id + ")" : "");
          titleRow.appendChild(nameSpan);
          top.appendChild(titleRow);

          const moreBtn = document.createElement("button");
          moreBtn.type = "button";
          moreBtn.className = "card-more-btn";
          moreBtn.textContent = "···";
          moreBtn.title = "标签 / 归档 / 重命名";
          moreBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const r = moreBtn.getBoundingClientRect();
            openGroupMenu(r.right - 196, r.bottom + 4, g);
          });
          top.appendChild(moreBtn);
          card.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            openGroupMenu(ev.clientX, ev.clientY, g);
          });
          card.appendChild(top);

          const foot = document.createElement("div");
          foot.className = "group-card-foot";

          const stat = document.createElement("span");
          stat.className = "group-card-stat";
          stat.textContent = (g.runCount || 0) + " 轮 · " + (g.hopCount || 0) + " 条";
          foot.appendChild(stat);

          const actionsWrap = document.createElement("div");
          actionsWrap.className = "group-card-actions" + (inst.isUp ? "" : " is-disabled");
          if (!inst.isUp) {
            actionsWrap.dataset.tooltip = "请先启动上方实例";
          }

          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "group-copy-btn" + (inst.isUp ? "" : " is-disabled");
          copyBtn.textContent = "复制上下文";
          if (!inst.isUp) {
            copyBtn.setAttribute("aria-disabled", "true");
          } else {
            copyBtn.title = "复制该分组上下文";
          }
          copyBtn.addEventListener("click", async () => {
            if (!inst.isUp) return;
            const text = buildGroupContextText(inst.name, g);
            try {
              if (window.parent && window.parent !== window) {
                window.parent.postMessage({
                  type: "bobber:context",
                  instance: inst.name,
                  groupId: g.isUngrouped ? "" : String(g.id || ""),
                  label,
                  text,
                }, "*");
              }
            } catch {}
            const ok = await copyPlainText(text);
            copyBtn.textContent = ok ? "已复制 ✓" : "失败";
            setTimeout(() => {
              copyBtn.textContent = "复制上下文";
            }, 1600);
          });
          actionsWrap.appendChild(copyBtn);

          const detailBtn = document.createElement("button");
          detailBtn.type = "button";
          detailBtn.className = "group-detail-btn" + (inst.isUp ? "" : " is-disabled");
          detailBtn.textContent = "→";
          if (!inst.isUp) {
            detailBtn.setAttribute("aria-disabled", "true");
          } else {
            detailBtn.title = "查看详情";
          }
          detailBtn.setAttribute("aria-label", inst.isUp ? "查看详情" : "查看详情（请先启动上方实例）");
          detailBtn.addEventListener("click", () => {
            if (!inst.isUp) return;
            location.href = "/group/" + encodeURIComponent(inst.name) + "/" + encodeURIComponent(String(g.id || ""));
          });
          actionsWrap.appendChild(detailBtn);
          foot.appendChild(actionsWrap);

          card.appendChild(foot);
          grid.appendChild(card);
        }

        block.appendChild(grid);
        row.appendChild(block);
      }

      bodyEl.appendChild(row);
    }

    async function fetchInstanceLive(name) {
      if (!name) {
        state.live = null;
        return;
      }
      try {
        const res = await fetch("/monitor/" + encodeURIComponent(name) + "/sequences", { cache: "no-store" });
        if (res.ok) {
          state.live = await res.json();
          chat?.applyLive(state.live);
        }
      } catch {}
    }

    function selectInstance(name) {
      if (state.selectedInstance === name && state.live) return;
      location.href = "/hub?instance=" + encodeURIComponent(name);
    }

    async function refreshAll() {
      refreshBtn.disabled = true;
      try {
        const res = await fetch("/__hub/state" + (state.selectedInstance ? "?instance=" + encodeURIComponent(state.selectedInstance) : ""), { cache: "no-store" });
        if (res.ok) {
          const next = await res.json();
          if (!next.selectedInstance) return location.replace("/hub");
          if (JSON.stringify(state.chat) !== JSON.stringify(next.chat)) return location.reload();
          state.instances = next.instances || [];
          state.selectedInstance = next.selectedInstance || "";
          state.live = next.live || null;
          chat?.applyLive(state.live);
          const previous = inbox.getAttribute("src");
          renderInstanceHeader();
          renderGroups();
          if (previous && previous === inbox.getAttribute("src")) inbox.contentWindow.location.reload();
        }
      } finally {
        refreshBtn.disabled = false;
      }
    }

    addFolderBtn.addEventListener("click", async () => {
      if (!currentInstanceObj()) return;
      const res = await openModal({
        title: "新建分类",
        confirmText: "创建分类",
        fields: [{ name: "name", label: "分类名称", placeholder: "如：收件箱 / 前端 / 后端", required: true }],
      });
      if (res && res.name && res.name.trim()) {
        await postMonitorApi("folders", { action: "create", name: res.name.trim() });
      }
    });

    addGroupBtn.addEventListener("click", async () => {
      if (!currentInstanceObj()) return;
      const folders = state.live && Array.isArray(state.live.folders) ? state.live.folders : [];
      const groupKinds = state.live && Array.isArray(state.live.groupKinds) ? state.live.groupKinds : [];
      const defaultKind = (state.live && state.live.defaultGroupKind) || groupKinds[0] || "";
      const fields = [
        { name: "title", label: "分组标题（必填）", placeholder: "输入分组标题", required: true },
      ];
      if (groupKinds.length > 0) {
        fields.push({
          name: "kind",
          label: "分组类型",
          type: "select",
          value: defaultKind,
          options: groupKinds.map((k) => ({
            value: k,
            label: k === defaultKind ? k + "（默认）" : k,
          })),
        });
      }
      fields.push(
        { name: "id", label: "英文短名（可选）", placeholder: "留空自动生成" },
        {
          name: "folderId",
          label: "所属分类",
          type: "select",
          value: "",
          options: [{ value: "", label: "默认分类" }, ...folders.map((f) => ({ value: f.id, label: f.name }))],
        },
      );
      const res = await openModal({
        title: "新建分组",
        confirmText: "创建分组",
        fields,
      });
      if (res && res.title && res.title.trim()) {
        await postMonitorApi("groups", {
          action: "create",
          title: res.title.trim(),
          kind: (res.kind || "").trim() || undefined,
          id: (res.id || "").trim() || undefined,
          folderId: res.folderId || null,
        });
      }
    });

    toggleArchiveBtn.addEventListener("click", () => {
      showArchived = !showArchived;
      closeContextMenu();
      renderGroups();
    });

    refreshBtn.addEventListener("click", refreshAll);

    renderInstanceHeader();
    renderGroups();
  </script>
</body>
</html>`;
}

function chatConfig(instanceName: string, groupId: string, kind: string | null) {
  const isUp = !!readPid(instanceName);
  let port = 0;
  let userRole = "";
  let mentionRoles: string[] = [];
  let chatFormatUrl: string | null = null;
  try {
    const cfg = readConfig(instanceName);
    port = cfg.port ?? 0;
    if (cfg.blueprint) {
      const targetKind = kind || resolveDefaultGroupKind(cfg.blueprint);
      userRole = targetKind ? (readGroupKindRouter(cfg.blueprint, targetKind)?.userRole || "") : "";
      if (targetKind && groupId !== "__ungrouped__") {
        const roles = loadProfiles(cfg.blueprint, targetKind).map(p => p.name);
        mentionRoles = [...new Set([...roles, userRole || "user"])];
      }
      const formatter = join(cfg.blueprint, "chat-format.js");
      if (isUp && existsSync(formatter) && statSync(formatter).isFile()) {
        chatFormatUrl = `/instance/${encodeURIComponent(instanceName)}/chat-format.js`;
      }
    }
  } catch {}
  return {
    instanceName, encodedName: encodeURIComponent(instanceName),
    groupId, encodedGroupId: encodeURIComponent(groupId),
    kind, userRole, mentionRoles, chatFormatUrl, isUp, port,
  };
}

function homeChat(instance: HubInstanceSummary | undefined, live: MonitorLiveSequences | null) {
  if (!instance?.inboxUrl) return null;
  const blueprint = readConfig(instance.name).blueprint;
  // Use the same destination as an event with no explicit group.
  const groupId = resolveInboundGroupKind(blueprint);
  if (!groupId) return null;
  const kind = live?.groups.find(g => g.id === groupId)?.kind || groupId;
  return chatConfig(instance.name, groupId, kind);
}

const CHAT_CSS = `
    .detail-body {
      position: relative;
      flex: 1;
      min-height: 0;
      display: flex;
      overflow: hidden;
    }
    .pane {
      flex: 1;
      min-width: 0;
      min-height: 0;
      overflow-y: auto;
    }
    .pane[hidden] { display: none; }
    #pane-chat {
      flex-direction: column;
      overflow: hidden;
      background: var(--bg);
    }
    #pane-chat:not([hidden]) { display: flex; }
    .split #pane-chat {
      flex: 0 0 var(--chat-width);
      border-left: 1px solid var(--line-strong);
    }
    .split.overlay #pane-chat {
      position: absolute;
      inset: 0 0 0 auto;
      width: min(400px, 100%);
      z-index: 1;
      box-shadow: -6px 0 24px rgb(15 23 42 / 12%);
    }
    #chat-toggle:not([hidden]) {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: 1px solid var(--line-strong);
    }
    #chat-toggle[aria-expanded="true"] { color: var(--accent); background: #eff6ff; }
    #chat-divider {
      position: absolute;
      z-index: 1;
      inset: 0 var(--chat-width) 0 auto;
      width: 12px;
      transform: translateX(50%);
      cursor: col-resize;
      touch-action: none;
      user-select: none;
    }
    #chat-divider::after {
      content: "";
      position: absolute;
      left: 4px;
      top: calc(50% - 20px);
      width: 4px;
      height: 40px;
      border-radius: 2px;
      background: var(--line-strong);
    }
    #chat-divider:hover::after, #chat-divider:focus-visible::after,
    .resizing #chat-divider::after { background: var(--accent); }
    .resizing { cursor: col-resize; user-select: none; }
    .resizing iframe { pointer-events: none; }
    .chat-heading {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--line);
      font-weight: 600;
    }
    .chat-heading svg { color: var(--accent); }
    #chat-latest {
      margin-left: auto;
      padding: 0;
      color: var(--accent);
      font-size: 12px;
    }
    .chat-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
    }
    .chat-list {
      max-width: 1000px;
      margin: 0 auto;
      padding: 20px clamp(12px, 3vw, 36px);
      display: flex;
      flex-direction: column;
      gap: 22px;
      background: var(--bg);
    }
    .split .chat-list { padding: 16px 14px; gap: 18px; }
    .split .msg-row .msg-bubble { font-size: 13px; padding: 9px 11px; line-height: 1.6; }
    .split .msg-row.formatted { padding: 10px 11px; }
    .split .tok-pill { display: none; }
    .composer {
      width: 100%;
      max-width: 1000px;
      margin-inline: auto;
      padding: 10px clamp(12px, 3vw, 36px) 14px;
      flex-shrink: 0;
    }
    .split .composer { padding: 10px 14px 14px; }
    .composer-box {
      position: relative;
      border: 1px solid var(--line-strong);
      padding: 10px;
      background: var(--bg);
    }
    .composer-box:focus-within {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px #2563eb12;
    }
    #chat-input {
      display: block;
      width: 100%;
      min-height: 42px;
      max-height: min(20vh, 144px);
      padding: 0;
      resize: none;
      border: 0;
      outline: 0;
      background: transparent;
      font: inherit;
      line-height: 1.6;
      color: var(--text);
    }
    #chat-input::placeholder { color: var(--muted); }
    #mention-list {
      position: absolute;
      inset: auto -1px calc(100% + 5px);
      z-index: 2;
      max-height: min(280px, 40vh);
      overflow-y: auto;
      overscroll-behavior: contain;
      background: var(--bg);
      border: 1px solid var(--line-strong);
      box-shadow: 0 4px 16px rgb(15 23 42 / 12%);
      padding: 4px;
    }
    #mention-list [role="option"] {
      padding: 8px 10px;
      cursor: pointer;
      overflow-wrap: anywhere;
    }
    #mention-list [role="option"]:hover { background: var(--surface); }
    #mention-list [aria-selected="true"] { color: var(--accent); background: #eff6ff; }
    .composer-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 6px;
      gap: 8px;
      color: var(--muted);
      font-size: 11px;
    }
    #chat-send {
      border: 0;
      padding: 6px 15px;
      color: white;
      background: var(--accent);
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
      white-space: nowrap;
    }
    #chat-send:hover:not(:disabled) { background: var(--accent-hover); }
    #chat-send:disabled { background: #e2e8f0; color: #64748b; cursor: default; }
    #chat-error { color: #b91c1c; font-size: 12px; overflow-wrap: anywhere; }
    #chat-error:not(:empty) { margin-bottom: 6px; }
    @media (max-width: 780px) {
      .split .chat-heading { padding: 6px 12px; }
      .split .composer { padding: 6px 10px 8px; }
      .split .composer-box { padding: 6px 8px; }
      .split #chat-input { min-height: 24px; max-height: 10vh; }
      .split .composer-actions { margin-top: 2px; }
    }
    .sys-line {
      text-align: center;
      color: var(--muted);
      font-size: 12px;
      padding: 2px 10px;
      line-height: 1.45;
    }
    .msg-row { display: flex; flex-direction: column; max-width: 100%; width: 100%; min-width: 0; }
    .msg-row.inbound { align-self: flex-start; align-items: flex-start; }
    .msg-row.agent { align-self: flex-start; align-items: flex-start; }
    .msg-row.inbound.left { align-self: flex-start; align-items: flex-start; }
    .msg-row.user-right { align-self: flex-end; align-items: flex-end; max-width: 80%; width: auto; }
    .msg-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      max-width: 100%;
      overflow-wrap: anywhere;
      gap: 6px;
      font-size: 11.5px;
      color: var(--muted);
      margin-bottom: 7px;
    }
    .role-pill {
      font-size: 11px;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: 0;
      border: 1px solid transparent;
    }
    .tok-pill {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 0;
      background: #f1f5f9;
      color: #475569;
      border: 1px solid #e2e8f0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      white-space: nowrap;
    }
    .tok-pill.est { border-style: dashed; color: #64748b; }
    .msg-bubble {
      border-radius: 0;
      padding: 12px 16px;
      font-size: 14.5px;
      line-height: 1.75;
      max-width: 100%;
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
      border: 1px solid var(--line);
      background: #ffffff;
      box-shadow: none;
    }
    .msg-row.user-right .msg-bubble {
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      padding: 10px 16px;
    }
    .msg-row.formatted {
      border: 1px solid var(--line);
      padding: 12px 14px;
    }
    .formatted .msg-meta {
      width: 100%;
      flex-wrap: wrap;
      font-size: 12px;
      margin-bottom: 8px;
    }
    .formatted strong { font-size: 13px; color: var(--text); overflow-wrap: anywhere; }
    .formatted time { margin-left: auto; white-space: nowrap; }
    .formatted .msg-body { white-space: pre-wrap; font-size: 13.5px; line-height: 1.5; max-width: 100%; }
    .formatted a { color: var(--accent); }
    .msg-body {
      color: #334155;
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .md-body p { margin: 0 0 10px; }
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
      border-radius: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .md-body pre {
      margin: 6px 0;
      padding: 8px 10px;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 0;
      overflow-x: auto;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .md-body pre code { border: none; background: transparent; padding: 0; font-size: 12px; line-height: 1.45; }
    .md-body a { color: var(--accent); text-decoration: underline; }
    .mention-tag {
      display: inline-block;
      padding: 0 5px;
      border-radius: 0;
      background: #eff6ff;
      color: #1d4ed8;
      font-weight: 600;
      font-size: 0.94em;
    }
    .empty {
      padding: 36px 16px;
      text-align: center;
      color: var(--muted);
    }
`;

const CHAT_TOGGLE = `
      <button type="button" class="btn" id="chat-toggle" aria-controls="pane-chat" aria-expanded="false" hidden>
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <rect x="1.75" y="3" width="16.5" height="14" rx="2"/><path d="M12 3v14"/>
        </svg>
        <span>打开群聊</span>
      </button>
`;

const CHAT_PANE = `
    <div id="chat-divider" role="separator" tabindex="0" aria-label="调整群聊宽度"
         aria-orientation="vertical" aria-controls="pane-chat" hidden></div>
    <section class="pane" id="pane-chat" hidden>
      <div class="chat-heading">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-6 4V5a1 1 0 0 1 1-1Z"/>
          <path d="M7 9h10M7 13h6"/>
        </svg>
        Bobber 群聊
        <button type="button" class="btn" id="chat-latest" hidden>↓ 回到最新</button>
      </div>
      <div class="chat-scroll" id="chat-scroll" tabindex="0" aria-label="聊天记录">
        <div class="chat-list" id="chat-list"></div>
      </div>
      <form class="composer" id="chat-form">
        <div id="chat-error" role="alert"></div>
        <div class="composer-box">
          <div id="mention-list" role="listbox" aria-label="群成员" hidden></div>
          <textarea id="chat-input" rows="1" aria-label="发到当前 Bobber 群" aria-autocomplete="list"
                    aria-controls="mention-list" placeholder="发送消息，输入 @ 查看群成员" disabled></textarea>
          <div class="composer-actions">
            <span id="chat-hint">Enter 发送 · Shift + Enter 换行</span>
            <button type="submit" id="chat-send" disabled>发送</button>
          </div>
        </div>
      </form>
    </section>
`;

export function renderGroupDetailPage(instanceName: string, groupId: string): string {
  const { kind, url: blueprintUrl } = resolveGroupIndexPath(instanceName, groupId);
  const hasBlueprint = Boolean(blueprintUrl);
  const payload = {
    ...chatConfig(instanceName, groupId, kind),
    hasBlueprint, blueprintUrl, live: buildLiveSequences(instanceName),
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(groupId)} · ${escHtml(instanceName)}</title>
  <style>
    ${BASE_CSS}
    body {
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .detail-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--line);
      background: var(--surface);
      flex-shrink: 0;
    }
    .detail-title-wrap {
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .detail-home {
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      color: var(--muted);
      flex-shrink: 0;
    }
    .detail-home:is(:hover, :focus-visible) { color: var(--accent); }
    .detail-inst {
      font-size: 11px;
      padding: 2px 6px;
      border: 1px solid var(--line-strong);
      background: var(--bg);
      color: var(--muted);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .detail-title {
      font-weight: 600;
      font-size: 13.5px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .detail-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .tabs {
      display: inline-flex;
      border: 1px solid var(--line-strong);
      background: var(--bg);
    }
    .tab-btn {
      appearance: none;
      border: 0;
      border-right: 1px solid var(--line);
      background: transparent;
      color: var(--muted);
      padding: 4px 10px;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .tab-btn:last-child { border-right: 0; }
    .tab-btn:hover { color: var(--text); background: var(--surface); }
    .tab-btn.active {
      background: var(--accent);
      color: #ffffff;
      font-weight: 500;
    }
    ${CHAT_CSS}
    .pane-blueprint {
      overflow: hidden;
    }
    .pane-blueprint iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      background: var(--bg);
    }
    @media (max-width: 780px) {
      .detail-top { flex-wrap: wrap; gap: 5px; padding: 6px 10px; }
      .detail-right { gap: 4px; }
      .tab-btn { padding: 4px 8px; }
    }
    .usage-wrap {
      max-width: 1000px;
      margin: 0 auto;
      padding: 20px 36px 32px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }
    .kpi {
      border: 1px solid var(--line);
      background: var(--surface);
      padding: 12px;
    }
    .kpi-label { font-size: 11.5px; color: var(--muted); margin-bottom: 4px; }
    .kpi-val { font-size: 18px; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .kpi-sub { font-size: 11px; color: var(--muted); margin-top: 4px; }
    .usage-card {
      overflow-x: auto;
      border: 1px solid var(--line);
      background: var(--bg);
      margin-bottom: 14px;
    }
    .usage-card h3 {
      margin: 0;
      padding: 8px 12px;
      font-size: 12.5px;
      background: var(--surface);
      border-bottom: 1px solid var(--line);
    }
    table.usage-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    table.usage-table th, table.usage-table td {
      padding: 7px 10px;
      border-bottom: 1px solid var(--line);
      text-align: left;
    }
    table.usage-table tr:last-child td { border-bottom: 0; }
    table.usage-table .num {
      text-align: right;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
  </style>
</head>
<body>
  <header class="detail-top">
    <div class="detail-title-wrap">
      <a class="detail-home" href="/hub?instance=${encodeURIComponent(instanceName)}" title="回到首页" aria-label="回到首页">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 10 12 2.5 21 10v11h-6v-7H9v7H3Z"/>
        </svg>
      </a>
      <span class="detail-inst">${escHtml(instanceName)}</span>
      <span class="detail-title" id="detail-title">${escHtml(groupId)}</span>
    </div>
    <div class="detail-right">
      <div class="tabs" id="detail-tabs">
        <button type="button" class="tab-btn" id="tab-split" data-tab="split">${hasBlueprint ? "工作台" : "群聊"}</button>
        <button type="button" class="tab-btn" id="tab-usage" data-tab="usage">Token 消耗</button>
      </div>
    ${CHAT_TOGGLE}
      <button type="button" class="btn" id="detail-refresh-btn">刷新</button>
    </div>
  </header>

  <main class="detail-body">
    <section class="pane pane-blueprint" id="pane-blueprint" hidden>
      <iframe id="blueprint-iframe" title="蓝图"></iframe>
    </section>
    <section class="pane" id="pane-usage" hidden>
      <div class="usage-wrap" id="usage-wrap"></div>
    </section>
    ${CHAT_PANE}
  </main>

  <script id="detail-data" type="application/json">${safeJsonScript(payload)}</script>
  <script type="module">
    const data = JSON.parse(document.getElementById("detail-data").textContent || "{}");
    ${chatClient()}
    await mountChat(data, data.live);
  </script>
</body>
</html>`;
}

function chatClient(): string {
  return `
  async function mountChat(data, liveState, home = false) {
    // A blueprint can format inbound events in the browser, without changing the message log.
    let formatChatMessage;
    if (data.chatFormatUrl) {
      try {
        ({ formatChatMessage } = await import(data.chatFormatUrl));
      } catch (err) {
        console.warn("Chat formatter unavailable", err);
      }
    }


    const titleEl = document.getElementById("detail-title");
    const refreshBtn = document.getElementById("detail-refresh-btn");
    const tabBtns = Array.from(document.querySelectorAll(".tab-btn"));
    const paneBlueprint = document.getElementById("pane-blueprint");
    const paneChat = document.getElementById("pane-chat");
    const paneUsage = document.getElementById("pane-usage");
    const bpIframe = document.getElementById("blueprint-iframe");
    const chatListEl = document.getElementById("chat-list");
    const chatScroll = document.getElementById("chat-scroll");
    const latestBtn = document.getElementById("chat-latest");
    const chatForm = document.getElementById("chat-form");
    const chatInput = document.getElementById("chat-input");
    const sendBtn = document.getElementById("chat-send");
    const chatError = document.getElementById("chat-error");
    const chatHint = document.getElementById("chat-hint");
    let sending = false;
    let followLatest = true;
    let lastMessages = "";
    let revision = 0;
    let renderedRevision = 0;
    const usageWrapEl = document.getElementById("usage-wrap");

    function fmtTok(n) {
      const v = Number(n || 0);
      if (v >= 1000000) return (v / 1000000).toFixed(1) + "M";
      if (v >= 1000) return (v / 1000).toFixed(1) + "k";
      return String(v);
    }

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

    function roleStyle(actor) {
      const name = actor.startsWith("agent:") ? actor.slice(6) : actor;
      const prefix = name.split("-")[0];
      return ROLE_COLORS[prefix] || ["#f1f5f9", "#334155", "#cbd5e1"];
    }

${MONITOR_MD_JS}

    function renderFormattedMessage(m) {
      if (typeof formatChatMessage !== "function") return null;
      try {
        const parts = formatChatMessage(m);
        if (!Array.isArray(parts) || !parts.length) return null;
        const fragment = document.createDocumentFragment();
        for (const part of parts) {
          const row = document.createElement("div");
          row.className = "msg-row inbound formatted";
          row.dataset.msgId = m.id;
          const meta = document.createElement("div");
          meta.className = "msg-meta";
          const name = document.createElement("strong");
          name.textContent = part.name || "";
          const time = document.createElement("time");
          time.textContent = fmtTime(part.ts || m.ts);
          meta.append(name, time);
          const body = document.createElement("div");
          body.className = "msg-body";
          body.append(part.body);
          row.append(meta, body);
          fragment.append(row);
        }
        return fragment;
      } catch (err) {
        console.warn("Could not format chat message", m.id, err);
        return null;
      }
    }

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

    function currentGroup() {
      const groups = (liveState && Array.isArray(liveState.groups)) ? liveState.groups : [];
      return groups.find((g) => g.id === data.groupId) || null;
    }

    const workspace = paneChat.parentElement;
    const chatToggle = document.getElementById("chat-toggle");
    const divider = document.getElementById("chat-divider");
    const narrow = window.matchMedia("(width < 1000px)");
    const widthKey = "bobber.workspace.chatWidth";
    const minWidth = 400;
    let preferredWidth = minWidth;
    try {
      const saved = Number(localStorage.getItem(widthKey));
      if (Number.isFinite(saved) && saved >= minWidth) preferredWidth = saved;
    } catch {}
    let desktopOpen = true;
    let overlayOpen = false;
    let drag = null;

    function maxChatWidth() {
      return Math.floor(workspace.clientWidth * 0.4);
    }

    function setChatWidth(width) {
      const max = maxChatWidth();
      const value = Math.max(minWidth, Math.min(Math.round(width), max));
      workspace.style.setProperty("--chat-width", value + "px");
      divider.hidden = max <= minWidth;
      divider.setAttribute("aria-valuemin", String(minWidth));
      divider.setAttribute("aria-valuemax", String(max));
      divider.setAttribute("aria-valuenow", String(value));
      divider.setAttribute("aria-valuetext", value + " 像素");
      return value;
    }

    function saveChatWidth() {
      try { localStorage.setItem(widthKey, String(preferredWidth)); } catch {}
    }

    function endDrag() {
      if (!drag) return;
      const { id } = drag;
      drag = null;
      workspace.classList.remove("resizing");
      if (divider.hasPointerCapture(id)) divider.releasePointerCapture(id);
      saveChatWidth();
    }

    divider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      divider.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, width: paneChat.offsetWidth };
      workspace.classList.add("resizing");
    });
    divider.addEventListener("pointermove", (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      preferredWidth = setChatWidth(drag.width + drag.x - event.clientX);
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
      divider.addEventListener(name, (event) => {
        if (drag && drag.id === event.pointerId) endDrag();
      });
    }
    window.addEventListener("blur", endDrag);
    divider.addEventListener("keydown", (event) => {
      const width = paneChat.offsetWidth;
      const next = { ArrowLeft: width + 16, ArrowRight: width - 16, Home: minWidth, End: maxChatWidth() };
      if (!Object.hasOwn(next, event.key)) return;
      event.preventDefault();
      preferredWidth = setChatWidth(next[event.key]);
      saveChatWidth();
    });

    function syncChat() {
      const split = home || !paneBlueprint.hidden || !paneUsage.hidden;
      const open = narrow.matches ? overlayOpen : desktopOpen;
      workspace.classList.toggle("split", split);
      workspace.classList.toggle("overlay", split && narrow.matches);
      chatToggle.hidden = !split;
      chatToggle.setAttribute("aria-expanded", String(open));
      chatToggle.querySelector("span").textContent = open ? "收起群聊" : "打开群聊";
      paneChat.hidden = split && !open;
      if (!split || narrow.matches || !open) divider.hidden = true;
      if (paneChat.hidden) return;
      if (split && !narrow.matches) setChatWidth(preferredWidth);
      sizeInput();
      if (followLatest) scrollChatToBottom();
    }

    chatToggle.addEventListener("click", () => {
      if (narrow.matches) overlayOpen = !overlayOpen;
      else desktopOpen = !desktopOpen;
      syncChat();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing && overlayOpen && !paneChat.hidden) {
        overlayOpen = false;
        syncChat();
        chatToggle.focus();
      }
    });
    narrow.addEventListener("change", () => {
      endDrag();
      overlayOpen = false;
      syncChat();
    });

    function applyTab(tab) {
      const showUsage = tab === "usage";
      for (const btn of tabBtns) {
        btn.classList.toggle("active", btn.dataset.tab === tab);
        btn.setAttribute("aria-pressed", String(btn.dataset.tab === tab));
      }
      paneBlueprint.hidden = !data.hasBlueprint || showUsage;
      paneUsage.hidden = !showUsage;
      if (!paneBlueprint.hidden && data.blueprintUrl && !bpIframe.src) {
        bpIframe.src = data.blueprintUrl;
      }
      syncChat();
    }

    function scrollChatToBottom() {
      followLatest = true;
      latestBtn.hidden = true;
      chatScroll.scrollTop = chatScroll.scrollHeight;
    }

    latestBtn.addEventListener("click", scrollChatToBottom);
    chatScroll.addEventListener("scroll", () => {
      if (paneChat.hidden) return;
      followLatest = chatScroll.scrollHeight - chatScroll.clientHeight - chatScroll.scrollTop < 32;
      latestBtn.hidden = followLatest;
    });
    const chatResize = new ResizeObserver(() => {
      if (followLatest && !paneChat.hidden) scrollChatToBottom();
    });
    chatResize.observe(chatScroll);
    chatResize.observe(chatListEl);
    window.addEventListener("resize", syncChat);
    new ResizeObserver(() => {
      if (!paneChat.hidden) sizeInput();
    }).observe(paneChat);

    function sizeInput() {
      chatInput.style.height = "auto";
      chatInput.style.height = chatInput.scrollHeight + "px";
    }

    const mentionList = document.getElementById("mention-list");
    let activeMention = 0;

    function closeMentions() {
      mentionList.hidden = true;
      chatInput.removeAttribute("aria-activedescendant");
    }

    function mentionAtCursor() {
      const end = chatInput.selectionStart;
      if (chatInput.disabled || end !== chatInput.selectionEnd) return null;
      // Allow Chinese text immediately before @, but skip email addresses and URLs.
      const match = chatInput.value.slice(0, end).match(/(?:^|[^\\w./+%-])[@＠]([\\w-]*)$/);
      if (!match) return null;
      return { start: end - match[1].length - 1, end, query: match[1].toLowerCase() };
    }

    function highlightMention(index) {
      const options = mentionList.children;
      options[activeMention]?.setAttribute("aria-selected", "false");
      activeMention = (index + options.length) % options.length;
      const option = options[activeMention];
      option.setAttribute("aria-selected", "true");
      chatInput.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    }

    function updateMentions() {
      const token = mentionAtCursor();
      if (!token) return closeMentions();
      const roles = data.mentionRoles.filter(role => role.toLowerCase().includes(token.query));
      if (!roles.length) return closeMentions();
      mentionList.replaceChildren(...roles.map((role, i) => {
        const option = document.createElement("div");
        option.id = "mention-" + i;
        option.setAttribute("role", "option");
        option.textContent = "@" + role + (role === (USER_ROLE || "user") ? "（我）" : "");
        option.addEventListener("click", () => chooseMention(role));
        return option;
      }));
      mentionList.hidden = false;
      highlightMention(0);
    }

    function chooseMention(role) {
      const token = mentionAtCursor();
      closeMentions();
      if (!token) return;
      chatInput.setRangeText("@" + role + " ", token.start, token.end, "end");
      chatInput.focus({ preventScroll: true });
      chatInput.dispatchEvent(new Event("input", { bubbles: true }));
    }

    mentionList.addEventListener("mousedown", ev => ev.preventDefault());
    chatInput.addEventListener("blur", closeMentions);
    chatInput.addEventListener("click", updateMentions);
    chatInput.addEventListener("compositionstart", closeMentions);
    chatInput.addEventListener("compositionend", updateMentions);
    chatInput.addEventListener("keyup", ev => {
      if (!ev.isComposing && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) updateMentions();
    });

    function updateComposer() {
      const group = currentGroup();
      const reason = !data.isUp ? "实例未运行" :
        (!group && !home) || group?.isUngrouped ? "请选择具体分组" :
        group?.archived || group?.retired ? "分组已归档，请先恢复" : "";
      chatInput.disabled = !!reason;
      if (reason) closeMentions();
      chatHint.textContent = reason || "Enter 发送 · Shift + Enter 换行";
      sendBtn.disabled = !!reason || sending || !chatInput.value.trim();
      sendBtn.textContent = sending ? "发送中…" : "发送";
    }

    chatInput.addEventListener("input", (ev) => {
      chatError.textContent = "";
      sizeInput();
      updateComposer();
      if (!ev.isComposing) updateMentions();
    });
    chatInput.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (!mentionList.hidden && !ev.shiftKey && ["ArrowUp", "ArrowDown", "Escape", "Enter", "Tab"].includes(ev.key)) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.key === "Escape") closeMentions();
        else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") highlightMention(activeMention + (ev.key === "ArrowUp" ? -1 : 1));
        else if (!ev.repeat) mentionList.children[activeMention].click();
        return;
      }
      if (ev.key !== "Enter" || ev.shiftKey) return;
      ev.preventDefault();
      if (!ev.repeat && !sendBtn.disabled) chatForm.requestSubmit();
    });
    chatForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const draft = chatInput.value;
      if (sending || chatInput.disabled || !draft.trim()) return;
      closeMentions();
      sending = true;
      chatError.textContent = "";
      updateComposer();
      chatInput.focus({ preventScroll: true });
      const request = ++revision;
      try {
        const res = await fetch("/monitor/" + data.encodedName + "/emit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ group: data.groupId, text: draft.trim() }),
        });
        const result = await res.json();
        if (!res.ok || !result.ok || !result.id) throw new Error(result.error || "未收到入队确认");
        if (chatInput.value === draft) {
          chatInput.value = "";
          sizeInput();
        }
        applyLive(result.live, request);
        scrollChatToBottom();
      } catch (err) {
        chatError.textContent = "未确认发送，请核对群聊后再试。" + err.message;
      } finally {
        sending = false;
        updateComposer();
      }
    });

    function fmtTime(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      if (isNaN(d.getTime())) return String(ts);
      const pad = (n) => String(n).padStart(2, "0");
      return pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    function renderChat(g) {
      const rawMsgs = g && Array.isArray(g.messages) ? g.messages : [];
      const msgs = rawMsgs.filter((m) => m.from !== "router" && m.from !== "super");
      const snapshot = JSON.stringify(msgs);
      if (snapshot === lastMessages) return;
      lastMessages = snapshot;
      // The monitor drops the oldest runs as messages arrive. Keep the visible row in place.
      const previousTop = chatScroll.scrollTop;
      const edge = chatScroll.getBoundingClientRect().top;
      const anchor = !followLatest && !paneChat.hidden &&
        Array.from(chatListEl.children).find(row => row.dataset.msgId && row.getBoundingClientRect().bottom > edge);
      const offset = anchor && anchor.getBoundingClientRect().top - edge;
      chatListEl.replaceChildren();
      if (!msgs.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "该分组暂无群聊记录。";
        chatListEl.appendChild(empty);
        return;
      }
      for (const m of msgs) {
        if (m.from === "system") {
          const sys = document.createElement("div");
          sys.className = "sys-line";
          sys.textContent = String(m.summary || m.content || "").trim();
          chatListEl.appendChild(sys);
          continue;
        }

        const isAgent = String(m.from || "").startsWith("agent:");
        const formatted = isAgent ? null : renderFormattedMessage(m);
        chatListEl.appendChild(formatted || renderBubble(m, !isAgent));
      }
      if (followLatest) scrollChatToBottom();
      else {
        const match = anchor && Array.from(chatListEl.children).find(row =>
          row.dataset.msgId === anchor.dataset.msgId && row.textContent === anchor.textContent);
        chatScroll.scrollTop = match ? chatScroll.scrollTop + match.getBoundingClientRect().top - edge - offset : previousTop;
      }
    }

    function renderUsage(g) {
      usageWrapEl.replaceChildren();
      const summary = liveState && liveState.usageSummary;
      const byGroup = summary && Array.isArray(summary.byGroup) ? summary.byGroup : [];
      const gStat = byGroup.find((x) => x.groupId === data.groupId) || null;
      if (!gStat) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "该分组暂无 Token 消耗记录。";
        usageWrapEl.appendChild(empty);
        return;
      }

      const kpiGrid = document.createElement("div");
      kpiGrid.className = "kpi-grid";
      const kpis = [
        { label: "本组总 Token", val: (gStat.estimated ? "~" : "") + fmtTok(gStat.totalTokens), sub: "共 " + gStat.calls + " 次调用" },
        { label: "Input / Output", val: fmtTok(gStat.inputTokens) + " / " + fmtTok(gStat.outputTokens), sub: "输入与输出分布" },
        { label: "Cache 命中", val: fmtTok(gStat.cacheReadTokens), sub: "上下文缓存读取" },
      ];
      for (const k of kpis) {
        const box = document.createElement("div");
        box.className = "kpi";
        box.innerHTML =
          '<div class="kpi-label">' + k.label + "</div>" +
          '<div class="kpi-val">' + k.val + "</div>" +
          '<div class="kpi-sub">' + k.sub + "</div>";
        kpiGrid.appendChild(box);
      }
      usageWrapEl.appendChild(kpiGrid);

      const items = Array.isArray(gStat.items) ? gStat.items : [];
      if (items.length) {
        const card = document.createElement("div");
        card.className = "usage-card";
        const h3 = document.createElement("h3");
        h3.textContent = "Agent & 模型消耗明细";
        card.appendChild(h3);

        const tbl = document.createElement("table");
        tbl.className = "usage-table";
        tbl.innerHTML = '<thead><tr><th>Agent</th><th>Harness</th><th>Model</th><th class="num">调用</th><th class="num">Input</th><th class="num">Output</th><th class="num">Cache</th><th class="num">Total</th></tr></thead><tbody></tbody>';
        const tbody = tbl.querySelector("tbody");
        for (const a of items) {
          const tr = document.createElement("tr");
          tr.innerHTML =
            "<td>" + String(a.actor || "").replace(/</g, "&lt;") + "</td>" +
            "<td>" + String(a.harness || "-").replace(/</g, "&lt;") + "</td>" +
            "<td>" + String(a.model || "-").replace(/</g, "&lt;") + "</td>" +
            '<td class="num">' + (a.calls || 0) + "</td>" +
            '<td class="num">' + fmtTok(a.inputTokens) + "</td>" +
            '<td class="num">' + fmtTok(a.outputTokens) + "</td>" +
            '<td class="num">' + fmtTok(a.cacheReadTokens) + "</td>" +
            '<td class="num"><strong>' + fmtTok(a.totalTokens) + "</strong></td>";
          tbody.appendChild(tr);
        }
        card.appendChild(tbl);
        usageWrapEl.appendChild(card);
      }
    }

    function renderAll() {
      const g = currentGroup();
      if (titleEl && g?.label) titleEl.textContent = g.label;
      updateComposer();
      renderChat(g);
      if (!home) renderUsage(g);
    }

    // A table notification can race the send response. Never repaint an older snapshot.
    function applyLive(next, request = ++revision) {
      if (!next || request < renderedRevision) return;
      renderedRevision = request;
      liveState = next;
      renderAll();
    }

    async function refreshData(reloadIframe = false) {
      const request = ++revision;
      if (refreshBtn) refreshBtn.disabled = true;
      try {
        const res = await fetch("/monitor/" + data.encodedName + "/sequences", { cache: "no-store" });
        if (res.ok) applyLive(await res.json(), request);
        if (reloadIframe && data.hasBlueprint && data.blueprintUrl && bpIframe.src) {
          bpIframe.src = data.blueprintUrl + "&_r=" + Date.now();
        }
      } catch (err) {
        console.warn("Unable to refresh group", err);
      } finally {
        if (refreshBtn) refreshBtn.disabled = false;
      }
    }

    for (const btn of tabBtns) {
      btn.addEventListener("click", () => applyTab(btn.dataset.tab));
    }
    refreshBtn?.addEventListener("click", () => refreshData(true));

    let refreshTimer;
    function connectWs() {
      if (!data.isUp) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(proto + "//" + location.host + "/instance/" + data.encodedName + "/__bobber/ws");
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "table" && !refreshTimer) {
            refreshTimer = setTimeout(() => {
              refreshTimer = null;
              refreshData(false);
            }, 80);
          }
        } catch {}
      };
      ws.onopen = () => refreshData(false);
      ws.onclose = () => setTimeout(connectWs, 3000);
    }

    if (home) syncChat();
    else applyTab("split");
    renderAll();
    if (!home) connectWs();
    return { applyLive, refreshData };
  }
`;
}
