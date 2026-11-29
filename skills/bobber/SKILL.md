---
name: bobber
description: Use the `bobber` CLI. Two cases. (1) You are running inside a Bobber workflow (env BOBBER_AGENT is set) - store results in tables/files, register triggers, and emit cross-instance events if needed. (2) A user wants to design, build, run, or debug a Bobber workflow (sop.md, agent-*.md, index.html, instances, triggers) - guide them through designing the SOP, roles, frontend, and driving the runtime.
---

# Bobber

Bobber is an always-on multi-agent runtime. Each instance runs a daemon that receives events (triggers, user messages, agent replies, or cross-instance emits), asks a dispatcher (**router**, escalating to **super** if unsure) who handles the next step, and sends work to ACP agents (`agy acp`, `opencode acp`, etc.). Everything is saved in SQLite, and frontends read the tables directly.

Which section to read:
- **Running inside a Bobber workflow** (your first prompt says you are an agent in a Bobber workflow, or `BOBBER_AGENT` is set) -> read **As an agent**.
- **Helping a user design, build, or operate a workflow** -> read **As a developer**.

---

## As an agent (`BOBBER_AGENT` is set)

Focus only on your own task—the dispatcher decides what happens next. `BOBBER_INSTANCE` is already set in your environment, so `sql`, `file`, `trigger`, and `log` target your instance automatically.

When it is your turn, check recent messages first if you need context:
```bash
bobber sql 'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'
```

### Store results

Follow the table and column conventions in your role file:

```bash
bobber sql "CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY, pr TEXT, verdict TEXT, risks TEXT, report TEXT)"
bobber sql "INSERT INTO reviews (pr, verdict, risks) VALUES (?, ?, ?)" --params '["#12","ok","none"]'
bobber sql "SELECT * FROM reviews ORDER BY id DESC LIMIT 5"
```

- Put key structured text in tables.
- Use files only for binary assets or large documents: `bobber file put ./report.md` prints the stored filename (e.g. `report-3f9a2c.md`), which you can save in a table row.

### Register triggers

Let the daemon watch for events—never sleep or poll in a loop yourself:

```bash
bobber trigger add new-pr --type interval --every 5m --command "./scripts/check-new-pr.sh"
bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly check"
bobber trigger add deploy --type webhook --path deploy
bobber trigger add data-watch --type watch --path ./data
bobber trigger rm <name>
bobber sql "SELECT * FROM triggers ORDER BY name"
```

### Inspect or hand off to another instance

```bash
bobber ls [--json]                              # discover running instances and their SOP briefs
bobber emit "<text>" --instance <target-name>   # forward an event to another instance
bobber sql "SELECT * FROM agents"               # read-only check of agents in your instance
bobber log [--agent <name>]                     # read-only check of recent logs
```

*(Lifecycle commands like `init/create/rm/up/down/reload` and `agent add/retire` are disabled inside an agent.)*

### End every reply

Finish every reply with a single line (at most 100 chars):

```text
[summary] <progress/result>; <questions or requests>
```

If you need another capability or want to report a blocker, state it clearly in this line. Do not plan other agents' work.

---

## As a developer (guiding a user to build & run a workflow)

When a user wants to automate a workflow with Bobber, walk them through these 4 steps:

### Step 1: Clarify the workflow & instance boundaries (`sop.md`)

Help the user answer:
- **One instance or multiple?** Each instance should focus on one coherent job (because router/super read the most recent 100 messages in that instance). If they have separate domains—or a shared `im` gateway that filters incoming messages and forwards them—split into separate instances.
- **How does work start?** Manual trigger (`bobber emit` / frontend `bobber.send`) or automated (`interval`, `cron`, `webhook`, `watch`)?
- **When does a round end?** Define clear `stop` conditions. If a human needs to be notified (via IM or a custom frontend notification table), state explicitly in `sop.md` which agent sends the notification before stopping.

Scaffold the directory with `bobber init <dir>`, then write `sop.md` in short, concrete natural language (the router reads it on every event).

### Step 2: Define roles & data storage (`agent-<role>.md`)

Create one `agent-<role>.md` per role. The **first line** must be a one-sentence summary (the router only sees this first line; agents only see their own role file, not `sop.md`).

In each role file, specify:
- What the role is responsible for.
- Which **custom business tables** it creates (`CREATE TABLE IF NOT EXISTS ...`) and writes via `bobber sql`.
- When to store large outputs/binaries via `bobber file put`.
- Whether it needs to register triggers (`bobber trigger add`) or forward work to another instance (`bobber ls --json` + `bobber emit --instance <target>`).

### Step 3: Design the frontend dashboard (optional, `index.html`)

Ask the user what they want to see on the page (e.g. task board, results table, notification feed, internal `messages` log, or a manual trigger form). Build `index.html` in the SOP directory using the injected `window.bobber` bridge:

- `await bobber.ready` — wait for the WebSocket connection
- `await bobber.sql(sql, params)` — returns `{rows}` for reads, `{changes, tables}` for writes (built-in tables are read-only)
- `await bobber.send(text)` — send a new event to the daemon (`user:fe`)
- `bobber.on("table", ({tables}) => ...)` — fires on any table write so the UI refreshes live
- `bobber.fileUrl(name)` — URL for a file stored via `bobber file put`

### Step 4: Start, wire triggers & debug with CLI

Use the right command for each stage:

- **Create & start**:
  ```bash
  bobber create my-flow --sop ./my-flow [--cmd "agy acp"] [--cwd ~/code/repo] [--port 7801]
  bobber up my-flow                 # prints the frontend URL: http://127.0.0.1:<port>
  ```
- **Attach dynamic triggers** (triggers are never declared in SOP files):
  ```bash
  bobber trigger add <name> --type interval --every 5m --command "<cmd>" --instance my-flow
  bobber trigger add <name> --type cron --expr "*/5 * * * *" [--text "<text>"] --instance my-flow
  bobber trigger add <name> --type webhook --path <p> --instance my-flow
  bobber trigger add <name> --type watch --path <file-or-dir> --instance my-flow
  bobber trigger rm <name> --instance my-flow
  ```
- **Test & inspect**:
  ```bash
  bobber emit "review PR #12" --instance my-flow
  bobber sql 'SELECT id, "from", "to", summary, reason FROM messages ORDER BY id DESC LIMIT 20' --instance my-flow
  bobber log --instance my-flow [-f]
  bobber log --agent worker-1 --instance my-flow
  bobber ls [--json]
  ```
- **Update & manage**:
  ```bash
  bobber reload my-flow             # after editing SOP files
  bobber agent add --profile <role> [--name <n>] [--cmd <cmd>] [--cwd <dir>] --instance my-flow
  bobber agent retire <name> --instance my-flow
  bobber down my-flow | rm my-flow
  ```

**Model config**: router and super use OpenAI-compatible chat endpoints configured in `~/.bobber/.env` (or shell env):
`BOBBER_ROUTER_URL`, `BOBBER_ROUTER_KEY`, `BOBBER_ROUTER_MODEL` (lightweight) and `BOBBER_SUPER_URL`, `BOBBER_SUPER_KEY`, `BOBBER_SUPER_MODEL` (strong).

### Built-in tables (read-only via `sql`)

- **`messages`** (`id, ts, from, to, content, summary, reason`):
  - `from`: `trigger:<name>` / `user:fe` / `user:cli` / `instance:<name>` / `agent:<name>` / `router` / `super`
  - `to`: `router` / `super` / `agent:<name>` / `stop`
  - Each dispatch round ends at `stop`; router and super read the most recent 100 messages.
- **`agents`**: `name, profile, cmd, cwd, status, created_by, created_at, last_active_at`
- **`triggers`**: `name, type, spec, created_by, enabled, last_fired_at`
