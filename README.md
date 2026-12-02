# Bobber

中文版：[README-zh.md](README-zh.md)

An always-on multi-agent app runtime for coding agents—combining **autonomous background execution** with **custom live UI display**.

Coding agents (`agy`, `opencode`, etc.) normally wait for one prompt at a time. Bobber lets you define an **app** with a **blueprint** (`sop.md` + `agent-*.md` + `index.html`), then runs a lightweight **daemon** instance that listens for events, routes tasks between agents, stores everything in SQLite, and serves a read-only custom `index.html` dashboard (plus a unified gateway and runtime monitor) backed by live data.

---

## Install

Supports macOS and Linux (including WSL2).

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
8. Create ~/.bobber/.env (if it exists, only fill in missing keys) with placeholder entries for BOBBER_ROUTER_URL, BOBBER_ROUTER_KEY, BOBBER_ROUTER_MODEL, BOBBER_SUPER_URL, BOBBER_SUPER_KEY, and BOBBER_SUPER_MODEL. Tell me briefly in plain language that Bobber requires two OpenAI-compatible models (a fast/cheap model for daily routing and a strong model for complex decisions; both are required and can share the same URL and key), and remind me to open ~/.bobber/.env to fill them in instead of pasting keys in chat.
9. In ~/.bobber/src/cli run bun test and confirm everything passes.
10. Tell me the install/upgrade result, the active version, and which directories the skill was installed into.
```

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

---

## How it works

![Bobber Architecture](plans/architecture-en.jpg)

1. **Blueprint defines the app**: write `sop.md` (router rules), `agent-<role>.md` (role instructions), and `index.html` (read-only live UI) in plain natural language.
2. **Events enter the daemon instance**: triggers (`stream`, `interval`, `cron`, `webhook`, `watch`) or cross-instance `bobber emit`.
3. **Two-tier routing (`Router & Super`)**: **Router** (fast model) decides which agent handles the next step; if unsure, it escalates to **Super** (strong model). A round ends at `stop`.
4. **Off-the-shelf agents do the work**: the daemon invokes `agy acp` / `opencode acp` over ACP. Blueprints stay static (with optional `config.example/`), while per-instance `config/`, `state/`, `files/`, SQLite, and logs live in `~/.bobber/instances/<name>/` and are read live by your blueprint's `index.html` frontend via `window.bobber`.
