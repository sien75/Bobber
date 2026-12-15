import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const GATEWAY_BASE = "http://127.0.0.1:7500";
const START_PROMPT = "请帮我启动 Bobber 网关（运行 bobber gateway up），并确认 http://127.0.0.1:7500/ 可访问。";

const frameEl = document.getElementById("bobber-frame") as HTMLIFrameElement;
const offlineEl = document.getElementById("offline-view") as HTMLDivElement;
const copyCmdBtn = document.getElementById("copy-cmd-btn") as HTMLButtonElement;
const retryBtn = document.getElementById("retry-btn") as HTMLButtonElement;
const offlineStatusEl = document.getElementById("offline-status") as HTMLDivElement;

let currentPath = "/hub";
let canAttachContext = false;

function buildUrl(path: string): string {
  const clean = !path || path === "/" ? "/hub" : path.startsWith("/") ? path : "/" + path;
  return GATEWAY_BASE + clean;
}

function showOnline(path: string) {
  currentPath = path || "/hub";
  offlineEl.hidden = true;
  frameEl.hidden = false;
  frameEl.src = buildUrl(currentPath);
}

function showOffline(msg = "") {
  frameEl.hidden = true;
  frameEl.src = "about:blank";
  offlineEl.hidden = false;
  offlineStatusEl.textContent = msg;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function checkGatewayAndRender(path = currentPath): Promise<boolean> {
  currentPath = path || "/hub";
  let isUp = false;
  try {
    const res = await app.callServerTool({ name: "check_gateway", arguments: {} });
    const sc = res?.structuredContent as { up?: boolean } | undefined;
    isUp = Boolean(sc?.up);
  } catch {
    try {
      await fetch(GATEWAY_BASE + "/", { mode: "no-cors" });
      isUp = true;
    } catch {
      isUp = false;
    }
  }
  if (isUp) {
    showOnline(currentPath);
  } else {
    showOffline();
  }
  return isUp;
}

const app = new App({ name: "Bobber", version: "0.1.0" }, {});

app.ontoolinput = ({ arguments: args }) => {
  const p = typeof args?.path === "string" ? args.path : "";
  if (p && p !== currentPath) {
    currentPath = p;
    if (!frameEl.hidden) showOnline(currentPath);
  }
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent as { path?: string } | undefined;
  if (sc?.path && sc.path !== currentPath) {
    currentPath = sc.path;
    if (!frameEl.hidden) showOnline(currentPath);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

copyCmdBtn.addEventListener("click", async () => {
  const ok = await copyText(START_PROMPT);
  copyCmdBtn.textContent = ok ? "已复制 ✓" : "请手动复制";
  setTimeout(() => {
    copyCmdBtn.textContent = "复制启动 Prompt";
  }, 1600);
});

retryBtn.addEventListener("click", async () => {
  retryBtn.disabled = true;
  offlineStatusEl.textContent = "正在检测 http://127.0.0.1:7500 …";
  const up = await checkGatewayAndRender(currentPath);
  if (!up) {
    offlineStatusEl.textContent = "仍未检测到 Bobber 网关，请先将上面的 Prompt 发给 agy 启动。";
  }
  retryBtn.disabled = false;
});

window.addEventListener("message", async (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== "object" || msg.type !== "bobber:context") return;
  const text = String(msg.text || "");
  if (!text || !canAttachContext) return;
  const instance = String(msg.instance || "");
  const label = String(msg.label || "");
  try {
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text,
          _meta: {
            "com.google.antigravity/ui": {
              label: `Bobber: ${instance}${label ? " · " + label : ""}`,
            },
          },
        } as any,
      ],
    });
  } catch {}
});

async function init() {
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
    canAttachContext = Boolean(caps?.updateModelContext);
  } catch {}
}

init();
