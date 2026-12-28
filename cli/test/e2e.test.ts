// End-to-end: real CLI + real daemon process + mock model endpoint + mock ACP agent.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startMockLlm } from "./fixtures/mock-llm.ts";

const CLI = resolve(import.meta.dir, "../src/main.ts");
const MOCK_AGENT = resolve(import.meta.dir, "fixtures/mock-agent.ts");
const home = mkdtempSync(join(tmpdir(), "bobber-test-"));
const blueprintDir = join(home, "flow");
const llm = startMockLlm();
const INST = "t1";
let port = 0;

const env = {
  ...process.env,
  BOBBER_HOME: home,
  BOBBER_INSTANCE: "",
  BOBBER_AGENT: "",
  BOBBER_ROUTER_URL: llm.url,
  BOBBER_ROUTER_MODEL: "mock-router",
  BOBBER_ROUTER_PROTOCOL: "jev",
  BOBBER_GROUP_DEBOUNCE_MS: "0",
  BOBBER_GATEWAY_PORT: "",
  BOBBER_TEST_CLI: CLI,
};

function cli(...args: string[]) {
  const r = Bun.spawnSync(["bun", CLI, ...args], { env });
  return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
}
function ok(...args: string[]) {
  const r = cli(...args);
  if (r.code !== 0) throw new Error(`bobber ${args.join(" ")} -> ${r.code}: ${r.err}`);
  return r.out;
}
function sql(q: string): any[] {
  return JSON.parse(ok("sql", q, "--instance", INST));
}
async function waitFor<T>(fn: () => T | undefined | null | false, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await Bun.sleep(100);
  }
}
function msgsSince(startId: string | number) {
  return sql(`SELECT id, run_id, "from", "to", content, summary, reason FROM messages WHERE id >= ${Number(startId)} ORDER BY id`);
}
const ended = (startId: string | number, to = "stop") => () => {
  const m = msgsSince(startId);
  return m.length && m[m.length - 1].to === to ? m : null;
};

beforeAll(async () => {
  ok("init", blueprintDir);
  writeFileSync(join(blueprintDir, "groups", "default", "tables", "results.sql"),
    "CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, task TEXT, agent TEXT);");
  writeFileSync(join(blueprintDir, "groups", "default", "roles", "worker.md"), "Worker: handles requests.\nDo the task.");
  ok("create", INST, "--blueprint", blueprintDir, "--cmd", `bun ${MOCK_AGENT}`, "--port", "0");
  // port 0 is not usable for a fixed URL; pick a free one
  const cfgPath = join(home, "instances", INST, "config.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  // Give the tests their own gateway instead of adopting a running user's gateway.
  const gatewayProbe = Bun.serve({ port: 0, fetch: () => new Response("") });
  env.BOBBER_GATEWAY_PORT = String(gatewayProbe.port);
  gatewayProbe.stop(true);
  port = probe.port!;
  probe.stop(true);
  cfg.port = port;
  writeFileSync(cfgPath, JSON.stringify(cfg));
  ok("up", INST);
});

afterAll(() => {
  cli("down", INST);
  if (existsSync(join(home, "gateway.json"))) cli("gateway", "down");
  llm.stop();
  rmSync(home, { recursive: true, force: true });
});

test("ls shows the running instance", () => {
  expect(ok("ls")).toContain("up (pid");
  const items = JSON.parse(ok("ls", "--json"));
  expect(items[0].blueprint).toBe(blueprintDir);
});

test("init ships an editable Hub inbox with Bobber APIs and no extra inbound group", async () => {
  const base = JSON.parse(ok("ls", "--json")).find((x: any) => x.name === INST).gatewayUrl;
  for (const path of ["/", "/hub", "/hub/"]) {
    const list = await (await fetch(new URL(path, base))).text();
    expect(list).toContain(`href="/hub?instance=${INST}"`);
    expect(list).toContain("运行中");
    expect(list).not.toContain('id="hub-inbox"');
    expect(list).not.toContain('id="hub-data"');
    expect(list).not.toContain('id="pane-chat"');
  }
  const home = await fetch(base, { redirect: "manual" });
  expect(home.status).toBe(302);
  expect(home.headers.get("location")).toBe("/hub?instance=" + INST);
  const hub = await (await fetch(new URL("/hub?instance=" + INST, base))).text();
  const data = JSON.parse(hub.match(/<script id="hub-data" type="application\/json">([\s\S]*?)<\/script>/)![1]!);
  const url = data.instances.find((item: any) => item.name === INST).inboxUrl;
  expect(url).toBe("/instance/" + INST + "/inbox/views/index.html?embed=1");
  expect(data.live.groupKinds).toEqual(["default"]);
  expect(data.chat).toMatchObject({ groupId: "default", mentionRoles: ["worker", "user"] });
  expect(hub).toContain('id="chat-toggle" aria-controls="pane-chat"');
  expect(hub).toContain('id="chat-divider" role="separator"');
  expect(hub).toContain('id="chat-form"');
  const html = await (await fetch(new URL(url, base))).text();
  expect(html).toContain('<script src="../../__bobber/client.js"></script>');
  expect(html).toContain("dataset.bobberFolder");
  expect(html).toContain("dataset.bobberGroup");
});

test("the plain starter gets shared chat and offline diagrams via either endpoint", async () => {
  const base = JSON.parse(ok("ls", "--json")).find((x: any) => x.name === INST).gatewayUrl;
  for (const root of [base, `http://127.0.0.1:${port}/`]) {
    const asset = (path: string) => fetch(new URL("__bobber/" + path, root));
    const client = await (await asset("client.js")).text();
    expect(client).toContain("/__bobber/chat.js");
    expect(client).toContain("/__bobber/mermaid.js");
    const chat = await asset("chat.js");
    expect(chat.status).toBe(200);
    expect(await chat.text()).toContain("export function messagesFor");
    const mermaid = await asset("mermaid.js");
    expect(mermaid.headers.get("content-type")).toContain("javascript");
    expect(await mermaid.text()).toContain('globalThis["mermaid"]');
  }
});

test("the instance list can start and stop an existing instance without changing its peers", async () => {
  const base = new URL(JSON.parse(ok("ls", "--json")).find((x: any) => x.name === INST).gatewayUrl);
  const name = "list-test";
  const action = (verb: string) => fetch(new URL("/__hub/instances/" + name + "/" + verb, base), {
    method: "POST", headers: { origin: base.origin, "X-Bobber-Action": "instance" },
  });
  const instance = (id: string) => JSON.parse(ok("ls", "--json")).find((i: any) => i.name === id);
  const previous = instance(INST).pid;
  expect((await action("up")).status).toBe(404);
  ok("create", name, "--blueprint", blueprintDir);
  try {
    expect((await action("up")).status).toBe(200);
    expect(instance(name).status).toBe("up");
    expect((await action("down")).status).toBe(200);
    expect(instance(name).status).toBe("down");
    expect(instance(INST).pid).toBe(previous);
  } finally {
    cli("rm", name);
  }
});

test("serves groups/default/views/index.html with window.bobber injected", async () => {
  const html = await (await fetch(`http://127.0.0.1:${port}/groups/default/views/index.html`)).text();
  expect(html).toContain('<script src="../../../__bobber/client.js"></script>');
  expect(sql("SELECT * FROM results")).toEqual([]);
  const js = await (await fetch(`http://127.0.0.1:${port}/__bobber/client.js`)).text();
  expect(js).toContain("window.bobber");
  expect(js).toContain("mount:");
  const file = join(blueprintDir, "groups/default/tables/status.sql");
  writeFileSync(file, "CREATE TABLE IF NOT EXISTS status (id INTEGER PRIMARY KEY);");
  ok("reload", INST);
  expect(sql("SELECT * FROM status")).toEqual([]);
});

test("event -> router new:worker -> agent writes table -> router stop", async () => {
  const chain = ok("emit", "hello world", "--instance", INST);
  const msgs = await waitFor(ended(chain));
  expect(msgs.map((m: any) => `${m.from}>${m.to}`)).toEqual([
    "user:cli>router",
    "router>agent:worker-1",
    "agent:worker-1>router",
    "router>stop",
  ]);
  expect(msgs[1].content).toBe("");
  expect(msgs[2].summary).toContain("bootstrap=yes");
  const results = sql("SELECT * FROM results");
  expect(results[0]).toMatchObject({ task: "hello world", agent: "worker-1" });
  const agents = sql("SELECT * FROM agents");
  expect(agents[0]).toMatchObject({ name: "worker-1", profile: "worker", created_by: "router" });
});

test("second event reuses the running agent without re-bootstrapping; permission auto-allowed", async () => {
  const chain = ok("emit", "second PERM task", "--instance", INST);
  const msgs = await waitFor(ended(chain));
  expect(msgs[1].to).toBe("agent:worker-1");
  expect(msgs[2].summary).toContain("bootstrap=no");
  expect(msgs[2].summary).toContain("perm=yes");
});

test("follow-up emit starts a new run and sees recent messages", async () => {
  const id1 = ok("emit", "please ASK", "--instance", INST);
  await waitFor(ended(id1));
  const id2 = ok("emit", "REPLY yes go", "--instance", INST);
  const after = await waitFor(ended(id2));
  expect(after.some((m: any) => m.from === "user:cli" && m.content === "REPLY yes go")).toBe(true);
});

test("invalid router target stops cleanly without crashing", async () => {
  const chain = ok("emit", "BADTARGET x", "--instance", INST);
  const msgs = await waitFor(ended(chain));
  expect(msgs[1]).toMatchObject({ from: "router", to: "stop" });
  expect(msgs[1].reason).toContain("unknown profile: ghost");
});

test("built-in tables are read-only through sql", () => {
  const r = cli("sql", "DELETE FROM messages", "--instance", INST);
  expect(r.code).toBe(1);
  expect(r.err).toContain("read-only");
  const r2 = cli("sql", "UPDATE agents SET status = 'x'", "--instance", INST);
  expect(r2.code).toBe(1);
});

test("file put stores name-hash", async () => {
  const f = join(home, "report.md");
  writeFileSync(f, "# report");
  const stored = ok("file", "put", f, "--instance", INST);
  expect(stored).toMatch(/^report-[0-9a-f]{6}\.md$/);
  expect(existsSync(join(home, "instances", INST, "storage", "files", stored))).toBe(true);
  const body = await (await fetch(`http://127.0.0.1:${port}/__bobber/files/${stored}`)).text();
  expect(body).toBe("# report");
});

test("webhook and interval triggers fire events", async () => {
  ok("trigger", "add", "hook", "--type", "webhook", "--path", "deploy", "--instance", INST);
  await fetch(`http://127.0.0.1:${port}/hooks/deploy`, { method: "POST", body: "deployed v2" });
  await waitFor(() => sql(`SELECT * FROM messages WHERE "from" = 'trigger:hook' AND content = 'deployed v2'`).length);

  ok("trigger", "add", "tick", "--type", "interval", "--every", "1s", "--command", "echo ping:$BOBBER_KNOWLEDGE_DIR:$BOBBER_WORKSPACE_DIR:$BOBBER_STATE_DIR", "--instance", INST);
  const tickMsg = await waitFor(() =>
    sql(`SELECT content FROM messages WHERE "from" = 'trigger:tick'`)[0]?.content as string | undefined,
  );
  expect(tickMsg).toBe(`ping:${join(home, "instances", INST, "knowledge")}:${join(home, "instances", INST, "workspace")}:${join(home, "instances", INST, "storage", "state")}`);
  ok("trigger", "rm", "tick", "--instance", INST);
  ok("trigger", "rm", "hook", "--instance", INST);
});

test("websocket: sql, send, and table events", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/__bobber/ws`);
  const inbox: any[] = [];
  ws.onmessage = (e) => inbox.push(JSON.parse(String(e.data)));
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ id: 1, op: "sql", sql: "SELECT count(*) n FROM results" }));
  const r1 = await waitFor(() => inbox.find((m) => m.id === 1));
  expect(r1.result.rows[0].n).toBeGreaterThan(0);
  ws.send(JSON.stringify({ id: 2, op: "send", text: "from the page" }));
  const r2 = await waitFor(() => inbox.find((m) => m.id === 2));
  expect(r2.result.id).toBeGreaterThan(0);
  await waitFor(() => inbox.find((m) => m.type === "table" && m.data.tables.includes("messages")));
  await waitFor(ended(r2.result.id));
  const first = msgsSince(r2.result.id)[0];
  expect(first.from).toBe("user:fe");

  const knDir = join(home, "instances", INST, "knowledge", "arch");
  const wsDir = join(home, "instances", INST, "workspace", "req-1");
  mkdirSync(knDir, { recursive: true });
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(knDir, "arch.json"), '{"nodes":1}');
  writeFileSync(join(wsDir, "notes.md"), "hello session");

  ws.send(JSON.stringify({ id: 3, op: "knowledge.ls", path: "arch" }));
  const r3 = await waitFor(() => inbox.find((m) => m.id === 3));
  expect(r3.result.map((x: any) => x.path)).toEqual(["arch/arch.json"]);

  ws.send(JSON.stringify({ id: 4, op: "knowledge.read", path: "arch/arch.json" }));
  const r4 = await waitFor(() => inbox.find((m) => m.id === 4));
  expect(r4.result).toBe('{"nodes":1}');
  expect(await (await fetch(`http://127.0.0.1:${port}/__bobber/knowledge/arch/arch.json`)).text()).toBe('{"nodes":1}');

  ws.send(JSON.stringify({ id: 5, op: "workspace.read", path: "req-1/notes.md" }));
  const r5 = await waitFor(() => inbox.find((m) => m.id === 5));
  expect(r5.result).toBe("hello session");
  expect(await (await fetch(`http://127.0.0.1:${port}/__bobber/workspace/req-1/notes.md`)).text()).toBe("hello session");

  const large = "x".repeat(2 * 1024 * 1024 + 1);
  for (const [id, op, dir, path] of [
    [6, "knowledge.read", knDir, "arch/large.txt"],
    [7, "workspace.read", wsDir, "req-1/large.txt"],
  ] as const) {
    writeFileSync(join(dir, "large.txt"), large);
    ws.send(JSON.stringify({ id, op, path }));
    const response = await waitFor(() => inbox.find((m) => m.id === id));
    expect(response.error).toBeUndefined();
    expect(response.result === large).toBe(true);
  }

  ws.close();
});

test("stream trigger fires plain + multiline envelope events, writes trigger log, and cleans up on rm", async () => {
  const pidFile = join(home, "stream.pid");
  const cmd = `echo $$ > "${pidFile}"; echo "stream-stderr-ready" >&2; echo "stream one"; printf '%s\\n' '{"event":"stream\\nmultiline"}'; exec sleep 30`;
  ok("trigger", "add", "s1", "--type", "stream", "--command", cmd, "--group", "stream-test", "--instance", INST);

  await waitFor(() => sql(`SELECT * FROM messages WHERE "from" = 'trigger:s1' AND content = 'stream one'`).length);
  await waitFor(() =>
    sql(`SELECT * FROM messages WHERE "from" = 'trigger:s1' AND content = 'stream' || char(10) || 'multiline'`).length,
  );
  expect(ok("log", "--trigger", "s1", "--instance", INST)).toContain("stream-stderr-ready");

  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(pid).toBeGreaterThan(0);
  ok("trigger", "rm", "s1", "--instance", INST);
  await waitFor(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });
});

test("run_id stays consistent across hops and reload refreshes modified agent profile", async () => {
  const byRun = (id: string | number) => () => {
    const m = sql(`SELECT id, run_id, "from", "to", content, summary, reason FROM messages WHERE run_id = ${Number(id)} ORDER BY id`);
    return m.length && m[m.length - 1].to === "stop" ? m : null;
  };
  const chain1 = ok("emit", "before reload", "--instance", INST);
  const msgs1 = await waitFor(byRun(chain1));
  expect(msgs1.map((m: any) => `${m.from}>${m.to}`)).toEqual([
    "user:cli>router",
    "router>agent:worker-1",
    "agent:worker-1>router",
    "router>stop",
  ]);
  expect(msgs1.every((m: any) => m.run_id === Number(chain1))).toBe(true);
  expect(msgs1[2].summary).toContain("bootstrap=no");

  mkdirSync(join(blueprintDir, "groups", "default"), { recursive: true });
  writeFileSync(join(blueprintDir, "groups", "default", "roles", "worker.md"), "Worker: handles requests.\nUpdated role instructions v2.");
  ok("reload", INST);

  const chain2 = ok("emit", "after reload", "--instance", INST);
  const msgs2 = await waitFor(byRun(chain2));
  expect(msgs2[1].to).toBe("agent:worker-1");
  expect(msgs2[2].summary).toContain("bootstrap=yes");
});

test("no-op CREATE TABLE IF NOT EXISTS does not broadcast table events over WebSocket", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/__bobber/ws`);
  const inbox: any[] = [];
  ws.onmessage = (e) => inbox.push(JSON.parse(String(e.data)));
  await new Promise((r) => (ws.onopen = r));

  ws.send(JSON.stringify({ id: 101, op: "sql", sql: "CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, task TEXT, agent TEXT)" }));
  const res = await waitFor(() => inbox.find((m) => m.id === 101));
  expect(res.result.changes).toBe(0);
  await Bun.sleep(150);
  expect(inbox.filter((m) => m.type === "table" && m.data?.tables?.includes("results"))).toHaveLength(0);
  ws.close();
});

test("retire agent stops routing to it", async () => {
  ok("agent", "retire", "worker-1", "--instance", INST);
  const all = sql("SELECT * FROM agents");
  expect(all.find((a: any) => a.name === "worker-1").status).toBe("retired");
  const chain = ok("emit", "after retire", "--instance", INST);
  const msgs = await waitFor(ended(chain));
  expect(msgs[1].to).toMatch(/^agent:worker-\d+$/);
  expect(msgs[1].to).not.toBe("agent:worker-1");
});

test("agent env pins the instance", () => {
  const r = Bun.spawnSync(["bun", CLI, "create", "x", "--blueprint", blueprintDir], {
    env: { ...env, BOBBER_AGENT: "worker-1", BOBBER_INSTANCE: INST },
  });
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("not available inside an agent");

  for (const sub of [["agent", "add", "--profile", "worker"], ["agent", "retire", "worker-1"]]) {
    const res = Bun.spawnSync(["bun", CLI, ...sub], {
      env: { ...env, BOBBER_AGENT: "worker-1", BOBBER_INSTANCE: INST },
    });
    expect(res.exitCode).toBe(1);
    expect(res.stderr.toString()).toContain("not available inside an agent");
  }

  const sqlAgents = Bun.spawnSync(["bun", CLI, "sql", "SELECT * FROM agents"], {
    env: { ...env, BOBBER_AGENT: "worker-1", BOBBER_INSTANCE: INST },
  });
  expect(sqlAgents.exitCode).toBe(0);

  const lsInst = Bun.spawnSync(["bun", CLI, "ls", "--json"], {
    env: { ...env, BOBBER_AGENT: "worker-1", BOBBER_INSTANCE: INST },
  });
  expect(lsInst.exitCode).toBe(0);
  expect(JSON.parse(lsInst.stdout.toString())[0].name).toBe(INST);

  const crossEmit = Bun.spawnSync(["bun", CLI, "emit", "cross instance ping", "--instance", INST], {
    env: { ...env, BOBBER_AGENT: "worker-1", BOBBER_INSTANCE: "other-inst" },
  });
  expect(crossEmit.exitCode).toBe(0);
  const emittedId = Number(crossEmit.stdout.toString().trim());
  expect(msgsSince(emittedId)[0].from).toBe("instance:other-inst");
});

test("create defaults instance name to blueprint basename when omitted", () => {
  ok("create", "--blueprint", blueprintDir, "--cmd", `bun ${MOCK_AGENT}`, "--port", "0");
  const items = JSON.parse(ok("ls", "--json"));
  expect(items.some((x: any) => x.name === "flow" && x.blueprint === blueprintDir)).toBe(true);
  ok("rm", "flow");
});

test("log shows daemon log", () => {
  expect(ok("log", "--instance", INST)).toContain("daemon started");
  expect(ok("log", "--agent", "worker-1", "--instance", INST)).toContain("session:");
});

test("checked interval delivers one direct turn and remembers completion on reload", async () => {
  ok("group", "create", "Schedule", "--id", "schedule", "--kind", "default", "--instance", INST);
  const args = ["trigger", "add", "daily", "--type", "interval", "--every", "24h", "--check-every", "1h",
    "--text", "BADTARGET review", "--instance", INST];
  expect(cli(...args, "--to", "worker").code).not.toBe(0);
  expect(cli(...args, "--group", "schedule", "--to", "unknown").code).not.toBe(0);
  expect(sql("SELECT name FROM triggers WHERE name = 'daily'")).toHaveLength(0);
  ok(...args, "--group", "schedule", "--to", "worker");
  try {
    await waitFor(() => sql("SELECT last_success_at FROM triggers WHERE name = 'daily'")[0]?.last_success_at);
    ok("reload", INST);
    const rows = sql('SELECT "from", reason FROM messages WHERE group_id = \'schedule\' ORDER BY id');
    expect(rows).toHaveLength(4);
    expect(rows[0].from).toBe("trigger:daily");
    expect(rows[1].reason).toContain("explicit --to worker");
    expect(rows[3].reason).toBe("direct turn finished");
  } finally {
    ok("trigger", "rm", "daily", "--instance", INST);
  }
});

test("emit --to validates before recording and bypasses the router for a single turn", async () => {
  ok("group", "create", "Direct", "--id", "direct", "--kind", "default", "--instance", INST);
  const emit = (...args: string[]) => cli("emit", "BADTARGET direct", "--instance", INST, ...args);
  expect(emit("--group", "direct", "--route-after").code).not.toBe(0);
  expect(emit("--group", "direct", "--to", "worker", "--route-after=false").code).not.toBe(0);
  expect(emit("--to", "worker").code).not.toBe(0);
  expect(emit("--group", "missing", "--to", "worker").code).not.toBe(0);
  expect(emit("--group", "direct", "--to", "unknown").code).not.toBe(0);
  expect(sql("SELECT id FROM messages WHERE group_id IN ('missing','direct')")).toHaveLength(0);
  const id = ok("emit", "BADTARGET direct", "--group", "direct", "--to", "worker", "--instance", INST);
  const messages = (await waitFor(ended(id))).filter((m: any) => m.run_id === Number(id));
  expect(messages[1].reason).toContain("explicit --to worker");
  expect(messages[1].to).toMatch(/^agent:worker-/);
  expect(messages[2].from).toBe(messages[1].to);
  expect(messages[3].reason).toBe("direct turn finished");
  ok("group", "archive", "direct", "--instance", INST);
  expect(emit("--group", "direct", "--to", "worker").code).not.toBe(0);
});

test("emit --to --route-after skips only the first routing decision and keeps handoffs in one run", async () => {
  const dir = join(blueprintDir, "groups", "handoff");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "router.md"), "---\nmax_turns: 4\n---\nRoute follow-up requests to helper.");
  writeFileSync(join(dir, "lead.md"), "Lead: requests evidence, then reports.");
  writeFileSync(join(dir, "helper.md"), "Helper: returns evidence.");
  ok("group", "create", "Handoff", "--id", "handoff", "--kind", "handoff", "--instance", INST);
  const start = llm.calls.length;
  const id = Number(ok("emit", "--group", "handoff", "--to", "lead", "--route-after", "--instance", INST, "--", "HANDOFF"));
  const messages = (await waitFor(ended(id, "user"))).filter((m: any) => m.run_id === id);
  expect(messages.filter((m: any) => m.from === "router").map((m: any) => m.to)).toEqual([
    "agent:lead-1", "agent:helper-1", "agent:lead-1", "user",
  ]);
  expect(messages[1].reason).toBe("explicit --to lead --route-after");
  const decisions = llm.calls.slice(start).filter(c => c.user.includes(`# Current run (run_id=${id},`));
  expect(decisions).toHaveLength(3);
  expect(decisions[0]!.user).toContain(`# Current run (run_id=${id}, hop=2)`);
  expect(decisions[0]!.user).toContain("@lead → router:");
});

test("mention suggestions use the group's roles before anyone speaks", async () => {
  const dir = join(blueprintDir, "groups", "mentions");
  mkdirSync(join(dir, "roles"), { recursive: true });
  writeFileSync(join(dir, "router.md"), "---\nuser_role: owner\n---\nRoute to the team.");
  writeFileSync(join(dir, "roles", "qa-lead.md"), "QA lead.");
  writeFileSync(join(dir, "roles", "engineer.md"), "Engineer.");
  ok("group", "create", "Team", "--id", "team", "--kind", "mentions", "--instance", INST);
  const base = JSON.parse(ok("ls", "--json")).find((x: any) => x.name === INST).gatewayUrl;
  const page = await (await fetch(new URL(`/group/${INST}/team`, base))).text();
  const payload = JSON.parse(page.match(/<script id="detail-data" type="application\/json">([\s\S]*?)<\/script>/)![1]!);
  expect(payload.mentionRoles).toEqual(["engineer", "qa-lead", "owner"]);
  expect(page).toContain('id="mention-list" role="listbox"');
});

test("split view posts a user message to the selected Bobber group and receives the worker reply", async () => {
  const group = "chat-test";
  ok("group", "create", "Chat", "--id", group, "--kind", "default", "--instance", INST);
  const base = JSON.parse(ok("ls", "--json")).find((x: any) => x.name === INST).gatewayUrl;
  const page = await (await fetch(new URL(`/group/${INST}/${group}`, base))).text();
  expect(page.match(/data-tab="[^"]+"/g)).toEqual(['data-tab="split"', 'data-tab="usage"']);
  expect(page).toContain('id="chat-toggle" aria-controls="pane-chat"');
  expect(page).toContain('id="chat-divider" role="separator"');
  expect(page).toContain('id="chat-form"');
  expect(page).toContain('id="blueprint-iframe"');
  const text = "Check the status\nfor this group";
  const res = await fetch(new URL(`/monitor/${INST}/emit`, base), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ group, text }),
  });
  expect(res.status).toBe(200);
  const { id, live }: any = await res.json();
  expect(live.groups.find((g: any) => g.id === group).messages[0]).toMatchObject({ id, from: "user:fe", content: text });
  await waitFor(ended(id));
  const rows = sql(`SELECT group_id, "from" FROM messages WHERE run_id = ${Number(id)} ORDER BY id`);
  expect(rows.every(row => row.group_id === group)).toBe(true);
  expect(rows.some(row => row.from.startsWith("agent:worker-"))).toBe(true);
});
