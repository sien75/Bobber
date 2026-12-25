import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { getGroupKind, openDb } from "./db.ts";
import { MONITOR_MD_JS } from "./gateway.ts";
import { listInstances, paths, readBlueprintBrief, readConfig, readGroupKindRouter, readPid, resolveDefaultGroupKind, resolveGroupKindForId } from "./instance.ts";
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
}

export function listHubInstances(): HubInstanceSummary[] {
  return listInstances().map((name) => {
    const isUp = !!readPid(name);
    let port = 0;
    let brief = "";
    try {
      const cfg = readConfig(name);
      port = cfg.port ?? 0;
      if (cfg.blueprint) brief = readBlueprintBrief(cfg.blueprint);
    } catch {}
    return { name, encodedName: encodeURIComponent(name), isUp, port, brief };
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
    const dir = join(bp, "groups", kind);
    const entry = existsSync(join(dir, "views/index.html")) ? "views/index.html" : "index.html";
    const candidate = join(dir, entry);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      const encInst = encodeURIComponent(instanceName);
      const encKind = encodeURIComponent(kind);
      const encGid = encodeURIComponent(groupId);
      return {
        kind,
        url: `/instance/${encInst}/groups/${encKind}/${entry}?group=${encGid}&embed=1`,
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

export function renderHubPage(selectedInstance?: string | null): string {
  const instances = listHubInstances();
  const initialInst =
    (selectedInstance && instances.find((i) => i.name === selectedInstance)?.name) ||
    instances.find((i) => i.isUp)?.name ||
    instances[0]?.name ||
    "";
  let initialLive: MonitorLiveSequences | null = null;
  if (initialInst) {
    try {
      initialLive = buildLiveSequences(initialInst);
    } catch {}
  }

  const payload = {
    instances,
    selectedInstance: initialInst,
    live: initialLive,
  };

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
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--text);
    }
    .hub-sub {
      font-size: 12px;
      color: var(--muted);
    }
    .inst-section {
      padding: 14px 18px;
      border-bottom: 1px solid var(--line);
      background: var(--bg);
      max-height: 244px;
      overflow-y: auto;
      scrollbar-width: thin;
      flex-shrink: 0;
    }
    .inst-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, 280px);
      gap: 14px;
    }
    .inst-card {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 8px;
      border: 1px solid var(--line);
      border-radius: 0;
      padding: 12px 14px;
      background: var(--bg);
      cursor: pointer;
      transition: border-color .14s, background .14s;
      min-height: 96px;
    }
    .inst-card:hover {
      border-color: #94a3b8;
    }
    .inst-card.active {
      border-color: var(--text);
      background: var(--bg);
    }
    .inst-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .inst-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .badge {
      font-size: 11px;
      font-weight: 500;
      padding: 1px 7px;
      border-radius: 0;
      border: 1px solid var(--line);
      background: var(--bg);
      color: var(--muted);
      white-space: nowrap;
      flex-shrink: 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .badge.up {
      color: var(--text);
      border-color: var(--line-strong);
    }
    .inst-brief {
      font-size: 12px;
      color: var(--muted);
      line-height: 1.45;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .inst-foot {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
      margin-top: 2px;
    }
    .inst-start-btn {
      padding: 3px 8px;
      font-size: 11.5px;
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
      <span class="hub-brand">Bobber</span>
      <span class="hub-sub" id="hub-sub"></span>
    </div>
    <div class="hub-header-right">
      <button type="button" class="btn" id="add-folder-btn">+ 分类</button>
      <button type="button" class="btn" id="add-group-btn">+ 分组</button>
      <button type="button" class="btn" id="toggle-archive-btn" hidden>归档</button>
      <button type="button" class="btn" id="hub-refresh-btn">刷新</button>
    </div>
  </header>
  <section class="inst-section">
    <div class="inst-grid" id="inst-strip"></div>
  </section>
  <main class="hub-body" id="hub-body"></main>
  <div class="modal-mask" id="hub-modal" hidden></div>

  <script id="hub-data" type="application/json">${safeJsonScript(payload)}</script>
  <script type="module">
    const state = JSON.parse(document.getElementById("hub-data").textContent || "{}");
    const subEl = document.getElementById("hub-sub");
    const stripEl = document.getElementById("inst-strip");
    const bodyEl = document.getElementById("hub-body");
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

    async function postMonitorApi(kind, payload) {
      const inst = currentInstanceObj();
      if (!inst) return false;
      const res = await fetch("/monitor/" + encodeURIComponent(inst.name) + "/" + kind, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return false;
      const out = await res.json().catch(() => null);
      if (out && out.live) {
        state.live = out.live;
        renderGroups();
      } else {
        await refreshAll();
      }
      return true;
    }

    function openModal({ title, confirmText, fields }) {
      return new Promise((resolve) => {
        modalEl.replaceChildren();
        const box = document.createElement("form");
        box.className = "modal-box";

        const h = document.createElement("h3");
        h.className = "modal-title";
        h.textContent = title;
        box.appendChild(h);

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

    function renderStrip() {
      stripEl.replaceChildren();
      const list = state.instances || [];
      const upCount = list.filter((i) => i.isUp).length;
      if (subEl) subEl.textContent = "共 " + list.length + " 个实例 · " + upCount + " 运行中";

      if (!list.length) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.style.gridColumn = "1 / -1";
        empty.textContent = "暂无 Bobber 实例";
        stripEl.appendChild(empty);
        return;
      }

      for (const inst of list) {
        const card = document.createElement("div");
        card.className = "inst-card " + (inst.isUp ? "up" : "down") + (inst.name === state.selectedInstance ? " active" : "");
        card.addEventListener("click", () => selectInstance(inst.name));

        const top = document.createElement("div");
        top.className = "inst-card-top";
        const nameEl = document.createElement("span");
        nameEl.className = "inst-name";
        nameEl.textContent = inst.name;
        const badge = document.createElement("span");
        badge.className = "badge " + (inst.isUp ? "up" : "down");
        badge.textContent = (inst.isUp ? "up" : "down") + (inst.port ? " · :" + inst.port : "");
        top.appendChild(nameEl);
        top.appendChild(badge);
        card.appendChild(top);

        const brief = document.createElement("div");
        brief.className = "inst-brief";
        brief.textContent = inst.brief || "无蓝图说明";
        card.appendChild(brief);

        const foot = document.createElement("div");
        foot.className = "inst-foot";
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "btn inst-start-btn";
        startBtn.textContent = "复制启动 Prompt";
        startBtn.disabled = !!inst.isUp;
        startBtn.title = inst.isUp ? "实例已运行中" : "复制启动该实例的 Prompt 发给 agy";
        startBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (inst.isUp) return;
          const prompt = "请帮我启动 Bobber 实例 " + inst.name + "（运行 bobber up " + inst.name + "），并确认运行正常。";
          const ok = await copyPlainText(prompt);
          startBtn.textContent = ok ? "已复制 ✓" : "复制失败";
          setTimeout(() => { startBtn.textContent = "复制启动 Prompt"; }, 1600);
        });
        foot.appendChild(startBtn);
        card.appendChild(foot);

        stripEl.appendChild(card);
      }
    }

    function renderGroups() {
      bodyEl.replaceChildren();
      const inst = currentInstanceObj();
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
        toggleArchiveBtn.hidden = archivedGroups.length === 0 && !showArchived;
        toggleArchiveBtn.textContent = showArchived ? "返回活跃" : ("归档 (" + archivedGroups.length + ")");
      }
      const allGroups = showArchived ? archivedGroups : activeGroups;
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
          sections.push({ title: f.name, groups: gs });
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
            const href = "/group/" + encodeURIComponent(inst.name) + "/" + encodeURIComponent(String(g.id || "")) + "?from=hub";
            location.href = href;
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
        if (res.ok) state.live = await res.json();
      } catch {}
    }

    async function selectInstance(name) {
      if (state.selectedInstance === name && state.live) return;
      state.selectedInstance = name;
      showArchived = false;
      closeContextMenu();
      renderStrip();
      await fetchInstanceLive(name);
      renderGroups();
    }

    async function refreshAll() {
      refreshBtn.disabled = true;
      try {
        const res = await fetch("/__hub/state" + (state.selectedInstance ? "?instance=" + encodeURIComponent(state.selectedInstance) : ""), { cache: "no-store" });
        if (res.ok) {
          const next = await res.json();
          state.instances = next.instances || [];
          state.selectedInstance = next.selectedInstance || "";
          state.live = next.live || null;
          renderStrip();
          renderGroups();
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

    renderStrip();
    renderGroups();
  </script>
</body>
</html>`;
}

export function renderGroupDetailPage(instanceName: string, groupId: string): string {
  const isUp = !!readPid(instanceName);
  const { kind, url: blueprintUrl } = resolveGroupIndexPath(instanceName, groupId);
  let port = 0;
  let userRole = "";
  try {
    const cfg = readConfig(instanceName);
    port = cfg.port ?? 0;
    if (cfg.blueprint) {
      const targetKind = kind || resolveDefaultGroupKind(cfg.blueprint);
      userRole = targetKind ? (readGroupKindRouter(cfg.blueprint, targetKind)?.userRole || "") : "";
    }
  } catch {}
  const live = buildLiveSequences(instanceName);
  const hasBlueprint = Boolean(blueprintUrl);

  const payload = {
    instanceName,
    encodedName: encodeURIComponent(instanceName),
    groupId,
    encodedGroupId: encodeURIComponent(groupId),
    kind,
    userRole,
    hasBlueprint,
    blueprintUrl,
    isUp,
    port,
    live,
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
    .detail-back {
      text-decoration: none;
      color: var(--muted);
      font-size: 12px;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .detail-back:hover { color: var(--text); }
    .detail-back[hidden] { display: none; }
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
    .tab-btn[hidden] { display: none; }
    .detail-body {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .pane {
      flex: 1;
      min-height: 0;
      width: 100%;
      overflow-y: auto;
    }
    .pane[hidden] { display: none; }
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
    #pane-chat {
      background: var(--bg);
    }
    .chat-list {
      max-width: 1000px;
      margin: 0 auto;
      padding: 28px 40px 44px;
      display: flex;
      flex-direction: column;
      gap: 32px;
      background: var(--bg);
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
    .empty {
      padding: 36px 16px;
      text-align: center;
      color: var(--muted);
    }
  </style>
</head>
<body>
  <header class="detail-top">
    <div class="detail-title-wrap">
      <a class="detail-back" id="detail-back" href="/hub?instance=${encodeURIComponent(instanceName)}" hidden>← 返回</a>
      <span class="detail-inst">${escHtml(instanceName)}</span>
      <span class="detail-title" id="detail-title">${escHtml(groupId)}</span>
    </div>
    <div class="detail-right">
      <div class="tabs" id="detail-tabs">
        <button type="button" class="tab-btn" id="tab-blueprint" data-tab="blueprint" ${hasBlueprint ? "" : "hidden"}>蓝图</button>
        <button type="button" class="tab-btn" id="tab-chat" data-tab="chat">群聊</button>
        <button type="button" class="tab-btn" id="tab-usage" data-tab="usage">Token 消耗</button>
      </div>
      <button type="button" class="btn" id="detail-refresh-btn">刷新</button>
    </div>
  </header>

  <main class="detail-body">
    <section class="pane pane-blueprint" id="pane-blueprint" hidden>
      <iframe id="blueprint-iframe"></iframe>
    </section>
    <section class="pane" id="pane-chat" hidden>
      <div class="chat-list" id="chat-list"></div>
    </section>
    <section class="pane" id="pane-usage" hidden>
      <div class="usage-wrap" id="usage-wrap"></div>
    </section>
  </main>

  <script id="detail-data" type="application/json">${safeJsonScript(payload)}</script>
  <script type="module">
    const data = JSON.parse(document.getElementById("detail-data").textContent || "{}");
    let liveState = data.live || null;
    let activeTab = data.hasBlueprint ? "blueprint" : "chat";

    const titleEl = document.getElementById("detail-title");
    const backEl = document.getElementById("detail-back");
    if (backEl && new URLSearchParams(location.search).get("from") === "hub") {
      backEl.hidden = false;
    }
    const refreshBtn = document.getElementById("detail-refresh-btn");
    const tabBtns = Array.from(document.querySelectorAll(".tab-btn"));
    const paneBlueprint = document.getElementById("pane-blueprint");
    const paneChat = document.getElementById("pane-chat");
    const paneUsage = document.getElementById("pane-usage");
    const bpIframe = document.getElementById("blueprint-iframe");
    const chatListEl = document.getElementById("chat-list");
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

    function applyTab(tab) {
      if (tab === "blueprint" && !data.hasBlueprint) tab = "chat";
      activeTab = tab;
      for (const btn of tabBtns) {
        btn.classList.toggle("active", btn.dataset.tab === activeTab);
      }
      paneBlueprint.hidden = activeTab !== "blueprint";
      paneChat.hidden = activeTab !== "chat";
      paneUsage.hidden = activeTab !== "usage";
      if (activeTab === "blueprint" && data.blueprintUrl && !bpIframe.src) {
        bpIframe.src = data.blueprintUrl;
      }
      if (activeTab === "chat") {
        scrollChatToBottom();
      }
    }

    function scrollChatToBottom() {
      paneChat.scrollTop = paneChat.scrollHeight;
      requestAnimationFrame(() => {
        paneChat.scrollTop = paneChat.scrollHeight;
      });
    }

    function fmtTime(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      if (isNaN(d.getTime())) return String(ts);
      const pad = (n) => String(n).padStart(2, "0");
      return pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    function renderChat(g) {
      chatListEl.replaceChildren();
      const rawMsgs = g && Array.isArray(g.messages) ? g.messages : [];
      const msgs = rawMsgs.filter((m) => m.from !== "router" && m.from !== "super");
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
        chatListEl.appendChild(renderBubble(m, !isAgent));
      }
      if (activeTab === "chat") {
        scrollChatToBottom();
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
      if (g && g.label) titleEl.textContent = g.label;
      renderChat(g);
      renderUsage(g);
    }

    async function refreshData(reloadIframe = false) {
      refreshBtn.disabled = true;
      try {
        const res = await fetch("/monitor/" + data.encodedName + "/sequences", { cache: "no-store" });
        if (res.ok) {
          liveState = await res.json();
          renderAll();
        }
        if (reloadIframe && data.hasBlueprint && data.blueprintUrl && bpIframe.src) {
          bpIframe.src = data.blueprintUrl + "&_r=" + Date.now();
        }
      } finally {
        refreshBtn.disabled = false;
      }
    }

    for (const btn of tabBtns) {
      btn.addEventListener("click", () => applyTab(btn.dataset.tab));
    }
    refreshBtn.addEventListener("click", () => refreshData(true));

    function connectWs() {
      if (!data.isUp) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(proto + "//" + location.host + "/instance/" + data.encodedName + "/__bobber/ws");
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "table") refreshData(false);
        } catch {}
      };
      ws.onclose = () => setTimeout(connectWs, 3000);
    }

    applyTab(activeTab);
    renderAll();
    connectWs();
  </script>
</body>
</html>`;
}
