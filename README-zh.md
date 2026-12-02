# Bobber

English version: [README.md](README.md)

让现有的 coding agent（`agy`、`opencode` 等）变成能持续协作的常驻应用——兼具**后台自动运行**与**自定义 UI 实时展示**两大核心能力。

平时用 coding agent 只能你问一句它答一句。Bobber 的做法是：你用自然语言写一份**应用蓝图（Blueprint：`sop.md` + `agent-*.md` + `index.html`）**，再拉起一个轻量 **daemon 实例（Instance）**常驻运行——有事件进来就自动流转、派给现成 agent 干活，所有状态落进 SQLite，并通过 `index.html`（以及统一网关与运行时监控）实时只读展示业务数据。

---

## 安装

支持 macOS 和 Linux（含 WSL2）。

把下面整段话发给你的 coding agent（Claude Code / opencode / agy 等）：

```text
请帮我安装或升级 Bobber。Bobber 仓库：https://github.com/sien75/Bobber

步骤：
1. 先检查当前操作系统：Bobber 仅支持 macOS 和 Linux（含 WSL2）。如果是原生 Windows 或其他不支持的系统，直接退出并提示我。
2. 将仓库 clone 到 ~/.bobber/src（如已存在则 `git pull`）。
3. 检查本机是否已安装 `bobber --version`，并与 `~/.bobber/src/cli/package.json` 里的 `version` 对比；如果本机版本已相同或更高，跳过重装并告诉我已是最新版本；否则继续安装或升级。
4. 检查是否已安装 Bun（bun --version）。如果还没有安装 Bun，先询问我是否同意安装，我同意后再执行：curl -fsSL https://bun.sh/install | bash
5. 在 ~/.bobber/src/cli 目录执行：bun install && bun link
6. 确认 ~/.bun/bin 在 PATH 里，执行 `bobber --version` 输出的版本号与 `~/.bobber/src/cli/package.json` 一致。
7. 把 ~/.bobber/src 里的 skills/bobber 复制到我的 coding agent 对应的 skills 目录（如 ~/.agents/skills/bobber 或 ~/.claude/skills/bobber），升级时覆盖旧版本。
8. 创建 ~/.bobber/.env（已存在就只补缺的字段），写入这 6 个占位项：BOBBER_ROUTER_URL、BOBBER_ROUTER_KEY、BOBBER_ROUTER_MODEL、BOBBER_SUPER_URL、BOBBER_SUPER_KEY、BOBBER_SUPER_MODEL。用通俗的话告诉我：Bobber 必须配置两个 OpenAI 兼容模型（一个快/便宜的小模型做日常分派，一个强模型做复杂兜底；两套可以共用同一个 URL 和 Key），并提示我直接去 ~/.bobber/.env 文件里填写，不要在对话里发 Key。
9. 在 ~/.bobber/src/cli 目录执行 bun test，确认全部通过。
10. 告诉我安装/升级结果、当前版本号，以及 skill 装到了哪些目录。
```

---

## 快速开始

安装好 skill 后，不需要记命令，直接像下面这样和你的 coding agent（如 `agy`、`opencode`、Claude Code）对话就行：

```text
帮我用 Bobber 在 ./my-app 建一个应用蓝图：
我发一个仓库路径或 PR 链接后，自动做代码审查并把结论记进表里，
再配一个简单的网页看板展示结果。弄好后帮我启动一个实例。
```

跑起来之后，也可以继续直接对它说：

```text
帮我往 my-app 发一条测试请求，看看运行状态，并把前端页面地址发给我。
```

---

## 原理解析

![Bobber 架构图](plans/architecture.jpg)

1. **蓝图（Blueprint）定义应用**：用纯自然语言编写 `sop.md`（路由规则）、`agent-<角色>.md`（角色职责）和 `index.html`（纯展示前端界面）。
2. **事件进入实例 daemon**：支持 5 种触发器（`stream`、`interval`、`cron`、`webhook`、`watch`）以及跨实例 `bobber emit`。
3. **两级调度（Router & Super）**：事件先交给 **Router**（轻量模型）判断下一步给谁；拿不准就升级给 **Super**（强模型）；本轮结束于 `stop`。
4. **现成 Agent 干活**：daemon 通过 ACP 调用 `agy acp` / `opencode acp`。蓝图目录保持静态（可附带 `config.example/`），每个实例自己的 `config/`、`state/`、`files/`、SQLite 与日志都存放在 `~/.bobber/instances/<name>/`，蓝图目录下的 `index.html` 通过注入的 `window.bobber` 实时读表展示。
