import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execExternalSql, isRead, openDb, writtenTables } from "../src/db.ts";
import { parseDuration } from "../src/instance.ts";
import { decideChoice, parseJsonObject, resolveRouterProtocol, type ChoiceResult } from "../src/llm.ts";
import { extractSummary, splitSummaryAndContent } from "../src/prompts.ts";
import { cronMatches, parseCron, parseStreamEvent, parseStreamLine, validateSpec } from "../src/triggers.ts";

// The router only supports decision models. Tests that script the router as a chat fn are adapted here:
// the fn is called with role "router" and its JSON `to` becomes the decision choice.
import { Engine as BaseEngine, type ModelFn } from "../src/engine.ts";
class ChatRouterEngine extends BaseEngine {
  constructor(db: any, agents: any, triggers: any, blueprintDir: () => string, onChange: (t: string) => void, log: (s: string) => void, model: ModelFn) {
    super(db, agents, triggers, blueprintDir, onChange, log, model, async (state): Promise<ChoiceResult> => {
      const raw = await model("router", "", state);
      const to = String(JSON.parse(raw).to);
      return { choice: to, probability: 1, confidence: 1, probabilities: { [to]: 1 } };
    });
  }
}

test("cron", () => {
  const f = parseCron("*/15 9-17 * * 1-5");
  expect(cronMatches(f, new Date(2026, 10, 30, 9, 30))).toBe(true); // Mon
  expect(cronMatches(f, new Date(2026, 10, 29, 9, 30))).toBe(false); // Sun
  expect(cronMatches(f, new Date(2026, 10, 30, 9, 31))).toBe(false);
  expect(cronMatches(parseCron("0 0 * * 7"), new Date(2026, 10, 29, 0, 0))).toBe(true); // 7 = Sunday
  expect(() => parseCron("* * *")).toThrow();
  expect(() => parseCron("61 * * * *")).toThrow();
});

test("durations", () => {
  expect(parseDuration("5m")).toBe(300_000);
  expect(parseDuration("24h")).toBe(86_400_000);
  expect(parseDuration("10")).toBe(10_000);
  expect(() => parseDuration("soon")).toThrow();
});

test("json extraction", () => {
  expect(parseJsonObject('sure: {"to":"stop","message":"a } b","reason":""} done')).toMatchObject({ to: "stop", message: "a } b" });
  expect(parseJsonObject('```json\n{"to":"x"}\n```')).toEqual({ to: "x" });
  expect(() => parseJsonObject("nothing")).toThrow();
});

test("summary extraction", () => {
  expect(extractSummary("work\n[summary] did it; none\n")).toBe("did it; none");
  expect(extractSummary("x".repeat(300))).toHaveLength(200);
});

test("sql guard", () => {
  expect(isRead("SELECT * FROM messages")).toBe(true);
  expect(isRead("select 'insert' as x")).toBe(true);
  expect(isRead("WITH x AS (SELECT 1) DELETE FROM t")).toBe(false);
  expect(writtenTables('INSERT INTO "results" (a) VALUES (1)')).toEqual(["results"]);
  expect(writtenTables("CREATE TABLE IF NOT EXISTS reviews (id int)")).toEqual(["reviews"]);
  const db: Database = openDb(":memory:");
  expect(() => execExternalSql(db, "DELETE FROM messages")).toThrow(/read-only/);
  expect(() => execExternalSql(db, "INSERT OR REPLACE INTO agents (name) VALUES ('x')")).toThrow(/read-only/);
  expect(() => execExternalSql(db, "DROP TABLE triggers")).toThrow(/read-only/);
  expect(execExternalSql(db, "CREATE TABLE r (id INTEGER)").tables).toEqual(["r"]);
  expect(execExternalSql(db, "INSERT INTO r VALUES (?)", [1]).changes).toBe(1);
  expect(execExternalSql(db, "SELECT * FROM r").rows).toEqual([{ id: 1 }]);
});

test("env file", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { loadEnvFile } = await import("../src/instance.ts");
  const dir = mkdtempSync(join(tmpdir(), "bobber-env-"));
  writeFileSync(join(dir, ".env"), '# c\nBOBBER_X_A="1"\nexport BOBBER_X_B=two\n');
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = dir;
  process.env.BOBBER_X_B = "keep";
  loadEnvFile();
  expect(process.env.BOBBER_X_A).toBe("1");
  expect(process.env.BOBBER_X_B).toBe("keep");
  if (prev === undefined) delete process.env.BOBBER_HOME;
  else process.env.BOBBER_HOME = prev;
});

test("stream line parsing and spec validation", () => {
  expect(parseStreamLine("")).toBeNull();
  expect(parseStreamLine("   \n")).toBeNull();
  expect(parseStreamLine("hello world")).toBe("hello world");
  expect(parseStreamLine('"line1\\nline2"')).toBe("line1\nline2");
  expect(parseStreamLine('{"event":"line1\\nline2"}')).toBe("line1\nline2");
  expect(parseStreamEvent('{"event":"full body","summary":"short sum"}')).toEqual({
    content: "full body",
    summary: "short sum",
  });
  expect(parseStreamEvent('{"content":"full body 2","summary":"short sum 2"}')).toEqual({
    content: "full body 2",
    summary: "short sum 2",
  });
  // Arbitrary NDJSON objects (such as dws event -f ndjson) must pass through intact
  const ndjson = '{"type":"user_im_message_receive_group_all","content":"hi"}';
  expect(parseStreamLine(ndjson)).toBe(ndjson);
  expect(parseStreamEvent(ndjson)).toEqual({ content: ndjson });

  expect(() => validateSpec("stream", { command: "echo hi" })).not.toThrow();
  expect(() => validateSpec("stream", { command: "   " })).toThrow();
  expect(() => validateSpec("stream", {})).toThrow();
});

test("engine coalesces concurrent cold-start new:<profile> and propagates run_id", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-coalesce-"));
  try {
    writeFileSync(join(dir, "router.md"), "Route inbound events to worker.");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "worker.md"), "Worker: handles events.");
    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({ blueprint: dir, port: 0, agentDefaults: { cmd: "echo", cwd: dir }, idleRetire: "24h" }),
      () => join(dir, "agent.log"),
      () => {},
    );
    // Stub prompt so we don't spawn an actual ACP process in unit test
    agents.prompt = async (name: string, message: string) => `[summary] ${name} handled: ${message.slice(0, 20)}`;
    const triggers = new TriggerRunner(db, () => dir, () => {}, () => {});

    let routerCalls = 0;
    const engine = new ChatRouterEngine(db, agents, triggers, () => dir, () => {}, () => {}, async (_role, _sys, input) => {
      routerCalls++;
      // Simulate slight async delay so all concurrent cold-start emits decide `new:worker` before any add() runs
      await Bun.sleep(20);
      const currentRun = /# Current run[\s\S]*/.exec(input)?.[0] ?? "";
      if (currentRun.includes("agent:worker-")) return JSON.stringify({ to: "stop", reason: "done" });
      return JSON.stringify({ to: "new:worker", reason: "cold start" });
    });

    const id1 = engine.emit("user:cli", "msg one");
    const id2 = engine.emit("user:cli", "msg two");
    const id3 = engine.emit("user:cli", "msg three");

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const stops = db.query(`SELECT COUNT(*) AS n FROM messages WHERE "to" = 'stop'`).get() as { n: number };
      if (stops.n === 3) break;
      await Bun.sleep(20);
    }

    const activeWorkers = agents.list();
    expect(activeWorkers.map((a) => a.name)).toEqual(["worker-1"]);
    expect(routerCalls).toBe(6);

    for (const rid of [id1, id2, id3]) {
      const rows = db.query(`SELECT "from", "to", run_id FROM messages WHERE run_id = ? ORDER BY id`).all(rid) as any[];
      expect(rows.length).toBe(4);
      expect(rows.every((r) => r.run_id === rid)).toBe(true);
      expect(rows[1].to).toBe("agent:worker-1");
      expect(rows[3].to).toBe("stop");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decision protocol resolution and jev/google REST adapters", async () => {
  expect(resolveRouterProtocol("https://api.openai.com/v1", "gpt-5-mini")).toBeNull();
  expect(resolveRouterProtocol("https://example.com", "any", "openai")).toBeNull();
  expect(resolveRouterProtocol("https://zenmux.ai/api/v1", "typesafe/jev-latest")).toBe("jev");
  expect(resolveRouterProtocol("https://zenmux.ai/api/v1/systemone", "custom")).toBe("jev");
  expect(resolveRouterProtocol("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-decision-1")).toBe("google");
  expect(resolveRouterProtocol("https://generativelanguage.googleapis.com/v1beta/decisions", "custom")).toBe("google");
  expect(resolveRouterProtocol("https://example.com", "any", "gemini-decision")).toBe("google");
  expect(resolveRouterProtocol("https://example.com", "any", "systemone")).toBe("jev");
  expect(() => resolveRouterProtocol("https://example.com", "any", "unknown")).toThrow(/BOBBER_ROUTER_PROTOCOL/);

  const calls: { path: string; auth: string | null; googKey: string | null; body: any }[] = [];
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const body = await req.json();
      calls.push({
        path: url.pathname,
        auth: req.headers.get("authorization"),
        googKey: req.headers.get("x-goog-api-key"),
        body,
      });
      return Response.json({
        answers: {
          next: {
            type: "choice",
            choice: "stop",
            probabilities: { "worker-1": 0.08, stop: 0.9, super: 0.02 },
            confidence: 0.89,
          },
        },
      });
    },
  });

  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const rJev = await decideChoice(
      { url: `${base}/v1`, key: "k-jev", model: "typesafe/jev-latest", protocol: "jev" },
      "state-text",
      "pick next",
      { "worker-1": "reuse", stop: "done", super: "unsure" },
    );
    expect(rJev).toMatchObject({ choice: "stop", probability: 0.9, confidence: 0.89 });
    expect(calls[0]).toMatchObject({
      path: "/v1/systemone",
      auth: "Bearer k-jev",
      googKey: null,
    });
    expect(calls[0]!.body).toMatchObject({
      model: "typesafe/jev-latest",
      state: "state-text",
      questions: { next: { type: "choice", instructions: "pick next" } },
    });

    const rGoog = await decideChoice(
      { url: `${base}/v1beta/openai`, key: "k-goog", model: "gemini-decision-1", protocol: "google" },
      "input-text",
      "pick next",
      { "worker-1": "reuse", stop: "done", super: "unsure" },
    );
    expect(rGoog).toMatchObject({ choice: "stop", probability: 0.9, confidence: 0.89 });
    expect(calls[1]).toMatchObject({
      path: "/v1beta/decisions",
      auth: null,
      googKey: "k-goog",
    });
    expect(calls[1]!.body).toMatchObject({
      model: "gemini-decision-1",
      input: "input-text",
      questions: { next: { type: "choice", instructions: "pick next" } },
    });
  } finally {
    srv.stop(true);
  }
});

test("engine router uses decisionModel and escalates on low confidence", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-decision-"));
  try {
    writeFileSync(join(dir, "router.md"), "Route inbound events to worker.");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "worker.md"), "Worker: handles events.");
    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({ blueprint: dir, port: 0, agentDefaults: { cmd: "echo", cwd: dir }, idleRetire: "24h" }),
      () => join(dir, "agent.log"),
      () => {},
    );
    agents.prompt = async (name: string) => `[summary] ${name} done`;
    const triggers = new TriggerRunner(db, () => dir, () => {}, () => {});

    let superCalls = 0;
    const engine = new Engine(
      db,
      agents,
      triggers,
      () => dir,
      () => {},
      () => {},
      async (role) => {
        if (role === "super") {
          superCalls++;
          return JSON.stringify({ to: "stop", reason: "super handled low confidence" });
        }
        throw new Error("openai router should not be called when decisionModel is set");
      },
      async (state): Promise<ChoiceResult> => {
        const currentRun = /# Current run[\s\S]*/.exec(state)?.[0] ?? "";
        if (currentRun.includes("agent:worker-")) {
          return { choice: "stop", probability: 0.94, confidence: 0.91, probabilities: { stop: 0.94 } };
        }
        if (currentRun.includes("UNCERTAIN")) {
          return {
            choice: "new:worker",
            probability: 0.38,
            confidence: 0.35,
            probabilities: { "new:worker": 0.38, stop: 0.32, super: 0.3 },
          };
        }
        return { choice: "new:worker", probability: 0.91, confidence: 0.9, probabilities: { "new:worker": 0.91 } };
      },
    );

    const id1 = engine.emit("user:cli", "normal task");
    const id2 = engine.emit("user:cli", "UNCERTAIN task");

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const stops = db.query(`SELECT COUNT(*) AS n FROM messages WHERE "to" = 'stop'`).get() as { n: number };
      if (stops.n === 2) break;
      await Bun.sleep(20);
    }

    const rows1 = db.query(`SELECT "from", "to", reason FROM messages WHERE run_id = ? ORDER BY id`).all(id1) as any[];
    expect(rows1.map((r) => `${r.from}>${r.to}`)).toEqual([
      "user:cli>router",
      "router>agent:worker-1",
      "agent:worker-1>router",
      "router>stop",
    ]);
    expect(rows1[1].reason).toContain("decision=new:worker");

    const rows2 = db.query(`SELECT "from", "to", reason FROM messages WHERE run_id = ? ORDER BY id`).all(id2) as any[];
    expect(rows2.map((r) => `${r.from}>${r.to}`)).toEqual([
      "user:cli>router",
      "router>super",
      "super>stop",
    ]);
    expect(rows2[1].reason).toContain("low confidence");
    expect(superCalls).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createInstance requires router.md and does not fall back to sop.md", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createInstance } = await import("../src/instance.ts");
  const home = mkdtempSync(join(tmpdir(), "bobber-req-router-"));
  const bpDir = join(home, "bp");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "sop.md"), "Legacy SOP");
    expect(() => createInstance("no-router-1", bpDir)).toThrow(/no router\.md/);
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("createInstance creates config/ and state/ and copies config.example", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createInstance, paths } = await import("../src/instance.ts");
  const home = mkdtempSync(join(tmpdir(), "bobber-create-cfg-"));
  const bpDir = join(home, "my-bp");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    mkdirSync(join(bpDir, "config.example"), { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Route events.");
    writeFileSync(join(bpDir, "config.example", "me.txt"), "alice\n");
    const cfg = createInstance("bp-1", bpDir);
    const p = paths("bp-1");
    expect(existsSync(p.configDir)).toBe(true);
    expect(existsSync(p.stateDir)).toBe(true);
    expect(existsSync(p.workspaceDir)).toBe(true);
    expect(cfg.agentDefaults.cwd).toBe(p.workspaceDir);
    expect(readFileSync(join(p.configDir, "me.txt"), "utf8")).toBe("alice\n");
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("router receives only Current run with full untruncated content", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { openDb } = await import("../src/db.ts");
  const { AgentManager } = await import("../src/agents.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");
  const { Engine } = await import("../src/engine.ts");
  const dir = mkdtempSync(join(tmpdir(), "bobber-router-scope-"));
  try {
    writeFileSync(join(dir, "router.md"), "Route events.");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "worker.md"), "Worker: handles events.");
    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({ blueprint: dir, port: 0, agentDefaults: { cmd: "echo", cwd: dir }, idleRetire: "24h" }),
      () => join(dir, "agent.log"),
      () => {},
    );
    agents.prompt = async (name: string) => `[summary] ${name} done`;
    const triggers = new TriggerRunner(db, () => dir, () => {}, () => {});

    const routerInputs: string[] = [];
    const engine = new ChatRouterEngine(db, agents, triggers, () => dir, () => {}, () => {}, async (_role, _sys, input) => {
      routerInputs.push(input);
      const currentRun = /# Current run[\s\S]*/.exec(input)?.[0] ?? "";
      if (currentRun.includes("agent:worker-")) return JSON.stringify({ to: "stop", reason: "done" });
      return JSON.stringify({ to: "new:worker", reason: "handle" });
    });

    const firstId = engine.emit("user:cli", "EARLIER_RUN_SECRET_MARKER");
    const deadline1 = Date.now() + 5000;
    while (Date.now() < deadline1) {
      const stops = db.query(`SELECT COUNT(*) AS n FROM messages WHERE run_id = ? AND "to" = 'stop'`).get(firstId) as { n: number };
      if (stops.n === 1) break;
      await Bun.sleep(20);
    }

    routerInputs.length = 0;
    const longMultiLine = "line-1\n" + "x".repeat(260) + "\nTAIL_MARKER_UNTRUNCATED";
    const secondId = engine.emit("user:cli", longMultiLine);
    const deadline2 = Date.now() + 5000;
    while (Date.now() < deadline2) {
      const stops = db.query(`SELECT COUNT(*) AS n FROM messages WHERE run_id = ? AND "to" = 'stop'`).get(secondId) as { n: number };
      if (stops.n === 1) break;
      await Bun.sleep(20);
    }

    expect(routerInputs.length).toBe(2);
    for (const input of routerInputs) {
      expect(input).not.toContain("# Recent messages");
      expect(input).not.toContain("EARLIER_RUN_SECRET_MARKER");
      expect(input).toContain("# Current run");
      expect(input).toContain("TAIL_MARKER_UNTRUNCATED");
      expect(input).toContain(longMultiLine);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway renders light index with /instance/<name>/ and /monitor/<name> routes", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { runGateway } = await import("../src/gateway.ts");
  const home = mkdtempSync(join(tmpdir(), "bobber-gw-test-"));
  const bpDir = join(home, "bp-demo");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  let srv: Awaited<ReturnType<typeof runGateway>> | undefined;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Demo blueprint brief\n");

    const demoDir = join(home, "instances", "demo");
    mkdirSync(demoDir, { recursive: true });
    writeFileSync(
      join(demoDir, "config.json"),
      JSON.stringify({ blueprint: bpDir, port: 7891, agentDefaults: { cmd: "agy acp", cwd: bpDir }, idleRetire: "24h" }),
    );

    const brokenDir = join(home, "instances", "broken");
    mkdirSync(brokenDir, { recursive: true });
    writeFileSync(join(brokenDir, "config.json"), JSON.stringify({ port: 7892 }));

    srv = await runGateway({ port: 17500 });
    const base = `http://127.0.0.1:${srv.port}`;

    const indexRes = await fetch(`${base}/`);
    expect(indexRes.status).toBe(200);
    const indexHtml = await indexRes.text();
    expect(indexHtml).toContain("--bg: #ffffff");
    expect(indexHtml).toContain('<a class="card-enter" href="/monitor/demo" title="进入运行时" aria-label="进入运行时">→</a>');
    expect(indexHtml).not.toContain('运行时监控');
    expect(indexHtml).toContain("broken");

    const redirRes = await fetch(`${base}/instance/demo`, { redirect: "manual" });
    expect(redirRes.status).toBe(302);
    expect(redirRes.headers.get("location")).toBe("/instance/demo/");

    const downRes = await fetch(`${base}/instance/demo/`);
    expect(downRes.status).toBe(503);

    const missingInstRes = await fetch(`${base}/instance/nope/`);
    expect(missingInstRes.status).toBe(404);

    const monRes = await fetch(`${base}/monitor/demo`);
    expect(monRes.status).toBe(200);
    const monHtml = await monRes.text();
    expect(monHtml).toContain("--bg: #ffffff");
    expect(monHtml).toContain("<title>运行时 · demo · :17500</title>");
    expect(monHtml).toContain("demo");
    expect(monHtml).toContain('href="/instance/demo/"');
    expect(monHtml).toContain('id="enter-group-btn"');
    expect(monHtml).toContain("inspectorSubEl.textContent = subMeta;");

    const missingMonRes = await fetch(`${base}/monitor/nope`);
    expect(missingMonRes.status).toBe(404);

    const legacyRes = await fetch(`${base}/demo/`);
    expect(legacyRes.status).toBe(404);
  } finally {
    srv?.stop(true);
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("monitor: live sequences and gateway routes", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { openDb } = await import("../src/db.ts");
  const { createInstance, paths } = await import("../src/instance.ts");
  const { runGateway } = await import("../src/gateway.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-mon-test-"));
  const bpDir = join(home, "bp-mon");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  let srv: Awaited<ReturnType<typeof runGateway>> | undefined;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Monitor test blueprint.\n");
    createInstance("mon-1", bpDir, { port: 17891 });

    // Seed SQLite messages with two grouped runs (req-1, req-2) and one ungrouped run
    const db = openDb(paths("mon-1").db);
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:00:00.000Z", "trigger:hook", "router", "hello", "inbound event", "", 1, "req-1"],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:00:01.200Z", "router", "agent:worker-1", "do work", "dispatch worker", "matched", 1, "req-1"],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:00:02.500Z", "agent:worker-1", "router", "done", "finished work", "", 1, "req-1"],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:01:00.000Z", "user:cli", "router", "ping", "cli ping", "", 2, null],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:01:00.400Z", "router", "stop", "", "", "no-op", 2, null],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:02:00.000Z", "user:fe", "router", "req2", "start req2", "", 3, "req-2"],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:02:01.000Z", "router", "stop", "", "", "done", 3, "req-2"],
    );
    db.close();

    // Gateway renders live monitor & serves /sequences JSON grouped by group_id
    srv = await runGateway({ port: 17510 });
    const base = `http://127.0.0.1:${srv.port}`;

    const liveRes = await fetch(`${base}/monitor/mon-1/sequences`);
    expect(liveRes.status).toBe(200);
    const liveData = await liveRes.json() as {
      groups: { id: string; label: string; isUngrouped: boolean; agents: string[]; messages: any[] }[];
    };
    expect(liveData.groups.map((g) => g.id)).toEqual(["req-2", "__ungrouped__", "req-1"]);
    expect(liveData.groups[1]!.isUngrouped).toBe(true);
    expect(liveData.groups[2]!.isUngrouped).toBe(false);
    expect(liveData.groups[2]!.agents).toEqual(["worker-1"]);
    expect(liveData.groups[2]!.messages.length).toBe(3);

    const monRes = await fetch(`${base}/monitor/mon-1`);
    expect(monRes.status).toBe(200);
    const monHtml = await monRes.text();
    expect(monHtml).toContain("← 返回首页");
    expect(monHtml).toContain("执行进展");
    expect(monHtml).toContain("id=\"flow-pane\"");
    expect(monHtml).toContain("id=\"chat-sidebar\"");
    expect(monHtml).toContain("id=\"chat-feed\"");
    expect(monHtml).toContain("id=\"ws-status\"");
    expect(monHtml).toContain("/__bobber/ws");
    expect(monHtml).toContain("req-1");
    expect(monHtml).toContain("req-2");
    expect(monHtml).not.toContain("架构图");
    expect(monHtml).not.toContain("set-arch");
    expect(monHtml).toContain("const FLOW_PAGE_SIZE = 10;");
    expect(monHtml).toContain("flow-pagination");
    expect(monHtml).toContain("buildFlowStepsEl(lane)");
    expect(monHtml).not.toContain("renderFlowDetail");
    expect(monHtml).not.toContain("flowFilter");
    expect(monHtml).toContain(".flow-status.running { background: #dcfce7; color: #15803d; }");
    expect(monHtml).toContain(".flow-status.done { background: #f1f5f9; color: #64748b; }");
    expect(monHtml).toContain("if (running > 0)");
    const modScript = /<script type="module">([\s\S]*?)<\/script>/.exec(monHtml)?.[1] ?? "";
    expect(modScript.length).toBeGreaterThan(100);
    expect(() => new Function(modScript)).not.toThrow();

    const assetRes = await fetch(`${base}/monitor/mon-1/asset/x.png`);
    expect(assetRes.status).toBe(404);
  } finally {
    srv?.stop(true);
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("execution groups: migration, super group assignment, router reverse-inheritance, isolation, global scope, triggers, and retire_group", async () => {
  const { Database } = await import("bun:sqlite");
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-groups-"));
  try {
    // 1. Legacy DB migration adds group_id to agents, messages, triggers
    const legacyDbPath = join(dir, "legacy.sqlite");
    const rawDb = new Database(legacyDbPath, { create: true });
    rawDb.exec(`
      CREATE TABLE agents (name TEXT PRIMARY KEY, profile TEXT NOT NULL, cmd TEXT NOT NULL, cwd TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_by TEXT NOT NULL, created_at TEXT NOT NULL, last_active_at TEXT NOT NULL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, "from" TEXT NOT NULL, "to" TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', run_id INTEGER);
      CREATE TABLE triggers (name TEXT PRIMARY KEY, type TEXT NOT NULL, spec TEXT NOT NULL, created_by TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_fired_at TEXT);
    `);
    rawDb.close();
    const migratedDb = openDb(legacyDbPath);
    for (const tbl of ["agents", "messages", "triggers"]) {
      const cols = migratedDb.query(`PRAGMA table_info(${tbl})`).all() as { name: string }[];
      expect(cols.some((c) => c.name === "group_id")).toBe(true);
    }
    migratedDb.close();

    // 2. Engine group lifecycle
    writeFileSync(join(dir, "router.md"), "Route dev tasks by execution group.");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "dev.md"), "Developer: implements features.");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "triage.md"), "scope: global\nTriage: shared intake agent.");

    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({ blueprint: dir, port: 0, agentDefaults: { cmd: "echo", cwd: dir }, idleRetire: "24h" }),
      () => join(dir, "agent.log"),
      () => {},
    );
    agents.prompt = async (name: string, _msg: string) => `[summary] ${name} done`;

    let engine!: InstanceType<typeof Engine>;
    const triggers = new TriggerRunner(
      db,
      () => dir,
      (tname, text, groupId) => {
        engine.emit(`trigger:${tname}`, text, { groupId });
      },
      () => {},
    );

    const routerInputs: string[] = [];
    const superInputs: string[] = [];
    engine = new ChatRouterEngine(db, agents, triggers, () => dir, () => {}, () => {}, async (role, _sys, input) => {
      if (role === "router") {
        routerInputs.push(input);
        const currentRun = /# Current run[\s\S]*/.exec(input)?.[0] ?? "";
        if (currentRun.includes("agent:dev-") || currentRun.includes("agent:triage-")) {
          return JSON.stringify({ to: "stop", reason: "done" });
        }
        if (currentRun.includes("new feature A")) return JSON.stringify({ to: "super", reason: "new group" });
        if (currentRun.includes("new feature B")) return JSON.stringify({ to: "super", reason: "new group" });
        if (currentRun.includes("triage check")) return JSON.stringify({ to: "new:triage", reason: "global triage" });
        if (currentRun.includes("follow-up on A")) return JSON.stringify({ to: "dev-1", reason: "route to A's dev" });
        if (currentRun.includes("ci passed for A")) return JSON.stringify({ to: "dev-1", reason: "ci event" });
        if (currentRun.includes("close A")) return JSON.stringify({ to: "super", reason: "retire group A" });
        return JSON.stringify({ to: "stop", reason: "nothing" });
      }
      // super
      superInputs.push(input);
      const currentRun = /# Current run[\s\S]*?(?=\n# Recent messages|$)/.exec(input)?.[0] ?? "";
      if (currentRun.includes("new feature A")) {
        return JSON.stringify({
          to: "new:dev",
          group: "new:req-a",
          message: "start A",
          reason: "create req-a",
          trigger_add: [{ name: "ci-a", type: "webhook", spec: { path: "ci-a" } }],
        });
      }
      if (currentRun.includes("new feature B")) {
        return JSON.stringify({
          to: "new:dev",
          group: "new:req-b",
          message: "start B",
          reason: "create req-b",
        });
      }
      if (currentRun.includes("close A")) {
        return JSON.stringify({
          to: "stop",
          message: "closed",
          reason: "done with req-a",
          retire_group: ["req-a"],
        });
      }
      return JSON.stringify({ to: "stop", message: "", reason: "fallback" });
    });

    const waitStops = async (expectedCount: number) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const stops = db.query(`SELECT COUNT(*) AS n FROM messages WHERE "to" = 'stop'`).get() as { n: number };
        if (stops.n >= expectedCount) return;
        await Bun.sleep(15);
      }
      throw new Error(`timed out waiting for ${expectedCount} stops`);
    };

    // Concurrent cold starts in req-a and req-b create separate dev-1 and dev-2
    const runA = engine.emit("user:cli", "new feature A");
    const runB = engine.emit("user:cli", "new feature B");
    await waitStops(2);

    expect(agents.get("dev-1")?.group_id).toBe("req-a");
    expect(agents.get("dev-2")?.group_id).toBe("req-b");
    const msgsA = db.query(`SELECT group_id FROM messages WHERE run_id = ?`).all(runA) as { group_id: string | null }[];
    expect(msgsA.every((m) => m.group_id === "req-a")).toBe(true);
    const msgsB = db.query(`SELECT group_id FROM messages WHERE run_id = ?`).all(runB) as { group_id: string | null }[];
    expect(msgsB.every((m) => m.group_id === "req-b")).toBe(true);

    // Trigger added by super inside req-a inherits group_id = "req-a"
    const trigA = triggers.list().find((t) => t.name === "ci-a");
    expect(trigA?.group_id).toBe("req-a");

    // Global-scoped agent created inside a grouped run stays group_id = null
    const runGlobal = engine.emit("user:cli", "triage check", { groupId: "req-a" });
    await waitStops(3);
    expect(agents.get("triage-1")?.group_id).toBeNull();
    const msgsGlobal = db.query(`SELECT group_id FROM messages WHERE run_id = ?`).all(runGlobal) as { group_id: string | null }[];
    expect(msgsGlobal.every((m) => m.group_id === "req-a")).toBe(true);

    // Bare inbound message routed by router to dev-1 reverse-inherits group_id = "req-a"
    const runFollowUp = engine.emit("user:cli", "follow-up on A");
    await waitStops(4);
    const msgsFollowUp = db.query(`SELECT group_id FROM messages WHERE run_id = ?`).all(runFollowUp) as { group_id: string | null }[];
    expect(msgsFollowUp.every((m) => m.group_id === "req-a")).toBe(true);

    // Trigger firing propagates group_id = "req-a" and router hides dev-2 (req-b) while keeping triage-1 (global)
    const beforeTriggerCount = routerInputs.length;
    triggers.fireNow("ci-a", "ci passed for A");
    await waitStops(5);
    const groupedRouterInput = routerInputs[beforeTriggerCount]!;
    expect(groupedRouterInput).toContain("dev-1 (dev) [group: req-a]");
    expect(groupedRouterInput).toContain("triage-1 (triage)");
    expect(groupedRouterInput).not.toContain("dev-2");
    expect(groupedRouterInput).toContain("# Group context (group_id=req-a)");

    // retire_group retires req-a agents & triggers without touching req-b or global agents
    engine.emit("user:cli", "close A", { groupId: "req-a" });
    await waitStops(6);
    expect(agents.get("dev-1")?.status).toBe("retired");
    expect(agents.get("dev-2")?.status).toBe("active");
    expect(agents.get("triage-1")?.status).toBe("active");
    expect(triggers.list().find((t) => t.name === "ci-a")).toBeUndefined();
    expect(superInputs.some((s) => s.includes("# Active groups"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentManager.add applies agentProfiles precedence over agentDefaults", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-prof-cfg-"));
  try {
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "dev.md"), "Developer.");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "pm.md"), "PM.");
    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({
        blueprint: dir,
        port: 0,
        agentDefaults: { cmd: "default-acp", cwd: "/default/cwd" },
        agentProfiles: { dev: { cmd: "agy acp", cwd: "/dev/cwd", model: "gemini-4-hydrogen-medium" } },
        idleRetire: "24h",
      }),
      () => join(dir, "agent.log"),
      () => {},
    );

    const pm = agents.add({ profile: "pm", createdBy: "router" });
    expect(pm.cmd).toBe("default-acp");
    expect(pm.cwd).toBe("/default/cwd");
    expect(pm.model).toBeNull();

    const dev = agents.add({ profile: "dev", createdBy: "router" });
    expect(dev.cmd).toBe("agy acp");
    expect(dev.cwd).toBe("/dev/cwd");
    expect(dev.model).toBe("gemini-4-hydrogen-medium");

    const devCustom = agents.add({ profile: "dev", cmd: "custom-acp", cwd: "/custom/cwd", model: "custom-m", createdBy: "user" });
    expect(devCustom.cmd).toBe("custom-acp");
    expect(devCustom.cwd).toBe("/custom/cwd");
    expect(devCustom.model).toBe("custom-m");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AcpAgent resets prompt timeout on session/update activity and times out on inactivity", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AcpAgent } = await import("../src/acp.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-acp-timeout-"));
  const mockServer = join(dir, "mock-acp.ts");
  writeFileSync(
    mockServer,
    `import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
let turn = 0;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }));
  } else if (msg.method === "session/new") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } }));
  } else if (msg.method === "session/prompt") {
    turn++;
    if (turn === 1) {
      let n = 0;
      const iv = setInterval(() => {
        n++;
        console.log(JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "chunk" + n + " " } } },
        }));
        if (n >= 5) {
          clearInterval(iv);
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
        }
      }, 45);
    }
    // turn === 2: intentionally silent to trigger inactivity timeout
  }
});
`,
  );

  const acp = new AcpAgent({
    cmd: `bun ${mockServer}`,
    cwd: dir,
    env: {},
    logFile: join(dir, "acp.log"),
    promptTimeoutMs: 120,
  });
  try {
    await acp.start();
    // 5 chunks * 45ms = 225ms > 120ms, succeeds because each update resets the timer
    const reply = await acp.prompt("run active");
    expect(reply).toContain("chunk5");
    // silent turn times out after 120ms of inactivity
    await expect(acp.prompt("go silent")).rejects.toThrow(/timed out after 120ms of inactivity/);
  } finally {
    acp.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildLiveSequences orders interleaved runs chronologically by message id and MAX(id)", async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openDb } = await import("../src/db.ts");
  const { paths } = await import("../src/instance.ts");
  const { buildLiveSequences } = await import("../src/monitor.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-monitor-order-"));
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    const p = paths("demo");
    mkdirSync(p.dir, { recursive: true });
    writeFileSync(p.config, JSON.stringify({ name: "demo", blueprint: home, port: 7899 }));
    const db = openDb(p.db);
    try {
      const ins = db.query(
        `INSERT INTO messages (id, run_id, group_id, ts, "from", "to", summary, reason, content) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      ins.run(1, 10, "grp-a", "2026-12-03T03:26:00.000Z", "trigger:test", "router", "start 10", "", "start 10");
      ins.run(2, 20, "grp-a", "2026-12-03T03:29:00.000Z", "trigger:test", "router", "start 20", "", "start 20");
      ins.run(3, 20, "grp-a", "2026-12-03T03:29:10.000Z", "agent:pm-1", "router", "stop 20", "", "next=stop");
      ins.run(4, 10, "grp-a", "2026-12-03T03:37:00.000Z", "agent:review-1", "router", "review 10", "", "next=dev");
    } finally {
      db.close();
    }

    const seq = buildLiveSequences("demo");
    expect(seq.groups).toHaveLength(1);
    const grp = seq.groups[0]!;
    expect(grp.messages.map((m) => m.id)).toEqual([1, 2, 3, 4]);
    expect(grp.lastTs).toBe("2026-12-03T03:37:00.000Z");

    const latestOnly = buildLiveSequences("demo", { limitRuns: 1 });
    expect(latestOnly.groups[0]!.messages.map((m) => m.runId)).toEqual([10, 10]);

    // Per-group limit & retired detection
    const db2 = openDb(p.db);
    try {
      const ins = db2.query(
        `INSERT INTO messages (id, run_id, group_id, ts, "from", "to", summary, reason, content) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      ins.run(5, 30, null, "2026-12-03T04:00:00.000Z", "trigger:test", "router", "u1", "", "u1");
      ins.run(6, 31, null, "2026-12-03T04:01:00.000Z", "trigger:test", "router", "u2", "", "u2");
      ins.run(7, 40, "grp-retired", "2026-12-03T03:00:00.000Z", "trigger:test", "router", "r1", "", "r1");

      const insAgent = db2.query(
        `INSERT INTO agents (name, profile, cmd, cwd, status, created_by, created_at, last_active_at, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      insAgent.run("pm-1", "pm", "agy", home, "active", "super", "2026-12-03T03:00:00.000Z", "2026-12-03T03:00:00.000Z", "grp-a");
      insAgent.run("pm-2", "pm", "agy", home, "retired", "super", "2026-12-03T03:00:00.000Z", "2026-12-03T03:00:00.000Z", "grp-retired");
    } finally {
      db2.close();
    }
    const perGroup = buildLiveSequences("demo", { limitRuns: 1 });
    expect(perGroup.groups.map((g) => g.id)).toEqual(["__ungrouped__", "grp-a", "grp-retired"]);
    expect(perGroup.groups.find((g) => g.id === "grp-a")?.retired).toBe(false);
    expect(perGroup.groups.find((g) => g.id === "grp-retired")?.retired).toBe(true);
    expect(perGroup.groups.find((g) => g.id === "__ungrouped__")?.retired).toBe(false);

    // Group titles: setGroupTitle + fallback to id + read-only guard for external SQL
    const { setGroupTitle, execExternalSql } = await import("../src/db.ts");
    const db3 = openDb(p.db);
    try {
      setGroupTitle(db3, "grp-a", "测试中文标题");
      expect(() => execExternalSql(db3, "INSERT INTO groups (id, title, updated_at) VALUES ('x', 'y', 'z')")).toThrow();
    } finally {
      db3.close();
    }
    const withTitle = buildLiveSequences("demo");
    expect(withTitle.groups.find((g) => g.id === "grp-a")?.label).toBe("测试中文标题");
    expect(withTitle.groups.find((g) => g.id === "grp-retired")?.label).toBe("grp-retired");
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("splitSummaryAndContent separates summary and content", () => {
  expect(splitSummaryAndContent("Detailed body\nline 2\n[summary] short summary\n")).toEqual({
    summary: "short summary",
    content: "Detailed body\nline 2",
  });
  expect(splitSummaryAndContent("[summary] only summary")).toEqual({
    summary: "only summary",
    content: "",
  });
  expect(splitSummaryAndContent("plain reply without marker")).toEqual({
    summary: "plain reply without marker",
    content: "plain reply without marker",
  });
});

test("engine stores separate summary and content for inbound emit and agent reply while router sees both", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-summary-engine-"));
  try {
    writeFileSync(join(dir, "router.md"), "1. Inbound -> worker\n2. Worker done -> stop");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "worker.md"), "Worker profile");
    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({ blueprint: dir, port: 0, agentDefaults: { cmd: "echo", cwd: dir }, idleRetire: "24h" }),
      () => join(dir, "agent.log"),
      () => {},
    );
    agents.prompt = async () => "Detailed analysis line 1\nDetailed analysis line 2\n[summary] analyzed PR #42";
    const triggers = new TriggerRunner(db, () => dir, () => {}, () => {});

    const routerInputs: string[] = [];
    const engine = new ChatRouterEngine(db, agents, triggers, () => dir, () => {}, () => {}, async (_role, _sys, input) => {
      routerInputs.push(input);
      const currentRun = /# Current run[\s\S]*/.exec(input)?.[0] ?? "";
      if (currentRun.includes("agent:worker-")) return JSON.stringify({ to: "stop", reason: "done" });
      return JSON.stringify({ to: "new:worker", reason: "handle" });
    });

    const runId = engine.emit("trigger:chat", "conversation_id=cid123 msg_id=m1\nPlease review PR #42", {
      summary: "群消息 · 追音：请看下 PR #42",
    });

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const stops = db.query(`SELECT COUNT(*) AS n FROM messages WHERE run_id = ? AND "to" = 'stop'`).get(runId) as { n: number };
      if (stops.n === 1) break;
      await Bun.sleep(20);
    }

    const inboundRow = db.query(`SELECT summary, content FROM messages WHERE id = ?`).get(runId) as {
      summary: string;
      content: string;
    };
    expect(inboundRow.summary).toBe("群消息 · 追音：请看下 PR #42");
    expect(inboundRow.content).toBe("conversation_id=cid123 msg_id=m1\nPlease review PR #42");

    const agentRow = db
      .query(`SELECT summary, content FROM messages WHERE run_id = ? AND "from" LIKE 'agent:%'`)
      .get(runId) as { summary: string; content: string };
    expect(agentRow.summary).toBe("analyzed PR #42");
    expect(agentRow.content).toBe("Detailed analysis line 1\nDetailed analysis line 2");

    // Router receives both summary and full content
    expect(routerInputs.length).toBe(2);
    expect(routerInputs[0]).toContain("[summary] 群消息 · 追音：请看下 PR #42");
    expect(routerInputs[0]).toContain("conversation_id=cid123 msg_id=m1");
    expect(routerInputs[1]).toContain("[summary] analyzed PR #42");
    expect(routerInputs[1]).toContain("Detailed analysis line 1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor HTML prioritizes summary, dims secondary content, and wraps overflow", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createInstance, paths } = await import("../src/instance.ts");
  const { renderMonitor } = await import("../src/gateway.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-mon-html-"));
  const bpDir = join(home, "bp");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Route events.");
    createInstance("demo", bpDir);
    openDb(paths("demo").db).close();

    const html = renderMonitor("demo", 17599);
    expect(html).toContain(".msg-body.is-secondary");
    expect(html).toContain("overflow-wrap: anywhere;");
    expect(html).toContain("white-space: pre-wrap;");
    // Both inbound and agent messages should render summary when present (no !isInbound gate)
    expect(html).not.toContain("if (!isInbound && summary");
    // System routing line should not append detailed reason/group info inline
    expect(html).not.toContain("reasonPart");
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("token_usage: normalizeUsage, read-only guard, engine full-link tracking, and monitor aggregation", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createInstance, paths } = await import("../src/instance.ts");
  const { AgentManager } = await import("../src/agents.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");
  const { Engine } = await import("../src/engine.ts");
  const { normalizeUsage } = await import("../src/llm.ts");
  const { buildLiveSequences, readInstanceTokenBrief } = await import("../src/monitor.ts");
  const { renderIndex, renderMonitor } = await import("../src/gateway.ts");

  // 1. normalizeUsage handles OpenAI, Anthropic, and ACP formats
  const oa = normalizeUsage({ prompt_tokens: 100, completion_tokens: 25, total_tokens: 125, prompt_tokens_details: { cached_tokens: 40 } }, "gpt-4o", "llm");
  expect(oa).toEqual({ inputTokens: 100, outputTokens: 25, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 125, model: "gpt-4o", source: "llm" });
  const acp = normalizeUsage({ inputTokens: 200, outputTokens: 50, cachedReadTokens: 80 }, "claude-sonnet", "acp");
  expect(acp).toEqual({ inputTokens: 200, outputTokens: 50, cacheReadTokens: 80, cacheWriteTokens: 0, totalTokens: 250, model: "claude-sonnet", source: "acp" });

  const home = mkdtempSync(join(tmpdir(), "bobber-tok-"));
  const bpDir = join(home, "bp");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Route tasks.");
    mkdirSync(join(bpDir, "agents"), { recursive: true }); writeFileSync(join(bpDir, "agents", "worker.md"), "# Worker\nDo work.");
    createInstance("tok-demo", bpDir);

    const db = openDb(paths("tok-demo").db);
    // 2. token_usage is protected by execExternalSql
    expect(() => execExternalSql(db, "INSERT INTO token_usage (ts, actor, source) VALUES ('2026-01-01', 'x', 'llm')")).toThrow(/read-only/);

    // 3. Engine records router -> super -> agent -> router token usage and backfills group_id
    const cfg = { port: 17600, blueprint: bpDir, agentDefaults: { cmd: "echo", cwd: home }, idleRetire: "24h" };
    const agents = new AgentManager(db, "tok-demo", () => cfg, (a) => paths("tok-demo").agentLog(a), () => {});
    (agents as any).promptWithMeta = async () => ({
      reply: "done work\n[summary] work finished",
      usage: { inputTokens: 500, outputTokens: 120, cacheReadTokens: 100, cacheWriteTokens: 0, totalTokens: 620, model: "claude-sonnet", source: "acp" },
      model: "claude-sonnet",
      profile: "worker",
      latencyMs: 320,
      promptText: "do work",
    });
    const triggers = new TriggerRunner(db, () => bpDir, () => {}, () => {});
    let step = 0;
    const engine = new ChatRouterEngine(db, agents, triggers, () => bpDir, () => {}, () => {}, async (role) => {
      step++;
      if (role === "router" && step === 1) return JSON.stringify({ to: "super", message: "", reason: "new task" });
      if (role === "super") return JSON.stringify({ to: "new:worker", group: "new:g1", group_title: "Task 1", message: "run task", reason: "spawn" });
      return JSON.stringify({ to: "stop", message: "", reason: "all done" });
    });

    const runId = engine.emit("user:cli", "please do work");
    await new Promise((r) => setTimeout(r, 80));

    const rows = db.query(`SELECT actor, hop, group_id, input_tokens, output_tokens, total_tokens, source FROM token_usage WHERE run_id = ? ORDER BY id`).all(runId) as any[];
    expect(rows.length).toBe(4); // router(hop1) -> super(hop1) -> agent:worker-1(hop1) -> router(hop2)
    expect(rows.map((r) => r.actor)).toEqual(["router", "super", "agent:worker-1", "router"]);
    expect(rows.every((r) => r.group_id === "g1")).toBe(true);
    expect(rows[2].total_tokens).toBe(620);
    expect(rows[2].source).toBe("acp");
    expect(rows[0].source).toBe("estimated");
    db.close();

    // 4. Monitor & Gateway aggregation
    const live = buildLiveSequences("tok-demo");
    expect(live.usageSummary.calls).toBe(4);
    expect(live.usageSummary.totalTokens).toBeGreaterThan(620);
    expect(live.usageSummary.byActor.some((a) => a.actor === "agent:worker-1" && a.totalTokens === 620)).toBe(true);
    expect(live.usageSummary.byGroup.length).toBe(1);
    expect(live.usageSummary.byGroup[0]!.groupId).toBe("g1");
    expect(live.usageSummary.byGroup[0]!.totalTokens).toBe(620);
    expect(live.usageSummary.byGroup[0]!.items).toEqual([
      { actor: "worker", profile: "worker", harness: "echo", model: "claude-sonnet", calls: 1, inputTokens: 500, outputTokens: 120, cacheReadTokens: 100, totalTokens: 620, estimated: false },
    ]);
    expect(live.groups[0]!.tokenTotal).toBe(live.usageSummary.totalTokens);
    expect(live.groups[0]!.runTokens[String(runId)]!.hops.length).toBe(4);

    const brief = readInstanceTokenBrief("tok-demo");
    expect(brief).not.toBeNull();
    expect(brief!.totalTokens).toBe(live.usageSummary.totalTokens);

    const monHtml = renderMonitor("tok-demo", 17600);
    expect(monHtml).toContain("Token 消耗");
    expect(monHtml).toContain("renderUsagePane");
    const gwHtml = renderIndex(17600);
    expect(gwHtml).toContain("tok");
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("monitor folders: create, rename, reorder, move group, and delete", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createInstance, paths } = await import("../src/instance.ts");
  const { createFolder, deleteFolder, listFolders, moveGroupToFolder, renameFolder, reorderFolders } = await import("../src/db.ts");
  const { buildLiveSequences } = await import("../src/monitor.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-folders-"));
  const bpDir = join(home, "bp");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Route tasks.");
    createInstance("fold-demo", bpDir);
    const db = openDb(paths("fold-demo").db);
    db.run(`INSERT INTO messages (ts, "from", "to", content, run_id, group_id) VALUES (?, 'user:cli', 'router', 'hi', 1, 'g-a')`, ["2026-12-03T10:00:00Z"]);
    const f1 = createFolder(db, "P0 重点");
    const f2 = createFolder(db, "日常");
    renameFolder(db, f2.id, "日常跟进");
    reorderFolders(db, [f2.id, f1.id]);
    expect(listFolders(db).map((f) => f.name)).toEqual(["日常跟进", "P0 重点"]);
    moveGroupToFolder(db, "g-a", f1.id);
    db.close();

    let live = buildLiveSequences("fold-demo");
    expect(live.folders.map((f) => f.name)).toEqual(["日常跟进", "P0 重点"]);
    expect(live.groups[0]!.folderId).toBe(f1.id);

    const db2 = openDb(paths("fold-demo").db);
    deleteFolder(db2, f1.id);
    db2.close();
    live = buildLiveSequences("fold-demo");
    expect(live.folders.map((f) => f.name)).toEqual(["日常跟进"]);
    expect(live.groups[0]!.folderId).toBeNull();
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("AgentManager.reloadProfiles syncs active agents and restarts idle procs on config change", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { createInstance, paths } = await import("../src/instance.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-reload-cfg-"));
  const bpDir = join(home, "bp");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Route tasks.");
    mkdirSync(join(bpDir, "agents"), { recursive: true }); writeFileSync(join(bpDir, "agents", "dev.md"), "Developer.");
    createInstance("reload-cfg-demo", bpDir);

    const mockServer = join(home, "mock-acp.ts");
    writeFileSync(
      mockServer,
      `import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
let currentModel = "none";
let currentEffort = "none";
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }));
  } else if (msg.method === "session/new") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } }));
  } else if (msg.method === "session/set_model") {
    currentModel = msg.params.modelId;
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  } else if (msg.method === "session/set_config_option") {
    currentEffort = msg.params.value;
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  } else if (msg.method === "session/prompt") {
    console.log(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: currentModel + "|" + currentEffort } } },
    }));
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
  }
});
`,
    );

    const cfg: import("../src/instance.ts").InstanceConfig = {
      blueprint: bpDir,
      port: 0,
      agentDefaults: { cmd: `bun ${mockServer}`, cwd: bpDir },
      agentProfiles: { dev: { model: "model-v1", configOptions: { effort: "low" } } },
      idleRetire: "24h",
    };
    const db = openDb(paths("reload-cfg-demo").db);
    let agentChanges = 0;
    const agents = new AgentManager(
      db,
      "reload-cfg-demo",
      () => cfg,
      (a) => paths("reload-cfg-demo").agentLog(a),
      (t) => {
        if (t === "agents") agentChanges++;
      },
    );

    const active = agents.add({ profile: "dev", createdBy: "router" });
    const retired = agents.add({ profile: "dev", createdBy: "router" });
    agents.retire(retired.name);

    const res1 = await agents.promptWithMeta(active.name, "turn 1");
    expect(res1.reply).toBe("model-v1|low");
    expect(res1.model).toBe("model-v1");

    // No-op reload should not stop the idle process
    expect(agents.reloadProfiles()).toEqual([]);

    // Update model and configOptions in config
    cfg.agentProfiles!.dev = { model: "model-v2", configOptions: { effort: "high" } };
    const changesBefore = agentChanges;
    const refreshed = agents.reloadProfiles();
    expect(refreshed).toEqual([active.name]);
    expect(agentChanges).toBeGreaterThan(changesBefore);

    // Active row updated, retired row untouched
    expect(agents.get(active.name)!.model).toBe("model-v2");
    expect(agents.get(retired.name)!.model).toBe("model-v1");

    // Next turn boots fresh process with updated model and configOptions
    const res2 = await agents.promptWithMeta(active.name, "turn 2");
    expect(res2.reply).toBe("model-v2|high");
    expect(res2.model).toBe("model-v2");

    agents.stopAll();
    db.close();
  } finally {
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("loadEnvFile respects override option", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { loadEnvFile } = await import("../src/instance.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-env-override-"));
  const prevHome = process.env.BOBBER_HOME;
  const prevModel = process.env.BOBBER_SUPER_MODEL;
  process.env.BOBBER_HOME = home;
  process.env.BOBBER_SUPER_MODEL = "old-model";
  try {
    writeFileSync(join(home, ".env"), "BOBBER_SUPER_MODEL=new-model\n");
    loadEnvFile();
    expect(process.env.BOBBER_SUPER_MODEL).toBe("old-model");
    loadEnvFile({ override: true });
    expect(process.env.BOBBER_SUPER_MODEL).toBe("new-model");
  } finally {
    if (prevHome === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prevHome;
    if (prevModel === undefined) delete process.env.BOBBER_SUPER_MODEL;
    else process.env.BOBBER_SUPER_MODEL = prevModel;
    rmSync(home, { recursive: true, force: true });
  }
});

test("runGateway refuses to start duplicate gateway on already-healthy port", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { runGateway } = await import("../src/gateway.ts");

  const home1 = mkdtempSync(join(tmpdir(), "bobber-gw-dup1-"));
  const home2 = mkdtempSync(join(tmpdir(), "bobber-gw-dup2-"));
  const prevHome = process.env.BOBBER_HOME;
  let srv: Awaited<ReturnType<typeof runGateway>> | undefined;
  try {
    process.env.BOBBER_HOME = home1;
    srv = await runGateway({ port: 17650 });
    process.env.BOBBER_HOME = home2;
    await expect(runGateway({ port: srv.port })).rejects.toThrow(/gateway already running on port/);
  } finally {
    srv?.stop(true);
    if (prevHome === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prevHome;
    rmSync(home1, { recursive: true, force: true });
    rmSync(home2, { recursive: true, force: true });
  }
});

test("concurrent bobber gateway up spawns a single gateway and adopts orphaned gateway", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const home = mkdtempSync(join(tmpdir(), "bobber-gw-lock-"));
  const port = "17655";
  const mainTs = join(import.meta.dir, "..", "src", "main.ts");
  const env = { ...process.env, BOBBER_HOME: home, BOBBER_GATEWAY_PORT: port };

  const runCli = async (args: string[]) => {
    const proc = Bun.spawn([process.execPath, mainTs, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const code = await proc.exited;
    const out = await new Response(proc.stdout).text();
    const err = await new Response(proc.stderr).text();
    return { code, out, err };
  };

  try {
    const [r1, r2] = await Promise.all([runCli(["gateway", "up"]), runCli(["gateway", "up"])]);
    expect(r1.code).toBe(0);
    expect(r2.code).toBe(0);

    const st1 = await runCli(["gateway", "status", "--json"]);
    const info1 = JSON.parse(st1.out) as { pid: number; port: number };
    expect(info1.port).toBe(Number(port));

    // Simulate lost gateway.json while gateway is still alive: should adopt same pid
    rmSync(join(home, "gateway.json"), { force: true });
    const r3 = await runCli(["gateway", "up"]);
    expect(r3.code).toBe(0);
    const st2 = await runCli(["gateway", "status", "--json"]);
    const info2 = JSON.parse(st2.out) as { pid: number; port: number };
    expect(info2.pid).toBe(info1.pid);
    expect(info2.port).toBe(info1.port);

    const down = await runCli(["gateway", "down"]);
    expect(down.code).toBe(0);
    const st3 = await runCli(["gateway", "status", "--json"]);
    expect(JSON.parse(st3.out)).toEqual({ running: false });
  } finally {
    await runCli(["gateway", "down"]).catch(() => {});
    rmSync(home, { recursive: true, force: true });
  }
});

test("engine.closeOrphanedRuns closes interrupted runs and is idempotent", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-orphan-"));
  try {
    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({ blueprint: dir, port: 0, agentDefaults: { cmd: "echo", cwd: dir }, idleRetire: "24h" }),
      () => join(dir, "agent.log"),
      () => {},
    );
    const triggers = new TriggerRunner(db, () => dir, () => {}, () => {});
    const engine = new Engine(db, agents, triggers, () => dir, () => {}, () => {});

    const ins = db.query(
      `INSERT INTO messages (id, run_id, group_id, ts, "from", "to", summary, reason, content) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // Run 1: finished normally
    ins.run(1, 1, "g1", "2026-12-05T10:00:00Z", "user:cli", "router", "hi", "", "hi");
    ins.run(2, 1, "g1", "2026-12-05T10:00:05Z", "router", "stop", "", "done", "");
    // Run 2: left hanging on agent reply
    ins.run(3, 3, "g2", "2026-12-05T10:01:00Z", "trigger:chat", "router", "msg", "", "msg");
    ins.run(4, 3, "g2", "2026-12-05T10:01:01Z", "router", "agent:pm-1", "", "dispatch", "");
    ins.run(5, 3, "g2", "2026-12-05T10:01:05Z", "agent:pm-1", "router", "failed: SIGTERM", "", "failed: SIGTERM");

    const closed1 = engine.closeOrphanedRuns("daemon restarted");
    expect(closed1).toEqual([3]);

    const last = db
      .query(`SELECT "from", "to", reason, group_id FROM messages WHERE run_id = 3 ORDER BY id DESC LIMIT 1`)
      .get() as { from: string; to: string; reason: string; group_id: string | null };
    expect(last).toEqual({ from: "system", to: "stop", reason: "daemon restarted", group_id: "g2" });

    // Second call must be a no-op
    expect(engine.closeOrphanedRuns("daemon restarted")).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("router.md + super.md split, instanceContext isolation, and super cross-run isolation", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");
  const { createGroup } = await import("../src/db.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-split-"));
  const bpDir = join(home, "bp");
  const cfgDir = join(home, "cfg");
  try {
    mkdirSync(bpDir, { recursive: true });
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Brief line.\nRoute strictly by current run.");
    writeFileSync(join(bpDir, "super.md"), "---\ncontext:\n  - context.md\n  - missing.md\n---\nSUPER_ONLY_POLICY_TOKEN");
    mkdirSync(join(bpDir, "agents"), { recursive: true }); writeFileSync(join(bpDir, "agents", "pm.md"), "PM role.");
    writeFileSync(join(cfgDir, "context.md"), "PRIVATE_CONTEXT_TOKEN");
    writeFileSync(join(cfgDir, "unreferenced.md"), "UNREFERENCED_SECRET_TOKEN");

    const db = openDb(":memory:");
    createGroup(db, { id: "other-grp", title: "Other Group" });
    db.run(
      `INSERT INTO messages (id, run_id, group_id, ts, "from", "to", summary, content) VALUES (1, 1, 'other-grp', '2026-12-07T10:00:00Z', 'trigger:chat', 'router', 'OLD_CROSS_RUN_LEAK', 'OLD_CROSS_RUN_LEAK')`,
    );
    db.run(
      `INSERT INTO messages (id, run_id, group_id, ts, "from", "to", summary, content) VALUES (2, 1, 'other-grp', '2026-12-07T10:00:05Z', 'agent:pm-1', 'router', 'OTHER_GROUP_LATEST', 'OTHER_GROUP_LATEST')`,
    );

    const cfg = { blueprint: bpDir, port: 0, agentDefaults: { cmd: "echo", cwd: home }, idleRetire: "24h" };
    const agents = new AgentManager(db, "split", () => cfg, () => join(home, "a.log"), () => {});
    const triggers = new TriggerRunner(db, () => bpDir, () => {}, () => {});

    let seenRouterInput = "";
    let seenSuperInput = "";
    const engine = new ChatRouterEngine(db, agents, triggers, () => bpDir, () => {}, () => {}, async (role, _sys, input) => {
      if (role === "router") {
        seenRouterInput = input;
        return JSON.stringify({ to: "super", reason: "ungrouped" });
      }
      seenSuperInput = input;
      return JSON.stringify({ to: "stop", reason: "done" });
    });
    engine.setConfigDir(() => cfgDir);

    engine.emit("trigger:chat", "NEW_UNGROUPED_EVENT");
    await new Promise((r) => setTimeout(r, 80));

    expect(seenRouterInput).toContain("Route strictly by current run.");
    expect(seenRouterInput).not.toContain("SUPER_ONLY_POLICY_TOKEN");
    expect(seenRouterInput).not.toContain("PRIVATE_CONTEXT_TOKEN");

    expect(seenSuperInput).toContain("SUPER_ONLY_POLICY_TOKEN");
    expect(seenSuperInput).toContain("PRIVATE_CONTEXT_TOKEN");
    expect(seenSuperInput).not.toContain("UNREFERENCED_SECRET_TOKEN");
    expect(seenSuperInput).not.toContain("missing.md");
    expect(seenSuperInput).toContain("NEW_UNGROUPED_EVENT");
    expect(seenSuperInput).toContain("OTHER_GROUP_LATEST");
    expect(seenSuperInput).not.toContain("# Recent messages");
    expect(seenSuperInput).not.toContain("OLD_CROSS_RUN_LEAK");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("frontmatter context declaration: parseBlueprintDoc, readConfigContextFiles, loadProfiles, and agentBootstrap", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { loadProfiles } = await import("../src/agents.ts");
  const { parseBlueprintDoc, readConfigContextFiles } = await import("../src/instance.ts");
  const { agentBootstrap } = await import("../src/prompts.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-fm-"));
  const bpDir = join(home, "bp");
  const cfgDir = join(home, "cfg");
  try {
    mkdirSync(bpDir, { recursive: true });
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(home, "outside.txt"), "OUTSIDE_SECRET");
    writeFileSync(join(cfgDir, "repos.md"), "REPO_LIST_TOKEN");
    writeFileSync(join(cfgDir, "envs.md"), "ENV_LIST_TOKEN");
    mkdirSync(join(bpDir, "agents"), { recursive: true });
    writeFileSync(
      join(bpDir, "agents", "dev.md"),
      "---\nscope: global\ncontext: [repos.md, ../outside.txt, envs.md]\n---\nDeveloper brief line.\n\nBody text.",
    );

    const parsed = parseBlueprintDoc("---\ncontext:\n  - a.md\n  - 'b.txt'\n---\nHello");
    expect(parsed.contextFiles).toEqual(["a.md", "b.txt"]);
    expect(parsed.body).toBe("Hello");

    const profiles = loadProfiles(bpDir);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]!.brief).toBe("Developer brief line.");
    expect(profiles[0]!.scope).toBe("global");
    expect(profiles[0]!.text).toBe("Developer brief line.\n\nBody text.");
    expect(profiles[0]!.contextFiles).toEqual(["repos.md", "../outside.txt", "envs.md"]);

    const ctx = readConfigContextFiles(cfgDir, profiles[0]!.contextFiles ?? []);
    expect(ctx).toContain("## repos.md\nREPO_LIST_TOKEN");
    expect(ctx).toContain("## envs.md\nENV_LIST_TOKEN");
    expect(ctx).not.toContain("OUTSIDE_SECRET");

    const boot = agentBootstrap("dev-1", profiles[0]!.text, ctx);
    expect(boot).toContain("# Instance Context\n## repos.md\nREPO_LIST_TOKEN");
    expect(agentBootstrap("dev-1", profiles[0]!.text)).not.toContain("# Instance Context");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("bubble triage: stage, merge, closeOrphanedRuns exclusion, resolveBubble wake, and rolling decision pruning", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");
  const { archiveGroup, createGroup, listBubbles, listRollingTriageDecisions } = await import("../src/db.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-bubble-"));
  const bpDir = join(home, "bp");
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Route.");
    writeFileSync(join(bpDir, "super.md"), "Triage.");
    mkdirSync(join(bpDir, "agents"), { recursive: true }); writeFileSync(join(bpDir, "agents", "pm.md"), "PM role.");

    const db = openDb(":memory:");
    createGroup(db, { id: "g-alpha", title: "Alpha Req" });
    createGroup(db, { id: "g-beta", title: "Beta Req" });
    const cfg = { blueprint: bpDir, port: 0, agentDefaults: { cmd: "echo", cwd: home }, idleRetire: "24h" };
    const agents = new AgentManager(db, "bub", () => cfg, () => join(home, "a.log"), () => {});
    const dispatchedPrompts: string[] = [];
    (agents as any).promptWithMeta = async (_name: string, msg: string) => {
      dispatchedPrompts.push(msg);
      return { reply: "handled\n[summary] handled; next=stop", usage: null, profile: "pm", cmd: "echo", latencyMs: 10, promptText: msg };
    };
    const triggers = new TriggerRunner(db, () => bpDir, () => {}, () => {});

    let callIdx = 0;
    const engine = new ChatRouterEngine(db, agents, triggers, () => bpDir, () => {}, () => {}, async (role, _sys, input) => {
      if (role === "router") {
        if (input.includes("agent:pm-")) return JSON.stringify({ to: "stop", reason: "pm done" });
        if (input.includes("[suggested_profile=pm]")) return JSON.stringify({ to: "new:pm", reason: "suggested pm" });
        return JSON.stringify({ to: "super", reason: "triage" });
      }
      callIdx++;
      if (callIdx === 1) {
        return JSON.stringify({
          to: "bubble",
          bubble_title: "WebSDK 测速问题",
          candidates: [{ group: "g-alpha", score: 0.88, reason: "keyword" }],
          suggested_profile: "pm",
          reason: "需确认归属",
        });
      }
      return JSON.stringify({
        to: "bubble",
        merge_bubble: 1,
        bubble_title: "WebSDK 测速问题",
        candidates: [{ group: "g-alpha", score: 0.9 }],
        suggested_profile: "pm",
        reason: "同话题合并",
      });
    });

    const r1 = engine.emit("trigger:chat", "First msg about speed");
    await new Promise((r) => setTimeout(r, 60));
    const r2 = engine.emit("trigger:chat", "Second msg about speed");
    await new Promise((r) => setTimeout(r, 60));

    const pending = listBubbles(db, "pending");
    expect(pending.length).toBe(1);
    expect(JSON.parse(pending[0]!.run_ids)).toEqual([r1, r2]);
    // Parked bubble runs must NOT be closed as orphaned
    expect(engine.closeOrphanedRuns("restart")).toEqual([]);

    // User overrides AI's top candidate (g-alpha) and assigns to g-beta
    const res = engine.resolveBubble(pending[0]!.id, { action: "assign", groupId: "g-beta", wake: true });
    expect(res.groupId).toBe("g-beta");
    await new Promise((r) => setTimeout(r, 80));

    expect(listBubbles(db, "pending").length).toBe(0);
    expect(dispatchedPrompts.length).toBe(1);
    const msgGroups = db.query(`SELECT DISTINCT group_id FROM messages WHERE run_id IN (?, ?)`).all(r1, r2) as { group_id: string }[];
    expect(msgGroups.map((x) => x.group_id)).toEqual(["g-beta"]);

    // Rolling decisions include g-beta while active, and prune it once g-beta is archived
    expect(listRollingTriageDecisions(db, new Set(["g-alpha", "g-beta"])).length).toBe(1);
    archiveGroup(db, "g-beta", true);
    expect(listRollingTriageDecisions(db, new Set(["g-alpha"])).length).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gateway monitor APIs: group CRUD, bubble resolution, and 62:38 workspace UI", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createInstance, paths } = await import("../src/instance.ts");
  const { createOrMergeBubble } = await import("../src/db.ts");
  const { runGateway } = await import("../src/gateway.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-mon-v2-"));
  const bpDir = join(home, "bp");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  let srv: Awaited<ReturnType<typeof runGateway>> | undefined;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "router.md"), "Golden monitor test.\n");
    createInstance("mon-v2", bpDir, { port: 17899 });

    const db = openDb(paths("mon-v2").db);
    db.run(`INSERT INTO messages (id, run_id, ts, "from", "to", summary, content) VALUES (1, 1, '2026-12-08T10:00:00Z', 'trigger:chat', 'router', 'hello', 'hello')`);
    db.run(`INSERT INTO messages (id, run_id, ts, "from", "to", summary, content) VALUES (2, 1, '2026-12-08T10:00:01Z', 'super', 'bubble', '气泡 #1', 'triage')`);
    createOrMergeBubble(db, { title: "测试气泡", summary: "来自测试群", source: "trigger:chat", runId: 1 });
    db.close();

    srv = await runGateway({ port: 17520 });
    const base = `http://127.0.0.1:${srv.port}`;

    // Create folder and group via monitor endpoints
    const fRes = await fetch(`${base}/monitor/mon-v2/folders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "create", name: "WebSDK" }),
    });
    expect(fRes.status).toBe(200);
    const fJson: any = await fRes.json();
    const fid = fJson.live.folders[0].id;

    // Resolve bubble into a new group in that folder
    const bRes = await fetch(`${base}/monitor/mon-v2/bubbles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bubbleId: 1, action: "new_group", title: "新需求 A", folderId: fid }),
    });
    expect(bRes.status).toBe(200);
    const bJson: any = await bRes.json();
    expect(bJson.live.bubbles.length).toBe(0);
    expect(bJson.live.groups.some((g: any) => g.label === "新需求 A" && g.folderId === fid)).toBe(true);
    expect(bJson.live.decisionCount).toBe(1);

    const monHtml = await (await fetch(`${base}/monitor/mon-v2`)).text();
    expect(monHtml).toContain("1.618fr");
    expect(monHtml).toContain("待归类气泡");
    expect(monHtml).toContain("已确定的分类与需求");
    const modScript = /<script type="module">([\s\S]*?)<\/script>/.exec(monHtml)?.[1] ?? "";
    expect(() => new Function(modScript)).not.toThrow();
  } finally {
    srv?.stop(true);
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("engine without a decision router sends every hop straight to super", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-routerless-"));
  try {
    writeFileSync(join(dir, "router.md"), "Route inbound events to worker.");
    mkdirSync(join(dir, "agents"), { recursive: true }); writeFileSync(join(dir, "agents", "worker.md"), "Worker: handles events.");
    const db = openDb(":memory:");
    const agents = new AgentManager(
      db,
      "test",
      () => ({ blueprint: dir, port: 0, agentDefaults: { cmd: "echo", cwd: dir }, idleRetire: "24h" }),
      () => join(dir, "agent.log"),
      () => {},
    );
    agents.prompt = async (name: string) => `[summary] ${name} done`;
    const triggers = new TriggerRunner(db, () => dir, () => {}, () => {});
    const roles: string[] = [];
    const engine = new BaseEngine(db, agents, triggers, () => dir, () => {}, () => {}, async (role, _sys, input) => {
      roles.push(role);
      return JSON.stringify(/agent:worker-/.test(input) ? { to: "stop", reason: "done" } : { to: "new:worker", message: "go", reason: "start" });
    });
    const id = engine.emit("user:cli", "hello");
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const n = db.query(`SELECT COUNT(*) AS n FROM messages WHERE "to" = 'stop'`).get() as { n: number };
      if (n.n === 1) break;
      await Bun.sleep(20);
    }
    expect(roles).toEqual(["super", "super"]);
    const rows = db.query(`SELECT "from", "to" FROM messages WHERE run_id = ? ORDER BY id`).all(id) as any[];
    expect(rows.some((r) => r.from === "router" && r.to === "super")).toBe(false);
    expect(rows[rows.length - 1].to).toBe("stop");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLIENT_JS exposes groupId, folderId, and workspace API", async () => {
  const { CLIENT_JS } = await import("../src/frontend-client.ts");
  expect(CLIENT_JS).toContain("groupId,");
  expect(CLIENT_JS).toContain("folderId,");
  expect(CLIENT_JS).toContain('call("workspace.ls"');
  expect(CLIENT_JS).toContain('call("workspace.read"');
  expect(CLIENT_JS).toContain("/__bobber/workspace/");
});

test("safeWorkspacePath allows workspace files and blocks traversal or symlink escape", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { safeWorkspacePath } = await import("../src/daemon.ts");

  const root = mkdtempSync(join(tmpdir(), "bobber-ws-"));
  const outside = mkdtempSync(join(tmpdir(), "bobber-out-"));
  try {
    const ws = join(root, "workspace");
    mkdirSync(join(ws, "groups", "g1"), { recursive: true });
    writeFileSync(join(ws, "groups", "g1", "state.json"), '{"ok":true}');
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(ws, "leak.txt"));

    expect(safeWorkspacePath(ws, "groups/g1/state.json")).toBe(realpathSync(join(ws, "groups", "g1", "state.json")));
    expect(safeWorkspacePath(ws, "../secret.txt")).toBeNull();
    expect(safeWorkspacePath(ws, "groups/../../secret.txt")).toBeNull();
    expect(safeWorkspacePath(ws, "leak.txt")).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("agents/router.md parsing, group-internal @role routing, teammate handoff, fallback, and max_turns", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { openDb } = await import("../src/db.ts");
  const { readBlueprintGroupSpec } = await import("../src/instance.ts");
  const { AgentManager, loadProfiles } = await import("../src/agents.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");
  const { Engine } = await import("../src/engine.ts");
  const { agentBootstrap, stripAgentSuffix } = await import("../src/prompts.ts");

  expect(stripAgentSuffix("agent:pm-16")).toBe("pm");
  expect(stripAgentSuffix("dev-7")).toBe("dev");
  expect(stripAgentSuffix("user:monitor")).toBe("user:monitor");

  const groupBoot = agentBootstrap("pm-1", "PM role.", undefined, {
    teammates: [{ name: "dev", brief: "Dev role." }],
    userRole: "pd",
  });
  expect(groupBoot).not.toContain("two-part");
  expect(groupBoot).not.toContain("# Group Chat Guidelines");
  expect(groupBoot).toContain("# Teammates");
  expect(groupBoot).toContain("- @dev: Dev role.");
  expect(groupBoot).toContain("- @pd [human]:");
  expect(groupBoot).toContain("Do NOT output `[summary]`");
  expect(groupBoot).toContain("<= 50 chars");
  expect(groupBoot).toContain("@pd");

  const dir = mkdtempSync(join(tmpdir(), "bobber-group-md-"));
  try {
    writeFileSync(join(dir, "router.md"), "Ungrouped goes to super.");
    mkdirSync(join(dir, "agents"), { recursive: true });
    writeFileSync(
      join(dir, "agents", "router.md"),
      "---\nuser_role: pd\nfallback: arch\ntrigger_fallback: pmo\nmax_turns: 4\n---\n# Group Rules\n1. @dev -> dev\n2. fallback -> arch",
    );
    writeFileSync(join(dir, "agents", "arch.md"), "Arch role.");
    writeFileSync(join(dir, "agents", "pmo.md"), "PMO role.");
    writeFileSync(join(dir, "agents", "dev.md"), "Dev role.");

    expect(loadProfiles(dir).map((p) => p.name)).toEqual(["arch", "dev", "pmo"]);

    const spec = readBlueprintGroupSpec(dir);
    expect(spec).not.toBeNull();
    expect(spec?.userRole).toBe("pd");
    expect(spec?.fallback).toBe("arch");
    expect(spec?.triggerFallback).toBe("pmo");
    expect(spec?.maxTurns).toBe(4);
    expect(spec?.body).toContain("# Group Rules");

    const db = openDb(":memory:");
    const cfg = { blueprint: dir, port: 7899, agentDefaults: { cmd: "mock", cwd: dir } };
    const mgr = new AgentManager(db, "test", () => cfg, () => join(dir, "a.log"), () => {});
    const dispatched: { agent: string; msg: string }[] = [];
    let devReplyCount = 0;
    mgr.prompt = async (name: string, msg: string) => {
      dispatched.push({ agent: name, msg });
      if (name.startsWith("dev-")) {
        devReplyCount++;
        if (devReplyCount === 1) {
          return "Fixed it, @pd please confirm.";
        }
        return "Still working";
      }
      return "Confirmed!";
    };
    const triggers = new TriggerRunner(db, () => {}, () => {});

    const decisionCalls: { state: string; choices: string[] }[] = [];
    let mode: "mention-handoff" | "low-conf-user" | "low-conf-trigger" | "low-conf-agent" | "ping-pong" = "mention-handoff";
    const engine = new Engine(
      db,
      mgr,
      triggers,
      () => dir,
      () => {},
      () => {},
      async () => '{"to":"stop","message":"","reason":"unused"}',
      async (state, _instr, criteria) => {
        decisionCalls.push({ state, choices: Object.keys(criteria) });
        if (mode === "mention-handoff") {
          const cur = state.split("# Current run")[1] || "";
          if (cur.includes("Fixed it, @pd") || cur.includes("Confirmed!")) {
            return { choice: "pd", probability: 0.94, confidence: 0.94, probabilities: { pd: 0.94 } };
          }
          if (cur.includes("@arch check login bug")) {
            return { choice: "arch", probability: 0.94, confidence: 0.94, probabilities: { arch: 0.94 } };
          }
          return { choice: "dev", probability: 0.93, confidence: 0.93, probabilities: { dev: 0.93 } };
        }
        if (mode === "low-conf-user" || mode === "low-conf-trigger") {
          return { choice: "dev", probability: 0.3, confidence: 0.2, probabilities: { dev: 0.3 } };
        }
        if (mode === "low-conf-agent") {
          const cur = state.split("# Current run")[1] || "";
          if (cur.includes("Still working")) {
            return { choice: "arch", probability: 0.3, confidence: 0.2, probabilities: { arch: 0.3 } };
          }
          return { choice: "dev", probability: 0.9, confidence: 0.9, probabilities: { dev: 0.9 } };
        }
        // ping-pong: always pick dev to test max_turns=4
        return { choice: "dev", probability: 0.9, confidence: 0.9, probabilities: { dev: 0.9 } };
      },
    );

    // 1) @pd chats with @arch first, then mentions @dev -> dev receives unread catch-up from @pd and @arch
    engine.emit("user:monitor", "@arch check login bug", { groupId: "g-1" });
    await new Promise((r) => setTimeout(r, 80));
    expect(dispatched.map((d) => d.agent)).toEqual(["arch-1"]);

    dispatched.length = 0;
    engine.emit("user:monitor", "@dev please check this", { groupId: "g-1" });
    await new Promise((r) => setTimeout(r, 80));
    expect(dispatched.map((d) => d.agent)).toEqual(["dev-1"]);
    expect(dispatched[0]!.msg).toContain("# Unread group messages since your last turn");
    expect(dispatched[0]!.msg).toContain("@pd: @arch check login bug");
    expect(dispatched[0]!.msg).toContain("@arch: Confirmed!");
    expect(dispatched[0]!.msg).not.toContain("user:monitor");
    expect(dispatched[0]!.msg).not.toContain("arch-1");
    expect(dispatched[0]!.msg).toContain("from=@pd");
    expect(decisionCalls[0]!.choices).toEqual(["arch", "dev", "pmo", "pd", "stop"]);
    expect(decisionCalls[0]!.state).toContain("# Group Rules");
    const lastMsg = db.query(`SELECT "to" FROM messages ORDER BY id DESC LIMIT 1`).get() as { to: string };
    expect(lastMsg.to).toBe("user");
    expect(engine.closeOrphanedRuns()).toEqual([]);

    // Next turn for @dev after it replied does NOT repeat already-seen messages
    dispatched.length = 0;
    engine.emit("user:monitor", "@dev one more check", { groupId: "g-1" });
    await new Promise((r) => setTimeout(r, 80));
    expect(dispatched[0]!.msg).not.toContain("@arch check login bug");

    // 2) Low confidence on @pd message falls back to `fallback: arch`
    dispatched.length = 0;
    mode = "low-conf-user";
    engine.emit("user:monitor", "ambiguous message", { groupId: "g-1" });
    await new Promise((r) => setTimeout(r, 80));
    expect(dispatched.map((d) => d.agent)).toEqual(["arch-1"]);

    // 3) Low confidence on trigger:* falls back to `trigger_fallback: pmo`
    dispatched.length = 0;
    mode = "low-conf-trigger";
    engine.emit("trigger:dws-group", "some external chat", { groupId: "g-1" });
    await new Promise((r) => setTimeout(r, 80));
    expect(dispatched.map((d) => d.agent)).toEqual(["pmo-1"]);

    // 4) Low confidence after agent reply stops instead of bouncing
    dispatched.length = 0;
    mode = "low-conf-agent";
    engine.emit("user:monitor", "@dev run again", { groupId: "g-1" });
    await new Promise((r) => setTimeout(r, 80));
    expect(dispatched.map((d) => d.agent)).toEqual(["dev-1"]);

    // 5) max_turns: 4 stops infinite ping-pong
    dispatched.length = 0;
    mode = "ping-pong";
    engine.emit("user:monitor", "loop test", { groupId: "g-1" });
    await new Promise((r) => setTimeout(r, 80));
    expect(dispatched.length).toBe(4);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
