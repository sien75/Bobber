import { expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { TriggerRunner, validateSpec } from "../src/triggers.ts";

test("interval accepts either text or command and bounds the polling timer", () => {
  for (const spec of [
    { every: "0s", text: "x" }, { every: "1h", checkEvery: "0s", text: "x" },
    { every: "1h", checkEvery: "1d", command: "x" }, { every: "1h", text: "  " },
    { every: "1h", command: "x", text: "x" }, { every: "1h" },
  ]) expect(() => validateSpec("interval", spec)).toThrow();
  expect(() => validateSpec("stream", { command: "x", checkEvery: "1s" })).toThrow();
  validateSpec("interval", { every: "30d", checkEvery: "1h", text: "review" });
});

test("checked runs survive reload, skip recent successes and catch up only once", () => {
  const db = openDb(":memory:");
  const calls: ((ok: boolean) => void)[] = [];
  const create = () => new TriggerRunner(db, process.cwd, (name, text, group, _, to, done) => {
    calls.push(done!);
  }, () => {});
  let runner = create();
  const add = () => runner.add("daily", "interval", { every: "24h", checkEvery: "1h", text: "review", to: "worker" }, "cli", "team");
  try {
    runner.add("legacy", "interval", { every: "1h", command: "echo hello" }, "cli");
    expect(calls).toHaveLength(0);
    add();
    runner.reload();
    expect(calls).toHaveLength(1);
    expect(runner.list()[0]!.last_success_at).toBeNull();
    calls[0]!(false);
    runner.reload();
    expect(calls).toHaveLength(2);
    calls[1]!(true);
    expect(runner.list()[0]!.last_success_at).toBeTruthy();
    runner.stop();
    runner = create();
    runner.reload();
    add();
    expect(calls).toHaveLength(2);
    db.run("UPDATE triggers SET last_success_at = ? WHERE name = 'daily'", [new Date(Date.now() - 3 * 86400000).toISOString()]);
    runner.reload();
    runner.reload();
    expect(calls).toHaveLength(3);
    runner.remove("daily");
    add();
    calls[2]!(true); // old completion must not acknowledge the newly created trigger
    expect(runner.list()[0]!.last_success_at).toBeNull();
    calls[3]!(true);
    expect(runner.list()[0]!.last_success_at).toBeTruthy();
  } finally {
    runner.stop();
    db.close();
  }
});

test("the polling timer retries failure, then skips until the full interval elapses", async () => {
  const db = openDb(":memory:");
  let attempts = 0;
  const runner = new TriggerRunner(db, process.cwd, (_name, _text, _group, _summary, _to, done) => {
    done!(++attempts > 1);
  }, () => {});
  try {
    runner.add("review", "interval", { every: "1d", checkEvery: "10ms", text: "review" }, "cli");
    await Bun.sleep(100);
    expect(attempts).toBe(2);
    db.run("UPDATE triggers SET last_success_at = ?", [new Date(Date.now() - 86400000).toISOString()]);
    await Bun.sleep(100);
    expect(attempts).toBe(3);
  } finally {
    runner.stop();
    db.close();
  }
});

test("checked command discards failed stdout and counts quiet success without dispatch", async () => {
  const db = openDb(":memory:");
  const events: string[] = [];
  const logs: string[] = [];
  const runner = new TriggerRunner(db, process.cwd, (_, text) => events.push(text), s => logs.push(s));
  try {
    const add = (command: string) => runner.add("check", "interval", { every: "1d", checkEvery: "1h", command }, "cli");
    add("echo partial; exit 3");
    for (let i = 0; i < 100 && !logs.length; i++) await Bun.sleep(10);
    expect(logs[0]).toContain("exited 3");
    expect(runner.list()[0]!.last_success_at).toBeNull();
    add("true");
    for (let i = 0; i < 100 && !runner.list()[0]!.last_success_at; i++) await Bun.sleep(10);
    expect(runner.list()[0]!.last_success_at).toBeTruthy();
    expect(events).toHaveLength(0);
  } finally {
    runner.stop();
    db.close();
  }
});
