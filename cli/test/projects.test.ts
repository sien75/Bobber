import {test, expect, beforeEach, afterEach} from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {policy, schedule} from "../src/memory.ts";

let root: string, bp: string, service: string, env: NodeJS.ProcessEnv;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bobber-"));

  bp = join(root, "project");
  service = join(root, "store");
  env = {...process.env, BOBBER_HOME: service, PATH: root + ":" + process.env.PATH};
  const codex = join(root, "codex");
  writeFileSync(
    codex,
    [
      "#!/bin/sh",
      "cat > prompt.txt",
      'test -n "$BOBBER_REVIEW_PROJECT" || exit 2',
      '"$BOBBER_TEST_BUN" "$BOBBER_TEST_CLI" sql "$BOBBER_REVIEW_PROJECT" "select 1" >/dev/null || exit 3',
      'if "$BOBBER_TEST_BUN" "$BOBBER_TEST_CLI" sql "$BOBBER_REVIEW_PROJECT" "create table forbidden(x)" 2>/dev/null; then exit 4; fi',
      'echo "$@" >> calls.txt',
      "test ! -f fail || exit 1",
      "test ! -f busy || sleep 1",
      "echo '" + JSON.stringify({type: "thread.started", thread_id: "test-session"}) + "'",
      "echo '" +
        JSON.stringify({
          type: "item.completed",
          item: {
            type: "agent_message",
            text: JSON.stringify({summary: "Updated", memory: "Review changes independently."}),
          },
        }) +
        "'",
    ].join("\n"),
    {mode: 0o700}
  );

  env.BOBBER_TEST_CLI = cli;
  env.BOBBER_TEST_BUN = process.execPath;
  mkdirSync(bp);
  writeFileSync(join(bp, "AGENTS.md"), "Keep these instructions.");
  ok("create", bp);
  ok("register", "demo", bp);
});
const cli = join(import.meta.dir, "../src/main.ts");
function call(args: string[], stdin?: Uint8Array) {
  return Bun.spawnSync([process.execPath, cli, ...args], {
    env,
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}
function output(...args: string[]) {
  const result = call(args);
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString();
}
function ok(...args: string[]) {
  return JSON.parse(output(...args));
}
function rejects(...args: string[]) {
  expect(call(args).exitCode).not.toBe(0);
}
afterEach(() => {
  if (existsSync(join(service, "server.json"))) call(["down"]);
  rmSync(root, {recursive: true, force: true});
});

test("CLI prints structured results as JSON and plain text without quoting", () => {
  expect(output("ls")).toBe(JSON.stringify(ok("ls"), null, 2) + "\n");
  expect(output("--version")).toMatch(/^\d+\.\d+\.\d+/);
  expect(output("--help")).not.toContain("--json");
  rejects("ls", "--json");
});
test("scaffold and re-register a user-owned blueprint without losing data", () => {
  const [data] = ok("ls");
  expect(data.id).toBe("demo");
  expect(ok("ls")).toEqual([data]);
  expect(data.blueprint).toBe(realpathSync(bp));
  expect(ok("memory", "status", "demo").interval).toBeNull();
  expect(output("memory", "get", "demo")).toBe("\n");
  rejects("register", "demo", bp);
  rejects("register", "second", bp);
  rejects("register", "../outside", bp);
  writeFileSync(
    join(bp, "tables/schema.sql"),
    "CREATE TABLE IF NOT EXISTS tasks (label TEXT DEFAULT 'a;b');"
  );
  expect(ok("sql", "demo", "insert into tasks values (?)", "--params", '["Task"]')).toMatchObject({
    changes: 1,
  });
  ok("unregister", "demo");
  expect(ok("ls")).toHaveLength(0);
  rejects("sql", "demo", "select 1");
  ok("register", "demo", bp);
  expect(ok("sql", "demo", "select * from tasks").rows).toEqual([{label: "Task"}]);
  const instructions = readFileSync(join(bp, "AGENTS.md"), "utf8");
  expect(instructions).toBe("Keep these instructions.");
});
test("create only scaffolds and register only reads the current directory", () => {
  const dir = join(root, "fresh");
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, ...args], {cwd: dir, env});
  rejects("register", "missing", dir);
  expect(existsSync(dir)).toBe(false);
  expect(ok("create", dir)).toEqual({blueprint: realpathSync(dir)});
  expect(run("create", "--json").exitCode).not.toBe(0);
  expect(existsSync(join(dir, "--json"))).toBe(false);
  expect(ok("ls")).toHaveLength(1);
  expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toContain("bobber memory get <id>");
  writeFileSync(join(dir, "views/index.html"), "Custom page");
  expect(run("create").exitCode).toBe(0);
  expect(readFileSync(join(dir, "views/index.html"), "utf8")).toBe("Custom page");
  expect(run("register", "fresh-id").exitCode).toBe(0);
  expect(ok("ls")).toContainEqual({id: "fresh-id", blueprint: realpathSync(dir), url: null});
  rejects("show", "demo");
  rejects("rm", "demo");
});
test("register an existing minimal directory without adding or modifying files", () => {
  const dir = join(root, "existing");
  mkdirSync(dir);
  writeFileSync(join(dir, "AGENTS.md"), "Existing instructions");
  const entry = ok("register", "existing", dir);
  expect(entry.blueprint).toBe(realpathSync(dir));
  expect(ok("sql", "existing", "SELECT 1 AS n").rows).toEqual([{n: 1}]);
  expect(ok("memory", "status", "existing").manualEnabled).toBe(false);
  ok("unregister", "existing");
  expect(readdirSync(dir)).toEqual(["AGENTS.md"]);
  expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("Existing instructions");
});
test("schema rollback and single statement enforcement", () => {
  const file = join(bp, "tables/extra.sql");
  writeFileSync(file, "CREATE TABLE IF NOT EXISTS broken(x); DELETE FROM tasks;");
  rejects("sql", "demo", "select 1");
  rmSync(file);
  expect(ok("sql", "demo", "select name from sqlite_schema where name='broken'").rows).toEqual([]);
  rejects("sql", "demo", "SELECT 1; DELETE FROM tasks");
  rejects("sql", "demo", "ATTACH DATABASE 'a' AS other");
  rejects("sql", "demo", "VACUUM INTO 'copy'");
});
test("binary file roundtrip and isolation", () => {
  const bytes = Buffer.from([0, 255, 1, 9, 27, 10, 0]);
  const path = "图表/a.bin";
  expect(call(["file", "put", "demo", path], bytes).exitCode).toBe(0);
  expect(call(["file", "get", "demo", path]).stdout).toEqual(bytes);
  expect(ok("file", "ls", "demo")).toContain("图表/");
  expect(ok("file", "ls", "demo", "图表")).toEqual(["a.bin"]);
  rejects("file", "get", "demo", "../memory/memory.md");
  rejects("file", "put", "demo", "/absolute");
  symlinkSync(bp, join(service, "data/demo/files/link"));
  rejects("file", "get", "demo", "link/AGENTS.md");
  rejects("file", "put", "demo", "link/tamper");
  ok("file", "rm", "demo", path);
  rejects("file", "get", "demo", path);
});
test("interval and retry use successful finish times, including manual runs", () => {
  expect(policy("---\ninterval: 24h\n---\nRead data").interval).toBe(86400000);
  expect(() => policy("---\ninterval: 0m\n---\nRead data")).toThrow();
  expect(() => policy("---\nharness: shell\n---\ntest")).toThrow();
  expect(schedule(null, []).due).toBe(false);
  expect(schedule(1000000, [], 500).checkEvery).toBe(10000);
  const run = {
    startedAt: 1000,
    finishedAt: 2000,
    trigger: "manual" as const,
    status: "success" as const,
    summary: "ok",
  };
  expect(schedule(5000, [run], 6999).due).toBe(false);
  expect(schedule(5000, [run], 7000).due).toBe(true);
  const afterFail = schedule(5000, [run, {...run, finishedAt: 9000, status: "failed"}], 9100);
  expect(afterFail.lastSuccess).toBe(2000);
  expect(afterFail.nextRun).toBe(39000);
  expect(afterFail.due).toBe(false);
});
test("one-shot Codex records history and preserves previous memory on failure", () => {
  writeFileSync(
    join(bp, "EVOLVE.md"),
    "---\ninterval: 1d\nmodel: test-model\n---\nAnalyze project evidence."
  );
  expect(ok("memory", "evolve", "demo")).toMatchObject({
    trigger: "manual",
    status: "success",
    sessionId: "test-session",
  });
  const args = readFileSync(join(bp, "calls.txt"), "utf8");
  expect(args).toContain("--sandbox read-only");
  expect(args).toContain("--model test-model");
  expect(readFileSync(join(bp, "prompt.txt"), "utf8")).toContain("Analyze project evidence.");
  const first = ok("memory", "status", "demo");
  expect(first.nextRun).toBe(first.lastSuccess + 86400000);
  writeFileSync(join(bp, "fail"), "fail");
  rejects("memory", "evolve", "demo");
  rmSync(join(bp, "fail"));
  expect(output("memory", "get", "demo").trimEnd()).toBe("Review changes independently.");
  expect(ok("memory", "history", "demo").length).toBe(2);
  expect(ok("memory", "status", "demo").lastSuccess).toBe(first.lastSuccess);
});
test("overlapping manual runs and removal are refused", async () => {
  writeFileSync(join(bp, "busy"), "true");
  const runner = Bun.spawn([process.execPath, cli, "memory", "evolve", "demo"], {env, stdout: "ignore"});
  for (let i = 0; i < 50 && !existsSync(join(service, "data/demo/memory/evolve.lock")); i++)
    await Bun.sleep(15);
  rejects("memory", "evolve", "demo");
  rejects("unregister", "demo");
  expect(await runner.exited).toBe(0);
  rmSync(join(bp, "busy"));
});
test("server, scoped views, management and catch-up", async () => {
  const other = join(root, "other");
  ok("create", other);
  ok("register", "other", other);
  writeFileSync(join(other, "EVOLVE.md"), "---\ninterval: 1d\n---\nReview once.");
  ok("sql", "demo", "create table tasks(label text)");
  ok("sql", "demo", "insert into tasks values ('Task')");
  const {url} = ok("up", "--port", "0");
  const home = await (await fetch(url)).text();
  expect(home).toContain("如何使用");
  expect(home).toContain("发给 AI");
  expect(home).not.toContain("输出与帮助");
  expect(home).not.toContain("--json");
  expect(home).toContain("CLI Help");
  expect(home).toContain(Bun.escapeHTML(call(["--help"]).stdout.toString().trimEnd()));
  expect(home).not.toContain("bobber register demo");
  expect(home).not.toContain('id="count"');
  expect(ok("status").running).toBe(true);
  expect(ok("ls").find((p: {id: string}) => p.id === "demo").url).toBe(url + "project/demo");
  const view = await fetch(url + "view/demo/");
  expect(view.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
  const src = await view.text();
  const key = src.match(/[a-f0-9]{64}/)![0];
  const data = url + "data/demo/" + key + "/";
  const query = (statement: string) =>
    fetch(data + "query", {method: "POST", body: JSON.stringify({statement})});
  expect(await (await query("select label from tasks")).json()).toEqual({rows: [{label: "Task"}]});
  expect((await query("delete from tasks")).status).toBe(400);
  expect((await query("WITH t AS (select 1) DELETE FROM tasks")).status).toBe(400);
  expect((await fetch(url + "data/other/" + key + "/version")).status).toBe(403);
  expect((await fetch(url + "manage/demo")).status).toBe(403);
  expect((await fetch(url + "manage/demo", {headers: {Origin: "null", "X-Bobber": "manage"}})).status).toBe(
    403
  );
  expect((await fetch(url + "manage/demo", {headers: {"X-Bobber": "manage"}})).status).toBe(200);
  const put = call(["file", "put", "demo", "doc.json"], Buffer.from('{"ok":true}'));
  expect(put.exitCode).toBe(0);
  expect(await (await fetch(data + "files/doc.json")).json()).toEqual({ok: true});
  for (let i = 0; i < 40 && !ok("memory", "history", "other").length; i++) await Bun.sleep(50);
  expect(ok("memory", "history", "other")[0].trigger).toBe("scheduled");
  expect(ok("down").running).toBe(false);
  ok("up", "--port", "0");
  expect(ok("memory", "history", "other")).toHaveLength(1);
  expect(readFileSync(join(other, "calls.txt"), "utf8").trim().split("\n")).toHaveLength(1);
  expect(ok("down").running).toBe(false);
}, 15000);
