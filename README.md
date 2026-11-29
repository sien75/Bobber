# Bobber

An always-on collaboration runtime for coding agents.

Coding agents (`agy`, `opencode`, etc.) normally wait for one prompt at a time. Bobber lets you define a workflow in plain language (**SOP**), then runs a lightweight **daemon** that listens for events, routes tasks between agents, and stores everything in SQLite.

---

## Install

Supports macOS and Linux (including WSL2).

Copy this prompt to your coding agent (Claude Code, opencode, agy, etc.):

```text
Please install Bobber for me. Bobber repo: https://github.com/sien75/Bobber

Steps:
1. Check the OS first: Bobber only supports macOS and Linux (including WSL2). If this is native Windows or another unsupported OS, stop immediately and tell me.
2. Clone this repo to /tmp/Bobber.
3. Check if Bun is installed (bun --version). If Bun is not installed, ask me whether to install it before running: curl -fsSL https://bun.sh/install | bash
4. In the repo's cli directory run: bun install && bun link
5. Make sure ~/.bun/bin is on PATH, and that running bobber --version prints a version.
6. Copy skills/bobber from the repo into my agent's skills dir (e.g. ~/.agents/skills/bobber or ~/.claude/skills/bobber).
7. Create ~/.bobber/.env (if it exists, only fill in missing keys) with placeholder entries for BOBBER_ROUTER_URL, BOBBER_ROUTER_KEY, BOBBER_ROUTER_MODEL, BOBBER_SUPER_URL, BOBBER_SUPER_KEY, and BOBBER_SUPER_MODEL. Tell me briefly in plain language that Bobber requires two OpenAI-compatible models (a fast/cheap model for daily routing and a strong model for complex decisions; both are required and can share the same URL and key), and remind me to open ~/.bobber/.env to fill them in instead of pasting keys in chat.
8. In the repo's cli directory run bun test and confirm everything passes.
9. Tell me the install result and which directories the skill was installed into.
```

---

## Quick start

Just talk to your coding agent (e.g. `agy`, `opencode`, Claude Code) in plain language—it will read the `bobber` skill and set everything up for you:

```text
Help me build a Bobber workflow in ./my-flow:
when I send a repo path or PR link, review the code, write the summary into a table,
and show the results on a simple web page. Then start it for me.
```

Once it's running, you can also tell your agent:

```text
Send a test request to my-flow, check the status, and show me the frontend URL.
```

---

## How it works

![Bobber Architecture](plans/architecture.jpg)

1. **SOP defines the workflow**: write `sop.md` (flow rules) and `agent-<role>.md` (role instructions) in plain natural language.
2. **Events enter the daemon**: triggers (`interval`, `cron`, `webhook`, `watch`), frontend WebSocket messages, or cross-instance `bobber emit`.
3. **Two-tier routing (`Router & Super`)**: **Router** (fast model) decides which agent handles the next step; if unsure, it escalates to **Super** (strong model). A round ends at `stop`.
4. **Off-the-shelf agents do the work**: the daemon invokes `agy acp` / `opencode acp` over ACP. Built-in tables (`agents`, `messages`, `triggers`) are managed by the daemon; custom business tables & `files/` are written by agents and read live by your `index.html` frontend via `window.bobber`.

中文版：[README-zh.md](README-zh.md)
