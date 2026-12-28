// Unified Bobber HTTP + WebSocket gateway on port 7500+ routing /hub, /group/<name>/<gid>, and /instance/<name>/.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join, sep } from "node:path";
import {
  archiveGroup,
  createFolder,
  createBlueprintGroup,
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
import { hubState, inboxEntry, renderGroupDetailPage, renderHubPage } from "./hub-views.ts";
import { bobberHome, listInstances, paths, readConfig, readPid } from "./instance.ts";
import { buildLiveSequences } from "./monitor.ts";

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

const imageTypes = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".webp", "image/webp"], [".gif", "image/gif"],
]);

// Only raster attachments in this instance's media cache are available to views.
function cachedImage(name: string, relative: string): Response {
  const missing = () => new Response("not found", { status: 404 });
  try {
    const parts = decodeURIComponent(relative).split("/");
    if (parts.some(p => !p || p.startsWith(".") || p.includes("\\"))) return missing();
    const root = join(realpathSync(paths(name).stateDir), "media");
    const path = realpathSync(join(root, ...parts));
    const type = imageTypes.get(extname(path).toLowerCase());
    if (!type || !path.startsWith(root + sep) || !statSync(path).isFile()) return missing();
    return new Response(Bun.file(path), { headers: {
      "content-type": type, "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin", "cache-control": "private, no-store",
    } });
  } catch {
    return missing();
  }
}

function isAddrInUse(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === "EADDRINUSE" || /address already in use|port.*in use|EADDRINUSE/i.test(e?.message ?? "");
}

export async function runGateway(opts: { port?: number } = {}) {
  const startPort = opts.port ?? (Number(process.env.BOBBER_GATEWAY_PORT) || 7500);
  const changingInstances = new Set<string>();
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
          if (pathname === "/" || pathname === "" || pathname === "/hub" || pathname === "/hub/") {
            return new Response(renderHubPage(url.searchParams.get("instance")), {
              headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
            });
          }
          if (pathname === "/__hub/state") {
            return json(hubState(url.searchParams.get("instance")));
          }
          const lifecycle = /^\/__hub\/instances\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/(up|down)$/.exec(pathname);
          if (lifecycle) {
            if (req.method !== "POST") return json({ error: "POST required" }, 405);
            if (req.headers.get("origin") !== url.origin || req.headers.get("x-bobber-action") !== "instance" ||
                !["127.0.0.1", "localhost"].includes(url.hostname)) {
              return json({ error: "请从本机实例列表操作" }, 403);
            }
            const name = lifecycle[1]!;
            const action = lifecycle[2]!;
            if (!listInstances().includes(name)) return json({ error: "找不到实例" }, 404);
            if (changingInstances.has(name)) return json({ error: "实例正在切换状态" }, 409);
            const wantUp = action === "up";
            if (!!readPid(name) === wantUp) return json({ ok: true });
            changingInstances.add(name);
            try {
              // Use the same lifecycle and health checks as the local CLI.
              const child = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts"), action, name], {
                stdin: "ignore", stdout: "ignore", stderr: "inherit",
              });
              if (await child.exited !== 0 || !!readPid(name) !== wantUp) {
                return json({ error: "请检查实例日志并刷新状态" }, 500);
              }
              return json({ ok: true });
            } finally {
              changingInstances.delete(name);
            }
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
                const options = {
                  id: body.id ? String(body.id) : undefined,
                  title: String(body.title ?? ""),
                  folderId: body.folderId ? String(body.folderId) : null,
                  kind: body.kind ? String(body.kind) : null,
                };
                await callDaemonOrLocal(name, "group/create", options, (db) => {
                  createBlueprintGroup(db, readConfig(name).blueprint, options);
                });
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

          if (rest === "/" && req.method === "GET" && inboxEntry(cfg.blueprint)) {
            return Response.redirect(`/hub?instance=${encodeURIComponent(name)}`, 302);
          }
          const mediaPrefix = "/__bobber/media/";
          if (rest.startsWith(mediaPrefix)) {
            if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
            return cachedImage(name, rest.slice(mediaPrefix.length));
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
