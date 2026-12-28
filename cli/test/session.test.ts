import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentManager } from "../src/agents.ts";
import { openDb } from "../src/db.ts";
import { createInstance, paths } from "../src/instance.ts";

// Return the selected ACP method and session ID so a fresh process cannot fake a successful restore.
const mock = `
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
const mode = readFileSync("mode", "utf8");
let method;
createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  const send = data => console.log(JSON.stringify({jsonrpc:"2.0", ...data}));
  const reply = result => send({id:m.id, result});
  const error = () => send({id:m.id, error:{code:-32602, message:"unavailable"}});
  const update = text => send({method:"session/update", params:{sessionId:m.params.sessionId,
    update:{sessionUpdate:"agent_message_chunk", content:{type:"text", text}}}});
  if (m.method === "initialize") return reply({protocolVersion:1, agentCapabilities:{
    loadSession:mode !== "none", sessionCapabilities:mode === "resume" ? {resume:{}} : {}
  }});
  if (m.method === "session/new") {
    method = "new";
    return reply({sessionId:crypto.randomUUID()});
  }
  if (m.method === "session/load" || m.method === "session/resume") {
    if (mode === "none") process.exit(1);
    if (mode === "missing") return error();
    method = m.method.split("/")[1];
    if (method === "load") update("replayed history");
    return reply({});
  }
  if (m.method === "session/prompt") {
    if (m.params.prompt[0].text.endsWith("FAIL")) return error();
    update(method + ":" + m.params.sessionId);
    return reply({stopReason:"end_turn"});
  }
  error();
});
`;

async function withManager(run: (f: ReturnType<typeof fixture>) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "bobber-session-"));
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    const f = fixture(home);
    try {
      await run(f);
    } finally {
      f.manager.stopAll();
      f.db.close();
    }
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, {recursive:true, force:true});
  }
}

function fixture(home: string) {
  const p = paths("demo");
  const dir = join(home, "groups", "default");
  mkdirSync(join(dir, "roles"), {recursive:true});
  writeFileSync(join(dir, "router.md"), "Route tasks.");
  const role = join(dir, "roles", "worker.md");
  writeFileSync(role, "---\ncontext: [guide.md]\n---\nWorker.");
  writeFileSync(join(home, "mock.ts"), mock);
  const mode = (value: string) => writeFileSync(join(home, "mode"), value);
  mode("load");
  const cfg = createInstance("demo", home, {cmd:"bun mock.ts", cwd:home});
  const manager = (db: Database) => new AgentManager(db, "demo", () => cfg, p.agentLog, () => {});
  const db = openDb(p.db);
  return {
    cfg, db, manager:manager(db), role, mode, p,
    restart() {
      this.manager.stopAll();
      this.db.close();
      this.db = openDb(p.db);
      this.manager = manager(this.db);
    },
    add(groupId = "one") {
      return this.manager.add({profile:"worker", groupId, createdBy:"test"}).name;
    },
  };
}

test("agent session and turn count survive restart, isolated by group, with per-role rotation", () =>
  withManager(async f => {
    expect(f.cfg.maxSessionTurns).toBe(0);
    f.cfg.agentProfiles = {worker:{maxSessionTurns:2}};
    const a = f.add(), b = f.add("two");
    const first = await f.manager.promptWithMeta(a, "first");
    const id = f.manager.get(a)!.acp_session_id;
    expect(first.reply).toBe("new:" + id);
    expect(first.promptText).toContain("# Your role");
    expect(f.manager.reloadProfiles()).toEqual([]);
    expect(await f.manager.prompt(b, "other")).not.toBe(first.reply);
    f.restart();
    const second = await f.manager.promptWithMeta(a, "second");
    expect(second.reply).toBe("load:" + id);
    expect(second.promptText).toBe("second");
    expect(f.manager.get(a)!.acp_session_turns).toBe(2);
    f.restart();
    const rotated = await f.manager.promptWithMeta(a, "third");
    expect(rotated.reply).toStartWith("new:");
    expect(rotated.reply).not.toBe(first.reply);
    expect(rotated.promptText).toContain("# Your role");
    expect(f.manager.get(a)!.acp_session_turns).toBe(1);
    expect(f.manager.get(b)!.acp_session_turns).toBe(1);
    f.manager.retire(a);
    expect(f.manager.get(a)!.acp_session_id).toBeNull();
  }));

test("explicit zero overrides global limit, failed turn can resume, role and runtime changes reset", () =>
  withManager(async f => {
    f.cfg.maxSessionTurns = 1;
    f.cfg.agentProfiles = {worker:{maxSessionTurns:0}};
    f.mode("resume");
    const a = f.add();
    await f.manager.prompt(a, "first");
    const id = f.manager.get(a)!.acp_session_id;
    await expect(f.manager.prompt(a, "FAIL")).rejects.toThrow("unavailable");
    expect(await f.manager.prompt(a, "retry")).toBe("resume:" + id);
    expect(f.manager.get(a)!.acp_session_turns).toBe(2);
    writeFileSync(join(f.p.knowledgeDir, "guide.md"), "New guide.");
    expect(f.manager.reloadProfiles()).toEqual([a]);
    expect((await f.manager.promptWithMeta(a, "guide")).promptText).toContain("New guide.");
    writeFileSync(f.role, "New instructions.");
    expect((await f.manager.promptWithMeta(a, "changed")).promptText).toContain("New instructions.");
    f.restart();
    f.cfg.agentProfiles.worker = {cmd:"bun ./mock.ts", maxSessionTurns:0};
    expect(await f.manager.prompt(a, "runtime")).toStartWith("new:");
    f.cfg.agentProfiles = {};
    const before = await f.manager.prompt(a, "global");
    expect(await f.manager.prompt(a, "rotate")).not.toBe(before);
  }));

test("unsupported or rejected restore starts a clean session and bootstraps once", () =>
  withManager(async f => {
    const a = f.add();
    for (const mode of ["load", "none", "missing"]) {
      f.mode(mode);
      f.restart();
      const old = f.manager.get(a)!.acp_session_id;
      const fresh = await f.manager.promptWithMeta(a, "fresh");
      expect(fresh.reply).toStartWith("new:");
      expect(fresh.promptText).toContain("# Your role");
      expect(f.manager.get(a)!.acp_session_id).not.toBe(old);
      expect((await f.manager.promptWithMeta(a, "next")).promptText).toBe("next");
    }
  }));

test("migrate existing agents without resetting their identity", () => {
  const home = mkdtempSync(join(tmpdir(), "bobber-migrate-"));
  try {
    const path = join(home, "old.sqlite");
    const old = new Database(path);
    old.exec("CREATE TABLE agents(name TEXT PRIMARY KEY); INSERT INTO agents VALUES ('old')");
    old.close();
    const db = openDb(path);
    expect(db.query("SELECT name, acp_session_id, acp_session_key, acp_session_turns FROM agents").get())
      .toEqual({name:"old", acp_session_id:null, acp_session_key:null, acp_session_turns:0});
    db.close();
  } finally {
    rmSync(home, {recursive:true, force:true});
  }
});
