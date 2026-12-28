import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execExternalSql } from "./db.ts";
import { groupKindPath, listGroupKinds } from "./instance.ts";

// Only accept repeatable schema declarations. Preserve quoted semicolons and
// replace comments with whitespace before checking each statement.
function* declarations(sql: string) {
  let statement = "";
  for (const [token] of sql.matchAll(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|[\s\S]/g)) {
    if (token === ";") {
      if (statement.trim()) yield statement.trim();
      statement = "";
    } else {
      statement += token.startsWith("--") || token.startsWith("/*") ? " " : token;
    }
  }
  if (statement.trim()) yield statement.trim();
}

export function applyTables(db: Database, blueprint: string) {
  db.transaction(() => {
    for (const kind of listGroupKinds(blueprint)) {
      const path = groupKindPath(blueprint, kind);
      const dir = join(blueprint, path, "tables");
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
        try {
          for (const sql of declarations(readFileSync(join(dir, file), "utf8"))) {
            if (!/^CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)\s+IF\s+NOT\s+EXISTS\s+/i.test(sql)) {
              throw new Error("expected CREATE TABLE/INDEX IF NOT EXISTS");
            }
            execExternalSql(db, sql);
          }
        } catch (error) {
          throw new Error(`${path}/tables/${file}: ${error}`);
        }
      }
    }
  })();
}
