// Files written by `bobber init <dir>`: a minimal, editable SOP dir.
export const TEMPLATE: Record<string, string> = {
  "sop.md": `When a user sends a request, create a worker to handle it.
When the worker finishes, stop.
The worker records each finished request in the \`results\` table (request, result, created_at).
`,
  "agent-worker.md": `General worker: handles one user request end to end.

- Do the task you are given.
- Record the outcome with bobber: create the \`results\` table if it does not exist
  (columns: id INTEGER PRIMARY KEY, request TEXT, result TEXT, created_at TEXT), then insert one row.
- Large outputs (logs, long reports, images) go to a file via \`bobber file put\`; store the returned name in the row.
`,
  "index.html": `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Bobber</title>
  <style>
    body { font: 14px/1.5 system-ui, sans-serif; margin: 24px; max-width: 960px; }
    h2 { margin-top: 28px; }
    table { border-collapse: collapse; width: 100%; }
    td, th { border-bottom: 1px solid #ddd; padding: 4px 8px; text-align: left; vertical-align: top; }
    input { width: 70%; padding: 6px; }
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
    document.getElementById("results").innerHTML = r.rows.map((x) =>
      \`<tr><td>\${esc(x.request)}</td><td>\${esc(x.result)}</td><td>\${esc(x.created_at)}</td></tr>\`).join("");
  } catch { document.getElementById("results").innerHTML = "<tr><td><i>no results table yet</i></td></tr>"; }

  const msgs = await bobber.sql('SELECT id, ts, "from", "to", summary, content, reason FROM messages ORDER BY id DESC LIMIT 100');
  document.getElementById("messages").innerHTML = "<tr><th>id</th><th>from → to</th><th>text</th><th>reason</th></tr>" +
    msgs.rows.map((m) => \`<tr><td>\${esc(m.id)}</td><td>\${esc(m.from)} → \${esc(m.to)}</td>
      <td>\${esc(m.summary || m.content)}</td><td>\${esc(m.reason)}</td></tr>\`).join("");
}

document.getElementById("send").addEventListener("submit", async (e) => {
  e.preventDefault();
  const el = document.getElementById("text");
  if (el.value.trim()) { await bobber.send(el.value); el.value = ""; }
});
bobber.on("table", render);
bobber.ready.then(render);
</script>
</body>
</html>
`,
};
