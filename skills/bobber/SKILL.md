---
name: bobber
description: Manage Bobber projects, SQLite data, business files and standalone HTML views with the bobber CLI.
---

# Bobber

Start with `bobber ls` and `bobber status`. Match the blueprint path or project ID. Follow the project's AGENTS.md for data access conventions. Reuse the registered project across sessions.

## Projects

- Run `bobber create <id> [dir]` to create and register a project in one step. Repeating it for the same ID and directory fills in missing templates without overwriting existing files. Skip the separate registration step.
- To register a trusted existing blueprint without adding templates, run `bobber register <id> [dir]`. Both commands require an explicit project ID and default to the current directory. An ID and directory can belong to only one project.
- Run `bobber up` to view the dashboard. Use the URL returned by `bobber ls`. The default dashboard is http://127.0.0.1:7500/. A running server is reused. Use `bobber down` only when stopping the shared server is intended.
- `bobber unregister ID` unregisters while preserving the blueprint and data. Reuse an ID only when the same project's database and files should be retained.
- Keep external listeners and agent execution independent. For DingTalk, the standalone [dws-adapter](https://github.com/sien75/dws-adapter) provides stream, minutes and notify commands. Bobber does not dispatch messages.

## Data and views

- Edit the original tables/*.sql and views/*.html directly. Use repeatable CREATE TABLE/INDEX IF NOT EXISTS definitions. Apply schema migrations explicitly.
- Use `bobber sql ID 'SELECT * FROM tasks WHERE done=?' --params '[0]'`. The CLI accepts one statement and returns rows or change counts. Inspect existing data before edits.
- Use `bobber file ls ID [path]`, `bobber file put ID path < local-file`, `bobber file get ID path > local-file`, and `bobber file rm ID path`. Use relative paths. Preserve binary streams. Use the CLI for all project data.

## HTML views and `window.bobber`

Open the project URL from `bobber ls`. Bobber injects `window.bobber` before scripts run in each HTML view it serves. Opening the HTML file directly skips injection. Keep `views/index.html` standalone. Inline scripts or reference assets under `views/` with relative paths.

Views are read-only. Write project data through the CLI. File paths below are relative to the project's file store. Views can read every regular file there. Keep private material elsewhere and use `textContent` for untrusted text.

| API | Result |
| --- | --- |
| `bobber.id` | Current project ID |
| `await bobber.sql(statement, params = [])` | Array of rows from one read-only SQL statement. Bind values with `?` placeholders. |
| `await bobber.read(path)` | File contents as text |
| `await bobber.json(path)` | Parsed JSON value |
| `bobber.url(path)` | File URL for an image or a binary download with `fetch` |
| `bobber.on("change", fn)` | Subscribe to SQL and file changes. Returns a function that removes the listener. |

For a project with a `tasks(done)` table, show the number of unfinished tasks. Render once on load. The listener polls for changes about every 1.5 seconds and calls `render` when the data changes. Call `unsubscribe()` when removing this component. Reload the page after editing HTML.

```html
<output id="count"></output>
<script>
  const count = document.getElementById("count");
  async function render() {
    try {
      const [row] = await bobber.sql("SELECT count(*) AS n FROM tasks WHERE done = ?", [0]);
      count.textContent = String(row.n);
    } catch (error) {
      count.textContent = error.message;
    }
  }
  render();
  const unsubscribe = bobber.on("change", render);
</script>
```
