---
name: bobber
description: Use the `bobber` CLI. Three cases. (1) Running inside a Bobber app instance (env BOBBER_AGENT is set) - store results in tables/files, register triggers, and emit cross-instance events. (2) Operating an existing Bobber instance from an external harness - check status, start/stop/reload, query or update business tables via `sql`, send events via `emit`, edit instance config, or inspect logs. (3) Designing or building a Bobber app blueprint (`groups/<kind>/router.md`, `groups/<kind>/roles/<role>.md`, `groups/<kind>/views/index.html`, scripts).
---

# Bobber

Bobber is an always-on multi-agent **app** runtime. You define an app's static **blueprint** (`groups/<kind>/router.md`, `groups/<kind>/roles/<role>.md`, `groups/<kind>/views/index.html`, and scripts), then run one or more **instances** (each with its own daemon and SQLite store) that receive events (`stream`, `interval`, `cron`, `webhook`, `watch` triggers, user messages, agent replies, or cross-instance emits), route within the target group's `kind` via **router** (with deterministic `fallback`), and send work to ACP agents (`agy acp`, `opencode acp`, etc.). Everything is saved in SQLite, and frontends read the tables directly.

Which section to read:
- **Running inside a Bobber app instance** (your first prompt says you are an agent in a Bobber app, or `BOBBER_AGENT` is set) -> read **As an agent**.
- **Operating an existing Bobber instance from outside** (querying/updating data, sending events, changing config, debugging, start/stop) -> read **As an operator**.
- **Helping a user design or build a Bobber app blueprint** -> read **As a developer**.

### Check-First Rule (Always inspect before acting)

Before querying, emitting, creating, or starting any Bobber instance:
1. **Check status first**:
   ```bash
   bobber ls --json
   bobber gateway status --json
   ```
2. **Reuse if running**: If a matching instance has `"status": "up"`, use it directly via `bobber sql ... --instance <name>` or `bobber emit ... --instance <name>`, and prefer its `gatewayUrl` (`http://127.0.0.1:<gwPort>/instance/<name>/`). Do not blindly restart or create duplicates.
3. **Start only if down/missing**:
   - Before creating, starting, operating, or modifying any blueprint/instance, **read the blueprint's `README.md` (and `knowledge.example/README.md` if present) first** so you don't miss prerequisites, `$BOBBER_KNOWLEDGE_DIR` files, or required triggers (such as `bobber-dws`).
   - If the instance exists with `"status": "down"`, run `bobber up <name>` (which also auto-starts the unified gateway).
   - If only the gateway is down, run `bobber gateway up` (`bobber gateway [up|down|status] [--port <n>]`).
   - Only `bobber create` if no existing instance fits.
4. **Port convention**: The unified gateway starts at `7500` (auto-incrementing `7500 -> 7501 -> ...` if occupied) and routes all instances by `/instance/<name>/`; internal instance daemons start at `7501` (auto-incrementing if occupied).

---

## As an agent (`BOBBER_AGENT` is set)

Focus only on your own task—the dispatcher decides what happens next. `BOBBER_INSTANCE` is already set in your environment, so `sql`, `file`, `trigger`, and `log` target your instance automatically. Long-term shared knowledge lives in `$BOBBER_KNOWLEDGE_DIR` (`~/.bobber/instances/<name>/knowledge/`), short-term session workspace in `$BOBBER_WORKSPACE_DIR` (`~/.bobber/instances/<name>/workspace/`), and runtime state/caches in `$BOBBER_STATE_DIR` (`~/.bobber/instances/<name>/storage/state/`).

Your turn prompt already includes `run_id`, the inbound `message id`, `from`, and the inbound event content. If you need surrounding history from earlier runs or messages, query `messages`:
```bash
bobber sql 'SELECT id, run_id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'
```

### Store results (Read-Before-Write)

Follow the schema in tables/ and the write rules in your role file. For stateful tracking, clustering, or classification tables, **always `SELECT` existing active rows/threads first** before inserting so related events merge into the same workstream/topic instead of creating duplicates:

```bash
bobber sql "SELECT id, pr, verdict FROM reviews ORDER BY id DESC LIMIT 20"
bobber sql "INSERT INTO reviews (pr, verdict, risks) VALUES (?, ?, ?)" --params '["#12","ok","none"]'
```

- Put key structured text in tables.
- Use files only for binary assets or large documents: `bobber file put ./report.md` prints the stored filename (e.g. `report-3f9a2c.md`), which you can save in a table row.

### Register triggers

Let the daemon watch for events—never sleep or poll in a loop yourself:

```bash
bobber trigger add im-stream --type stream --command "./scripts/listen-im.sh"
bobber trigger add new-pr --type interval --every 5m --command "./scripts/check-new-pr.sh"
bobber trigger add daily-review --type interval --every 24h --check-every 1h --group inbox --to reviewer --text "Review new items"
bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly check"
bobber trigger add deploy --type webhook --path deploy
bobber trigger add data-watch --type watch --path ./data
bobber trigger rm <name>
bobber sql "SELECT * FROM triggers ORDER BY name"
```

- With `--check-every`, the daemon checks on registration, startup, reload and each polling tick without calling a model. The first run is due immediately. After that, `--every` measures time from `triggers.last_success_at`. Missed periods produce one run. Pending work blocks duplicates and failures retry at the next check. Without `--check-every`, the first tick still waits for `--every`.
- For `interval`, choose either `--text` or `--command`. A checked command that exits successfully with no event counts as complete. When a message is emitted, success requires a completed agent turn. Start a failed task reply with `[error]` to request a retry. Any trigger can use `--group <id> --to <role>` for one direct turn in an existing active group, bypassing the router.
- **`stream` / `interval` / webhook `summary + content` protocol**: each non-empty line on `stdout` fires one event. For multi-line event text or an explicit human-readable summary, emit a single-line JSON string literal (`"line1\nline2"`) or an envelope (`{"event": "line1\nline2", "summary": "short human-readable summary"}` or `{"content": "...", "summary": "..."}`). Standard NDJSON objects with other keys (like `dws event -f ndjson`) are passed through as raw text.

### Inspect or hand off to another instance

```bash
bobber ls [--json]                              # discover running instances and their blueprint briefs
bobber emit "<text>" [--summary "<text>"] --instance <target-name>   # forward an event to another instance
bobber sql "SELECT * FROM agents"               # read-only check of agents in your instance
bobber log [--agent <name> | --trigger <name>]  # read-only check of recent logs
```

*(Lifecycle commands like `init/create/rm/up/down/reload` and `agent add/retire` are disabled inside an agent.)*

### Reply summaries

In group chat, you can add a final summary line. Outside group chat, include it in every reply. Aim for 500 characters or fewer. Bobber keeps longer summaries in full and uses the full reply when the summary is omitted.

```text
[summary] <progress/result>; <questions or requests>
```

Include any request for help or blocker in the summary. Keep group handoffs in the message body using `@role`. Do not plan other agents' work.

---

## As an operator (external harness managing running instances)

When the user asks you to inspect, operate, or tweak an existing Bobber instance, always follow the **Check-First Rule** above, then map their intent to the right mechanism:

| User intent | Command / action |
|---|---|
| Check running instances, start, stop, or reload | `bobber ls --json`, `bobber gateway status --json`, `bobber up \| down \| reload <name>` |
| Inspect app data, schema, or message traces | `bobber sql "SELECT name, sql FROM sqlite_master WHERE type='table'" --instance <name>` then query custom tables or built-in `messages` / `agents` / `triggers` |
| Inspect token usage (by agent, run, or model) | `bobber sql "SELECT actor, model, SUM(total_tokens) AS tokens FROM token_usage GROUP BY actor, model ORDER BY tokens DESC" --instance <name>` (or open `/group/<name>/<groupId>` in the Bobber UI; `source='estimated'` means fallback length estimate) |
| Organize monitor sidebar folders (`folders`) | `bobber folder ls \| add "<name>" \| rename <folder> "<new>" \| rm <folder> \| mv <group_id> <folder\|none> \| order <f1,f2,...> --instance <name>` |
| Directly insert, update, or delete app state (no LLM turn) | `bobber sql "INSERT/UPDATE/DELETE ..." --params '[...]' --instance <name>` (business tables only; writes broadcast live to the frontend) |
| Send a task, message, or `@role` chat to a group | `bobber emit "<text>" --group <group_id> --instance <name>` forwards the user's request to that group. Users can also send directly from the Bobber chat panel beside the blueprint. Enter sends and Shift+Enter adds a line. |
| `bobber emit "<text>" --group <id> --to <role> --instance <name>` | Dispatch one turn to an agent role in an existing, unarchived group without model routing. Returns the queued message ID, not a completion receipt. |
| `bobber emit --group <id> --to <role> --route-after --instance <name> -- "<text>"` | Choose the first role, then resume group routing in the same run. The first turn counts toward `max_turns`. Further handoffs require a working router model. If routing fails, the run stops after the agent reply. |
| Reload & refresh Bobber UI after blueprint/config edits | Run `bobber reload <name>` (for `router.md` / `<role>.md` / `config.json`), then call `open_bobber` with a cache-busting query param (e.g. `/group/<name>/<groupId>?r=<ts>`) so the plugin iframe reloads even when already on the same path |
| Change instance-specific knowledge or ACP runner | Edit files in `~/.bobber/instances/<name>/knowledge/` (see the blueprint's `README.md` or `knowledge.example/`) or `~/.bobber/instances/<name>/config.json` (run `bobber reload <name>`, idle agents restart automatically; no `retire` needed) |
| Debug failures or manage triggers / agents | `bobber log [--trigger <t> \| --agent <a>] --instance <name>`, `bobber trigger add/rm`, `bobber agent add/retire` |

**Rule of thumb**: use `sql` for direct deterministic reads/writes without waking an agent; use `emit` when the app's agents should reason about or process the input.

---

## As a developer (building & running a Bobber app)

Follow this **5-step workflow**—do not skip boundary alignment or end-to-end verification.

### Blueprint vs. Instance Boundary
- **Blueprint (static, shareable)**: `README.md`, `groups/<kind>/router.md`, `groups/<kind>/roles/<role>.md`, `groups/<kind>/views/index.html`, generic `scripts/`, and sanitized `knowledge.example/`.
- **Instance (`~/.bobber/instances/<name>/`)**: fixed 4-part top-level layout — `config.json`, `knowledge/` (`$BOBBER_KNOWLEDGE_DIR`, internal subfolders decided freely by the blueprint), `workspace/` (`$BOBBER_WORKSPACE_DIR`, default agent `cwd`, internal subfolders decided freely by the blueprint), and `storage/` (`bobber.sqlite`, `daemon.pid`, `state/` → `$BOBBER_STATE_DIR`, `logs/`, and lazy `files/`). Never put secrets into `knowledge/` (which is read-only exposed to the frontend) or into the blueprint; keep credentials in `storage/state/` or `~/.bobber/.env`.
- **`config.json` overrides**: `agentProfiles: { "<profile>": { "cmd", "cwd", "model" } }` overrides `agentDefaults` (explicit `--cmd`/`--cwd` > `agentProfiles` > `agentDefaults`). After editing, run `bobber reload <name>` (idle agents restart automatically with the new config; no `retire` needed).
- **Session rotation**: `maxSessionTurns` defaults to `0` (unlimited). Set `agentProfiles.<role>.maxSessionTurns` to override it, including `0`. The agent’s `acp_session_id` and `acp_session_turns` in `agents` survive restarts. Recovery requires harness support and retained history. Rotation, retirement or changes to the bootstrap or runner prevent reuse.

### 1. Align Architecture Before Writing Files
`bobber init <dir>` drops the starter template files (`README.md`, `inbox/views/index.html`, `groups/default/router.md`, `groups/default/roles/worker.md`, `groups/default/tables/results.sql`, `groups/default/views/index.html`) into a directory and skips any that already exist; it initializes the directory and does not design the blueprint for you.
1. **Group kinds (`groups/<kind>/`)**: isolate distinct workflows by directory (e.g. `groups/inbox/` with `inbound: true` for ungrouped triage, `groups/dev/` with `default: true` for workstreams). Each group's `kind` is stored in `groups.kind` (or set via `bobber group create "<title>" --kind <kind>`).
2. **Ingestion & context**: Resolve opaque external IDs (chats/repos/tickets) to human-readable names inside ingestion scripts before emitting; keep personal/domain context in `$BOBBER_KNOWLEDGE_DIR`.
3. **Stop & output**: Define `stop` / `user` handoff conditions and where outputs land (SQLite tables, `views/index.html`, or external notifications).

### 2. Write `groups/<kind>/router.md`
- **Frontmatter**: `inbound: true` (kind that catches ungrouped `emit` / triggers), `user_role: <name>` (default `user`), `fallback: <role>`, `max_turns: <n>`, `context: [...]`.
- **How initial messages resolve**:
  - **Ungrouped events (no `--group`)**: automatically land in the kind marked `inbound: true` (with `group_id = <kind>`), falling back to `default: true` → `default` → first kind alphabetically.
  - **Grouped events (with `--group <id>`)**: resolve `kind` in priority order: (1) `groups.kind` in SQLite, (2) matching directory `groups/<group_id>/router.md`, (3) `default: true` → `default` → first kind alphabetically.
  - **Role selection inside the group**: router picks among that kind's `<role>.md`, `<user_role>`, or `stop`; if no router model is configured or confidence is low, it falls back deterministically to `fallback`. If initial routing fails, lacks confidence, or has no model, only a valid group role in `fallback` receives the message. An omitted or unknown fallback ends the run. See `messages.reason` for the cause. Explicit `--to` still dispatches.
- **Body**: pure `if/else` routing rules among that kind's `<role>.md` files, `<user_role>`, and `stop`. Router sees that group's recent 20 messages and the current run.

### 3. Write `groups/<kind>/roles/<role>.md`
- **Line 1** (after optional YAML frontmatter): one-sentence role summary (Router and teammates only see Line 1; agents only see their own role file and teammates within the same `kind`). Optional frontmatter `context: [file1, sub/file2]` injects those `$BOBBER_KNOWLEDGE_DIR` files into the session bootstrap automatically.
- **Body**: instructions + table names + read-before-write (`SELECT` active rows before `INSERT`/`UPDATE`), `bobber file put` for large/binary files, `bobber emit --instance <target>` for forwarding.

### 4. Build `groups/<kind>/views/index.html` Safely

**Required for blueprint views**

- Use only HTML files in `inbox/views/` and `groups/<kind>/views/`. Keep scripts and styles inline in the HTML that uses them. Do not create, bundle or import standalone `.js` or `.mjs` files in a blueprint.
- Split complex pages into focused HTML views. For example, `index.html` can embed `graph.html` with `await bobber.mount("./graph.html", "#canvas")`. The mounted file owns its markup, styles and behavior. Use an inline classic `<script>` in mounted views.
- Keep data formats simple. Store only necessary fields, reuse existing IDs and derive display values when rendering. Avoid redundant fields and unnecessary nesting.

Bobber provides the shared browser code. Hub chat formats incoming messages and meeting notes automatically. In a view, use `const chat = await bobber.chat()` to parse rows with `chat.messagesFor(row)` and render links and image previews with `chat.renderBody(text)`. Use `const mermaid = await bobber.mermaid()` to load the bundled diagram renderer locally on demand.

Keep one `router.md` per group kind. Put roles in `roles/*.md`, app tables in `tables/*.sql`, and views in `views/*.html`. Startup and reload apply schemas in kind and filename order in the instance's shared SQLite database. Use one file per table with `CREATE TABLE IF NOT EXISTS` and optional `CREATE INDEX IF NOT EXISTS`. Errors roll back the batch. Existing schemas are never migrated automatically. Missing `roles/` and `views/index.html` fall back independently to the legacy role directory and entry page.

`/` and `/hub` always show the instance list, even with one instance. Click a running instance to open its home, or start and stop instances from the list. Stopping requires confirmation and interrupts running tasks and event listeners. `/hub?instance=<name>` opens a specific instance directly. The link at the top left returns to the list.

`bobber init` includes `inbox/views/index.html` for new blueprints. Put `inbox/` beside `groups/` and `knowledge.example/`. The Hub loads this page for a running instance and keeps the instance picker, folder and group creation, archive and refresh controls. Without a home page, the Hub uses the built-in board. A home page receives `window.bobber` with no selected group. Use `data-bobber-folder` and `data-bobber-group` with database IDs to enable the Hub’s context menus. Set `data-bobber-tag` to the group’s tag for a color marker.

The view alone leaves routing unchanged. To define the `inbox` kind at the root, add `inbox/router.md`, `inbox/roles/` and `inbox/tables/`. The root router takes precedence over `groups/inbox/router.md`. Use `inbound: true` to receive events without a target group.

The Bobber chat beside the blueprint home uses the group that receives events without an explicit destination. Selecting a topic leaves the chat target unchanged. Drag the divider to resize chat from 400px to 40% of the page width. Below 1000px, chat starts closed and opens as an overlay.

Groups open `views/index.html`. Use `await bobber.mount("./graph.html", "#canvas")` for a sibling view or use a relative path across groups. Mounted views inherit the caller's group and use Shadow DOM for style isolation. Mount only trusted single-file HTML with inline classic scripts, local document queries and addEventListener. Top-level functions are available automatically. Define `async function ready()` if mounting should wait for initialization.

```js
const graph = await bobber.mount("../../arch/views/graph.html", "#canvas");
graph.highlightPath(["client", "gateway", "decision"]);
```

Use `window.bobber` (`bobber.ready`, `bobber.groupId`, `bobber.folderId`, `bobber.embedded`, `bobber.sql(sql, params)` returning `{ rows }`, `bobber.send(text, opts)`, `bobber.on("table", cb)`, `bobber.fileUrl(name)`, `bobber.knowledge.{ls,read,url}`, `bobber.workspace.{ls,read,url}`).
- **Per-kind embedded UI**: `/group/<instance>/<groupId>` embeds `groups/<kind>/views/index.html?group=<id>&embed=1` alongside the group chat. When `window.bobber.embedded` is true, hide redundant top navigation bars, use compact spacing/responsive grids for medium-width viewports, and keep full chrome for standalone tabs.
- **Mandatory**: never run `CREATE TABLE` or write SQL inside `render()` or `bobber.on("table", ...)`; debounce `bobber.on("table", ...)` (~80ms); group `messages` by `group_id` → `run_id`.

### 5. Wire Triggers, Docs & Smoke Test
- Use daemon-managed `--type stream` for long-lived listeners (never external `nohup`/`launchd` or `interval` keepalives), and `interval`/`cron`/`webhook`/`watch` for periodic/event triggers.
- **Reuse existing external adapters before writing custom scripts**:
  - **DingTalk (`dws`)**: `bobber-dws` (`https://github.com/sien75/bobber-dws-adapter`, check `which bobber-dws`) provides `bobber-dws stream --kind group|direct`, `bobber-dws minutes`, and `bobber-dws notify`, reading `--config-dir` (e.g. `$BOBBER_KNOWLEDGE_DIR/context`) and `$BOBBER_STATE_DIR`.
- Keep `README.md` prerequisites (`CLI`, auth, `$BOBBER_KNOWLEDGE_DIR` files) in sync on every change.
- **Pre-flight smoke test**: verify `~/.bobber/.env` & prerequisites → `bobber up <name>` → check `bobber log` → run `bobber emit "..." --instance <name>` and confirm `messages` reaches `stop` and target tables are populated. After modifying any blueprint file (`router.md`, `<role>.md`, `groups/<kind>/views/index.html`), always run `bobber reload <name>` and refresh the Bobber UI via `open_bobber` (with `?r=<ts>` to force iframe reload).

### Built-in Tables (`sql` read-only) & `.env`
- **`messages`** (`id, ts, from, to, content, summary, reason, run_id, group_id`): `from` = `trigger:*` / `user:fe|cli` / `instance:*` / `agent:*` / `router`; `to` = `router` / `agent:*` / `user` / `stop`.
- **`agents`**, **`triggers`**, **`groups`** (`id, title, folder_id, kind, archived, updated_at`), **`folders`**, **`token_usage`**.
- **`.env`**: `BOBBER_ROUTER_{URL,KEY,MODEL}` (`BOBBER_ROUTER_PROTOCOL`: `jev` | `google` | `openai`; optional—if unset, each group uses its deterministic `fallback` rule; `BOBBER_ROUTER_MIN_CONFIDENCE` default `0.5`).
