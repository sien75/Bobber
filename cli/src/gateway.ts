// Unified Bobber HTTP + WebSocket gateway on port 7500+ routing instances by /instance/<name>/ and monitor by /monitor/<name>.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bobberHome, listInstances, paths, readConfig, readPid } from "./instance.ts";
import { buildArchPrompt, buildLiveSequences, readMonitorReport } from "./monitor.ts";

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
  .stage {
    border: 1px solid var(--line);
    border-radius: 10px;
    background: #ffffff;
    padding: 16px;
    overflow: auto;
  }
  .stage img { display: block; max-width: 100%; height: auto; margin: 0 auto; }
  .mmd-src {
    margin: 0;
    font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--text);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .mermaid-svg svg { display: block; max-width: 100%; height: auto; margin: 0 auto; }
  .run-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
  .run-tab {
    appearance: none;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--text);
    border-radius: 8px;
    padding: 6px 10px;
    font-size: 12px;
    font-family: inherit;
    cursor: pointer;
    transition: border-color .15s, background .15s;
  }
  .run-tab:hover { border-color: #cbd5e1; }
  .run-tab.active { background: var(--accent); border-color: var(--accent); color: #ffffff; }
  .seq-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  body.monitor-page { height: 100vh; overflow: hidden; }
  .monitor-split { display: grid; grid-template-columns: minmax(360px, 44%) 1fr; grid-template-rows: minmax(0, 1fr); height: 100vh; width: 100vw; }
  .monitor-left { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; overflow: hidden; border-right: 1px solid var(--line); background: var(--bg); }
  .monitor-info { padding: 14px 18px; border-bottom: 1px solid var(--line); background: var(--surface); flex-shrink: 0; }
  .monitor-info-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .monitor-info-brief { color: var(--muted); font-size: 12.5px; margin-top: 8px; line-height: 1.45; }
  .monitor-info-path { font: 11.5px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); margin-top: 4px; word-break: break-all; }
  .monitor-arch { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 14px 18px; overflow: hidden; }
  .monitor-arch .section-head { margin-bottom: 10px; flex-shrink: 0; }
  .monitor-arch .stage { flex: 1; min-height: 0; overflow: auto; display: flex; align-items: center; justify-content: center; }
  .monitor-arch .stage .mermaid-svg { width: 100%; }
  .monitor-arch .placeholder { flex: 1; }
  .monitor-right { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; overflow: hidden; background: var(--bg); }
  .monitor-right-head { padding: 12px 16px; border-bottom: 1px solid var(--line); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-shrink: 0; flex-wrap: wrap; }
  .monitor-right .chat-layout {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    border: none;
    border-radius: 0;
    grid-template-columns: 210px 1fr;
    grid-template-rows: minmax(0, 1fr);
  }
  .monitor-right .chat-sidebar { height: 100%; min-height: 0; max-height: none; overflow-y: auto; }
  .monitor-right .chat-main { height: 100%; min-height: 0; overflow: hidden; }
  .monitor-right .chat-feed { flex: 1; min-height: 0; max-height: none; overflow-y: auto; }
  @media (max-width: 960px) {
    body.monitor-page { height: auto; overflow: auto; }
    .monitor-split { grid-template-columns: 1fr; height: auto; width: 100%; }
    .monitor-left { border-right: none; border-bottom: 1px solid var(--line); }
    .monitor-arch .stage { min-height: 360px; }
    .monitor-right { height: 75vh; }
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
  .group-item-name { font-size: 13px; font-weight: 600; display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .group-item-meta { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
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
  .msg-row { display: flex; flex-direction: column; max-width: 88%; }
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
    word-break: break-word;
    border: 1px solid var(--line);
    background: #ffffff;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  }
  .msg-row.inbound .msg-bubble { background: #eff6ff; border-color: #bfdbfe; }
  .msg-summary { font-weight: 600; color: var(--text); margin-bottom: 6px; }
  .msg-body { color: #334155; }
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
  }
  .md-body pre {
    margin: 6px 0;
    padding: 8px 10px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow-x: auto;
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
        const sopFile = join(cfg.blueprint, "sop.md");
        if (existsSync(sopFile)) {
          brief = readFileSync(sopFile, "utf8").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
        }
      }
    } catch {
      brief = "Invalid config";
    }
    return { name, up: !!pid, pid, port, brief };
  });

  const upCount = items.filter((it) => it.up).length;

  const cards = items.length
    ? items.map((it) => {
        const encoded = encodeURIComponent(it.name);
        return `
      <div class="card ${it.up ? "up" : "down"}">
        <div>
          <div class="row">
            <span class="name">${escHtml(it.name)}</span>
            <span class="badge ${it.up ? "up" : "down"}">${it.up ? `up · :${it.port}` : `down · :${it.port}`}</span>
          </div>
          <div class="brief">${escHtml(it.brief || "No blueprint brief")}</div>
          <div class="path">/instance/${escHtml(it.name)}/</div>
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

function renderArchBody(encodedName: string, report: ReturnType<typeof readMonitorReport>): string {
  const arch = report.arch;
  if (!arch) {
    return `<div class="placeholder">暂无架构图 · 点击右上角「复制架构图 Prompt」粘贴到你的 Harness 执行即可生成</div>`;
  }
  if (arch.kind === "image") {
    const src = `/monitor/${encodedName}/asset/${encodeURIComponent(arch.asset)}?t=${encodeURIComponent(arch.updatedAt)}`;
    return `<div class="stage"><img src="${src}" alt="实例架构图" /></div>`;
  }
  return `<div class="stage"><pre class="mmd-src" data-mermaid>${escHtml(arch.mermaid)}</pre></div>`;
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
      const sopFile = join(blueprint, "sop.md");
      if (existsSync(sopFile)) {
        brief = readFileSync(sopFile, "utf8").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
      }
    }
  } catch {}
  const encoded = encodeURIComponent(name);
  const report = readMonitorReport(name);
  const live = buildLiveSequences(name);

  const archUpdated = report.arch?.updatedAt ? `更新于 ${escHtml(report.arch.updatedAt)}` : "";
  const seqUpdated = live.updatedAt ? `更新于 ${escHtml(live.updatedAt)}` : "";

  const payload = {
    encodedName: encoded,
    isUp: !!pid,
    archPrompt: buildArchPrompt(name),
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
  <div class="monitor-split">
    <div class="monitor-left">
      <div class="monitor-info">
        <div class="monitor-info-top">
          <div class="topbar-left">
            <a class="back" href="/">← 返回首页</a>
            <span class="name">${escHtml(name)}</span>
            <span class="badge ${pid ? "up" : "down"}">${pid ? `up · :${port}` : `down · :${port}`}</span>
          </div>
          <a class="btn primary btn-sm" href="/instance/${encoded}/" target="_blank" rel="noopener noreferrer">进入实例</a>
        </div>
        ${brief ? `<div class="monitor-info-brief">${escHtml(brief)}</div>` : ""}
        ${blueprint ? `<div class="monitor-info-path">${escHtml(blueprint)}</div>` : ""}
      </div>

      <section class="monitor-arch">
        <div class="section-head">
          <div class="section-title">
            <h2>实例架构图</h2>
            ${archUpdated ? `<span class="meta">${archUpdated}</span>` : ""}
          </div>
          <button type="button" class="btn btn-sm" data-copy="archPrompt">复制架构图 Prompt</button>
        </div>
        ${renderArchBody(encoded, report)}
      </section>
    </div>

    <div class="monitor-right">
      <div class="monitor-right-head">
        <div class="section-title">
          <h2>运行对话流</h2>
          <span class="meta" id="seq-updated">${seqUpdated}</span>
        </div>
        <div class="seq-controls">
          <span class="badge ${pid ? "" : "down"}" id="ws-status">${pid ? "实时连接中…" : "○ 实例未运行"}</span>
          <button type="button" class="btn btn-sm" id="seq-refresh">刷新</button>
        </div>
      </div>
      <div class="chat-layout" id="chat-layout">
        <aside class="chat-sidebar" id="chat-sidebar"></aside>
        <div class="chat-main">
          <div class="chat-head" id="chat-head"></div>
          <div class="chat-feed" id="chat-feed"></div>
        </div>
      </div>
    </div>
  </div>

  <script id="monitor-data" type="application/json">${safeJsonScript(payload)}</script>
  <script type="module">
    const data = JSON.parse(document.getElementById("monitor-data").textContent || "{}");

    async function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }

    document.querySelectorAll("[data-copy]").forEach((btn) => {
      const orig = btn.textContent;
      btn.addEventListener("click", async () => {
        const key = btn.getAttribute("data-copy");
        const text = data[key] || "";
        if (!text) return;
        try {
          await copyText(text);
          btn.textContent = "已复制";
          setTimeout(() => { btn.textContent = orig; }, 1600);
        } catch {
          btn.textContent = "复制失败";
          setTimeout(() => { btn.textContent = orig; }, 1600);
        }
      });
    });

    let mermaidApi = null;
    let renderSeq = 0;

    async function ensureMermaid() {
      if (mermaidApi !== null) return mermaidApi;
      try {
        const mod = await import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs");
        mod.default.initialize({ startOnLoad: false, theme: "default", securityLevel: "loose" });
        mermaidApi = mod.default;
      } catch {
        mermaidApi = false;
      }
      return mermaidApi;
    }

    async function renderMermaidEl(el, code) {
      const api = await ensureMermaid();
      if (!api) return;
      try {
        const id = "mmd-" + (++renderSeq);
        const out = await api.render(id, code);
        const wrap = document.createElement("div");
        wrap.className = "mermaid-svg";
        wrap.innerHTML = out.svg;
        el.replaceWith(wrap);
      } catch {}
    }

    document.querySelectorAll("[data-mermaid]").forEach((el) => {
      renderMermaidEl(el, el.textContent || "");
    });

    const sidebarEl = document.getElementById("chat-sidebar");
    const headEl = document.getElementById("chat-head");
    const feedEl = document.getElementById("chat-feed");
    const seqUpdatedEl = document.getElementById("seq-updated");
    const wsStatusEl = document.getElementById("ws-status");
    const refreshBtn = document.getElementById("seq-refresh");

    let liveState = data.live || { groups: [] };
    let selectedGroupId = new URLSearchParams(location.search).get("group") || null;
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
      if (m.to === "stop") {
        actionText = m.from + " 结束本轮";
      } else if (m.to === "super") {
        actionText = m.from + " 升级给 super";
      } else if (m.to.startsWith("agent:")) {
        actionText = m.from + " 交付给 " + m.to.slice(6);
      } else {
        actionText = m.from + " → " + m.to;
      }
      const reasonPart = m.reason ? " · " + m.reason : "";
      div.textContent = actionText + reasonPart + " (" + fmtTime(m.ts) + ")";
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

      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";

      const rawContent = (m.content || "").trim();
      const summary = (m.summary || "").trim();
      if (!isInbound && summary && summary !== rawContent) {
        const sumEl = document.createElement("div");
        sumEl.className = "msg-summary";
        sumEl.textContent = summary;
        bubble.appendChild(sumEl);
      }

      const bodyText = rawContent || summary || "(empty)";
      const bodyEl = document.createElement("div");
      bodyEl.className = "msg-body md-body";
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

      row.append(meta, bubble);
      return row;
    }

    function renderSelectedGroup() {
      const groups = liveState.groups || [];
      const g = groups.find((x) => x.id === selectedGroupId) || groups[0];
      if (!headEl || !feedEl) return;

      if (!g) {
        headEl.replaceChildren();
        const empty = document.createElement("div");
        empty.className = "placeholder";
        empty.textContent = "暂无运行消息记录 · 发送请求或触发事件后将实时展示";
        feedEl.replaceChildren(empty);
        return;
      }

      const titleWrap = document.createElement("div");
      const title = document.createElement("span");
      title.className = "chat-head-title";
      title.textContent = g.isUngrouped ? "其他 · 未分组消息" : "执行组 · " + g.label;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.style.marginLeft = "10px";
      meta.textContent = g.runCount + " 轮 · " + g.hopCount + " 条 · " + g.duration;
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
          div.className = "run-divider";
          div.textContent = "Run #" + m.runId + " · " + fmtTime(m.ts);
          nodes.push(div);
        }
        if (m.from === "router" || m.from === "super") {
          nodes.push(renderSystemLine(m));
        } else if (m.from.startsWith("agent:")) {
          nodes.push(renderBubble(m, false));
        } else {
          nodes.push(renderBubble(m, true));
        }
      }
      feedEl.replaceChildren(...nodes);
      if (wasNearBottom) feedEl.scrollTop = feedEl.scrollHeight;
    }

    function renderSidebar() {
      const groups = liveState.groups || [];
      if (seqUpdatedEl && liveState.updatedAt) {
        seqUpdatedEl.textContent = "更新于 " + liveState.updatedAt;
      }
      if (!groups.length) {
        if (sidebarEl) {
          const empty = document.createElement("div");
          empty.className = "meta";
          empty.style.padding = "8px";
          empty.textContent = "暂无分组";
          sidebarEl.replaceChildren(empty);
        }
        renderSelectedGroup();
        return;
      }

      const named = groups.filter((g) => !g.isUngrouped);
      const ungrouped = groups.filter((g) => g.isUngrouped);
      if (!selectedGroupId || !groups.some((g) => g.id === selectedGroupId)) {
        selectedGroupId = (named[0] || groups[0]).id;
      }

      const makeGroupBtn = (g) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "group-item" + (g.id === selectedGroupId ? " active" : "");
        const nameRow = document.createElement("div");
        nameRow.className = "group-item-name";
        const nameSpan = document.createElement("span");
        nameSpan.textContent = g.label;
        const cntSpan = document.createElement("span");
        cntSpan.className = "badge";
        cntSpan.textContent = String(g.runCount);
        nameRow.append(nameSpan, cntSpan);

        const metaRow = document.createElement("div");
        metaRow.className = "group-item-meta";
        metaRow.textContent = (g.agents && g.agents.length ? g.agents.join(", ") : "无 agent") + " · " + fmtTime(g.lastTs);

        btn.append(nameRow, metaRow);
        btn.addEventListener("click", () => {
          selectedGroupId = g.id;
          setGroupUrl(g.id);
          renderSidebar();
          if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
        });
        return btn;
      };

      const sections = [];
      if (named.length) {
        const sec = document.createElement("div");
        const lbl = document.createElement("div");
        lbl.className = "sidebar-label";
        lbl.textContent = "执行组 (" + named.length + ")";
        const list = document.createElement("div");
        list.className = "sidebar-list";
        named.forEach((g) => list.appendChild(makeGroupBtn(g)));
        sec.append(lbl, list);
        sections.push(sec);
      }
      if (ungrouped.length) {
        const sec = document.createElement("div");
        if (named.length) sec.className = "sidebar-divider";
        const lbl = document.createElement("div");
        lbl.className = "sidebar-label";
        lbl.textContent = "其他";
        const list = document.createElement("div");
        list.className = "sidebar-list";
        ungrouped.forEach((g) => list.appendChild(makeGroupBtn(g)));
        sec.append(lbl, list);
        sections.push(sec);
      }

      if (sidebarEl) sidebarEl.replaceChildren(...sections);
      renderSelectedGroup();
    }

    async function fetchSequences() {
      try {
        const res = await fetch("/monitor/" + data.encodedName + "/sequences", { cache: "no-store" });
        if (!res.ok) return;
        liveState = await res.json();
        renderSidebar();
      } catch {}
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
          wsStatusEl.textContent = "● 实时已连接";
          wsStatusEl.className = "badge up";
        }
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === "table" && msg.data && Array.isArray(msg.data.tables)) {
          if (msg.data.tables.includes("messages") || msg.data.tables.includes("agents")) {
            scheduleRefresh();
          }
        }
      };
      ws.onclose = () => {
        if (wsStatusEl) {
          wsStatusEl.textContent = "○ 未连接（重连中）";
          wsStatusEl.className = "badge down";
        }
        setTimeout(connectWs, wsBackoff);
        wsBackoff = Math.min(wsBackoff * 2, 10000);
      };
    }

    renderSidebar();
    if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
    connectWs();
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

          const assetMatch = /^\/monitor\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/asset\/([a-zA-Z0-9._-]+)$/.exec(pathname);
          if (assetMatch) {
            const name = assetMatch[1]!;
            const file = assetMatch[2]!;
            try {
              readConfig(name);
            } catch {
              return new Response(`instance not found: ${name}`, { status: 404 });
            }
            const assetPath = join(paths(name).stateDir, file);
            if (!existsSync(assetPath)) {
              return new Response("asset not found", { status: 404 });
            }
            return new Response(Bun.file(assetPath), {
              headers: { "cache-control": "no-store" },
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
      if (isAddrInUse(err) && port < startPort + 100) continue;
      throw err;
    }
  }

  writeFileSync(
    gatewayInfoPath(),
    JSON.stringify({ pid: process.pid, port: server.port, startedAt: new Date().toISOString() }, null, 2) + "\n",
  );
  console.log(`[gateway] started: http://127.0.0.1:${server.port} (pid ${process.pid})`);

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  return server;
}
