import { expect, test } from "bun:test";
import { VIEW_SCRIPT_JS } from "../src/mount.ts";
import { CLIENT_JS } from "../src/frontend-client.ts";

test("mounted views expose local functions, isolate state and preserve caller context", async () => {
  expect(() => new Function(CLIENT_JS)).not.toThrow();
  const run = new Function(VIEW_SCRIPT_JS + "\nreturn runView;")();
  const source = `
    // function return() is just a comment
    let count = 0;
    function highlightPath(path) {
      function nested() { return ++count; }
      return [bobber.groupId, document.title, path, nested()];
    }
    const 标注 = async (rate) => rate * 100;
  `;
  const load = () => run(source, "/graph.html", {title:"graph"}, {}, {groupId:"dev"});
  const a = load(), b = load();
  expect(Object.keys(a)).toEqual(["highlightPath", "标注"]);
  expect(a.highlightPath(["a", "b"])).toEqual(["dev", "graph", ["a","b"], 1]);
  expect(a.highlightPath([])[3]).toBe(2);
  expect(b.highlightPath([])[3]).toBe(1);
  expect(await a.标注(0.95)).toBe(95);
});
