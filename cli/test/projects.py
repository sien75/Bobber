"""Black-box tests against a standalone Bobber binary in isolated homes."""
import concurrent.futures
import gzip
import html
import http.client
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import unittest

BIN = Path(sys.argv.pop(1)).resolve()


class Projects(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.bp = self.root / "project"
        self.home = self.root / "store"
        self.env = dict(os.environ, BOBBER_HOME=str(self.home), PATH="")
        self.bp.mkdir()
        (self.bp / "AGENTS.md").write_text("Keep these instructions.")
        self.call("create", "demo", self.bp)
        self.addCleanup(self.shutdown)

    def shutdown(self):
        if (self.home / "server.json").exists():
            self.call("down")

    def raw(self, *args, data=b"", cwd=None, fails=False):
        proc = subprocess.run([BIN, *args], env=self.env, cwd=cwd or self.root,
                              input=data, capture_output=True, timeout=10)
        self.assertEqual(proc.returncode != 0, fails, (args, proc.stderr))
        return proc.stdout

    def call(self, *args, **kwargs):
        return json.loads(self.raw(*args, **kwargs))

    def reject(self, *args):
        self.raw(*args, fails=True)

    def test_cli(self):
        self.assertEqual(self.raw("ls").decode(), json.dumps(self.call("ls"), indent=2, ensure_ascii=False) + "\n")
        self.assertRegex(self.raw("--version"), rb"^\d+\.\d+\.\d+")
        self.assertEqual(self.raw("--help"), self.raw())
        self.assertNotRegex(self.raw("-h"), rb"--json|memory|evolve")
        self.assertIn(b"create <id> [dir]", self.raw("-h"))
        self.reject("create")
        self.reject("create", "./old-path")
        self.reject("ls", "--json")
        for cmd in ["rm", "show", "memory"]:
            self.reject(cmd, "demo")

    def test_blueprint(self):
        fresh = self.root / "fresh"
        self.reject("register", "unused", fresh)
        self.assertFalse(fresh.exists())
        expected = {"id": "other", "blueprint": str(fresh.resolve()), "url": None}
        self.assertEqual(self.call("create", "other", fresh), expected)
        self.assertIn(expected, self.call("ls"))
        self.assertEqual(self.call("file", "ls", "other"), [])
        self.assertEqual(sorted(p.name for p in fresh.iterdir()), ["AGENTS.md", "tables", "views"])
        instructions = (fresh / "AGENTS.md").read_text()
        self.assertIn("`bobber` skill", instructions)
        self.assertEqual(len(instructions.strip().splitlines()), 1)
        page = fresh / "views/index.html"
        page.write_text("custom")
        self.raw("create", "--json", cwd=fresh, fails=True)
        self.assertFalse((fresh / "--json").exists())
        self.assertEqual(self.call("create", "other", cwd=fresh), expected)
        self.assertEqual(page.read_text(), "custom")
        self.assertEqual(len(self.call("ls")), 2)
        self.reject("register", "../outside", fresh)
        self.reject("register", "demo", fresh)
        self.reject("register", "duplicate", fresh)
        self.reject("create", "nested", self.home / "nested")
        self.assertEqual((self.bp / "AGENTS.md").read_text(), "Keep these instructions.")

    def test_create_conflicts(self):
        target = self.root / "new"
        for name in ["demo", "DEMO", "../invalid"]:
            self.reject("create", name, target)
            self.assertFalse(target.exists())
        target.mkdir()
        self.call("register", "existing", target)
        self.reject("create", "other", target)
        self.reject("create", "demo", target)
        self.assertEqual(list(target.iterdir()), [])
        self.assertEqual(self.call("create", "existing", target)["id"], "existing")
        self.assertTrue((target / "views/index.html").exists())
        self.assertEqual(len(self.call("ls")), 2)

    def test_create_in_current_directory(self):
        target = self.root / "my workspace"
        target.mkdir()
        self.start()
        result = self.call("create", "new-id", cwd=target)
        self.assertEqual(result["blueprint"], str(target.resolve()))
        self.assertTrue(result["url"].endswith("/project/new-id"))
        self.assertIn(result, self.call("ls"))
        self.request("view/new-id/")
        self.assertEqual(self.call("sql", "new-id", "select 42 as n")["rows"], [{"n": 42}])

    def test_existing_directory(self):
        other = self.root / "other"
        other.mkdir()
        (other / "AGENTS.md").write_text("Existing instructions")
        self.call("register", "other", other)
        self.assertEqual(self.call("sql", "other", "SELECT 1 AS n")["rows"], [{"n": 1}])
        self.call("unregister", "other")
        self.assertEqual(list(other.iterdir()), [other / "AGENTS.md"])
        self.assertEqual((other / "AGENTS.md").read_text(), "Existing instructions")

    def test_preserve(self):
        store = self.home / "data/demo"
        self.assertEqual(sorted(f.name for f in store.iterdir()), ["files", "sql"])
        private = store / "memory"
        private.mkdir()
        (private / "memory.md").write_text("private")
        (self.bp / "EVOLVE.md").write_text("legacy")
        self.assertEqual(self.call("file", "ls", "demo"), [])
        self.reject("file", "get", "demo", "memory.md")
        self.call("file", "put", "demo", "memory.md", data=b"public")
        self.call("unregister", "demo")
        self.assertEqual(self.call("ls"), [])
        self.reject("sql", "demo", "select 1")
        with sqlite3.connect(store / "sql/data.sqlite") as db:
            db.execute("CREATE TABLE old(label TEXT)")
            db.execute("INSERT INTO old VALUES ('保留')")
        self.call("create", "demo", self.bp)
        self.assertEqual(self.call("sql", "demo", "select * from old")["rows"], [{"label": "保留"}])
        self.assertEqual((self.bp / "EVOLVE.md").read_text(), "legacy")
        self.assertEqual(self.raw("file", "get", "demo", "memory.md"), b"public")
        self.assertEqual((private / "memory.md").read_text(), "private")

    def test_sql(self):
        self.assertEqual(self.call("sql", "--params", "[7]", "demo", "SELECT ? AS n")["rows"], [{"n": 7}])
        path = self.bp / "tables/schema.sql"
        path.write_text("CREATE TABLE IF NOT EXISTS tasks (label TEXT DEFAULT 'a;b');")
        result = self.call("sql", "demo", "insert into tasks values (?)", "--params", '["Task"]')
        self.assertEqual(result, {"changes": 1, "lastInsertRowid": 1})
        extra = self.bp / "tables/extra.sql"
        extra.write_text("CREATE TABLE IF NOT EXISTS broken(x); DELETE FROM tasks;")
        self.reject("sql", "demo", "select 1")
        extra.unlink()
        self.assertEqual(self.call("sql", "demo", "select name from sqlite_schema where name='broken'")["rows"], [])
        for stmt in ["SELECT 1; DELETE FROM tasks", "ATTACH DATABASE 'a' AS other", "VACUUM INTO 'copy'"]:
            self.reject("sql", "demo", stmt)
        self.assertEqual(self.call("sql", "demo", "select * from tasks")["rows"], [{"label": "Task"}])
        row = self.call("sql", "demo", "/* x */ SELECT ? as a, ? as b, ? as c, ? as d; -- end",
                        "--params", '[null,1.5,true,"中文"]')
        self.assertEqual(row["rows"], [{"a": None, "b": 1.5, "c": 1, "d": "中文"}])

    def test_files(self):
        data = bytes(range(256)) * 1024
        name = "图表/a.bin"
        self.call("file", "put", "demo", name, data=data)
        self.assertEqual(self.raw("file", "get", "demo", name), data)
        self.assertEqual(self.call("file", "ls", "demo"), ["图表/"])
        self.assertEqual(self.call("file", "ls", "demo", "图表"), ["a.bin"])
        (self.home / "data/demo/files/link").symlink_to(self.bp)
        for bad in ["../sql/data.sqlite", "/absolute", "link/AGENTS.md", ".hidden"]:
            self.reject("file", "get", "demo", bad)
            self.reject("file", "put", "demo", bad)
        self.call("file", "rm", "demo", name)
        self.reject("file", "get", "demo", name)

    def start(self):
        state = self.call("up", "--port", "0")
        self.port = state["port"]
        self.assertEqual(state, self.call("up"))
        self.assertEqual(state, self.call("status"))
        self.assertEqual(self.call("ls")[0]["url"], state["url"] + "project/demo")

    def request(self, path, headers=None, data=None, status=200):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET" if data is None else "POST", "/" + path, data, headers or {})
            resp = conn.getresponse()
            raw = resp.read()
            self.assertEqual(resp.status, status, (path, raw[:100]))
            return raw, resp.headers
        finally:
            conn.close()

    def test_dashboard(self):
        self.start()
        page = self.request("")[0]
        self.assertIn("<title>👴 ---- Bobber ---- 🐟</title>".encode(), page)
        self.assertIn(b'<link id="icon" rel="icon" href="data:image/svg+xml,', page)
        self.assertIn("如何使用".encode(), page)
        self.assertIn("发给 AI".encode(), page)
        self.assertIn("<dt>创建项目</dt>".encode(), page)
        self.assertNotIn("先不用注册".encode(), page)
        self.assertEqual(page.count(b"<dt>"), 12)
        self.assertIn(html.escape(self.raw("--help").decode().rstrip()).encode(), page)
        self.assertNotRegex(page, rb'<script[^>]+src=|rel="stylesheet"|/bobber\.svg')
        self.assertIn(b'class="angler"', page)
        self.assertIn(b"data:image/svg+xml,", page)
        for encoding in ("br", "gzip"):
            data, headers = self.request("", {"Accept-Encoding": encoding})
            self.assertEqual(headers["Content-Encoding"], encoding)
            self.assertLess(len(data), len(page))
            uncompressed = gzip.decompress(data) if encoding == "gzip" else subprocess.check_output(
                ["brotli", "-dc"], input=data)
            self.assertEqual(page, uncompressed)
        self.request("project/demo")
        self.request("manage/", status=403)
        headers = {"X-Bobber": "manage"}
        self.request("manage/", dict(headers, Origin="null"), status=403)
        self.assertEqual(json.loads(self.request("manage/", headers)[0])["projects"],
                         [{"id": "demo", "blueprint": str(self.bp.resolve())}])
        self.request("manage/demo", headers, status=404)
        for action in ("policy", "evolve"):
            self.request("manage/demo/" + action, headers, b"", 404)
        self.request("stop", data=b"", status=404)
        self.assertFalse(self.call("down")["running"])
        self.assertFalse(self.call("status")["running"])

    def test_views(self):
        other = self.root / "other"
        other.mkdir()
        self.call("register", "other", other)
        self.start()
        self.request("view/other/")
        self.request("mermaid.js", status=404)
        (self.bp / "views/graph.js").write_text("window.draw = 1")
        self.assertEqual(self.request("view/demo/graph.js")[0], b"window.draw = 1")
        self.request("view/other/graph.js", status=404)
        view, headers = self.request("view/demo/")
        self.assertIn("sandbox allow-scripts", headers["Content-Security-Policy"])
        key = re.search(rb"[a-f0-9]{64}", view)[0].decode()
        base = "data/demo/" + key + "/"
        self.request("data/other/" + key + "/version", status=403)
        self.call("sql", "demo", "create table tasks(label text)")
        self.call("sql", "demo", "insert into tasks values ('Task')")
        def query(statement, status=200):
            data = json.dumps({"statement": statement}).encode()
            return self.request(base + "query", data=data, status=status)[0]
        for stmt in ["delete from tasks", "WITH t AS (select 1) DELETE FROM tasks"]:
            query(stmt, 400)
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            for result in pool.map(query, ["select * from tasks"] * 8):
                self.assertEqual(json.loads(result)["rows"], [{"label": "Task"}])
        before = self.request(base + "version")[0]
        self.call("file", "put", "demo", "doc.json", data=b'{"ok":true}')
        self.assertNotEqual(self.request(base + "version")[0], before)
        self.assertEqual(self.request(base + "files/doc.json")[0], b'{"ok":true}')
        self.call("file", "put", "demo", "notes.md", data=b"notes")
        self.assertEqual(self.request(base + "files/notes.md")[0], b"notes")


if __name__ == "__main__":
    unittest.main()
