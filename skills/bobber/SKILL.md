---
name: bobber
description: Use the `bobber` CLI. Three cases. (1) Running inside a Bobber app instance (env BOBBER_AGENT is set) - store results in tables/files, register triggers, and emit cross-instance events. (2) Operating an existing Bobber instance from an external harness - check status, start/stop/reload, query or update business tables via `sql`, send events via `emit`, edit instance config, or inspect logs. (3) Designing or building a Bobber app blueprint (`sop.md`, `agent-*.md`, `index.html`, scripts).
---

# Bobber

Bobber is an always-on multi-agent **app** runtime. You define an app's static **blueprint** (`sop.md`, `agent-*.md`, `index.html`, and scripts), then run one or more **instances** (each with its own daemon and SQLite store) that receive events (`stream`, `interval`, `cron`, `webhook`, `watch` triggers, user messages, agent replies, or cross-instance emits), ask a dispatcher (**router**, escalating to **super** if unsure) who handles the next step, and send work to ACP agents (`agy acp`, `opencode acp`, etc.). Everything is saved in SQLite, and frontends read the tables directly.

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
   - If the instance exists with `"status": "down"`, run `bobber up <name>` (which also auto-starts the unified gateway).
   - If only the gateway is down, run `bobber gateway up` (`bobber gateway [up|down|status] [--port <n>]`).
   - Only `bobber create` if no existing instance fits.
4. **Port convention**: The unified gateway starts at `7500` (auto-incrementing `7500 -> 7501 -> ...` if occupied) and routes all instances by `/instance/<name>/`; internal instance daemons start at `7501` (auto-incrementing if occupied).

---

## As an agent (`BOBBER_AGENT` is set)

Focus only on your own task—the dispatcher decides what happens next. `BOBBER_INSTANCE` is already set in your environment, so `sql`, `file`, `trigger`, and `log` target your instance automatically. Instance-specific user config lives in `$BOBBER_CONFIG_DIR` (`~/.bobber/instances/<name>/config/`) and runtime state/caches live in `$BOBBER_STATE_DIR` (`~/.bobber/instances/<name>/state/`).

Your turn prompt already includes `run_id`, the inbound `message id`, `from`, and the inbound event content. If you need surrounding history from earlier runs or messages, query `messages`:
```bash
bobber sql 'SELECT id, run_id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'
```

### Store results (Read-Before-Write)

Follow the table and column conventions in your role file. For stateful tracking, clustering, or classification tables, **always `SELECT` existing active rows/threads first** before inserting so related events merge into the same workstream/topic instead of creating duplicates:

```bash
bobber sql "CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY, pr TEXT, verdict TEXT, risks TEXT, report TEXT)"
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
bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly check"
bobber trigger add deploy --type webhook --path deploy
bobber trigger add data-watch --type watch --path ./data
bobber trigger rm <name>
bobber sql "SELECT * FROM triggers ORDER BY name"
```

- **`stream` / `interval` / webhook `summary + content` protocol**: each non-empty line on `stdout` fires one event. For multi-line event text or an explicit human-readable summary, emit a single-line JSON string literal (`"line1\nline2"`) or an envelope (`{"event": "line1\nline2", "summary": "short human-readable summary"}` or `{"content": "...", "summary": "..."}`). Standard NDJSON objects with other keys (like `dws event -f ndjson`) are passed through as raw text.

### Inspect or hand off to another instance

```bash
bobber ls [--json]                              # discover running instances and their blueprint briefs
bobber emit "<text>" [--summary "<text>"] --instance <target-name>   # forward an event to another instance
bobber sql "SELECT * FROM agents"               # read-only check of agents in your instance
bobber log [--agent <name> | --trigger <name>]  # read-only check of recent logs
```

*(Lifecycle commands like `init/create/rm/up/down/reload` and `agent add/retire` are disabled inside an agent.)*

### End every reply

Finish every reply with a single line (at most 100 chars):

```text
[summary] <progress/result>; <questions or requests>
```

If you need another capability or want to report a blocker, state it clearly in this line. Do not plan other agents' work.

---

## As an operator (external harness managing running instances)

When the user asks you to inspect, operate, or tweak an existing Bobber instance, always follow the **Check-First Rule** above, then map their intent to the right mechanism:

| User intent | Command / action |
|---|---|
| Check running instances, start, stop, or reload | `bobber ls --json`, `bobber gateway status --json`, `bobber up \| down \| reload <name>` |
| Inspect app data, schema, or message traces | `bobber sql "SELECT name, sql FROM sqlite_master WHERE type='table'" --instance <name>` then query custom tables or built-in `messages` / `agents` / `triggers` |
| Inspect token usage (by agent, run, or model) | `bobber sql "SELECT actor, model, SUM(total_tokens) AS tokens FROM token_usage GROUP BY actor, model ORDER BY tokens DESC" --instance <name>` (or open `/monitor/<name>?tab=usage`; `source='estimated'` means fallback length estimate) |
| Organize monitor sidebar folders (`folders`) | `bobber folder ls \| add "<name>" \| rename <folder> "<new>" \| rm <folder> \| mv <group_id> <folder\|none> \| order <f1,f2,...> --instance <name>` |
| Directly insert, update, or delete app state (no LLM turn) | `bobber sql "INSERT/UPDATE/DELETE ..." --params '[...]' --instance <name>` (business tables only; writes broadcast live to the frontend) |
| Send a task, message, or event for the app's agents to handle | `bobber emit "<text>" --instance <name>` (routes through `router` → agents) |
| Change instance-specific config or ACP runner | Edit files in `~/.bobber/instances/<name>/config/` (see the blueprint's `README.md` or `config.example/`) or `~/.bobber/instances/<name>/config.json` (run `bobber reload <name>`, plus `bobber agent retire` if `cmd`/`cwd` changed) |
| Debug failures or manage triggers / agents | `bobber log [--trigger <t> \| --agent <a>] --instance <name>`, `bobber trigger add/rm`, `bobber agent add/retire` |

**Rule of thumb**: use `sql` for direct deterministic reads/writes without waking an agent; use `emit` when the app's agents should reason about or process the input.

---

## As a developer (guiding a user to build & run a Bobber app)

When a user wants to build an automated app with Bobber, follow this **5-step engineering methodology**—do not skip context discovery or end-to-end verification.

### Blueprint vs. Instance Boundary (How vs. What)

**Blueprint = How (shareable logic); Instance dir (`~/.bobber/instances/<name>/`) = What & Runtime (data, personal config, machine setup).**

- **Blueprint directory (static, shareable)**: only `README.md`, `sop.md`, `agent-*.md`, `index.html`, generic `scripts/`, and sanitized `config.example/` templates.
- **Instance data directory (`~/.bobber/instances/<name>/`)**: everything tied to a person, specific workload, or local machine:
  - `config/` (`$BOBBER_CONFIG_DIR`): personal/business config (identity, active requirements, domain dictionary, mute rules) **and local ACP/model configs** (e.g. `opencode.json`, `dsh-patch.yml`, custom ACP wrapper scripts).
  - `state/` (`$BOBBER_STATE_DIR`): script caches, cursors, and runtime state.
  - `workspace/`: default agent working directory (`agentDefaults.cwd`) and temporary outputs.
  - `config.json`, `bobber.sqlite`, `files/`, `logs/`: instance settings and runtime data.
- **Never** put personal/business data, secrets, runtime caches, or machine-specific ACP/model configs into the blueprint directory.

### Step 1: Context & Boundary Discovery (Before writing files)

Clarify these 4 things with the user before scaffolding:
1. **Instance & concurrency model**:
   - **Singleton reuse** (e.g., high-frequency IM gateway / classifier / stateful tracker): keep ONE active agent and reuse it so it maintains context and avoids cold-start token/process storms.
   - **Parallel worker pool** (e.g., isolated PR reviews / bug fixes): allow `new:<role>` per task and `retire` when done.
   - **Execution Group (`group_id`)** (e.g., end-to-end feature delivery across clarification → dev → review → test): run multiple concurrent multi-stage workflows inside one instance while isolating each workflow's agents, triggers, and context by `group_id`.
   - Split separate domains (or a shared `im` triage gateway that forwards via `bobber emit --instance <target>`) into separate instances, since router/super read the most recent 100 messages.
2. **Channel coverage & metadata completeness**:
   - Verify all input channels are covered (e.g., for IM: **both group chats and direct/private messages**, not just one).
   - If raw events only carry opaque IDs (like `cid...==`), resolve and cache human-readable chat/project names in the ingestion script before emitting—never make the LLM guess from raw IDs.
   - Treat the user's own replies, initiated meetings, direct messages, and `@mentions` as primary active-work signals.
3. **Domain Dictionary (10–15 lines) & Workstream Clustering**:
   - Keep the blueprint directory purely static/shareable. Put sanitized templates in `config.example/` (auto-copied into `~/.bobber/instances/<name>/config/` on `bobber create`), and read per-instance config/state from `$BOBBER_CONFIG_DIR` and `$BOBBER_STATE_DIR` (auto-injected into both ACP agents and triggers).
   - For classification/triage apps, ask for or bootstrap a short **Domain Dictionary** (`$BOBBER_CONFIG_DIR/context.md` or inside the role file): owned systems/repos/codenames, key collaborators, and explicit out-of-scope topics.
   - Prefer **workstream clustering** (merging updates into active topics/tasks and folding low-value chatter) over flat per-message labeling.
4. **Stop & notification conditions**:
   - Define clear `stop` conditions and where human-facing outputs land (business tables, frontend UI, or external IM).
5. **Prerequisites & dependencies (`README.md`)**:
   - `bobber init <dir>` scaffolds a placeholder `README.md` for runtime dependencies—keep dependencies in `README.md` (never in `sop.md`, which goes to Router) and populate them once the blueprint's scripts and roles are written.

Scaffold the blueprint directory with `bobber init <dir>` (and later create an instance with `bobber create [<name>] --blueprint <dir> [--cmd "<acp-cmd>"] [--cwd <dir>] [--port <n>]`, where `<name>` defaults to the blueprint directory name).

- **Instance `config.json` & `cwd`/`cmd`**: `bobber create` writes instance settings to `~/.bobber/instances/<name>/config.json`, with `agentDefaults.cwd` defaulting to `~/.bobber/instances/<name>/workspace/` so agent/tool files stay isolated from the blueprint directory and `state/`. You can also add per-role overrides via `agentProfiles: { "<profile>": { "cmd": "...", "cwd": "..." } }` (precedence: explicit `--cmd`/`--cwd` > `agentProfiles[profile]` > `agentDefaults`). To change `agentDefaults`, `agentProfiles`, `idleRetire`, or `maxSessionTurns` on an existing instance, edit `~/.bobber/instances/<name>/config.json`, run `bobber reload <name>`, and retire existing agents if `cmd`/`cwd` changed so new agents pick up the updated settings.

### Step 2: Write `sop.md` as Router `if/else` Rules Only

**Router** is a lightweight model that only decides the next hop (`<agent>`, `new:<profile>`, `stop`, `super`). Never put business classification rules, SQL schemas, or formatting rules in `sop.md`.

Write `sop.md` using the 4-part template:
- **Line 1**: one-sentence instance brief (shown in `bobber ls --json` for cross-instance routing).
- **`## Who you are`**: remind Router it is a decision-only dispatcher.
- **`## What you do`**: explicit `if/else` rules referencing `# Current run`:
  - New inbound (`user:*`, `trigger:*`, `instance:*` → `router`) → reuse existing `<role>-*` (if singleton) or `new:<profile>`.
  - For **Execution Groups (`group_id`)**: escalate bare new tasks (ungrouped) to `super` so `super` sets `"group": "new:<id>"` and spawns the first role; route follow-ups directly to the matching `[group: ...]` active agent (daemon reverse-inherits `group_id`), escalating to `super` only when ambiguous; on delivery/completion, escalate to `super` with `"retire_group": ["<group_id>"]` to retire the group's agents and triggers.
  - `agent:<role>-* → router` → `stop` immediately (never re-dispatch to "confirm" or "stand by").
  - Unsure / cleanup needed → `super`.
- **`## Output`** & **`## Examples`**: concrete JSON examples.

### Step 3: Write `agent-<role>.md` with the 4-Part Role Template

Create one `agent-<role>.md` per role. **Line 1** must be a one-sentence summary (Router only sees Line 1; agents only see their own role file, not `sop.md`).

Structure every `agent-<role>.md` into 4 sections:
1. **`## Who you are`**: role identity, user perspective/alias (`$BOBBER_CONFIG_DIR/me.txt`), and domain dictionary reference (`$BOBBER_CONFIG_DIR/context.md`).
2. **`## What you do`**: step-by-step instructions, explicit `CREATE TABLE IF NOT EXISTS ...` schema, **read-before-write** rule (`SELECT` active threads/rows before `INSERT`/`UPDATE`), `bobber file put` for large/binary assets, and `bobber emit --instance <target>` if forwarding. For grouped workflows, profiles default to `scope: group` (inheriting `group_id`); add `scope: global` for cross-group shared roles, and read `$BOBBER_GROUP` (or `group_id` in the turn prompt) when linking business rows.
3. **`## Your output`**: SQL writes + mandatory `[summary] ...` ending line (<= 100 chars).
4. **`## Examples`**: 3–4 concrete input → table/action examples.

*Tip: `bobber reload <instance>` automatically refreshes idle ACP agents whose `agent-<role>.md` changed on disk.*

### Step 4: Build `index.html` Safely

Ask what the user wants on the dashboard, then build `index.html` using `window.bobber`:
- `await bobber.ready` — wait for WebSocket connection
- `await bobber.sql(sql, params)` — `{rows}` for reads, `{changes, tables}` for writes (built-in tables are read-only)
- `await bobber.send(text, opts)` — send a `user:fe` event (optional `{ group: "<group_id>" }`)
- `bobber.on("table", cb)` — fires on actual table writes
- `bobber.fileUrl(name)` — URL for `bobber file put` files

**Frontend Anti-Pitfalls (Mandatory)**:
- **Never** run `CREATE TABLE IF NOT EXISTS` or any write SQL inside `render()` or `bobber.on("table", ...)` callbacks—run table initialization once on `bobber.ready` (or let the agent create tables) to avoid WebSocket broadcast loops.
- **Always debounce** `bobber.on("table", ...)` (e.g. `80ms`).
- Group `messages` by `group_id` → `run_id` (or `run_id` when ungrouped) when showing trace pipelines, and strip noisy transport prefixes/raw JSON in the UI display.

### Step 5: Wire Triggers (`stream` vs `interval`) & Run Pre-Flight Smoke Test

Choose the right trigger type—**never use external `launchd`/`nohup` daemons or `interval` keepalive hacks for long-lived listeners**:

| Need | Trigger Type | Command |
|---|---|---|
| Long-lived listener (`dws event +listen-im`, tail, SSE/WS) | **`stream`** (daemon-managed, auto-restart with backoff, stops on `bobber down`) | `bobber trigger add im --type stream --command "./scripts/listen.sh" --instance my-flow` |
| Short periodic poll (exits each run, stdout = event) | **`interval`** | `bobber trigger add poll --type interval --every 5m --command "./scripts/poll.sh" --instance my-flow` |
| Scheduled tick | **`cron`** | `bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly" --instance my-flow` |
| Inbound HTTP POST | **`webhook`** | `bobber trigger add hook --type webhook --path deploy --instance my-flow` |
| Directory/file changes | **`watch`** | `bobber trigger add data --type watch --path ./data --instance my-flow` |

**`README.md` Dependency Sync Rule**:
- **Populate before smoke test**: Once `scripts/`, `agent-*.md`, `config.example/`, and triggers are wired, fill in `README.md`'s `Prerequisites` table (environment/OS, CLI tools, auth/permissions/API scopes, `$BOBBER_CONFIG_DIR` files, optional related instances) with verify commands and Quick Start commands.
- **Keep in sync on every evolution**: Whenever you later add/edit `scripts/` or triggers, introduce a new CLI/Skill/MCP/cross-instance `emit` in `agent-*.md`, add `config.example/` files or env vars, or change the ACP runner (`--cmd`), update `README.md` in the same change.

**Pre-flight Smoke Test (Required before reporting "ready")**:
1. Verify all `README.md` prerequisites (required CLIs installed, auth/permissions active, `$BOBBER_CONFIG_DIR` files populated), confirm `~/.bobber/.env` has valid `BOBBER_ROUTER_*` and `BOBBER_SUPER_*` models, and verify the configured ACP CLI (`agy acp` / `opencode acp`) has a working default model with quota.
2. Start the instance (`bobber up <name>`) and inspect `bobber log --trigger <name> --instance <name>` for any `stream` triggers to confirm connected/ready status.
3. Send **one real test event** via `bobber emit "..." --instance <name>`, wait for the run to reach `stop`, and verify both:
   - `bobber sql 'SELECT id, run_id, "from", "to", summary, reason FROM messages ORDER BY id DESC LIMIT 10' --instance <name>`
   - Business table rows actually landed as expected.

### Built-in tables (read-only via `sql`)

- **`messages`** (`id, ts, from, to, content, summary, reason, run_id, group_id`):
  - `from`: `trigger:<name>` / `user:fe` / `user:cli` / `instance:<name>` / `agent:<name>` / `router` / `super`
  - `to`: `router` / `super` / `agent:<name>` / `stop`
  - Every hop in a dispatch shares the inbound message's `run_id`; `group_id` (optional) groups multiple runs belonging to the same workflow/task (`super` assigns/creates groups, `router` reverse-inherits when routing to a grouped agent, and new agents/triggers inherit it).
- **`agents`**: `name, profile, cmd, cwd, status, created_by, created_at, last_active_at, group_id` (profiles with `scope: global` stay ungrouped).
- **`triggers`**: `name, type, spec, created_by, enabled, last_fired_at, group_id` (supports `--group <id>` on `emit`/`agent add`/`trigger add`, and `bobber group retire <id>`).

**Model config** (`~/.bobber/.env` or shell env):
- `BOBBER_ROUTER_URL`, `BOBBER_ROUTER_KEY`, `BOBBER_ROUTER_MODEL` — supports OpenAI Chat Completions (`openai`, default) or native System-1 decision models (`jev` for TypeSafe/ZenMux `/systemone`, `google` for Google AI Studio `/decisions`, controlled or auto-detected via `BOBBER_ROUTER_PROTOCOL` and optional `BOBBER_ROUTER_MIN_CONFIDENCE`, default `0.5`).
- `BOBBER_SUPER_URL`, `BOBBER_SUPER_KEY`, `BOBBER_SUPER_MODEL` — OpenAI Chat Completions (standard capable model).
