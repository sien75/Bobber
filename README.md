# Bobber

[中文](README-zh.md)

Bobber serves plain HTML views over project data and schedules memory reviews. Each project has a stable ID independent of the agent, session, and working directory. Bring your own agent and external event sources.

## Quick start

Install [Bun](https://bun.sh). Sign in to the Codex CLI only if you want memory reviews. Use trusted local projects.

```sh
cd cli
bun install
bun link
bobber up
bobber create ./demo
bobber register demo ./demo
bobber sql demo "CREATE TABLE IF NOT EXISTS tasks (title TEXT, done INTEGER)"
bobber sql demo "INSERT INTO tasks VALUES (?, ?)" --params '["Check the release",0]'
printf '%s' '{"team":"Demo"}' | bobber file put demo info.json
bobber ls
```

Open the URL from `ls` or visit [the local dashboard](http://127.0.0.1:7500/). Use `bobber up --port 7800` for another port. A running server is reused. Use `bobber status` and `bobber down` to inspect and stop it. CLI data access and manual reviews also work offline from the server.

## Projects

`bobber create [dir]` adds only missing blueprint templates and leaves the project unregistered. The generated AGENTS.md tells agents to find the matching blueprint path with `bobber ls` and read memory by project ID.

For an existing blueprint, run `bobber register <id> [dir]` directly. Registration requires an existing directory and leaves its files untouched. The server provides a built-in view when views/index.html is absent. Both commands default to the current directory. Use letters, digits, hyphens and underscores, starting with a letter or digit. Use a unique directory per ID.

| User-owned blueprint | Contents |
| --- | --- |
| AGENTS.md | Agent guidance and the command to read memory |
| EVOLVE.md | Review instructions and optional schedule |
| tables/*.sql | Ordered, repeatable CREATE TABLE/INDEX IF NOT EXISTS declarations |
| views/index.html | Entry page with optional sibling assets and pages |

Edit these files in place. Schema declarations are applied transactionally on registration, ordinary CLI SQL, view loading and review. Apply migrations explicitly with SQL. Changing a CREATE declaration does not change an existing table.

`bobber ls` lists IDs, blueprint paths and URLs when the server is running. `bobber unregister <id>` only unregisters. Registering the same ID again reuses all its previous data, including memory. Use a new ID for a different project.

Bobber keeps its registry in `~/.bobber/projects.json` and stores `memory/`, `sql/`, and `files/` under `~/.bobber/data/<id>/`. Set BOBBER_HOME for an isolated installation. The server also stores its process information and log there. Use the CLI for data access. Back up both the blueprint and Bobber home.

## Data and HTML

```sh
bobber sql demo 'SELECT * FROM tasks WHERE done=?' --params '[0]'
bobber file ls demo
bobber file put demo images/chart.png < chart.png
bobber file get demo images/chart.png > copy.png
bobber file rm demo images/chart.png
```

Structured results are printed as formatted JSON. Memory, help and version output are plain text. Use one SQL statement per call to return rows or a change count. Files are arbitrary bytes under relative paths. Dot paths, absolute paths and symlinks are rejected. Put replaces a file atomically. Get always writes raw bytes. See `bobber --help` for the CLI.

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

Use `bobber.id`, `bobber.read(path)` for text, `bobber.url(path)` for images, or `fetch(bobber.url(path))` for binary files. Change listeners poll for SQL and file updates and return an unsubscribe function. Refresh after editing HTML. Bundle dependencies locally. Mermaid is available at /mermaid.js. Views run in sandboxed frames with project-scoped data URLs and read-only SQLite connections. They have no memory or management API. Keep the loopback service private. Local processes with your account can still access local files.

## Memory

```sh
bobber memory get demo
bobber memory evolve demo
bobber memory status demo
bobber memory history demo
```

Use the project dashboard to read memory, review history, run a summary or edit EVOLVE.md. The starter policy is manual. To enable the timer, add an interval to the YAML header:

```markdown
---
interval: 24h
harness: codex
model: default
---
Inspect tasks and info.json. Retain reusable, verified lessons. Avoid personal data and one-off exceptions.
```

Only Codex is supported. Harness and model are optional. Each run starts a fresh read-only `codex exec` in the blueprint directory. Bobber supplies the last success time, existing memory and policy. Define your sources in the policy. Chat history is not collected automatically. Codex returns structured output. Bobber validates the final response before replacing memory.md, keeps it intact on errors or no change, and records the outcome and available session ID in history.json. The CLI exposes no direct memory writer. A review times out after 30 minutes.

Intervals accept positive whole seconds, minutes, hours or days (s/m/h/d). Checks run at server start and roughly every interval/100, bounded to 1 second–5 minutes. First enabled runs and overdue runs are due immediately. Downtime causes one catch-up. Manual and timed success both restart the clock at completion. Failed runs retry with backoff from 30 seconds up to an hour. Overlapping reviews for an ID are refused. Timestamps are Unix milliseconds.

## Upgrade and development

The 0.3 CLI replaces instance, gateway, group, session and trigger commands. Existing instance directories stay untouched and are not imported. Older plugins and group blueprints target the old API. Register a new blueprint and explicitly import any business data you want to keep. Run external listeners separately.

From cli, run `bun run typecheck` and `bun test`. Tests use temporary projects, loopback ports and a simulated Codex CLI.
