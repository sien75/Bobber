// Files written by `bobber init <dir>`: a minimal, editable blueprint dir.
export const TEMPLATE: Record<string, string> = {
  "README.md": `# <App Name>

> One-sentence summary of what this Bobber blueprint does.

## Prerequisites

Check these dependencies before running \`bobber create\` / \`bobber up\`:

| Category | Requirement | Verify / Setup |
|---|---|---|
| **Environment** | OS / runtime (e.g. macOS, Python 3.10+, Bun) | \`uname -s && bun --version\` |
| **CLI Tools** | Required CLIs (e.g. \`agy\`, \`gh\`, \`jq\`) | \`which agy\` |
| **Auth & Permissions** | Required logins, OAuth scopes, API keys / env vars | e.g. \`gh auth status\` |
| **Instance Config** | Files to fill in \`~/.bobber/instances/<name>/config/\` | Copy/edit from \`config.example/\` |
| **Related Instances / Skills** | Other Bobber instances or skills (if any) | \`bobber ls\` |

## Quick Start

\`\`\`bash
bobber create --blueprint .
bobber up <instance-name>
\`\`\`
`,
  "router.md": `Router dispatcher rules for this app: route inbound events to the worker and stop when done.

## Who you are
You are the router (dispatcher) for this instance. You only decide the next hop; you do not do the worker's job or write SQL.

## What you do
Check \`# Current run\` first, then pick ONE target:
1. If the latest message in \`# Current run\` is a new inbound event (\`user:*\`, \`trigger:*\`, or \`instance:*\` → \`router\`):
   - If an active \`worker\` agent is already running, reuse it by name (e.g. \`worker-1\`).
   - Otherwise, output \`new:worker\`.
2. If the latest message in \`# Current run\` is \`agent:worker-* → router\`:
   - Output \`stop\`. Do not re-dispatch just to confirm or stand by.
3. If unsure, or agent/trigger/group changes are needed:
   - Output \`super\`.

## Examples
- Inbound \`user:cli → router\` with \`worker-1\` running → \`worker-1\`
- Inbound \`trigger:stream → router\` with no running worker → \`new:worker\`
- \`agent:worker-1 → router\` replied with summary → \`stop\`
`,
  "super.md": `# Supervisor Rules

Use this file to define supervisor policies:
- When \`router\` escalates an unhandled or ambiguous inbound event, decide whether to \`stop\` (ignore noise), \`bubble\` (stage a pending item with \`bubble_title\` and Top-3 \`candidates\` for human confirmation), or dispatch directly to an active agent/group.
- When a group completes or should be cleaned up, use \`retire_group\`.
`,
  "agents/worker.md": `General worker: handles one inbound event end to end and records the outcome in \`results\`.

## Who you are
You are a worker agent in a Bobber app. Handle the inbound event passed in your turn prompt.

## What you do
1. Inspect the inbound event (query \`messages\` via \`bobber sql\` if you need surrounding context).
2. Complete the requested task.
3. Persist the outcome in the \`results\` table (read existing rows first if deduplicating or merging):
   \`\`\`bash
   bobber sql "CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, request TEXT, result TEXT, created_at TEXT)"
   bobber sql "INSERT INTO results (request, result, created_at) VALUES (?, ?, datetime('now'))" --params '["...","..."]'
   \`\`\`
4. Store large outputs (logs, long reports, binaries) via \`bobber file put <path>\` and save the returned filename in the row.

## Your output
Always reply in a two-part \`content + summary\` structure: put your detailed output in the body (\`content\`), and end with one concise line (<= 100 chars) for \`summary\`:
\`[summary] <what you did and stored>; <questions or blockers if any>\`

## Examples
- Handled request and inserted row #4 into \`results\` → \`[summary] recorded result #4 in results; none\`
`,
  "index.html": `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Bobber</title>
  <style>
    body { font: 14px/1.5 system-ui, sans-serif; margin: 24px; max-width: 1120px; }
    h2 { margin-top: 28px; }
    table { border-collapse: collapse; width: 100%; table-layout: fixed; }
    td, th { border-bottom: 1px solid #ddd; padding: 6px 8px; text-align: left; vertical-align: top; word-break: break-word; }
    input { width: 70%; padding: 6px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #555; }
  </style>
</head>
<body>
  <h1>Bobber</h1>
  <form id="send"><input id="text" placeholder="Send a request to the router" /> <button>Send</button></form>

  <h2>Results</h2>
  <table id="results"></table>

  <h2>Messages</h2>
  <table id="messages"></table>

<script>
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

async function render() {
  try {
    const r = await bobber.sql("SELECT * FROM results ORDER BY id DESC LIMIT 50");
    document.getElementById("results").innerHTML = "<tr><th>request</th><th>result</th><th>created_at</th></tr>" +
      r.rows.map((x) => \`<tr><td>\${esc(x.request)}</td><td>\${esc(x.result)}</td><td class="mono">\${esc(x.created_at)}</td></tr>\`).join("");
  } catch {
    document.getElementById("results").innerHTML = "<tr><td><i>no results table yet</i></td></tr>";
  }

  const msgs = await bobber.sql('SELECT id, run_id, group_id, ts, "from", "to", summary, content, reason FROM messages ORDER BY id DESC LIMIT 100');
  document.getElementById("messages").innerHTML = "<tr><th style='width:120px'>run</th><th style='width:180px'>from → to</th><th>text</th><th style='width:220px'>reason</th></tr>" +
    msgs.rows.map((m) => \`<tr><td class="mono">#\${esc(m.run_id ?? m.id)}\${m.group_id ? " [" + esc(m.group_id) + "]" : ""}</td><td class="mono">\${esc(m.from)} → \${esc(m.to)}</td>
      <td>\${esc(m.summary || m.content)}</td><td class="mono">\${esc(m.reason)}</td></tr>\`).join("");
}

let timer = null;
function scheduleRender() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; render(); }, 80);
}

document.getElementById("send").addEventListener("submit", async (e) => {
  e.preventDefault();
  const el = document.getElementById("text");
  if (el.value.trim()) { await bobber.send(el.value); el.value = ""; }
});
bobber.on("table", scheduleRender);
bobber.ready.then(render);
</script>
</body>
</html>
`,
};
