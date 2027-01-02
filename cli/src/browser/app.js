const el = (id) => document.getElementById(id);
const id = location.pathname.split("/")[2];
function message(error) {
  el("error").textContent = error?.message || error || "";
  el("error").hidden = !error;
}
async function api(action = "", payload) {
  const res = await fetch("/manage/" + (id || "") + action, {
    method: payload ? "POST" : "GET",
    headers: {"X-Bobber": "manage"},
    cache: "no-store",
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error);
  return data;
}
function text(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}
function light() {
  const hour = new Date().getHours();
  document.documentElement.dataset.light =
    hour < 5 || hour >= 19 ? "night" : hour < 7 || hour >= 17 ? "twilight" : "day";
}
let lastList = "";
async function listing() {
  const {projects} = await api();
  const key = JSON.stringify(projects);
  if (key === lastList) return;
  lastList = key;
  el("empty").hidden = projects.length > 0;
  el("list").replaceChildren(
    ...projects.map((p) => {
      const row = document.createElement("a"),
        info = document.createElement("div");
      row.href = "/project/" + p.id;
      row.className = "row";
      info.append(text("b", p.id), text("small", p.blueprint));
      row.append(info, text("span", "›"));
      return row;
    })
  );
}
const date = (ms) => new Date(ms).toLocaleString("zh-CN", {hour12: false});
let policy, tab;
async function refresh() {
  if (tab === "view") return;
  const data = await api();
  const state = data.state;
  const running = state?.running;
  el("timing").textContent =
    data.error ||
    (running
      ? "正在总结…"
      : !state.interval
      ? "仅手动总结"
      : state.due
      ? "等待执行"
      : "下次总结  " + date(state.nextRun));
  el("run").disabled = !!running || !state?.manualEnabled;
  el("run").textContent = running ? "总结中…" : "立即总结";
  const memory = data.memory || "暂无记忆。总结完成后，新的经验会显示在这里。";
  if (el("notes").textContent !== memory) el("notes").textContent = memory;
  if (policy === undefined || el("editor").value === policy) {
    policy = data.policy;
    el("editor").value = policy;
  }
  const entries = data.history.reverse().map((e) => {
    const row = document.createElement("article");
    row.className = e.status;
    row.append(
      text("small", date(e.finishedAt) + "  ·  " + (e.trigger === "manual" ? "手动" : "定时")),
      text("b", e.status === "success" ? "总结完成" : "总结失败"),
      text("p", e.summary)
    );
    return row;
  });
  el("runs").replaceChildren(...(entries.length ? entries : [text("article", "还没有总结记录。")]));
}
function switchTab() {
  const buttons = [...document.querySelectorAll("[data-tab]")];
  const active = buttons.find((b) => b.dataset.tab === location.hash.slice(1)) || buttons[0];
  tab = active.dataset.tab;
  message("");
  for (const b of buttons) {
    b.setAttribute("aria-current", String(b === active));
    el(b.dataset.tab).hidden = b !== active;
    b.onclick = () => (location.hash = b.dataset.tab);
  }
  el("title").textContent = active.textContent;
  el("manage").hidden = tab === "view";
  el("run").hidden = tab === "config";
  if (tab === "view" && !el("view").hasAttribute("src")) el("view").src = "/view/" + id + "/";
  refresh().catch(message);
}
function setupCopy(button, value) {
  let reset;
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = "已复制";
    } catch {
      button.textContent = "未复制";
    }
    clearTimeout(reset);
    reset = setTimeout(() => (button.textContent = "复制"), 1800);
  };
}
function setupHelp() {
  const dialog = el("help");
  for (const description of el("guide").querySelectorAll("dd")) {
    const title = description.previousElementSibling.textContent;
    const button = text("button", "复制");
    button.setAttribute("aria-label", "复制「" + title + "」指令");
    button.setAttribute("aria-live", "polite");
    setupCopy(button, description.textContent.trim());
    description.append(button);
  }
  // Keep the CLI spacing on desktop and stack each description on narrow screens.
  const cli = el("cliHelp");
  const lines = cli.textContent.split("\n");
  cli.replaceChildren();
  for (const [i, line] of lines.entries()) {
    if (i) cli.append("\n");
    const entry = line.match(/^(  .+?)( {2,})(\S.*)$/);
    if (entry) cli.append(entry[1] + entry[2], text("span", entry[3]));
    else cli.append(line);
  }
  const tabs = [...dialog.querySelectorAll('[role="tab"]')];
  function select(active) {
    for (const button of tabs) {
      button.setAttribute("aria-selected", String(button === active));
      button.tabIndex = button === active ? 0 : -1;
      el(button.getAttribute("aria-controls")).hidden = button !== active;
    }
  }
  for (const button of tabs) {
    button.onclick = () => select(button);
    button.onkeydown = (event) => {
      const index = tabs.indexOf(button);
      const next = {
        ArrowRight: tabs[(index + 1) % tabs.length],
        ArrowLeft: tabs.at(index - 1),
        Home: tabs[0],
        End: tabs.at(-1),
      }[event.key];
      if (!next) return;
      event.preventDefault();
      select(next);
      next.focus();
    };
  }
  el("usage").onclick = () => {
    select(tabs[0]);
    dialog.showModal();
  };
  el("closeHelp").onclick = () => dialog.close();
}
if (!id) {
  light();
  setInterval(light, 60000);
  el("home").hidden = false;
  setupHelp();
  setupCopy(el("copy"), el("prompt").textContent);
  listing().catch(message);
  setInterval(() => listing().catch(message), 3000);
} else {
  document.title = id + " · Bobber";
  el("name").textContent = id;
  el("detail").hidden = false;
  window.onhashchange = switchTab;
  switchTab();
  el("save").onclick = async () => {
    try {
      const source = el("editor").value;
      await api("/policy", {before: policy, source});
      policy = source;
      el("saved").textContent = "已保存";
      message("");
      await refresh();
    } catch (e) {
      message(e);
    }
  };
  el("editor").oninput = () => (el("saved").textContent = "");
  el("run").onclick = async () => {
    el("run").disabled = true;
    try {
      await api("/evolve", {});
      message("");
      await refresh();
    } catch (e) {
      message(e);
    }
  };
  setInterval(() => refresh().catch(message), 3000);
}
