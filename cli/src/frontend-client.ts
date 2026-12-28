import { MOUNT_JS } from "./mount.ts";

// window.bobber, injected into the user's index.html. Plain JS served at /__bobber/client.js.
export const CLIENT_JS = `(() => {
  const listeners = {};
  const pending = new Map();
  let nextId = 1;
  let ws = null;
  let queue = [];
  let readyResolve;
  const ready = new Promise((r) => (readyResolve = r));

  const scriptUrl = document.currentScript && document.currentScript.src
    ? new URL(document.currentScript.src, location.href).pathname
    : "/__bobber/client.js";
  const basePath = scriptUrl.replace(/\\/__bobber\\/client\\.js$/, "");

  function connect() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(proto + "//" + location.host + basePath + "/__bobber/ws");
    ws.onopen = () => {
      const q = queue; queue = [];
      q.forEach((m) => ws.send(m));
      readyResolve();
      emit("open", {});
    };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
        return;
      }
      if (msg.type) emit(msg.type, msg.data);
    };
    ws.onclose = () => { emit("close", {}); setTimeout(connect, 1000); };
  }

  function emit(type, data) { (listeners[type] || []).slice().forEach((cb) => { try { cb(data); } catch (e) { console.error(e); } }); }

  function call(op, args) {
    const id = nextId++;
    const raw = JSON.stringify({ id, op, ...args });
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      if (ws && ws.readyState === 1) ws.send(raw); else queue.push(raw);
    });
  }

  const qs = new URLSearchParams(location.search);
  const groupId = qs.get("group") || null;
  const folderId = qs.get("folder") || null;
  const embedded = qs.get("embed") === "1" || (function () { try { return window.self !== window.top; } catch { return true; } })();

  ${MOUNT_JS}
  // Mermaid ships as a classic browser script. Share one lazy load per document.
  let mermaidPromise;
  function mermaid() {
    if (!mermaidPromise) {
      mermaidPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = basePath + "/__bobber/mermaid.js";
        script.onload = () => window.mermaid ? resolve(window.mermaid) : reject(Error("Mermaid unavailable"));
        script.onerror = () => reject(Error("Could not load Mermaid"));
        document.head.append(script);
      }).catch(error => {
        mermaidPromise = null;
        throw error;
      });
    }
    return mermaidPromise;
  }

  window.bobber = {
    chat: () => import(basePath + "/__bobber/chat.js"),
    mermaid,
    mount: (path, target) => mount(location.href, document, [], path, target),
    ready,
    /** Group ID from ?group= query parameter, or null. */
    groupId,
    /** Folder ID from ?folder= query parameter, or null. */
    folderId,
    /** True when rendered inside the runtime monitor's embedded iframe (?embed=1). */
    embedded,
    /** Read/write tables. Built-in tables (agents, messages, triggers) are read-only. */
    sql: (sql, params) => call("sql", { sql, params: params || [] }),
    /** Send text to the router as a user:fe event. Optional opts: { group }. */
    send: (text, opts) => call("send", { text, ...(opts && opts.group ? { group: opts.group } : {}) }),
    /** Events: "table" ({tables: [...]}) when tables are written; "open" / "close" for the connection. */
    on: (type, cb) => { (listeners[type] = listeners[type] || []).push(cb); return () => window.bobber.off(type, cb); },
    off: (type, cb) => { listeners[type] = (listeners[type] || []).filter((f) => f !== cb); },
    /** URL for a file stored with "bobber file put". */
    fileUrl: (path) => basePath + "/__bobber/files/" + String(path).replace(/^\\/?files\\//, "").split("/").map(encodeURIComponent).join("/"),
    /** Read-only access to files inside the instance's knowledge/ directory. */
    knowledge: {
      ls: (path = "") => call("knowledge.ls", { path }),
      read: (path) => call("knowledge.read", { path }),
      url: (path) => basePath + "/__bobber/knowledge/" + String(path).replace(/^\\/+/, "").split("/").map(encodeURIComponent).join("/"),
    },
    /** Read-only access to files inside the instance's workspace/ directory. */
    workspace: {
      ls: (path = "") => call("workspace.ls", { path }),
      read: (path) => call("workspace.read", { path }),
      url: (path) => basePath + "/__bobber/workspace/" + String(path).replace(/^\\/+/, "").split("/").map(encodeURIComponent).join("/"),
    },
  };
  connect();
})();
`;
