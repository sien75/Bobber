import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execExternalSql, isRead, openDb, writtenTables } from "../src/db.ts";
import { parseDuration } from "../src/instance.ts";
import { parseJsonObject } from "../src/llm.ts";
import { extractSummary } from "../src/prompts.ts";
import { cronMatches, parseCron } from "../src/triggers.ts";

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
