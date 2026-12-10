#!/usr/bin/env bun
// bobber CLI. Instance management works locally; everything else talks to the instance's daemon over HTTP.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  bobberHome,
  createInstance,
  listInstances,
  loadEnvFile,
  paths,
  readBlueprintBrief,
  readConfig,
  readPid,
  removeInstance,
  resolveInstance,
} from "./instance.ts";
import {
  gatewayInfoPath,
  gatewayLogPath,
  probeGatewayHealth,
  readGateway,
  writeGatewayInfo,
  type GatewayInfo,
} from "./gateway.ts";
import { TEMPLATE } from "./template.ts";

const VERSION: string = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")).version;

const HELP = `bobber ${VERSION} — always-on multi-agent app runtime

Instances
  bobber init <dir>                         scaffold a blueprint dir (README.md, router.md, super.md, agents/worker.md, index.html)
  bobber create [<name>] --blueprint <dir> [--cmd "agy acp"] [--cwd <dir>] [--port <n>]
  bobber ls [--json]
  bobber rm <name>
  bobber up <name> | down <name> | reload <name>
  bobber gateway [up|down|status] [--port <n>]

Inside an instance (--instance <name> or BOBBER_INSTANCE)
  bobber emit "<text>" [--summary "<text>"] [--group <id>]  send an event to the router (supports cross-instance --instance)
  bobber sql "<SQL>" [--params '<json array>']
  bobber file put <path>                    store a file as <name>-<hash><ext>; prints the stored name
  bobber trigger add <name> --type interval --every 5m --command "<cmd>" [--group <id>]
  bobber trigger add <name> --type stream --command "<cmd>" [--group <id>]
  bobber trigger add <name> --type cron --expr "*/5 * * * *" [--text "<event text>"] [--group <id>]
  bobber trigger add <name> --type webhook --path <path> [--group <id>]
  bobber trigger add <name> --type watch --path <file-or-dir> [--group <id>]
  bobber trigger rm <name>
  bobber agent add --profile <profile> [--name <n>] [--cmd <cmd>] [--cwd <dir>] [--group <id>]
  bobber agent retire <name>
  bobber group create "<title>" [--id <id>] [--folder <folder>]   create a group
  bobber group title <group_id> "<title>"   set a display title for an execution group
  bobber group tag <group_id> <star|circle|triangle|square|diamond|none>   set or clear a shape tag on a group
  bobber group archive <group_id>           archive a group (retires active agents & triggers)
  bobber group restore <group_id>           restore an archived group
  bobber group rm <group_id>                delete a group
  bobber group retire <group_id>            retire all active agents and triggers in a group
  bobber folder ls | add "<name>" | rename <folder> "<new>" | rm <folder> | mv <group_id> <folder|none> | order <f1,f2,...>
  bobber bubble ls [--ignored] | assign <id> <group_id> | new <id> [--title "<t>"] [--folder <f>] [--profile <p>] [--id <gid>]
  bobber bubble mv <id> <folder|none> | ignore <id> | restore <id>
  bobber log [--agent <name> | --trigger <name>] [-f]
  bobber --version
`;

// ---------- args ----------
interface Args {
  _: string[];
  flags: Record<string, string | boolean | string[]>;
}
const BOOL_FLAGS = new Set(["f", "follow", "all", "abs", "json", "help", "h", "version", "v", "foreground", "ignored"]);

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    const m = /^--?([\w-]+)(?:=(.*))?$/.exec(a);
    if (m && !/^-\d/.test(a)) {
      const key = m[1]!;
      let val: string | boolean;
      if (m[2] !== undefined) val = m[2];
      else if (BOOL_FLAGS.has(key)) val = true;
      else {
        const next = argv[i + 1];
        if (next === undefined) throw new Error(`missing value for --${key}`);
        val = next;
        i++;
      }
      const prev = out.flags[key];
      if (prev !== undefined && typeof prev !== "boolean" && typeof val === "string")
        out.flags[key] = Array.isArray(prev) ? [...prev, val] : [prev, val];
      else out.flags[key] = val;
    } else out._.push(a);
  }
  return out;
}

function str(a: Args, key: string): string | undefined {
  const v = a.flags[key];
  if (v === undefined || typeof v === "boolean") return undefined;
  return Array.isArray(v) ? v[v.length - 1] : v;
}

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === "") throw new Error(`missing ${what}`);
  return v;
}

// ---------- daemon client ----------
async function call(instance: string, path: string, body?: unknown): Promise<any> {
  const cfg = readConfig(instance);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${cfg.port}/__bobber/api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(`daemon for "${instance}" is not running (bobber up ${instance})`);
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

function createdBy(): string {
  return process.env.BOBBER_AGENT ? `agent:${process.env.BOBBER_AGENT}` : "user";
}

function inAgent(): boolean {
  return !!process.env.BOBBER_AGENT;
}

function print(data: unknown) {
  console.log(typeof data === "string" ? data : JSON.stringify(data, null, 2));
}

function defaultGatewayPort(explicit?: number): number {
  return explicit ?? (Number(process.env.BOBBER_GATEWAY_PORT) || 7500);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function withGatewayLock<T>(fn: () => Promise<T>): Promise<T> {
  mkdirSync(bobberHome(), { recursive: true });
  const lockPath = join(bobberHome(), "gateway.lock");
  const deadline = Date.now() + 15_000;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = openSync(lockPath, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      acquired = true;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "EEXIST") throw err;
      try {
        const holder = Number(readFileSync(lockPath, "utf8").trim());
        const ageMs = Date.now() - statSync(lockPath).mtimeMs;
        if ((holder > 0 && !isPidAlive(holder)) || ageMs > 15_000) {
          rmSync(lockPath, { force: true });
          continue;
        }
      } catch {}
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for gateway lock: ${lockPath}`);
      }
      await Bun.sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lockPath, { force: true });
  }
}

async function ensureGateway(opts: { port?: number; foreground?: boolean } = {}): Promise<GatewayInfo> {
  if (opts.foreground) {
    const existing = readGateway();
    if (existing && (await probeGatewayHealth(existing.port))) return existing;
    const { runGateway } = await import("./gateway.ts");
    await runGateway({ port: opts.port });
    return readGateway()!;
  }
  return withGatewayLock(async () => {
    const existing = readGateway();
    if (existing) {
      const healthy = await probeGatewayHealth(existing.port);
      if (healthy) return existing;
      if (isPidAlive(existing.pid)) {
        try { process.kill(existing.pid, "SIGTERM"); } catch {}
        await Bun.sleep(200);
        if (isPidAlive(existing.pid)) {
          try { process.kill(existing.pid, "SIGKILL"); } catch {}
        }
      }
      rmSync(gatewayInfoPath(), { force: true });
    }

    const startPort = defaultGatewayPort(opts.port);
    const adopted = await probeGatewayHealth(startPort);
    if (adopted) {
      writeGatewayInfo({ ...adopted, startedAt: new Date().toISOString() });
      return adopted;
    }

    mkdirSync(bobberHome(), { recursive: true });
    const out = openSync(gatewayLogPath(), "a");
    const args = [import.meta.path, "__gateway", ...(opts.port ? ["--port", String(opts.port)] : [])];
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: ["ignore", out, out],
      env: { ...process.env, BOBBER_AGENT: "", BOBBER_INSTANCE: "" },
    });
    child.unref();
    for (let i = 0; i < 50; i++) {
      await Bun.sleep(100);
      const info = readGateway();
      if (info && (await probeGatewayHealth(info.port))) return info;
    }
    if (child.pid && isPidAlive(child.pid)) {
      try { process.kill(child.pid, "SIGTERM"); } catch {}
    }
    throw new Error(`gateway did not start; see ${gatewayLogPath()}`);
  });
}

async function stopGateway() {
  let info = readGateway();
  if (!info) {
    info = await probeGatewayHealth(defaultGatewayPort());
  }
  if (!info) {
    console.log("gateway: not running");
    return;
  }
  try {
    await fetch(`http://127.0.0.1:${info.port}/__gateway/shutdown`, {
      method: "POST",
      signal: AbortSignal.timeout(1000),
    });
  } catch {
    try { process.kill(info.pid, "SIGTERM"); } catch {}
  }
  for (let i = 0; i < 30; i++) {
    await Bun.sleep(100);
    if (!isPidAlive(info.pid)) break;
  }
  if (isPidAlive(info.pid)) {
    try { process.kill(info.pid, "SIGKILL"); } catch {}
  }
  const cur = readGateway();
  if (cur?.pid === info.pid) rmSync(gatewayInfoPath(), { force: true });
  console.log("gateway: stopped");
}

// ---------- commands ----------
async function up(name: string, foreground: boolean) {
  readConfig(name);
  if (readPid(name)) {
    console.log(`already running: ${name}`);
    return;
  }
  if (foreground) {
    const { runDaemon } = await import("./daemon.ts");
    await runDaemon(name);
    return;
  }
  loadEnvFile();
  if (!process.env.BOBBER_SUPER_URL || !process.env.BOBBER_SUPER_MODEL)
    console.warn(`warning: BOBBER_SUPER_URL / BOBBER_SUPER_MODEL not set (env or ${join(bobberHome(), ".env")})`);
  if (!process.env.BOBBER_ROUTER_URL || !process.env.BOBBER_ROUTER_MODEL)
    console.warn("note: no decision router configured (BOBBER_ROUTER_*); every step will be decided by super");
  const p = paths(name);
  mkdirSync(p.logs, { recursive: true });
  const out = openSync(p.daemonLog, "a");
  const child = spawn(process.execPath, [import.meta.path, "__daemon", name], {
    detached: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, BOBBER_AGENT: "", BOBBER_INSTANCE: "" },
  });
  child.unref();
  const cfg = readConfig(name);
  for (let i = 0; i < 50; i++) {
    await Bun.sleep(100);
    try {
      await call(name, "health");
      let gwSuffix = "";
      try {
        const gw = await ensureGateway();
        gwSuffix = `  gateway=http://127.0.0.1:${gw.port}/instance/${name}/`;
      } catch (e) {
        console.warn(`warning: gateway did not start: ${(e as Error).message}`);
      }
      console.log(`up: ${name}  http://127.0.0.1:${cfg.port}${gwSuffix}  (pid ${readPid(name) ?? child.pid})`);
      return;
    } catch {}
  }
  throw new Error(`daemon did not start; see ${p.daemonLog}`);
}

async function down(name: string) {
  const pid = readPid(name);
  if (!pid) {
    console.log(`not running: ${name}`);
    return;
  }
  try {
    await call(name, "shutdown", {});
  } catch {
    process.kill(pid, "SIGTERM");
  }
  for (let i = 0; i < 50; i++) {
    await Bun.sleep(100);
    if (!readPid(name)) break;
  }
  console.log(`down: ${name}`);
}

function filePut(instance: string, src: string): string {
  const abs = resolve(src);
  if (!existsSync(abs)) throw new Error(`file not found: ${src}`);
  const data = readFileSync(abs);
  const hash = createHash("sha256").update(data).digest("hex").slice(0, 6);
  const ext = extname(abs);
  const base = basename(abs, ext).replace(/[^\w.-]+/g, "_") || "file";
  const stored = `${base}-${hash}${ext}`;
  const dir = paths(instance).files;
  mkdirSync(dir, { recursive: true });
  copyFileSync(abs, join(dir, stored));
  return stored;
}

function init(dir: string) {
  const abs = resolve(dir);
  mkdirSync(abs, { recursive: true });
  for (const [f, content] of Object.entries(TEMPLATE)) {
    const p = join(abs, f);
    if (existsSync(p)) {
      console.log(`skip (exists): ${p}`);
      continue;
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
    console.log(`created: ${p}`);
  }
}

async function main(argv: string[]) {
  const a = parseArgs(argv);
  const [cmd, ...rest] = a._;
  if (a.flags.version || a.flags.v) return print(VERSION);
  if (!cmd || cmd === "help" || a.flags.help || a.flags.h) return print(HELP);

  const instanceCmds = new Set(["create", "rm", "up", "down", "reload", "init", "gateway"]);
  if (inAgent() && instanceCmds.has(cmd)) throw new Error(`"${cmd}" is not available inside an agent`);

  switch (cmd) {
    case "__daemon": {
      const { runDaemon } = await import("./daemon.ts");
      await runDaemon(need(rest[0], "instance name"));
      return;
    }
    case "__gateway": {
      const { runGateway } = await import("./gateway.ts");
      await runGateway({ port: str(a, "port") ? Number(str(a, "port")) : undefined });
      return;
    }
    case "gateway": {
      const sub = rest[0] || "up";
      if (sub === "up") {
        const port = str(a, "port") ? Number(str(a, "port")) : undefined;
        const info = await ensureGateway({ port, foreground: !!a.flags.foreground });
        if (!a.flags.foreground) console.log(`gateway: http://127.0.0.1:${info.port}/  (pid ${info.pid})`);
        return;
      }
      if (sub === "down") return stopGateway();
      if (sub === "status") {
        const info = readGateway();
        if (a.flags.json) return print(info ?? { running: false });
        console.log(info ? `gateway: up  http://127.0.0.1:${info.port}/  (pid ${info.pid})` : "gateway: down");
        return;
      }
      throw new Error("usage: bobber gateway [up|down|status] [--port <n>] [--foreground]");
    }
    case "init":
      return init(need(rest[0], "<dir>"));
    case "create": {
      const blueprint = need(str(a, "blueprint"), "--blueprint <dir>");
      const name = rest[0] || basename(resolve(blueprint));
      const cfg = createInstance(name, blueprint, {
        port: str(a, "port") ? Number(str(a, "port")) : undefined,
        cmd: str(a, "cmd"),
        cwd: str(a, "cwd"),
      });
      console.log(`created: ${name}  blueprint=${cfg.blueprint}  port=${cfg.port}  agent cmd="${cfg.agentDefaults.cmd}"`);
      return;
    }
    case "ls": {
      const gw = readGateway();
      const items = listInstances().map((n) => {
        const c = readConfig(n);
        const pid = readPid(n);
        const brief = readBlueprintBrief(c.blueprint);
        return {
          name: n,
          status: pid ? "up" : "down",
          pid,
          url: `http://127.0.0.1:${c.port}`,
          ...(gw ? { gatewayUrl: `http://127.0.0.1:${gw.port}/instance/${n}/` } : {}),
          blueprint: c.blueprint,
          brief,
        };
      });
      if (a.flags.json) return print(items);
      const rows = items.map(
        (x) => `${x.name}\t${x.pid ? `up (pid ${x.pid})` : "down"}\t${x.gatewayUrl ?? x.url}\t${x.blueprint}${x.brief ? `\t${x.brief}` : ""}`,
      );
      console.log(rows.join("\n") || "(no instances)");
      return;
    }
    case "rm": {
      const name = need(rest[0], "<name>");
      await down(name);
      removeInstance(name);
      console.log(`removed: ${name}`);
      return;
    }
    case "up":
      return up(need(rest[0], "<name>"), !!a.flags.foreground);
    case "down":
      return down(need(rest[0], "<name>"));
    case "reload": {
      const name = need(rest[0], "<name>");
      await call(name, "reload", {});
      console.log(`reloaded: ${name}`);
      return;
    }
    case "emit": {
      const inst = str(a, "instance") || resolveInstance();
      const text = need(rest.join(" ").trim() || undefined, '"<text>"');
      const from = inAgent()
        ? (process.env.BOBBER_INSTANCE ? `instance:${process.env.BOBBER_INSTANCE}` : `agent:${process.env.BOBBER_AGENT}`)
        : "user:cli";
      const r = await call(inst, "emit", {
        text,
        from,
        ...(str(a, "summary") ? { summary: str(a, "summary") } : {}),
        ...(str(a, "group") ? { group: str(a, "group") } : {}),
      });
      console.log(r.id);
      return;
    }
    case "sql": {
      const inst = resolveInstance(str(a, "instance"));
      const sql = need(rest.join(" ").trim() || undefined, '"<SQL>"');
      const params = str(a, "params") ? JSON.parse(str(a, "params")!) : [];
      const r = await call(inst, "sql", { sql, params });
      print(r.rows ?? { changes: r.changes });
      return;
    }
    case "file": {
      const inst = resolveInstance(str(a, "instance"));
      if (rest[0] !== "put") throw new Error("usage: bobber file put <path>");
      const stored = filePut(inst, need(rest[1], "<path>"));
      console.log(a.flags.abs ? join(paths(inst).files, stored) : stored);
      return;
    }
    case "trigger": {
      const inst = resolveInstance(str(a, "instance"));
      const sub = rest[0];
      if (sub === "rm") {
        await call(inst, "trigger/rm", { name: need(rest[1], "<name>") });
        return console.log("removed");
      }
      if (sub === "add") {
        const name = need(rest[1], "<name>");
        const type = need(str(a, "type"), "--type");
        let spec: any;
        if (type === "interval") spec = { every: need(str(a, "every"), "--every"), command: need(str(a, "command"), "--command") };
        else if (type === "stream") spec = { command: need(str(a, "command"), "--command") };
        else if (type === "cron") spec = { expr: need(str(a, "expr"), "--expr"), ...(str(a, "text") ? { text: str(a, "text") } : {}) };
        else if (type === "webhook" || type === "watch") spec = { path: need(str(a, "path"), "--path") };
        else throw new Error(`invalid --type: ${type}`);
        if (type === "watch") spec.path = resolve(spec.path);
        await call(inst, "trigger/add", {
          name,
          type,
          spec,
          createdBy: createdBy(),
          ...(str(a, "group") ? { group: str(a, "group") } : {}),
        });
        return console.log(`added trigger: ${name}`);
      }
      throw new Error("usage: bobber trigger add|rm");
    }
    case "agent": {
      const inst = resolveInstance(str(a, "instance"));
      const sub = rest[0];
      if ((sub === "retire" || sub === "add") && inAgent()) {
        throw new Error(`"agent ${sub}" is not available inside an agent`);
      }
      if (sub === "retire") {
        await call(inst, "agent/retire", { name: need(rest[1], "<name>") });
        return console.log("retired");
      }
      if (sub === "add") {
        const r = await call(inst, "agent/add", {
          profile: need(str(a, "profile"), "--profile"),
          name: str(a, "name"),
          cmd: str(a, "cmd"),
          cwd: str(a, "cwd") ? resolve(str(a, "cwd")!) : undefined,
          createdBy: createdBy(),
          ...(str(a, "group") ? { group: str(a, "group") } : {}),
        });
        return console.log(r.name);
      }
      throw new Error("usage: bobber agent add|retire");
    }
    case "group": {
      const inst = resolveInstance(str(a, "instance"));
      const sub = rest[0];
      if (sub === "create") {
        const r = await call(inst, "group/create", {
          title: need(rest[1], "<title>"),
          id: str(a, "id"),
          folderId: str(a, "folder"),
        });
        return print(r);
      }
      if (sub === "archive") {
        const r = await call(inst, "group/archive", { group: need(rest[1], "<group_id>"), archived: true });
        return print(r);
      }
      if (sub === "restore") {
        const r = await call(inst, "group/archive", { group: need(rest[1], "<group_id>"), archived: false });
        return print(r);
      }
      if (sub === "rm" || sub === "delete") {
        const r = await call(inst, "group/delete", { group: need(rest[1], "<group_id>") });
        return print(r);
      }
      if (sub === "retire") {
        if (inAgent()) throw new Error(`"group retire" is not available inside an agent`);
        const r = await call(inst, "group/retire", { group: need(rest[1], "<group_id>") });
        return print(r);
      }
      if (sub === "title") {
        const r = await call(inst, "group/title", {
          group: need(rest[1], "<group_id>"),
          title: need(rest[2], "<title>"),
        });
        return print(r);
      }
      if (sub === "tag") {
        const r = await call(inst, "group/tag", {
          group: need(rest[1], "<group_id>"),
          tag: need(rest[2], "<star|circle|triangle|square|diamond|none>"),
        });
        return print(r);
      }
      throw new Error('usage: bobber group create|title|tag|archive|restore|rm|retire ...');
    }
    case "bubble": {
      const inst = resolveInstance(str(a, "instance"));
      const sub = rest[0] ?? "ls";
      if (sub === "ls") {
        return print(await call(inst, "bubble/ls", { status: a.flags.ignored ? "ignored" : "pending" }));
      }
      if (sub === "assign") {
        return print(
          await call(inst, "bubble/resolve", {
            bubbleId: Number(need(rest[1], "<bubble_id>")),
            action: "assign",
            groupId: need(rest[2], "<group_id>"),
          }),
        );
      }
      if (sub === "new") {
        return print(
          await call(inst, "bubble/resolve", {
            bubbleId: Number(need(rest[1], "<bubble_id>")),
            action: "new_group",
            title: str(a, "title"),
            folderId: str(a, "folder"),
            profile: str(a, "profile"),
            groupId: str(a, "id"),
          }),
        );
      }
      if (sub === "mv") {
        return print(
          await call(inst, "bubble/move_folder", {
            bubbleId: Number(need(rest[1], "<bubble_id>")),
            folder: need(rest[2], "<folder|none>"),
          }),
        );
      }
      if (sub === "ignore") {
        return print(
          await call(inst, "bubble/resolve", {
            bubbleId: Number(need(rest[1], "<bubble_id>")),
            action: "ignore",
          }),
        );
      }
      if (sub === "restore") {
        return print(
          await call(inst, "bubble/restore", {
            bubbleId: Number(need(rest[1], "<bubble_id>")),
          }),
        );
      }
      throw new Error("usage: bobber bubble ls|assign|new|mv|ignore|restore");
    }
    case "folder": {
      const inst = resolveInstance(str(a, "instance"));
      const sub = rest[0] ?? "ls";
      if (sub === "ls") {
        return print(await call(inst, "folder/ls"));
      }
      if (sub === "add") {
        return print(await call(inst, "folder/add", { name: need(rest[1], "<name>") }));
      }
      if (sub === "rename") {
        return print(await call(inst, "folder/rename", { folder: need(rest[1], "<folder>"), name: need(rest[2], "<new_name>") }));
      }
      if (sub === "rm") {
        return print(await call(inst, "folder/rm", { folder: need(rest[1], "<folder>") }));
      }
      if (sub === "mv") {
        return print(await call(inst, "folder/mv", { group: need(rest[1], "<group_id>"), folder: need(rest[2], "<folder|none>") }));
      }
      if (sub === "order") {
        const raw = need(rest[1], "<f1,f2,...>");
        const folders = raw.split(",").map((s) => s.trim()).filter(Boolean);
        return print(await call(inst, "folder/order", { folders }));
      }
      throw new Error('usage: bobber folder ls | add "<name>" | rename <folder> "<new>" | rm <folder> | mv <group_id> <folder|none> | order <f1,f2,...>');
    }
    case "log": {
      const inst = resolveInstance(str(a, "instance"));
      const p = paths(inst);
      const file = str(a, "agent")
        ? p.agentLog(str(a, "agent")!)
        : str(a, "trigger")
          ? p.triggerLog(str(a, "trigger")!)
          : p.daemonLog;
      if (!existsSync(file)) throw new Error(`no log yet: ${file}`);
      const follow = a.flags.f || a.flags.follow;
      const child = spawn("tail", follow ? ["-n", "200", "-f", file] : ["-n", "200", file], { stdio: "inherit" });
      await new Promise((r) => child.on("exit", r));
      return;
    }
  }
  throw new Error(`unknown command: ${cmd}\n\n${HELP}`);
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`bobber: ${(e as Error).message}`);
  process.exit(1);
});
