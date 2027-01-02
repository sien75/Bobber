#!/usr/bin/env bun
import {spawn} from "node:child_process";
import {closeSync, lstatSync, openSync, readFileSync, unlinkSync, utimesSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {
  alive,
  atomic,
  createBlueprint,
  directory,
  home,
  listFiles,
  project,
  projects,
  register,
  textFile,
  unregister,
  within,
} from "./projects.ts";
import {applyTables, sql} from "./tables.ts";
import {evolve, history, memoryStatus} from "./memory.ts";
import {serviceFile} from "./server.ts";
import {version} from "../package.json";
import {help} from "./help.ts";

const args = process.argv.slice(2);
function option(name: string) {
  const i = args.indexOf(name);
  if (i < 0) return;
  const value = args.splice(i, 2)[1];
  if (!value) throw Error("Missing value for " + name);
  return value;
}
function count(min: number, max = min) {
  if (args.length < min || args.length > max) throw Error("Invalid arguments. See bobber --help");
}
function emit(result: unknown) {
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
}
const url = (port: number) => "http://127.0.0.1:" + port;
async function info() {
  const data = JSON.parse(textFile(serviceFile, "null"));
  if (!data || !alive(data.pid) || !Number.isInteger(data.port)) return null;
  try {
    const response = await fetch(url(data.port) + "/health", {signal: AbortSignal.timeout(1200)});
    const health = await response.json();
    return health.service === "bobber" && health.pid === data.pid ? data : null;
  } catch {
    return null;
  }
}
async function service(cmd: string) {
  const port = Number(cmd === "up" ? option("--port") ?? 7500 : 0);
  count(1);
  let data = await info();
  if (cmd === "up" && !data) {
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("Invalid port");
    directory(home);
    const fd = openSync(join(home, "server.log"), "a", 0o600);
    const child = spawn(process.execPath, [join(import.meta.dir, "server.ts"), String(port)], {
      detached: true,
      stdio: ["ignore", fd, fd],
      cwd: home,
    });
    closeSync(fd);
    child.unref();
    for (let i = 0; i < 100 && !data; i++) {
      await Bun.sleep(50);
      data = await info();
      if (child.exitCode !== null && !data) break;
    }
    if (!data) throw Error("Startup failed. Check server.log under BOBBER_HOME");
  } else if (cmd === "down" && data) {
    const response = await fetch(url(data.port) + "/stop", {
      method: "POST",
      headers: {"X-Bobber-Stop": data.secret},
    });
    if (!response.ok) throw Error("Stop failed");
    for (let i = 0; i < 100 && textFile(serviceFile); i++) await Bun.sleep(50);
    if (textFile(serviceFile)) throw Error("Server is still running");
    data = null;
  }
  return data ? {running: true, pid: data.pid, port: data.port, url: url(data.port) + "/"} : {running: false};
}
async function listProjects(entries: Record<string, string>) {
  const server = await info();
  return Object.entries(entries).map(([id, blueprint]) => {
    return {id, blueprint, url: server ? url(server.port) + "/project/" + id : null};
  });
}
async function main() {
  // Never interpret the retired option as a blueprint directory or file path.
  if (args.includes("--json")) throw Error("Remove --json. Structured results are already JSON.");
  const [cmd, action] = args;
  const review = process.env.BOBBER_REVIEW_PROJECT;
  if (!cmd || cmd === "--help" || cmd === "-h") return emit(help);
  if (cmd === "--version" || cmd === "-v") return emit(version);
  if (
    review &&
    !(
      (cmd === "sql" && action === review) ||
      (cmd === "file" && ["ls", "get"].includes(action) && args[2] === review) ||
      (cmd === "memory" && ["get", "status", "history"].includes(action) && args[2] === review)
    )
  )
    throw Error("Only project reads are available during a memory review");
  if (["up", "down", "status"].includes(cmd)) return emit(await service(cmd));
  if (cmd === "ls") {
    count(1);
    return emit(await listProjects(projects()));
  }
  if (cmd === "create") {
    count(1, 2);
    return emit(createBlueprint(action ?? process.cwd()));
  }
  if (cmd === "register") {
    count(2, 3);
    const {id, blueprint} = register(action, args[2] ?? process.cwd(), applyTables);
    return emit((await listProjects({[id]: blueprint}))[0]);
  }
  if (cmd === "unregister") {
    count(2);
    return emit(unregister(action));
  }
  if (cmd === "sql") {
    const params = JSON.parse(option("--params") ?? "[]");
    count(3);
    return emit(sql(project(args[1]), args[2], params, !!review));
  }
  if (cmd === "file") {
    count(action === "ls" ? 3 : 4, 4);
    const p = project(args[2]),
      name = args[3];
    if (action === "ls") return emit(listFiles(p, name));
    const path = within(p.files, name, action === "put");
    if (action === "get") {
      if (!lstatSync(path).isFile()) throw Error("Expected file");
      return writeFileSync(1, readFileSync(path));
    }
    if (action === "put") {
      if (process.stdin.isTTY) throw Error("Pipe file bytes to stdin");
      atomic(path, readFileSync(0));
    } else if (action === "rm") unlinkSync(path);
    else throw Error("Unknown file action");
    const now = new Date();
    utimesSync(p.files, now, now);
    return emit({id: p.id, path: name, action});
  }
  if (cmd === "memory") {
    count(3);
    const p = project(args[2]);
    if (action === "get") return emit(textFile(p.notes));
    if (action === "status") return emit(memoryStatus(p));
    if (action === "history") return emit(history(p));
    if (action === "evolve") return emit(await evolve(p));
  }
  throw Error("Unknown command. See bobber --help");
}
try {
  await main();
} catch (err) {
  const error = err instanceof Error ? err.message : String(err);
  console.error("bobber: " + error);
  process.exitCode = 1;
}
