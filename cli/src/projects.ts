import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {join, resolve, dirname, sep} from "node:path";
import {homedir} from "node:os";

export const home = resolve(process.env.BOBBER_HOME || join(homedir(), ".bobber"));
const registry = join(home, "projects.json");
export function directory(path: string) {
  mkdirSync(path, {recursive: true, mode: 0o700});
  if (!lstatSync(path).isDirectory()) throw Error("Expected directory, no symlinks");
  return path;
}

export function atomic(path: string, body: string | Uint8Array) {
  const tmp = path + "." + crypto.randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, body, {flag: "wx", mode: 0o600});
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, {force: true});
  }
}

export function textFile(path: string, fallback = "") {
  const stat = lstatSync(path, {throwIfNoEntry: false});
  if (!stat) return fallback;
  if (!stat.isFile()) throw Error("Expected regular file: " + path);
  return readFileSync(path, "utf8");
}

export function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Publish the PID and the lock in a single atomic operation.
export function acquire(path: string) {
  directory(dirname(path));
  const tmp = path + "." + crypto.randomUUID();
  writeFileSync(tmp, String(process.pid), {flag: "wx", mode: 0o600});
  try {
    if (existsSync(path) && !alive(Number(textFile(path)))) rmSync(path, {force: true});
    try {
      linkSync(tmp, path);
    } catch (err: any) {
      if (err.code === "EEXIST") throw Error("Already running: " + path.split(sep).pop());
      throw err;
    }
  } finally {
    rmSync(tmp, {force: true});
  }
  return () => {
    if (textFile(path) === String(process.pid)) rmSync(path, {force: true});
  };
}

export function projects(): Record<string, string> {
  return JSON.parse(textFile(registry, "{}"));
}
export function paths(id: string, blueprint: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id)) throw Error("Invalid project ID");
  const base = join(home, "data", id);
  const memory = join(base, "memory");
  return {
    id,
    blueprint,
    base,
    memory,
    db: join(base, "sql", "data.sqlite"),
    files: join(base, "files"),
    notes: join(memory, "memory.md"),
    history: join(memory, "history.json"),
    lock: join(memory, "evolve.lock"),
    policy: join(blueprint, "EVOLVE.md"),
    views: join(blueprint, "views"),
    tables: join(blueprint, "tables"),
  };
}
export type Project = ReturnType<typeof paths>;
export function project(id: string) {
  const map = projects();
  if (!Object.hasOwn(map, id)) throw Error("Unknown project: " + id);
  return paths(id, map[id]);
}

function blueprintPath(root: string, create = false) {
  const target = resolve(root);
  if (target === home || target.startsWith(home + sep))
    throw Error("Choose a user-owned blueprint directory outside BOBBER_HOME");
  if (create) directory(target);
  if (!lstatSync(target, {throwIfNoEntry: false})?.isDirectory())
    throw Error("Blueprint directory does not exist or is not a directory: " + target);
  const bp = realpathSync(target);
  const privateRoot = existsSync(home) ? realpathSync(home) : home;
  if (bp === privateRoot || bp.startsWith(privateRoot + sep))
    throw Error("Choose a user-owned blueprint directory outside BOBBER_HOME");
  return bp;
}

function seed(file: string, content: string) {
  const stat = lstatSync(file, {throwIfNoEntry: false});
  if (!stat) writeFileSync(file, content, {flag: "wx"});
  else if (!stat.isFile()) throw Error("Expected regular file: " + file);
}

export function createBlueprint(root: string) {
  const blueprint = blueprintPath(root, true);
  const tables = directory(join(blueprint, "tables"));
  const views = directory(join(blueprint, "views"));
  seed(join(tables, "schema.sql"), "-- CREATE TABLE IF NOT EXISTS ...\n");
  seed(join(views, "index.html"), readFileSync(join(import.meta.dir, "browser", "starter.html"), "utf8"));
  seed(
    join(blueprint, "EVOLVE.md"),
    "---\n# interval: 24h\nharness: codex\nmodel: default\n---\n\nSummarize new project evidence and explicit corrections. Keep durable lessons, remove obsolete rules and omit secrets. Keep memory unchanged if there is no new evidence.\n"
  );
  seed(
    join(blueprint, "AGENTS.md"),
    "## Bobber\n\nMatch this blueprint directory in `bobber ls` to find the project ID. " +
      "If registered, read `bobber memory get <id>` before working. " +
      "Use `bobber sql <id>` and `bobber file <action> <id>` for business data. " +
      "Maintain HTML in views/ and schema in tables/.\n"
  );
  return {blueprint};
}

export function register(id: string, root: string, init: (p: Project) => void) {
  const bp = blueprintPath(root);
  const unlock = acquire(join(home, "registry.lock"));
  try {
    const map = projects();
    paths(id, "");
    if (Object.keys(map).some((key) => key.toLowerCase() === id.toLowerCase()))
      throw Error("Project already registered: " + id);
    const dataDir = directory(join(home, "data"));
    if (readdirSync(dataDir).some((key) => key !== id && key.toLowerCase() === id.toLowerCase()))
      throw Error("Use the original project ID casing");
    if (Object.values(map).includes(bp)) throw Error("Blueprint already registered");
    const p = paths(id, bp);
    for (const dir of [p.base, p.memory, dirname(p.db), p.files]) directory(dir);
    seed(p.notes, "");
    seed(p.history, "[]\n");
    init(p);
    map[id] = bp;
    atomic(registry, JSON.stringify(map, null, 2) + "\n");
    return p;
  } finally {
    unlock();
  }
}
export function unregister(id: string) {
  const unlock = acquire(join(home, "registry.lock"));
  try {
    const p = project(id);
    if (alive(Number(textFile(p.lock)))) throw Error("Memory update in progress");
    const map = projects();
    delete map[id];
    atomic(registry, JSON.stringify(map, null, 2) + "\n");
    return {id, removed: true, dataRetained: true};
  } finally {
    unlock();
  }
}

export function within(root: string, name: string, creating = false) {
  const parts = name.split("/");
  if (parts.some((x) => !x || x.startsWith(".") || /[\\\0]/.test(x))) throw Error("Invalid relative path");
  let path = root;
  for (const part of parts) {
    if (creating) directory(path);
    if (!lstatSync(path).isDirectory()) throw Error("Unsafe directory");
    path = join(path, part);
  }
  const meta = lstatSync(path, {throwIfNoEntry: false});
  if (meta?.isSymbolicLink() || (meta?.isFile() && meta.nlink > 1)) throw Error("Links are not served");
  return path;
}
export function listFiles(p: Project, prefix = "") {
  const dir = prefix ? within(p.files, prefix) : p.files;
  if (!lstatSync(dir).isDirectory()) throw Error("Expected directory");
  return readdirSync(dir, {withFileTypes: true})
    .filter((f) => !f.name.startsWith(".") && (f.isFile() || f.isDirectory()))
    .map((f) => f.name + (f.isDirectory() ? "/" : ""))
    .sort();
}
