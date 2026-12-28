# Bobber

中文版：[README-zh.md](README-zh.md)

**Turn your coding agent into an always-on app—no babysitting, no digging through chat logs.**

Today's AI agents are powerful, yet working with them still wears you down in two ways:
- **The mental load of driving every step**: agents sit idle until you prompt them. Remembering when to trigger work, what to hand off next, and whether something stalled turns you into a full-time dispatcher.
- **The cognitive cost of context switching**: juggling tasks across separate terminals and long chat threads forces you to jump between windows, scroll transcripts, rebuild state in your head, or end up asking the agent, *"Wait, where did we leave off?"*

Tell your coding agent something like *"watch my PRs, review each one, and give me a board for the results"*. Bobber turns that into an always-on app built to remove both burdens:

### 1. Event-driven—runs without you nudging it
Events such as cron schedules, webhooks, file changes, and streams wake up off-the-shelf ACP agents (`agy`, `opencode`, …) and route each step automatically, so you don't have to prompt them yourself. The runtime monitor lets you replay every routing decision and every agent conversation.

### 2. Structured results—glance at a board instead of chat logs
Agents write structured output into the app's own SQLite tables, and your custom `views/index.html` dashboard renders them live. Status and decisions live in one view—no scrolling through chat transcripts to piece together what happened.

An app is a plain-language blueprint (`groups/<kind>/router.md` + `groups/<kind>/roles/<role>.md` + `groups/<kind>/views/index.html`), written by your coding agent through the Bobber skill and run as a local daemon.

---

## Install

**Requirements:**
- **OS**: macOS or Linux (including WSL2)
- **Runtime**: [Bun](https://bun.sh)
- **Background worker agent**: at least one ACP-capable agent (`agy`, `opencode`, etc.)—distinct from whichever coding agent (Claude Code, `agy`, `opencode`, etc.) you use to install or author blueprints
- **Router model (optional)**: configure `BOBBER_ROUTER_*` in `~/.bobber/.env` (a System-1 decision model `jev`/`google`, or an OpenAI-compatible chat model). If unset, each group uses its deterministic `fallback` rule.

Copy this prompt to your coding agent (Claude Code, opencode, agy, etc.):

```text
Please install or upgrade Bobber for me. Bobber repo: https://github.com/sien75/Bobber

Steps:
1. Check the OS first: Bobber only supports macOS and Linux (including WSL2). If this is native Windows or another unsupported OS, stop immediately and tell me.
2. Clone this repo to ~/.bobber/src (or `git pull` if it already exists).
3. Check if `bobber --version` is already installed locally and compare it with `version` in `~/.bobber/src/cli/package.json`. If the local version is already the same or newer, skip reinstalling and tell me it is up to date. Otherwise, proceed to install or upgrade.
4. Check if Bun is installed (bun --version). If Bun is not installed, ask me whether to install it before running: curl -fsSL https://bun.sh/install | bash
5. In ~/.bobber/src/cli run: bun install && bun link
6. Make sure ~/.bun/bin is on PATH, and that running `bobber --version` matches `~/.bobber/src/cli/package.json`.
7. Copy skills/bobber from ~/.bobber/src into my agent's skills dir (e.g. ~/.agents/skills/bobber or ~/.claude/skills/bobber), overwriting if upgrading.
8. Create ~/.bobber/.env (if it exists, only fill in missing keys) with placeholder entries for BOBBER_ROUTER_URL, BOBBER_ROUTER_KEY, BOBBER_ROUTER_MODEL, and BOBBER_ROUTER_PROTOCOL. Tell me briefly in plain language that BOBBER_ROUTER_* is optional: it can be a System-1 decision model (set BOBBER_ROUTER_PROTOCOL to jev or google) or an OpenAI-compatible chat model (openai); if left empty, each group routes deterministically via its fallback rules. Remind me to open ~/.bobber/.env to fill them in instead of pasting keys in chat.
9. In ~/.bobber/src/cli run bun test and confirm everything passes.
10. Tell me the install/upgrade result, the active version, and which directories the skill was installed into.
```

<details>
<summary>Manual install</summary>

```bash
git clone https://github.com/sien75/Bobber ~/.bobber/src
cd ~/.bobber/src/cli && bun install && bun link
mkdir -p ~/.agents/skills && cp -r ~/.bobber/src/skills/bobber ~/.agents/skills/bobber

cat <<'EOF' > ~/.bobber/.env
BOBBER_ROUTER_URL=
BOBBER_ROUTER_KEY=
BOBBER_ROUTER_MODEL=
BOBBER_ROUTER_PROTOCOL=
EOF
```

Make sure `~/.bun/bin` is on your `PATH`, then fill in `~/.bobber/.env` and verify with `bobber --version`.

</details>

---

## Quick start

Just talk to your coding agent (e.g. `agy`, `opencode`, Claude Code) in plain language—it will read the `bobber` skill and set everything up for you:

```text
Help me build a Bobber app blueprint in ./my-app:
when I send a repo path or PR link, review the code, write the summary into a table,
and show the results on a simple web page. Then start an instance for me.
```

Once it's running, you can also tell your agent:

```text
Send a test request to my-app, check the status, and show me the frontend URL.
```

### Useful commands

On group pages, switching between Workspace and Token Usage changes only the left pane. Bobber chat keeps its width and stays open or closed on the right. Use the toolbar to toggle chat. Drag the divider to resize chat from 400px to 40% of the page width. The browser remembers your preferred width. Below 1000px, chat starts closed and opens over the active tab without resizing it. Press Enter to send to the current Bobber group, or Shift+Enter for a new line. Messages follow the group's routing rules.

Type `@` in chat to see all roles in the current group. Keep typing to filter the list. Click a role or use the arrow keys and press Enter or Tab to insert it. Press Esc to dismiss the list.

The unified gateway defaults to `http://127.0.0.1:7500` for your app dashboards and runtime monitor.

| Command | Purpose |
|---|---|
| `bobber ls` | List instances, status, and dashboard URLs |
| `bobber up \| down \| reload <name>` | Start, stop, or reload an instance |
| `bobber emit "<text>" --instance <name>` | Send an event to an instance |
| `bobber emit "<text>" --group <id> --to <role> --instance <name>` | Dispatch one turn to an agent role in an existing, unarchived group without model routing. Returns the queued message ID, not a completion receipt. |
| `bobber emit --group <id> --to <role> --route-after --instance <name> -- "<text>"` | Choose the first role, then resume group routing in the same run. The first turn counts toward `max_turns`. Further handoffs require a working router model. If routing fails, the run stops after the agent reply. |
| `bobber sql "<query>" --instance <name>` | Query or update business tables directly |
| `bobber log --instance <name>` | Inspect recent trigger and agent logs |

Set `default_folder: Reviews` in the frontmatter of `groups/<kind>/router.md` to group new work by kind. When you select that kind in the hub or use `bobber group create "<title>" --kind <kind>`, Bobber reuses the named folder or creates it if missing. An explicit folder takes precedence. Existing groups keep their locations.

Keep each blueprint view in one HTML file with its own inline scripts and styles. Bobber provides the shared browser code. Hub chat formats incoming messages and meeting notes automatically. In a view, use `const chat = await bobber.chat()` to parse rows with `chat.messagesFor(row)` and render links and image previews with `chat.renderBody(text)`. Use `const mermaid = await bobber.mermaid()` to load the bundled diagram renderer locally on demand.

---

## How it works

![Bobber Architecture](plans/architecture-en.jpg)

1. **Blueprint defines the app**: write `groups/<kind>/router.md` (routing rules + frontmatter `default`/`inbound`/`fallback`/`user_role`), `groups/<kind>/roles/<role>.md` (role instructions), and `groups/<kind>/views/index.html` (live group UI) in plain natural language.
2. **Events enter the daemon instance**: triggers (`stream`, `interval`, `cron`, `webhook`, `watch`) or cross-instance `bobber emit`.
3. **Group-isolated routing**: each group resolves its `kind` (`groups/<kind>/router.md`) and routes only among that kind's roles, with deterministic `fallback` when uncertain or unconfigured. A round ends at `stop` or `user`. If initial routing fails, lacks confidence, or has no model, only a valid group role in `fallback` receives the message. An omitted or unknown fallback ends the run. See `messages.reason` for the cause. Explicit `--to` still dispatches.
4. **Off-the-shelf agents do the work**: the daemon invokes `agy acp` / `opencode acp` over ACP. Blueprints stay static (with optional `knowledge.example/`), while each instance in `~/.bobber/instances/<name>/` keeps a clean 4-part layout (`config.json`, `knowledge/`, `workspace/`, and `storage/` for SQLite, `daemon.pid`, `state/`, `logs/`, and `files/`), read live by your blueprint's `views/index.html` frontend via `window.bobber`.

### Schedule from the last successful run

```sh
bobber trigger add daily-review --type interval --every 24h --check-every 1h --group inbox --to reviewer --text "Review new items"
```

With `--check-every`, the daemon checks on registration, startup, reload and each polling tick without calling a model. The first run is due immediately. After that, `--every` measures time from `triggers.last_success_at`. Missed periods produce one run. Pending work blocks duplicates and failures retry at the next check. Without `--check-every`, the first tick still waits for `--every`.

For `interval`, choose either `--text` or `--command`. A checked command that exits successfully with no event counts as complete. When a message is emitted, success requires a completed agent turn. Start a failed task reply with `[error]` to request a retry. Any trigger can use `--group <id> --to <role>` for one direct turn in an existing active group, bypassing the router.

### ACP sessions

In an instance’s `config.json`, `maxSessionTurns` defaults to `0` (no turn limit). A role can override it, including with an explicit `0`. For example, merge these settings into the existing configuration to rotate only the classifier after 40 completed turns.

```json
{
  "maxSessionTurns": 0,
  "agentProfiles": { "classifier": { "maxSessionTurns": 40 } }
}
```

Run `bobber reload <name>` after editing. Each agent keeps its own session ID and turn count in SQLite. On the next task after a restart, Bobber tries `session/resume` or `session/load` when supported. The harness stores the conversation. If the session is unavailable, the turn limit is reached, or the role instructions, injected context or runner settings change, Bobber starts a fresh session with the current instructions. Retiring an agent clears its saved session reference. The router’s `max_turns` limits a single run independently.

## Group directories and reusable views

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
