# Bobber

An always-on collaboration runtime for coding agents.

Coding agents (`agy`, `opencode`, etc.) normally wait for one prompt at a time. Bobber lets you define a workflow in plain language (**SOP**), then runs a lightweight **daemon** that listens for events, routes tasks between agents, and stores everything in SQLite.

---

## Install

### Option 1: Let your coding agent install it (recommended)

Copy this prompt to your coding agent (Claude Code, opencode, agy, etc.):

```text
Please install Bobber for me. Bobber repo: https://github.com/sien75/Bobber

Steps:
1. Clone it to ~/GithubCode/Bobber (or use the local repo if already cloned).
2. Make sure Bun is installed (bun --version). If not, run: curl -fsSL https://bun.sh/install | bash
3. In the repo's cli directory run: bun install && bun link
4. Make sure ~/.bun/bin is on PATH, and that running bobber --version prints a version.
5. Copy skills/bobber from the repo into my agent's skills dir (e.g. ~/.agents/skills/bobber or ~/.claude/skills/bobber).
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
git clone https://github.com/sien75/Bobber ~/GithubCode/Bobber
cd ~/GithubCode/Bobber/cli
bun install && bun link          # installs global `bobber` command
bobber --version
```

Copy `skills/bobber` into your agent's skills directory (e.g. `~/.agents/skills/bobber` or `~/.claude/skills/bobber`).

Configure **router** (lightweight model) and **super** (strong model) in `~/.bobber/.env` using any OpenAI-compatible endpoint:

```bash
BOBBER_ROUTER_URL=https://api.openai.com/v1
BOBBER_ROUTER_KEY=sk-...
BOBBER_ROUTER_MODEL=<flash-class model>

BOBBER_SUPER_URL=https://api.openai.com/v1
BOBBER_SUPER_KEY=sk-...
BOBBER_SUPER_MODEL=<strong model>
```

---

## How it works

![Bobber Architecture](plans/architecture.jpg)

1. **SOP defines the workflow**: write `sop.md` (flow rules) and `agent-<role>.md` (role instructions) in plain natural language.
2. **Events enter the daemon**: triggers (`interval`, `cron`, `webhook`, `watch`), frontend WebSocket messages, or cross-instance `bobber emit`.
3. **Two-tier routing (`Router & Super`)**: **Router** (fast model) decides which agent handles the next step; if unsure, it escalates to **Super** (strong model). A round ends at `stop`.
4. **Off-the-shelf agents do the work**: the daemon invokes `agy acp` / `opencode acp` over ACP. Built-in tables (`agents`, `messages`, `triggers`) are managed by the daemon; custom business tables & `files/` are written by agents and read live by your `index.html` frontend via `window.bobber`.

---

## Quick start

```bash
bobber init ./my-flow                  # scaffold sop.md, agent-worker.md, index.html
bobber create my-flow --sop ./my-flow  # create an instance (defaults to "agy acp")
bobber up my-flow                      # start daemon & print frontend URL
bobber emit "summarize the README" --instance my-flow
bobber down my-flow
```

For full design notes and CLI details, see [skills/bobber/SKILL.md](skills/bobber/SKILL.md) and [plans/bobber-plan.md](plans/bobber-plan.md).

中文版：[README-zh.md](README-zh.md)
