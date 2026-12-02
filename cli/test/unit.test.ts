import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execExternalSql, isRead, openDb, writtenTables } from "../src/db.ts";
import { parseDuration } from "../src/instance.ts";
import { decideChoice, parseJsonObject, resolveRouterProtocol, type ChoiceResult } from "../src/llm.ts";
import { extractSummary } from "../src/prompts.ts";
import { cronMatches, parseCron, parseStreamLine, validateSpec } from "../src/triggers.ts";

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
  const { mkdtempSync, writeFileSync } = await import("node:fs");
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
  // Arbitrary NDJSON objects (such as dws event -f ndjson) must pass through intact
  const ndjson = '{"type":"user_im_message_receive_group_all","content":"hi"}';
  expect(parseStreamLine(ndjson)).toBe(ndjson);

  expect(() => validateSpec("stream", { command: "echo hi" })).not.toThrow();
  expect(() => validateSpec("stream", { command: "   " })).toThrow();
  expect(() => validateSpec("stream", {})).toThrow();
});

test("engine coalesces concurrent cold-start new:<profile> and propagates run_id", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-coalesce-"));
  try {
    writeFileSync(join(dir, "sop.md"), "Route inbound events to worker.");
    writeFileSync(join(dir, "agent-worker.md"), "Worker: handles events.");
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
    const engine = new Engine(db, agents, triggers, () => dir, () => {}, () => {}, async (_role, _sys, input) => {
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
  expect(resolveRouterProtocol("https://api.openai.com/v1", "gpt-5-mini")).toBe("openai");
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
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { AgentManager } = await import("../src/agents.ts");
  const { Engine } = await import("../src/engine.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");

  const dir = mkdtempSync(join(tmpdir(), "bobber-decision-"));
  try {
    writeFileSync(join(dir, "sop.md"), "Route inbound events to worker.");
    writeFileSync(join(dir, "agent-worker.md"), "Worker: handles events.");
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

test("readConfig falls back to legacy sop field as blueprint", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { readConfig } = await import("../src/instance.ts");
  const home = mkdtempSync(join(tmpdir(), "bobber-legacy-cfg-"));
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  try {
    const instDir = join(home, "instances", "legacy-1");
    mkdirSync(instDir, { recursive: true });
    writeFileSync(
      join(instDir, "config.json"),
      JSON.stringify({ sop: "/tmp/old-sop-dir", port: 7501, agentDefaults: { cmd: "agy acp", cwd: "/tmp/old-sop-dir" }, idleRetire: "24h" }),
    );
    const cfg = readConfig("legacy-1");
    expect(cfg.blueprint).toBe("/tmp/old-sop-dir");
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
    writeFileSync(join(bpDir, "sop.md"), "Route events.");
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
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { openDb } = await import("../src/db.ts");
  const { AgentManager } = await import("../src/agents.ts");
  const { TriggerRunner } = await import("../src/triggers.ts");
  const { Engine } = await import("../src/engine.ts");
  const dir = mkdtempSync(join(tmpdir(), "bobber-router-scope-"));
  try {
    writeFileSync(join(dir, "sop.md"), "Route events.");
    writeFileSync(join(dir, "agent-worker.md"), "Worker: handles events.");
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
    const engine = new Engine(db, agents, triggers, () => dir, () => {}, () => {}, async (_role, _sys, input) => {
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
    writeFileSync(join(bpDir, "sop.md"), "Demo blueprint brief\n");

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
    expect(indexHtml).toContain('href="/instance/demo/" target="_blank" rel="noopener noreferrer"');
    expect(indexHtml).toContain('<a class="btn" href="/monitor/demo">运行时监控</a>');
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
    expect(monHtml).toContain("demo");
    expect(monHtml).toContain('href="/instance/demo/"');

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

test("monitor report: set-arch (mermaid & image), gen sequences, and gateway routes", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { openDb } = await import("../src/db.ts");
  const { createInstance, paths } = await import("../src/instance.ts");
  const {
    generateMonitorSequences,
    monitorJsonPath,
    readMonitorReport,
    setMonitorArchImage,
    setMonitorArchMermaid,
  } = await import("../src/monitor.ts");
  const { runGateway } = await import("../src/gateway.ts");

  const home = mkdtempSync(join(tmpdir(), "bobber-mon-test-"));
  const bpDir = join(home, "bp-mon");
  const prev = process.env.BOBBER_HOME;
  process.env.BOBBER_HOME = home;
  let srv: Awaited<ReturnType<typeof runGateway>> | undefined;
  try {
    mkdirSync(bpDir, { recursive: true });
    writeFileSync(join(bpDir, "sop.md"), "Monitor test blueprint.\n");
    createInstance("mon-1", bpDir, { port: 17891 });

    // Seed SQLite messages with two runs
    const db = openDb(paths("mon-1").db);
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:00:00.000Z", "trigger:hook", "router", "hello", "inbound event", "", 1],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:00:01.200Z", "router", "agent:worker-1", "do work", "dispatch worker", "matched", 1],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:00:02.500Z", "agent:worker-1", "router", "done", "finished work", "", 1],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:01:00.000Z", "user:cli", "router", "ping", "cli ping", "", 2],
    );
    db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["2026-12-02T10:01:00.400Z", "router", "stop", "", "", "no-op", 2],
    );
    db.close();

    // 1. setMonitorArchMermaid strips fences
    const archMmd = setMonitorArchMermaid("mon-1", "```mermaid\nflowchart LR\n  A --> B\n```");
    expect(archMmd.kind).toBe("mermaid");
    if (archMmd.kind === "mermaid") expect(archMmd.mermaid).toBe("flowchart LR\n  A --> B");

    // 2. generateMonitorSequences preserves arch and creates items newest-first
    const seqs = generateMonitorSequences("mon-1", { limit: 5 });
    expect(seqs.items.length).toBe(2);
    expect(seqs.items[0]!.title).toContain("#2");
    expect(seqs.items[1]!.title).toContain("#1");
    expect(seqs.items[1]!.mermaid).toContain("sequenceDiagram");
    expect(seqs.items[1]!.mermaid).toContain("agent:worker-1");

    let saved = readMonitorReport("mon-1");
    expect(saved.arch?.kind).toBe("mermaid");
    expect(saved.sequences?.items.length).toBe(2);

    // 3. setMonitorArchImage preserves sequences
    const imgSrc = join(home, "arch-diagram.png");
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    writeFileSync(imgSrc, pngBytes);
    const archImg = setMonitorArchImage("mon-1", imgSrc);
    expect(archImg.kind).toBe("image");
    if (archImg.kind === "image") expect(archImg.asset).toBe("monitor-arch.png");

    saved = JSON.parse(readFileSync(monitorJsonPath("mon-1"), "utf8"));
    expect(saved.arch?.kind).toBe("image");
    expect(saved.sequences?.items.length).toBe(2);

    // 4. Gateway renders report & serves image asset
    srv = await runGateway({ port: 17510 });
    const base = `http://127.0.0.1:${srv.port}`;

    const monRes = await fetch(`${base}/monitor/mon-1`);
    expect(monRes.status).toBe(200);
    const monHtml = await monRes.text();
    expect(monHtml).toContain("实例架构图");
    expect(monHtml).toContain("运行时序图");
    expect(monHtml).toContain("复制架构图 Prompt");
    expect(monHtml).toContain("复制时序图 Prompt");
    expect(monHtml).toContain("/monitor/mon-1/asset/monitor-arch.png");
    expect(monHtml).toContain("#1");

    const assetRes = await fetch(`${base}/monitor/mon-1/asset/monitor-arch.png`);
    expect(assetRes.status).toBe(200);
    expect(new Uint8Array(await assetRes.arrayBuffer())).toEqual(pngBytes);

    const missingAssetRes = await fetch(`${base}/monitor/mon-1/asset/nope.png`);
    expect(missingAssetRes.status).toBe(404);
  } finally {
    srv?.stop(true);
    if (prev === undefined) delete process.env.BOBBER_HOME;
    else process.env.BOBBER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});
