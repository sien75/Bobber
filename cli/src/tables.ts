import {Database} from "bun:sqlite";
import {readdirSync, lstatSync} from "node:fs";
import {type Project, within, textFile} from "./projects.ts";

// Only accept repeatable schema declarations. Preserve quoted semicolons and
// replace comments with whitespace before checking each statement.
function* declarations(sql: string) {
  let statement = "";
  for (const [token] of sql.matchAll(
    /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|[\s\S]/g
  )) {
    if (token === ";") {
      if (statement.trim()) yield statement.trim();
      statement = "";
    } else {
      statement += token.startsWith("--") || token.startsWith("/*") ? " " : token;
    }
  }
  if (statement.trim()) yield statement.trim();
}

export function schemaFiles(p: Project) {
  const dir = lstatSync(p.tables, {throwIfNoEntry: false});
  if (!dir) return [];
  if (!dir.isDirectory()) throw Error("Invalid tables directory");
  return readdirSync(p.tables)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

export function applyTables(p: Project) {
  const db = new Database(p.db, {create: true});
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;");
    db.transaction(() => {
      for (const file of schemaFiles(p)) {
        try {
          for (const sql of declarations(textFile(within(p.tables, file)))) {
            if (!/^CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)\s+IF\s+NOT\s+EXISTS\s+/i.test(sql)) {
              throw Error("expected CREATE TABLE/INDEX IF NOT EXISTS");
            }
            db.prepare(sql).run();
          }
        } catch (error) {
          throw Error("tables/" + file + ": " + error);
        }
      }
    })();
  } finally {
    db.close();
  }
}

export function sql(p: Project, input: string, params: unknown[] = [], readonly = false) {
  const statements = [...declarations(input)];
  const statement = statements[0];
  if (statements.length !== 1 || !statement || input.includes("\0"))
    throw Error("Expected one SQL statement");
  if (!Array.isArray(params)) throw Error("Expected an array of SQL parameters");
  if (
    !/^(select|with|values|explain)\b/i.test(statement) &&
    (readonly || !/^(insert|update|replace|delete|create|alter|drop)\b/i.test(statement))
  ) {
    throw Error(readonly ? "Views support read-only queries" : "Unsupported SQL statement");
  }
  if (!readonly) applyTables(p);
  const db = new Database(p.db, {readonly, strict: true});
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;");
    if (readonly) db.exec("PRAGMA query_only=ON");
    const query = db.prepare(statement);
    return query.columnNames.length
      ? {rows: query.all(...(params as any[]))}
      : query.run(...(params as any[]));
  } finally {
    db.close();
  }
}
