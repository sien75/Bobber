// Unified Bobber HTTP + WebSocket gateway on port 7500+ routing instances by /instance/<name>/ and monitor by /monitor/<name>.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bobberHome, listInstances, paths, readConfig, readPid } from "./instance.ts";
import { buildArchPrompt, buildSequencePrompt, readMonitorReport, type MonitorSequenceItem } from "./monitor.ts";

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

export function renderMonitor(name: string, gwPort: number): string {
  const pid = readPid(name);
  let port = 0;
  try {
    port = readConfig(name).port ?? 0;
  } catch {}
  const encoded = encodeURIComponent(name);
  const report = readMonitorReport(name);
  const seqItems: MonitorSequenceItem[] = report.sequences?.items ?? [];

  const archUpdated = report.arch?.updatedAt ? `更新于 ${escHtml(report.arch.updatedAt)}` : "";
  const seqUpdated = report.sequences?.updatedAt ? `更新于 ${escHtml(report.sequences.updatedAt)}` : "";

  const seqTabs = seqItems
    .map(
      (it, idx) =>
        `<button type="button" class="run-tab${idx === 0 ? " active" : ""}" data-seq-idx="${idx}">${escHtml(it.title)}</button>`,
    )
    .join("");

  const seqBody = seqItems.length
    ? `<div class="run-tabs" id="seq-tabs">${seqTabs}</div>
       <div class="stage" id="seq-stage"></div>`
    : `<div class="placeholder">暂无运行时序图 · 可运行 <code>bobber monitor gen ${escHtml(name)}</code> 或点击右上角「复制时序图 Prompt」</div>`;

  const payload = {
    encodedName: encoded,
    archPrompt: buildArchPrompt(name),
    seqPrompt: buildSequencePrompt(name),
    sequences: seqItems,
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>运行时监控 · ${escHtml(name)} · :${gwPort}</title>
  <style>${LIGHT_THEME_CSS}</style>
</head>
<body>
  <main>
    <div class="topbar">
      <div class="topbar-left">
        <a class="back" href="/">← 返回首页</a>
        <span class="name">${escHtml(name)}</span>
        <span class="badge ${pid ? "up" : "down"}">${pid ? `up · :${port}` : `down · :${port}`}</span>
      </div>
      <a class="btn primary" href="/instance/${encoded}/" target="_blank" rel="noopener noreferrer">进入实例</a>
    </div>

    <section class="section">
      <div class="section-head">
        <div class="section-title">
          <h2>实例架构图</h2>
          ${archUpdated ? `<span class="meta">${archUpdated}</span>` : ""}
        </div>
        <button type="button" class="btn btn-sm" data-copy="archPrompt">复制架构图 Prompt</button>
      </div>
      ${renderArchBody(encoded, report)}
    </section>

    <section class="section">
      <div class="section-head">
        <div class="section-title">
          <h2>运行时序图</h2>
          ${seqUpdated ? `<span class="meta">${seqUpdated}</span>` : ""}
        </div>
        <button type="button" class="btn btn-sm" data-copy="seqPrompt">复制时序图 Prompt</button>
      </div>
      ${seqBody}
    </section>
  </main>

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

    const seqStage = document.getElementById("seq-stage");
    const seqTabs = document.querySelectorAll("[data-seq-idx]");
    async function showSequence(idx) {
      if (!seqStage || !data.sequences || !data.sequences[idx]) return;
      const item = data.sequences[idx];
      seqTabs.forEach((b) => b.classList.toggle("active", Number(b.getAttribute("data-seq-idx")) === idx));
      if (item.kind === "image" && item.asset) {
        const img = document.createElement("img");
        img.src = "/monitor/" + data.encodedName + "/asset/" + encodeURIComponent(item.asset);
        img.alt = item.title || "运行时序图";
        seqStage.replaceChildren(img);
        return;
      }
      const pre = document.createElement("pre");
      pre.className = "mmd-src";
      pre.textContent = item.mermaid || "";
      seqStage.replaceChildren(pre);
      await renderMermaidEl(pre, item.mermaid || "");
    }

    seqTabs.forEach((btn) => {
      btn.addEventListener("click", () => showSequence(Number(btn.getAttribute("data-seq-idx"))));
    });
    if (data.sequences && data.sequences.length > 0) {
      showSequence(0);
    }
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
