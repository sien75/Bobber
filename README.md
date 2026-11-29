# Bobber

An always-on collaboration runtime for coding agents.

Coding agents (`agy`, `opencode`, etc.) normally wait for you to ask one question at a time. Bobber lets you write a workflow in plain language (**SOP**), then runs a lightweight **daemon** that watches for events, routes tasks between agents, and stores everything in SQLite.

![Bobber Architecture](plans/architecture.jpg)

## How it works

1. **You define an SOP**: plain-text workflow rules (`sop.md`) and role descriptions (`agent-<role>.md`).
2. **Events come in**: from triggers (cron, interval, webhook, file watch), the frontend, or an agent finishing a task.
3. **Two-tier routing**: a fast, cheap **router** model decides who goes next. If it isn't sure, it escalates to a stronger **super** model. When a round finishes (or hits a limit), it ends at **`stop`**. If your SOP wants to notify a human (via IM or a custom frontend table), an agent handles that before stopping.
4. **Off-the-shelf agents do the work**: the daemon invokes `agy acp` / `opencode acp` over ACP. Everything is saved to SQLite, and your frontend or IM adapter reads the tables directly.

For the full design, see [plans/bobber-plan.md](plans/bobber-plan.md).

```text
cli/       bobber CLI + daemon (Bun + TypeScript + SQLite)
skills/    bobber skill, copied into each agent's skills directory on install
plans/     design docs and architecture diagram
```

---

## Install

### Option 1: Let your coding agent install it (recommended)

Copy this prompt to your coding agent (Claude Code, opencode, agy, etc.), replacing the first line's path with this repo's local path or git URL:

```text
Please install Bobber for me. Bobber repo: <this repo's local path or git address>

Steps:
1. If a git address is given, clone it to ~/GithubCode/Bobber first; if a local path is given, use it directly.
2. Make sure Bun is installed (bun --version). If not, run: curl -fsSL https://bun.sh/install | bash
3. In the repo's cli directory run: bun install && bun link
4. Make sure ~/.bun/bin is on PATH, and that running bobber --version prints a version.
5. Copy skills/bobber from this repo into your agent's skills dir (e.g. ~/.agents/skills/bobber or ~/.claude/skills/bobber).
6. Create ~/.bobber/.env (if it exists, only fill in the missing entries) with the content below, then ask me for the address, key and model names to fill in:
   BOBBER_ROUTER_URL=      # base URL of an OpenAI-compatible endpoint, e.g. https://api.openai.com/v1
   BOBBER_ROUTER_KEY=
   BOBBER_ROUTER_MODEL=    # lightweight (flash-class) model
   BOBBER_SUPER_URL=
   BOBBER_SUPER_KEY=
   BOBBER_SUPER_MODEL=     # strong model
7. In the repo's cli directory run bun test and confirm everything passes.
8. Tell me the install result and which directories the skill was installed into.
```

### Option 2: Manual install

```bash
cd <Bobber repo>/cli
bun install && bun link          # installs global `bobber` command (linked to ~/.bun/bin)
bobber --version
```

If you want your coding agent to read the Bobber skill, copy `skills/bobber` into its skills directory (e.g. `~/.agents/skills/bobber` or `~/.claude/skills/bobber`).

### Configure models

Both **router** and **super** use an **OpenAI-compatible chat completions** endpoint (`POST {URL}/chat/completions`). Put the config in `~/.bobber/.env` or in the shell environment where you run `bobber up` (shell env vars take precedence):

```bash
BOBBER_ROUTER_URL=https://api.openai.com/v1
BOBBER_ROUTER_KEY=sk-...
BOBBER_ROUTER_MODEL=<flash-class model>

BOBBER_SUPER_URL=https://api.openai.com/v1
BOBBER_SUPER_KEY=sk-...
BOBBER_SUPER_MODEL=<strong model>
```

---

## Quick start

```bash
# 1. Scaffold an SOP directory (creates sop.md, agent-worker.md, index.html)
bobber init ./my-flow

# 2. Create an instance (defaults to "agy acp"; override with --cmd / --cwd)
bobber create my-flow --sop ./my-flow

# 3. Start the daemon (prints the frontend URL: http://127.0.0.1:<port>)
bobber up my-flow

# 4. Send an event and inspect the message log
bobber emit "summarize the README" --instance my-flow
bobber sql 'SELECT "from", "to", summary, reason FROM messages ORDER BY id' --instance my-flow

# 5. Stop the daemon
bobber down my-flow
```

Open the URL printed by `bobber up` to use the `index.html` in your SOP directory (with `window.bobber` injected). The starter page lets you send requests to the daemon, inspect business tables, and watch the internal message stream live.

---

## SOP directory

```text
my-flow/
  sop.md            # workflow rules + storage conventions in plain language (read by router & super)
  agent-<role>.md   # one file per role; first line is a one-sentence summary (an agent only sees its own file)
  index.html        # optional custom frontend
```

- **Triggers** are not declared in SOP files—register them dynamically at runtime with `bobber trigger add` (either a human or an agent can do this).
- **Business tables** are created by agents as described in their role files (`CREATE TABLE IF NOT EXISTS`).
- **Live reload**: after editing SOP files, run `bobber reload <name>` (`sop.md` and role files are also re-read on every dispatch).

---

## CLI reference

```text
# Instance lifecycle
bobber init <dir>
bobber create <name> --sop <dir> [--cmd "agy acp"] [--cwd <dir>] [--port <n>]
bobber ls [--json] | rm <name> | up <name> | down <name> | reload <name>

# Runtime commands (require --instance <name> or BOBBER_INSTANCE, set automatically inside agents)
bobber emit "<text>"                         # send an event to the router
bobber sql "<SQL>" [--params '<json>']       # built-in tables (agents/messages/triggers) are read-only
bobber file put <path>                       # saves as <name>-<hash><ext> and prints the stored name

bobber trigger add <name> --type interval --every 5m --command "<cmd>"
bobber trigger add <name> --type cron --expr "*/5 * * * *" [--text "<text>"]
bobber trigger add <name> --type webhook --path <p>    # POST http://127.0.0.1:<port>/hooks/<p>
bobber trigger add <name> --type watch --path <file-or-dir>
bobber trigger ls | rm <name>

bobber agent add --profile <role> [--name] [--cmd] [--cwd] | ls [--all] | retire <name>
bobber log [--agent <name>] [-f]
```

---

## Data & storage

Each instance stores its runtime state in `~/.bobber/instances/<name>/` (override the root with `BOBBER_HOME`):

```text
config.json     # { sop, port, agentDefaults: { cmd, cwd }, idleRetire: "24h" }
bobber.sqlite   # built-in tables (agents, messages, triggers) + your business tables
files/          # files uploaded via `bobber file put`
logs/           # daemon.log, agent-<name>.log
daemon.pid
```

**`messages` columns**: `id, ts, from, to, content, summary, reason`.
- `to = 'stop'` means the current dispatch round is finished. Router and super read the most recent 100 messages.

---

## Tests

```bash
cd cli
bun test            # unit tests + e2e (real daemon + mock model endpoint + mock ACP agent)
bunx tsc --noEmit
```

---

## Current status & implementation notes (v0.1)

- **Model endpoint**: uses OpenAI-compatible chat completions (if you later swap to a custom Jev format, only `cli/src/llm.ts` needs to change).
- **Routing & safety limits**:
  - **Router** outputs `<agent>`, `new:<role>`, `stop`, or `super`. Invalid targets escalate to **super**.
  - **Super** outputs `<agent>`, `new:<role>`, or `stop`, and can also attach `retire`, `trigger_add`, and `trigger_rm` actions for the daemon to execute. Errors fall back to `stop`.
  - A single dispatch run allows at most **20 hops** and **3 escalations to super** before ending at `stop`.
- **Agent lifecycle**: processes start lazily on first task; role instructions are prepended to the first prompt of each ACP session; each agent handles tasks serially; permission requests are auto-approved; idle agents auto-retire after `idleRetire` (default `24h`).
- **Agent sandbox**: when `BOBBER_AGENT` is set, `sql`/`file`/`trigger`/`agent ls`/`log` are locked to the owning instance (ignoring `--instance`), `ls` and cross-instance `emit --instance <target>` are allowed, and lifecycle/agent-mutation commands (`init/create/rm/up/down/reload` and `agent add/retire`) are blocked.
- **Frontend bridge**: the daemon serves static files from the SOP directory and injects `window.bobber` (`sql`, `send(text)`, `on("table", cb)`, `fileUrl`, `ready`). Any table write emits a `table` event.
- **Startup**: `bobber up` does not emit an initial event automatically; a human or trigger starts the first run.
- **ACP & skills**: `agy acp` and `opencode acp` handshakes are verified on this machine (`agy acp` also completed a full prompt round-trip).
- **Roadmap**: IM (DingTalk) adapter is not built yet—see [plans/dingtalk-adapter.md](plans/dingtalk-adapter.md).

中文版：[README-zh.md](README-zh.md)
