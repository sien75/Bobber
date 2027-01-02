# Bobber

[中文](README-zh.md)

Bobber stores project data in SQLite and files and displays it in standalone HTML views. Define when agents read and write data in your project’s AGENTS.md. Choose how to display it in HTML. Each project has a stable ID across tools and sessions.

## Quick start

Bobber ships as a single executable with SQLite, the dashboard and the project template built in. It runs without Bun. If you have a prebuilt archive for your platform, extract it and put `bobber` on your PATH. Run `bobber down` before upgrading. Register only trusted local projects.

Building from source requires [Zig](https://ziglang.org/) 0.17.0, Python 3 and the `brotli` command. The first build downloads and verifies the pinned SQLite source.

```sh
cd cli
zig build
mkdir -p "$HOME/.local/bin"
install -m 755 zig-out/bin/bobber "$HOME/.local/bin/bobber"
export PATH="$HOME/.local/bin:$PATH"
cd ..
```

Start the server and create a sample project.

```sh
bobber up
bobber create demo ./demo
bobber sql demo "CREATE TABLE IF NOT EXISTS tasks (title TEXT, done INTEGER)"
bobber sql demo "INSERT INTO tasks VALUES (?, ?)" --params '["Check the release",0]'
printf '%s' '{"team":"Demo"}' | bobber file put demo info.json
bobber ls
```

Open the URL from `ls` or visit [the local dashboard](http://127.0.0.1:7500/). Use `bobber up --port 7800` for another port. A running server is reused. Use `bobber status` and `bobber down` to inspect and stop it. You can read and write data with the CLI while the server is stopped.

## Projects

`bobber create <id> [dir]` creates and registers a project in one step. Choose an explicit ID independent of the directory name. For example, `bobber create demo` uses the current directory. Repeating the command with the same ID and directory fills in missing templates and preserves existing files. A conflicting ID or directory is rejected. The generated AGENTS.md directs agents to the [bobber skill](skills/bobber/SKILL.md) for CLI commands and the `window.bobber` API.

For an existing blueprint, run `bobber register <id> [dir]` directly. Registration requires an existing directory and leaves its files untouched. The server provides a built-in view when views/index.html is absent. Both commands default to the current directory. Use letters, digits, hyphens and underscores, starting with a letter or digit. Use a unique directory per ID.

| User-owned blueprint | Contents |
| --- | --- |
| AGENTS.md | Skill reference and project-specific rules for reading, writing and displaying data |
| tables/*.sql | Ordered, repeatable CREATE TABLE/INDEX IF NOT EXISTS declarations |
| views/index.html | Entry page with optional sibling assets and pages |

Edit these files in place. Schema declarations are applied transactionally on registration, CLI SQL execution and view loading. Apply migrations explicitly with SQL. Changing a CREATE declaration does not change an existing table.

`bobber ls` lists IDs, blueprint paths and URLs when the server is running. `bobber unregister <id>` only unregisters. Registering the same ID again reuses its database and files. Use a new ID for a different project.

Bobber keeps its registry in `~/.bobber/projects.json` and stores `sql/data.sqlite` and `files/` under `~/.bobber/data/<id>/`. Set BOBBER_HOME for an isolated installation. The server also stores its process information and log there. Use the CLI for data access. Back up both the blueprint and Bobber home.

## Data and HTML

```sh
bobber sql demo 'SELECT * FROM tasks WHERE done=?' --params '[0]'
bobber file ls demo
bobber file put demo images/chart.png < chart.png
bobber file get demo images/chart.png > copy.png
bobber file rm demo images/chart.png
```

Structured results are printed as formatted JSON. Help and version output are plain text. Use one SQL statement per call to return rows or a change count. Files are arbitrary bytes under relative paths. Dot paths, absolute paths and symlinks are rejected. Put replaces a file atomically. Get always writes raw bytes. See `bobber --help` for the CLI.

Bobber injects a read-only client into HTML pages. Example for views/index.html after the quick start:

```html
<!doctype html>
<meta charset="utf-8">
<h1></h1><ul></ul>
<script>
async function render() {
  const info = await bobber.json("info.json");
  const rows = await bobber.sql("SELECT title FROM tasks WHERE done=?", [0]);
  document.querySelector("h1").textContent = info.team;
  document.querySelector("ul").replaceChildren(...rows.map(row => {
    const li = document.createElement("li");
    li.textContent = row.title;
    return li;
  }));
}
bobber.on("change", render);
render();
</script>
```

Use `bobber.id`, `bobber.read(path)` for text, `bobber.url(path)` for images, or `fetch(bobber.url(path))` for binary files. Change listeners poll for SQL and file updates and return an unsubscribe function. Refresh after editing HTML. Each project chooses its own libraries. Inline scripts in the HTML or reference them by relative path under `views/`. Views run in sandboxed frames with project-scoped data URLs and read-only SQLite connections. Keep the loopback service private. Local processes with your account can still access local files.

Each project chooses its own file names and conventions. For example, specify when to update `notes.md` in AGENTS.md and save it with `bobber file put demo notes.md < notes.md`. A view can use `await bobber.read("notes.md")` and display the result with `textContent`. Project views can read all regular files in their project file store. Keep private material elsewhere.

## Upgrade and development

Extra files from older versions stay in place and are never automatically copied into the view-accessible file store. Check existing AGENTS.md files for obsolete commands when upgrading.

The 0.3 CLI replaces instance, gateway, group, session and trigger commands. Existing instance directories stay untouched and are not imported. Older plugins and group blueprints target the old API. Register a new blueprint and explicitly import any business data you want to keep. Run external listeners separately.

Run `zig build test` from `cli`. Tests use temporary projects and local loopback ports. The default build keeps runtime safety checks enabled. Use `zig build -Doptimize=small --prefix zig-out/small` for a separate size-optimized build with runtime safety checks disabled by default.

Package only the executable. For example, on an Apple Silicon Mac run `tar -czf zig-out/bobber-macos-arm64.tar.gz -C zig-out/bin bobber`. Blueprints and user data stay on the local machine.

If Zig cannot download SQLite, use the following steps in `cli` to download the same archive with curl and verify the extracted sources against `build.zig.zon` before building.

```sh
(set -e
tmp=$(mktemp -d)
curl -fLSs --retry 3 https://www.sqlite.org/2025/sqlite-amalgamation-3510100.zip -o "$tmp/sqlite.zip"
unzip -q "$tmp/sqlite.zip" -d "$tmp/src"
hash=$(zig fetch "$tmp/src")
grep -F "\"${hash}\"" build.zig.zon
mkdir -p zig-pkg
if [ ! -d "zig-pkg/$hash" ]; then mv "$tmp/src" "zig-pkg/$hash"; fi
zig build)
```
