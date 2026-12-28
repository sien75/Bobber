// Runs inside client.js. Views are trusted blueprint code, like the entry page.
// Shadow DOM isolates markup and CSS, not access to the host JavaScript realm.
export const VIEW_SCRIPT_JS = String.raw`
  function runView(source, path, doc, win, api, interval) {
    // Only interpolate identifiers. Check candidates in the script's lexical
    // scope, so nested helpers and inherited browser globals stay private.
    const bindings = /\b(?:function\s*\*?\s+|(?:const|let|var)\s+)([$_\p{ID_Start}][$\p{ID_Continue}]*)\s*(?=[(=])/gu;
    const names = new Set(Array.from(source.matchAll(bindings), m => m[1]));
    const fields = [];
    for (const name of names) {
      // Comments and strings may mention a keyword that cannot be a binding.
      try { new Function(name, ""); } catch { continue; }
      fields.push('["' + name + '"]: typeof ' + name + ' === "function" && ' +
        name + ' !== globalThis.' + name + ' ? ' + name + ' : undefined');
    }
    const run = new Function("document", "window", "bobber", "setInterval",
      source + "\nreturn {" + fields.join(",") + "};\n//# sourceURL=" + path);
    const values = run(doc, win, api, interval);
    return Object.fromEntries(Object.entries(values).filter(([,value]) => typeof value === "function"));
  }
`;

export const MOUNT_JS = VIEW_SCRIPT_JS + String.raw`
  class BobberView extends HTMLElement {
    life = new AbortController();
    disconnectedCallback() {
      if (!this.isConnected) this.life.abort();
    }
  }
  customElements.define("bobber-view", BobberView);

  async function mount(base, scope, parents, path, target) {
    const url = new URL(path, base);
    const host = typeof target === "string" ? scope.querySelector(target) : target;
    if (!host) throw Error("Missing mount target: " + target);
    if (url.origin !== location.origin ||
        !(url.pathname.startsWith(basePath + "/groups/") || url.pathname.startsWith(basePath + "/inbox/")) ||
        !url.pathname.endsWith(".html") || /%2f|%5c/i.test(url.pathname)) {
      throw Error("Expected a group or inbox HTML view in this instance");
    }
    if (parents.includes(url.pathname)) throw Error("Circular mount: " + path);
    const view = new BobberView();
    view.style.cssText = "display:block;width:100%;height:100%";
    const root = view.attachShadow({mode:"open"});
    const {signal} = view.life;
    host.replaceChildren(view);
    try {
      const res = await fetch(url, {signal, redirect:"error"});
      if (!res.ok) throw Error(url.pathname + " HTTP " + res.status);
      const page = new DOMParser().parseFromString(await res.text(), "text/html");
      const scripts = [];
      for (const script of page.querySelectorAll("script")) {
        if (script.hasAttribute("src") &&
            new URL(script.getAttribute("src"), url).pathname === basePath + "/__bobber/client.js") {
          script.remove();
          continue;
        }
        if (script.src || script.type === "module") throw Error("Mounted views require inline classic scripts");
        if (!script.type || /^(text|application)\/javascript$/.test(script.type)) {
          scripts.push(script.textContent);
          script.remove();
        }
      }
      const html = page.documentElement;
      for (const style of html.querySelectorAll("style")) {
        style.textContent = style.textContent.replace(/:root\b/g, ":host");
      }
      for (const el of html.querySelectorAll("[src],[href]")) {
        for (const attr of ["src","href"]) {
          const ref = el.getAttribute(attr);
          if (ref && !ref.startsWith("#")) el.setAttribute(attr, new URL(ref, url).href);
        }
      }
      signal.throwIfAborted();
      root.append(html);
      const api = Object.create(window.bobber);
      api.mount = (p, t) => mount(url, root, [...parents, url.pathname], p, t);
      api.on = (event, fn) => {
        const off = window.bobber.on(event, fn);
        signal.addEventListener("abort", off, {once:true});
        return off;
      };
      // Keep document queries local. Native methods need their original receiver.
      function scoped(target, overrides) {
        return new Proxy(target, {get(obj, key) {
          if (Object.hasOwn(overrides, key)) return overrides[key];
          if (key === "addEventListener") return (name, fn, opts) =>
            obj.addEventListener(name, fn, {...(typeof opts === "boolean" ? {capture:opts} : opts), signal});
          const value = obj[key];
          return typeof value === "function" && !value.prototype ? value.bind(obj) : value;
        }});
      }
      const doc = scoped(document, {
        head: html.querySelector("head"), body: html.querySelector("body"), documentElement: html, baseURI:url.href,
        getElementById: root.getElementById.bind(root),
        querySelector: root.querySelector.bind(root), querySelectorAll: root.querySelectorAll.bind(root)
      });
      const interval = (fn, ms, ...args) => {
        signal.throwIfAborted();
        const id = setInterval(fn, ms, ...args);
        signal.addEventListener("abort", () => clearInterval(id), {once:true});
        return id;
      };

      const win = scoped(window, {document:doc, bobber:api, setInterval:interval});
      const methods = runView(scripts.join("\n;\n"), url.pathname, doc, win, api, interval);
      await methods.ready?.();
      signal.throwIfAborted();
      return methods;
    } catch (error) {
      view.remove();
      throw error;
    }
  }
`;
