import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyTables } from "../src/tables.ts";

test("blueprint schema is repeatable, atomic and limited to app declarations", () => {
  const dir = mkdtempSync(join(tmpdir(), "bobber-schema-"));
  const db = new Database(":memory:");
  try {
    const group = join(dir, "groups/dev");
    mkdirSync(join(group, "tables"), {recursive:true});
    writeFileSync(join(group, "router.md"), "Route");
    writeFileSync(join(group, "tables/one.sql"), `
      -- schema; repeated on reload
      CREATE TABLE IF NOT EXISTS one (name TEXT DEFAULT 'a;b');
      CREATE UNIQUE INDEX IF NOT EXISTS by_name ON one(name);
    `);
    applyTables(db, dir);
    db.run("INSERT INTO one DEFAULT VALUES");
    applyTables(db, dir);
    expect(db.query("SELECT * FROM one").get()).toEqual({name:"a;b"});
    const file = join(group, "tables/two.sql");
    writeFileSync(file, "CREATE TABLE IF NOT EXISTS two (n); DROP TABLE one;");
    expect(() => applyTables(db, dir)).toThrow("two.sql");
    expect(db.query("SELECT name FROM sqlite_master WHERE name='two'").get()).toBeNull();
    writeFileSync(file, "CREATE TABLE IF NOT EXISTS messages (n);");
    expect(() => applyTables(db, dir)).toThrow("read-only");
  } finally {
    db.close();
    rmSync(dir, {recursive:true, force:true});
  }
});
