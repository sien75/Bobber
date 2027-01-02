import {lstatSync, readFileSync, rmSync} from "node:fs";
import {join} from "node:path";
import {createHmac} from "node:crypto";
import {help} from "./help.ts";
import {acquire, atomic, home, project, projects, textFile, within, type Project} from "./projects.ts";
import {applyTables, schemaFiles, sql} from "./tables.ts";
import {evolve, memoryStatus, history, policy, startSchedule, stopRuns} from "./memory.ts";

export const serviceFile = join(home, "server.json");
export const browser = join(import.meta.dir, "browser");
const client = readFileSync(join(browser, "client.js"), "utf8");
const secret = crypto.randomUUID();
const capability = (id: string) => createHmac("sha256", secret).update(id).digest("hex");
const cors = {"Access-Control-Allow-Origin": "null"};
const json = (body: unknown, status = 200, view = false) =>
  Response.json(body, {status, headers: {"Cache-Control": "no-store", ...(view ? cors : {})}});
const required = (name: string) => {
  if (!name) throw Error("Expected path");
  return name;
};
function stamp(path: string) {
  const stat = lstatSync(path, {throwIfNoEntry: false});
  return stat ? stat.mtimeMs + ":" + stat.size : "";
}
function version(p: Project) {
  return [p.db, p.db + "-wal", p.files].map(stamp).join("/");
}
const schemaVersions = new Map<string, string>();
function syncSchema(p: Project) {
  const version =
    p.blueprint +
    ":" +
    schemaFiles(p)
      .map((f) => f + stamp(join(p.tables, f)))
      .join(",");
  if (schemaVersions.get(p.id) !== version) {
    applyTables(p);
    schemaVersions.set(p.id, version);
  }
}

export function dashboard(id?: string) {
  const entries = Object.entries(projects()).map(([id, blueprint]) => ({id, blueprint}));
  if (!id) return {projects: entries};
  const p = project(id);
  let state, error;
  try {
    state = memoryStatus(p);
  } catch (e) {
    error = String(e);
  }
  return {
    projects: entries,
    state,
    error,
    memory: textFile(p.notes),
    policy: textFile(p.policy),
    history: history(p),
  };
}

function render(p: Project, name: string) {
  const entry = name || "index.html";
  const file =
    entry === "index.html" && !lstatSync(join(p.views, entry), {throwIfNoEntry: false})
      ? join(browser, "starter.html")
      : within(p.views, entry);
  if (!lstatSync(file, {throwIfNoEntry: false})?.isFile())
    return new Response("View not found", {status: 404});
  const headers = {
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "sandbox allow-scripts; default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'",
  };
  if (!/\.html?$/i.test(file)) return new Response(Bun.file(file), {headers: {...headers, ...cors}});
  syncSchema(p);
  const html = textFile(file);
  const init =
    "<script>" + client.replace("__PROJECT__", p.id).replace("__KEY__", capability(p.id)) + "</script>";
  return new Response(
    html.replace(/^(\s*<!doctype[^>]*>)?/i, (first) => first + init),
    {
      headers: {...headers, "Content-Type": "text/html; charset=utf-8"},
    }
  );
}
async function data(req: Request, p: Project, parts: string[]) {
  const [token, kind, ...rest] = parts;
  if (token !== capability(p.id)) return json({error: "Forbidden"}, 403, true);
  try {
    if (kind === "query" && req.method === "POST") {
      const {statement, params} = await req.json();
      syncSchema(p);
      return json(sql(p, statement, params, true), 200, true);
    }
    if (kind === "version" && req.method === "GET") return json({version: version(p)}, 200, true);
    if (kind === "files" && req.method === "GET") {
      const file = within(p.files, required(rest.join("/")));
      if (!lstatSync(file, {throwIfNoEntry: false})?.isFile())
        return json({error: "File not found"}, 404, true);
      const mime = Bun.file(file).type;
      return new Response(Bun.file(file), {
        headers: {
          ...cors,
          "Cache-Control": "no-store",
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "Content-Type": mime,
          ...(/html|javascript/i.test(mime) ? {"Content-Disposition": "attachment"} : {}),
        },
      });
    }
    return json({error: "Not found"}, 404, true);
  } catch (e) {
    return json({error: String(e)}, 400, true);
  }
}

export function serve(port: number) {
  const release = acquire(join(home, "server.lock"));
  let stopping = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 1024 * 1024,
    async fetch(req, server) {
      const host = "127.0.0.1:" + server.port;
      if (![host, "localhost:" + server.port].includes(req.headers.get("host") || ""))
        return new Response("Bad host", {status: 403});
      const [area, id, ...parts] = new URL(req.url).pathname.slice(1).split("/").map(decodeURIComponent);
      const get = req.method === "GET";
      try {
        if (area === "health" && get) return json({service: "bobber", pid: process.pid});
        if (area === "stop" && req.method === "POST" && req.headers.get("X-Bobber-Stop") === secret) {
          setTimeout(stop, 50);
          return json({stopping: true});
        }
        if (area === "data") return await data(req, project(id), parts);
        if (area === "view" && get) return render(project(id), parts.join("/"));
        if (area === "manage") {
          // Opaque blueprint frames and external sites cannot send this header.
          const origin = req.headers.get("origin");
          if (
            req.headers.get("X-Bobber") !== "manage" ||
            (origin && origin !== "http://" + req.headers.get("host"))
          )
            return json({error: "Forbidden"}, 403);
          if (get) return json(dashboard(id));
          if (id && req.method === "POST") {
            const p = project(id);
            if (parts[0] === "evolve") {
              const state = memoryStatus(p);
              if (state.running || !state.manualEnabled)
                return json({error: "Already running or missing policy"}, 409);
              void evolve(p).catch((err) => console.error(p.id, err));
              return json({started: true}, 202);
            }
            if (parts[0] === "policy") {
              const {before, source} = await req.json();
              if (typeof source !== "string" || textFile(p.policy) !== before)
                return json({error: "策略已被修改，请刷新后重试"}, 409);
              policy(source);
              atomic(p.policy, source);
              return json({saved: true});
            }
          }
        }
        if (get && (area === "" || area === "project")) {
          if (id) project(id);
          const page = textFile(join(browser, "index.html"))
            .replace("<!--scene-->", () => (id ? "" : textFile(join(browser, "fishing.html"))))
            .replace("<!--cli-help-->", () => (id ? "" : Bun.escapeHTML(help)));
          return new Response(page, {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy":
                "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
            },
          });
        }
        if (get && ["bobber.svg", "app.css", "app.js", "fishing.css"].includes(area))
          return new Response(Bun.file(join(browser, area)));
        if (get && area === "mermaid.js")
          return new Response(
            Bun.file(join(import.meta.dir, "..", "vendor", "mermaid-11.16.0", "mermaid.min.js"))
          );
        return new Response("Not found", {status: 404});
      } catch (e) {
        return json({error: String(e)}, 400);
      }
    },
    error() {
      return new Response("Bad request", {status: 400});
    },
  });
  const timer = startSchedule();
  function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    stopRuns();
    server.stop(true);
    rmSync(serviceFile, {force: true});
    release();
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  atomic(serviceFile, JSON.stringify({pid: process.pid, port: server.port, secret}));
}
if (import.meta.main) serve(Number(process.argv[2]));
