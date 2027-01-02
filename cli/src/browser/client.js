(() => {
  const id = "__PROJECT__";
  const base = location.origin + "/data/" + id + "/__KEY__/";
  const url = (name) => base + "files/" + name.split("/").map(encodeURIComponent).join("/");
  async function request(path, options) {
    const response = await fetch(path, {cache: "no-store", ...options});
    if (!response.ok) throw Error((await response.json()).error || response.statusText);
    return response;
  }
  const listeners = new Set();
  let last, timer;
  async function poll() {
    try {
      const {version} = await (await request(base + "version")).json();
      if (last !== undefined && last !== version) for (const fn of listeners) fn();
      last = version;
    } catch (error) {
      console.warn(error);
    }
    if (listeners.size) timer = setTimeout(poll, 1500);
    else timer = undefined;
  }
  window.bobber = Object.freeze({
    id,
    url,
    sql: async (statement, params = []) => {
      const response = await request(base + "query", {
        method: "POST",
        body: JSON.stringify({statement, params}),
      });
      return (await response.json()).rows;
    },
    read: async (name) => (await request(url(name))).text(),
    json: async (name) => (await request(url(name))).json(),
    on(event, fn) {
      if (event !== "change") throw Error("Expected change");
      listeners.add(fn);
      if (!timer) {
        timer = true;
        poll();
      }
      return () => listeners.delete(fn);
    },
  });
})();
