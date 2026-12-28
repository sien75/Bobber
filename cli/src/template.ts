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
| **Instance Knowledge** | Files to fill in \`~/.bobber/instances/<name>/knowledge/\` | Copy/edit from \`knowledge.example/\` |
| **Related Instances / Skills** | Other Bobber instances or skills (if any) | \`bobber ls\` |

## Quick Start

\`\`\`bash
bobber create --blueprint .
bobber up <instance-name>
\`\`\`
`,
  "inbox/views/index.html": `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Inbox</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; display: grid; grid-template-columns: clamp(130px, 24%, 280px) 1fr;
      height: 100dvh; font: 14px/1.5 system-ui, sans-serif; color: #0f172a; }
    nav, main { min-width: 0; overflow: auto; padding: 12px 16px; }
    nav { border-right: 1px solid #e2e8f0; }
    main { background: #f5f6f8; overflow-wrap: anywhere; }
    button { display: block; width: 100%; padding: 5px 0; border: 0; text-align: left;
      background: none; font: inherit; color: inherit; cursor: pointer; overflow: hidden;
      white-space: nowrap; text-overflow: ellipsis; }
    a, button:hover, button[aria-current=true] { color: #2563eb; text-decoration: none; }
    small { display: block; color: #64748b; margin: 12px 0 4px; }
    p { width: fit-content; padding: 8px 12px; margin: 4px 0 16px; background: white; white-space: pre-wrap; }
  </style>
</head>
<body>
  <nav aria-label="分组"></nav>
  <main></main>
  <script type="module">
    const nav = document.querySelector("nav"), main = document.querySelector("main");
    const instance = location.pathname.match(/^\\/instance\\/([^/]+)\\//)?.[1];
    const key = "bobber:inbox:" + location.pathname;
    let selected = sessionStorage.getItem(key), request = 0;
    function add(parent, tag, text) {
      const node = document.createElement(tag);
      node.textContent = text;
      parent.append(node);
      return node;
    }
    async function render() {
      const id = ++request;
      const [folders, groups] = await Promise.all([
        bobber.sql("SELECT id, name FROM folders ORDER BY sort_order, updated_at"),
        bobber.sql("SELECT id, title, folder_id, tag FROM groups WHERE archived = 0 AND id NOT GLOB '__bubble_*' ORDER BY sort_order, rowid")
      ]);
      if (id !== request) return;
      const group = groups.rows.find(g => g.id === selected) || groups.rows[0];
      selected = group?.id;
      nav.replaceChildren();
      for (const f of [...folders.rows, { id: null, name: "未分类" }]) {
        const items = groups.rows.filter(g => g.folder_id === f.id);
        if (!f.id && !items.length) continue;
        const label = add(nav, "small", f.name);
        if (f.id) label.dataset.bobberFolder = f.id;
        for (const g of items) {
          const button = add(nav, "button", g.title || g.id);
          button.dataset.bobberGroup = g.id;
          if (g.tag) button.dataset.bobberTag = g.tag;
          button.setAttribute("aria-current", String(g === group));
          button.onclick = () => { selected = g.id; sessionStorage.setItem(key, selected); render(); };
        }
      }
      if (!group) { main.textContent = "暂无分组"; return; }
      const { rows } = await bobber.sql('SELECT ts, "from" AS sender, content FROM messages WHERE group_id = ? ORDER BY id DESC LIMIT 100', [group.id]);
      if (id !== request) return;
      main.replaceChildren();
      if (instance) {
        const link = add(main, "a", (group.title || group.id) + " ↗");
        link.href = "/group/" + instance + "/" + encodeURIComponent(group.id);
        link.target = "_top";
      }
      if (!rows.length) add(main, "small", "暂无消息");
      for (const m of rows) {
        add(main, "small", m.sender + " · " + m.ts);
        add(main, "p", m.content);
      }
    }
    await bobber.ready;
    let timer;
    bobber.on("table", ({ tables }) => {
      if (tables.some(t => ["groups", "folders", "messages"].includes(t))) {
        clearTimeout(timer);
        timer = setTimeout(render, 100);
      }
    });
    render();
  </script>
</body>
</html>
`,
  "groups/default/router.md": `---
inbound: true
user_role: user
fallback: worker
max_turns: 4
---
# Group Rules
Route inbound events to \`worker\`; hand off to \`user\` when \`worker\` replies.

1. New inbound event (\`user:*\`, \`trigger:*\`, or \`instance:*\`) → \`worker\`.
2. \`@worker\` replied to \`@user\` → \`user\`.
3. \`@worker\` finished silently → \`stop\`.
`,
  "groups/default/tables/results.sql": `CREATE TABLE IF NOT EXISTS results (
  id INTEGER PRIMARY KEY, request TEXT, result TEXT, created_at TEXT
);
`,
  "groups/default/roles/worker.md": `General worker: handles one inbound event end to end and records the outcome in \`results\`.

## Who you are
You are \`@worker\` in a Bobber app. Handle the inbound event passed in your turn prompt.

## What you do
1. Inspect the inbound event (query \`messages\` via \`bobber sql\` if you need surrounding context).
2. Complete the requested task.
3. Persist the outcome in the \`results\` table (read existing rows first if deduplicating or merging):
   \`\`\`bash
   bobber sql "INSERT INTO results (request, result, created_at) VALUES (?, ?, datetime('now'))" --params '["...","..."]'
   \`\`\`
4. Store large outputs (logs, long reports, binaries) via \`bobber file put <path>\` and save the returned filename in the row.
5. Reply concisely to \`@user\` summarizing what you did and stored.
`,
  "groups/default/views/index.html": `<!doctype html>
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
