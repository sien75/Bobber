// The daemon: one per instance. Runs triggers, the dispatch engine, ACP agents, and hosts the user's index.html.
import type { ServerWebSocket } from "bun";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import { AgentManager } from "./agents.ts";
import {
  archiveGroup,
  createFolder,
  createGroup,
  deleteFolder,
  deleteGroup,
  execExternalSql,
  listBubbles,
  listFolders,
  moveGroupToFolder,
  normalizeGroupId,
  now,
  openDb,
  renameFolder,
  reorderFolders,
  reorderGroups,
  resolveFolderId,
  setGroupTag,
  setGroupTitle,
} from "./db.ts";
import { defaultModel, Engine, type ModelFn } from "./engine.ts";
import { CLIENT_JS } from "./frontend-client.ts";
import { listInstances, loadEnvFile, parseDuration, paths, readConfig, waitProcessGroupsDead, writeConfig, type InstanceConfig } from "./instance.ts";
import { readGateway } from "./gateway.ts";
import { parseStreamEvent, TriggerRunner } from "./triggers.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

const MAX_WORKSPACE_READ_BYTES = 2 * 1024 * 1024;

function safeJoin(root: string, rel: string): string | null {
  const p = normalize(join(root, decodeURIComponent(rel)));
  const r = resolve(root);
  return p === r || p.startsWith(r + sep) ? p : null;
}

export function safeWorkspacePath(root: string, rel: string): string | null {
  const candidate = safeJoin(root, rel);
  if (!candidate) return null;
  if (!existsSync(candidate)) return candidate;
  try {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(candidate);
    return realTarget === realRoot || realTarget.startsWith(realRoot + sep) ? realTarget : null;
  } catch {
    return null;
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

export async function runDaemon(name: string, opts: { model?: ModelFn } = {}) {
  loadEnvFile();
  const p = paths(name);
  let cfg: InstanceConfig = readConfig(name);
  const log = (s: string) => {
    const line = `[${new Date().toISOString()}] ${s}\n`;
    try {
      appendFileSync(p.daemonLog, line);
    } catch {}
  };

  const db = openDb(p.db);
  const sockets = new Set<ServerWebSocket<unknown>>();
  const broadcast = (tables: string[]) => {
    if (!tables.length) return;
    const msg = JSON.stringify({ type: "table", data: { tables } });
    for (const ws of sockets) ws.send(msg);
  };

  const agents = new AgentManager(db, name, () => cfg, (a) => p.agentLog(a), (t) => broadcast([t]));
  let engine!: Engine;
  const triggers = new TriggerRunner(
    db,
    () => cfg.blueprint,
    (tname, text, groupId, summary) => {
      log(`trigger ${tname} fired${groupId ? ` (group=${groupId})` : ""}`);
      engine.emit(`trigger:${tname}`, text, { groupId, summary });
    },
    log,
    { instance: name, triggerLog: (t) => p.triggerLog(t) },
  );
  engine = new Engine(db, agents, triggers, () => cfg.blueprint, (t) => broadcast([t]), log, opts.model ?? defaultModel);
  engine.setConfigDir(() => p.configDir);
  const closedRuns = engine.closeOrphanedRuns("daemon restarted");
  if (closedRuns.length) log(`closed ${closedRuns.length} orphaned run(s): ${closedRuns.join(", ")}`);
  triggers.reload();
  agents.reloadProfiles();

  const idleTimer = setInterval(() => {
    try {
      const ms = cfg.idleRetire && cfg.idleRetire !== "0" ? parseDuration(cfg.idleRetire) : 0;
      const r = agents.retireIdle(ms);
      if (r.length) log(`idle-retired: ${r.join(", ")}`);
    } catch (e) {
      log(`idle check failed: ${(e as Error).message}`);
    }
  }, 60_000);

  const sqlOp = (sql: string, params: unknown[]) => {
    const res = execExternalSql(db, sql, params);
    // Skip no-op writes (e.g. CREATE TABLE IF NOT EXISTS when table already exists).
    // Broadcasting those caused frontend render loops: ensureTables → broadcast → render → …
    if ((res.changes ?? 0) > 0 && res.tables.length) broadcast(res.tables);
    return res;
  };

  async function api(path: string, req: Request): Promise<Response> {
    const body: any = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const q = new URL(req.url).searchParams;
    switch (path) {
      case "health":
        return json({ ok: true, instance: name, pid: process.pid, port: cfg.port });
      case "sql":
        return json(sqlOp(String(body.sql ?? ""), body.params ?? []));
      case "emit": {
        const text = String(body.text ?? "").trim();
        if (!text) throw new Error("empty text");
        const from = /^(user|instance|agent):[\w-]+$/.test(body.from ?? "") ? body.from : "user:cli";
        const summary = typeof body.summary === "string" ? body.summary : undefined;
        return json({ id: engine.emit(from, text, { groupId: body.group, summary }) });
      }
      case "agent/add":
        return json(agents.add({ profile: body.profile, name: body.name, cmd: body.cmd, cwd: body.cwd, createdBy: body.createdBy || "user", groupId: body.group }));
      case "agent/retire":
        agents.retire(String(body.name));
        return json({ ok: true });
      case "trigger/add": {
        const createdBy = String(body.createdBy || "user");
        const groupId = body.group ?? (createdBy.startsWith("agent:") ? agents.get(createdBy.slice(6))?.group_id ?? null : null);
        triggers.add(String(body.name), String(body.type), body.spec, createdBy, groupId);
        broadcast(["triggers"]);
        return json({ ok: true });
      }
      case "trigger/rm":
        triggers.remove(String(body.name));
        broadcast(["triggers"]);
        return json({ ok: true });
      case "group/retire": {
        const gid = String(body.group ?? "").trim();
        if (!gid) throw new Error("missing group");
        const retiredAgents = agents.retireGroup(gid);
        const removedTriggers = triggers.removeGroup(gid);
        archiveGroup(db, gid, true);
        broadcast(["groups", "agents"]);
        if (removedTriggers.length) broadcast(["triggers"]);
        return json({ retiredAgents, removedTriggers });
      }
      case "group/title": {
        const gid = normalizeGroupId(body.group, { stripNewPrefix: true });
        if (!gid) throw new Error("missing group");
        const saved = setGroupTitle(db, gid, String(body.title ?? ""));
        broadcast(["groups"]);
        return json(saved);
      }
      case "group/tag": {
        const gid = normalizeGroupId(body.group, { stripNewPrefix: true });
        if (!gid) throw new Error("missing group");
        const rawTag = body.tag === null || body.tag === undefined ? "" : String(body.tag).trim();
        const tag = !rawTag || rawTag === "none" ? null : rawTag;
        const allowed = new Set(["star", "circle", "triangle", "square", "diamond"]);
        if (tag !== null && !allowed.has(tag)) {
          throw new Error(`invalid tag "${tag}" (expected: star|circle|triangle|square|diamond|none)`);
        }
        setGroupTag(db, gid, tag);
        broadcast(["groups"]);
        return json({ ok: true, group: gid, tag });
      }
      case "group/create": {
        const rawFolder = body.folderId ? String(body.folderId).trim() : "";
        const folderId = !rawFolder || rawFolder === "none" ? null : resolveFolderId(db, rawFolder);
        const created = createGroup(db, {
          id: body.id ? String(body.id) : undefined,
          title: String(body.title ?? ""),
          folderId,
        });
        broadcast(["groups"]);
        return json(created);
      }
      case "group/archive": {
        const gid = normalizeGroupId(body.group, { stripNewPrefix: true });
        if (!gid) throw new Error("missing group");
        const archived = body.archived !== false;
        if (archived) {
          agents.retireGroup(gid);
          triggers.removeGroup(gid);
        }
        archiveGroup(db, gid, archived);
        broadcast(["groups", "agents", "triggers"]);
        return json({ ok: true, group: gid, archived });
      }
      case "group/delete": {
        const gid = normalizeGroupId(body.group, { stripNewPrefix: true });
        if (!gid) throw new Error("missing group");
        agents.retireGroup(gid);
        triggers.removeGroup(gid);
        deleteGroup(db, gid);
        broadcast(["groups", "messages", "agents", "triggers", "bubbles"]);
        return json({ ok: true, group: gid });
      }
      case "group/order": {
        const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String) : [];
        if (body.group && body.folder !== undefined) {
          const rawFolder = body.folder == null ? "" : String(body.folder).trim();
          const fid = !rawFolder || rawFolder === "none" || rawFolder === "default" ? null : resolveFolderId(db, rawFolder);
          moveGroupToFolder(db, String(body.group), fid);
        }
        reorderGroups(db, ids);
        broadcast(["groups"]);
        return json({ ok: true });
      }
      case "bubble/ls": {
        const status = body.status === "ignored" ? "ignored" : "pending";
        const rows = listBubbles(db, status);
        return json(status === "ignored" ? rows.slice(0, 20) : rows);
      }
      case "bubble/move_folder": {
        const bubbleId = Number(body.bubbleId ?? body.id);
        if (!Number.isFinite(bubbleId) || bubbleId <= 0) throw new Error("invalid bubbleId");
        const rawFolder = body.folder ? String(body.folder).trim() : "";
        const fid = !rawFolder || rawFolder === "none" ? null : resolveFolderId(db, rawFolder);
        db.run(`UPDATE bubbles SET folder_id = ?, candidates = '[]', updated_at = ? WHERE id = ?`, [fid, now(), bubbleId]);
        broadcast(["bubbles"]);
        return json({ ok: true, bubbleId, folderId: fid });
      }
      case "bubble/restore": {
        const bubbleId = Number(body.bubbleId ?? body.id);
        if (!Number.isFinite(bubbleId) || bubbleId <= 0) throw new Error("invalid bubbleId");
        db.run(`UPDATE bubbles SET status = 'pending', updated_at = ? WHERE id = ?`, [now(), bubbleId]);
        broadcast(["bubbles"]);
        return json({ ok: true, bubbleId, status: "pending" });
      }
      case "bubble/resolve": {
        const bubbleId = Number(body.bubbleId ?? body.id);
        if (!Number.isFinite(bubbleId) || bubbleId <= 0) throw new Error("invalid bubbleId");
        const action = String(body.action ?? "") as "assign" | "new_group" | "ignore";
        if (!["assign", "new_group", "ignore"].includes(action)) throw new Error(`invalid action: ${action}`);
        const rawFolder = body.folderId ? String(body.folderId).trim() : "";
        const folderId = !rawFolder || rawFolder === "none" ? null : resolveFolderId(db, rawFolder);
        return json(
          engine.resolveBubble(bubbleId, {
            action,
            groupId: body.groupId ? String(body.groupId) : undefined,
            title: body.title ? String(body.title) : undefined,
            folderId,
            profile: body.profile ? String(body.profile) : null,
            wake: body.wake !== false,
          }),
        );
      }
      case "folder/ls":
        return json(listFolders(db));
      case "folder/add": {
        const f = createFolder(db, String(body.name ?? ""));
        broadcast(["folders"]);
        return json(f);
      }
      case "folder/rename": {
        const id = resolveFolderId(db, String(body.folder ?? ""));
        renameFolder(db, id, String(body.name ?? ""));
        broadcast(["folders"]);
        return json({ id, name: String(body.name ?? "").trim() });
      }
      case "folder/rm": {
        const id = resolveFolderId(db, String(body.folder ?? ""));
        deleteFolder(db, id);
        broadcast(["folders", "groups"]);
        return json({ ok: true, id });
      }
      case "folder/order": {
        const rawIds: string[] = Array.isArray(body.folders) ? body.folders.map(String) : [];
        const ids = rawIds.map((x) => resolveFolderId(db, x));
        reorderFolders(db, ids);
        broadcast(["folders"]);
        return json(listFolders(db));
      }
      case "folder/mv": {
        const rawFolder = body.folder == null ? "" : String(body.folder).trim();
        const fid = !rawFolder || rawFolder === "none" || rawFolder === "default" ? null : resolveFolderId(db, rawFolder);
        moveGroupToFolder(db, String(body.group ?? ""), fid);
        broadcast(["groups"]);
        return json({ ok: true, group: body.group, folderId: fid });
      }
      case "reload":
        loadEnvFile({ override: true });
        cfg = readConfig(name);
        triggers.reload();
        agents.reloadProfiles();
        log("reloaded");
        return json({ ok: true });
      case "shutdown":
        setTimeout(() => shutdown(), 50);
        return json({ ok: true });
    }
    return json({ error: `unknown api: ${path}` }, 404);
  }

  function serveStatic(pathname: string): Response {
    const rel = pathname === "/" ? "index.html" : pathname.slice(1);
    const file = safeJoin(cfg.blueprint, rel);
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      if (pathname === "/")
        return new Response(
          `Bobber app instance "${name}" is running. No index.html in ${cfg.blueprint}.\n`,
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      return new Response("not found", { status: 404 });
    }
    const ext = extname(file).toLowerCase();
    if (ext === ".html") {
      let html = readFileSync(file, "utf8");
      const depth = Math.max(0, rel.split("/").length - 1);
      const prefix = depth === 0 ? "./" : "../".repeat(depth);
      const tag = `<script src="${prefix}__bobber/client.js"></script>`;
      html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`) : tag + "\n" + html;
      return new Response(html, { headers: { "content-type": MIME[".html"]!, "cache-control": "no-store" } });
    }
    return new Response(Bun.file(file), { headers: { "content-type": MIME[ext] ?? "application/octet-stream" } });
  }

  const usedPorts = new Set(
    listInstances()
      .filter((n) => n !== name)
      .map((n) => readConfig(n).port),
  );
  const gwPort = readGateway()?.port;
  if (gwPort) usedPorts.add(gwPort);

  const isAddrInUse = (err: unknown) => {
    const e = err as { code?: string; message?: string };
    return e?.code === "EADDRINUSE" || /address already in use|port.*in use|EADDRINUSE/i.test(e?.message ?? "");
  };

  let server!: ReturnType<typeof Bun.serve<undefined>>;
  const startPort = cfg.port;
  for (let port = startPort; port <= startPort + 100; port++) {
    if (port !== startPort && usedPorts.has(port)) continue;
    try {
      server = Bun.serve<undefined>({
        hostname: "127.0.0.1",
        port,
        async fetch(req, srv) {
          const url = new URL(req.url);
          const pathname = url.pathname;
          try {
            if (pathname === "/__bobber/ws") {
              if (srv.upgrade(req)) return undefined as any;
              return new Response("upgrade failed", { status: 400 });
            }
            if (pathname === "/__bobber/client.js")
              return new Response(CLIENT_JS, { headers: { "content-type": MIME[".js"]!, "cache-control": "no-store" } });
            if (pathname.startsWith("/__bobber/api/")) return await api(pathname.slice("/__bobber/api/".length), req);
            if (pathname.startsWith("/__bobber/files/")) {
              const f = safeJoin(p.files, pathname.slice("/__bobber/files/".length));
              if (!f || !existsSync(f)) return new Response("not found", { status: 404 });
              return new Response(Bun.file(f));
            }
            if (pathname.startsWith("/__bobber/workspace/")) {
              const f = safeWorkspacePath(p.workspaceDir, pathname.slice("/__bobber/workspace/".length));
              if (!f || !existsSync(f) || !statSync(f).isFile()) return new Response("not found", { status: 404 });
              return new Response(Bun.file(f), {
                headers: {
                  "content-type": MIME[extname(f).toLowerCase()] ?? "application/octet-stream",
                  "cache-control": "no-store",
                },
              });
            }
            if (pathname.startsWith("/hooks/")) {
              const tname = triggers.webhookFor(pathname.slice("/hooks/".length));
              if (!tname) return new Response("no webhook trigger for this path", { status: 404 });
              const raw = (await req.text()).trim();
              const ev = raw ? parseStreamEvent(raw) : null;
              if (ev) triggers.fireNow(tname, ev.content, ev.summary);
              else triggers.fireNow(tname, `webhook ${tname} called`);
              return json({ ok: true });
            }
            return serveStatic(pathname);
          } catch (e) {
            return json({ error: (e as Error).message }, 400);
          }
        },
        websocket: {
          open(ws) {
            sockets.add(ws);
          },
          close(ws) {
            sockets.delete(ws);
          },
          async message(ws, raw) {
            let msg: any;
            try {
              msg = JSON.parse(String(raw));
            } catch {
              return;
            }
            const reply = (result: unknown, error?: string) => ws.send(JSON.stringify({ id: msg.id, result, error }));
            try {
              if (msg.op === "sql") reply(sqlOp(String(msg.sql ?? ""), msg.params ?? []));
              else if (msg.op === "workspace.ls") {
                const rel = String(msg.path ?? "").replace(/^\/+/, "");
                if (!existsSync(p.workspaceDir) && rel === "") {
                  reply([]);
                  return;
                }
                const target = safeWorkspacePath(p.workspaceDir, rel);
                if (!target) throw new Error("invalid workspace path");
                if (!existsSync(target)) throw new Error("not found");
                if (!statSync(target).isDirectory()) throw new Error("not a directory");
                const realRoot = realpathSync(p.workspaceDir);
                const entries = readdirSync(target, { withFileTypes: true })
                  .map((ent) => {
                    const full = join(target, ent.name);
                    let realFull: string;
                    try {
                      realFull = realpathSync(full);
                    } catch {
                      return null;
                    }
                    if (realFull !== realRoot && !realFull.startsWith(realRoot + sep)) return null;
                    const st = statSync(realFull);
                    const isDir = st.isDirectory();
                    return {
                      name: ent.name,
                      path: relative(realRoot, realFull).replace(/\\/g, "/"),
                      kind: isDir ? "dir" : "file",
                      size: st.size,
                      mtimeMs: st.mtimeMs,
                    };
                  })
                  .filter((x): x is NonNullable<typeof x> => x !== null)
                  .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
                reply(entries);
              } else if (msg.op === "workspace.read") {
                const rel = String(msg.path ?? "").replace(/^\/+/, "");
                if (!rel) throw new Error("empty path");
                const target = safeWorkspacePath(p.workspaceDir, rel);
                if (!target) throw new Error("invalid workspace path");
                if (!existsSync(target)) throw new Error("not found");
                const st = statSync(target);
                if (!st.isFile()) throw new Error("not a file");
                if (st.size > MAX_WORKSPACE_READ_BYTES) throw new Error("file too large");
                reply(readFileSync(target, "utf8"));
              } else if (msg.op === "send") {
                const text = String(msg.text ?? "").trim();
                if (!text) throw new Error("empty text");
                const summary = typeof msg.summary === "string" ? msg.summary : undefined;
                reply({ id: engine.emit("user:fe", text, { groupId: msg.group, summary }) });
              } else reply(null, `unknown op: ${msg.op}`);
            } catch (e) {
              reply(null, (e as Error).message);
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

  if (server.port && server.port !== cfg.port) {
    cfg.port = server.port;
    writeConfig(name, cfg);
  }

  writeFileSync(p.pid, String(process.pid));
  log(`daemon started: instance=${name} pid=${process.pid} http://127.0.0.1:${server.port} blueprint=${cfg.blueprint}`);

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    log("daemon stopping");
    clearInterval(idleTimer);
    const pids = [...triggers.stop(), ...agents.stopAll()];
    await waitProcessGroupsDead(pids, 500);
    server.stop(true);
    db.close();
    try {
      rmSync(p.pid);
    } catch {}
    process.exit(0);
  }
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  return { server, engine, agents, triggers, shutdown };
}
