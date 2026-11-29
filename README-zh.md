# Bobber

让现有的 coding agent（`agy`、`opencode` 等）变成能持续协作的常驻团队。

平时用 coding agent 只能你问一句它答一句。Bobber 的做法是：你用自然语言写一份 **SOP**（流程规则 + 角色分工），再起一个轻量 **daemon** 常驻运行——有事件进来就自动流转、派给现成 agent 干活，所有状态都落进 SQLite。

---

## 安装

### 方式一：交给你的 coding agent 安装（推荐）

把下面整段话发给你的 coding agent（Claude Code / opencode / agy 等）：

```text
请帮我安装 Bobber。Bobber 仓库：https://github.com/sien75/Bobber

步骤：
1. 将仓库 clone 到 ~/GithubCode/Bobber（若本地已有则直接使用）。
2. 确认已安装 Bun（bun --version）。没有就运行：curl -fsSL https://bun.sh/install | bash
3. 在仓库的 cli 目录执行：bun install && bun link
4. 确认 ~/.bun/bin 在 PATH 里，执行 bobber --version 能输出版本号。
5. 把仓库里的 skills/bobber 复制到我的 coding agent 对应的 skills 目录（如 ~/.agents/skills/bobber 或 ~/.claude/skills/bobber）。
6. 创建 ~/.bobber/.env（已存在就只补缺的项），内容如下，然后问我要地址、key 和模型名填进去：
   BOBBER_ROUTER_URL=      # OpenAI 兼容接口的 base URL，例如 https://api.openai.com/v1
   BOBBER_ROUTER_KEY=
   BOBBER_ROUTER_MODEL=    # 轻量模型（flash 级）
   BOBBER_SUPER_URL=
   BOBBER_SUPER_KEY=
   BOBBER_SUPER_MODEL=     # 大模型
7. 在仓库的 cli 目录执行 bun test，确认全部通过。
8. 告诉我安装结果，以及 skill 装到了哪些目录。
```

### 方式二：手动安装

```bash
git clone https://github.com/sien75/Bobber ~/GithubCode/Bobber
cd ~/GithubCode/Bobber/cli
bun install && bun link          # 安装全局命令 bobber
bobber --version
```

把 `skills/bobber` 复制到你的 agent skills 目录（如 `~/.agents/skills/bobber` 或 `~/.claude/skills/bobber`）。

在 `~/.bobber/.env` 中配置 **router**（轻量模型）和 **super**（强模型），支持任意 OpenAI 兼容接口：

```bash
BOBBER_ROUTER_URL=https://api.openai.com/v1
BOBBER_ROUTER_KEY=sk-...
BOBBER_ROUTER_MODEL=<flash 级模型>

BOBBER_SUPER_URL=https://api.openai.com/v1
BOBBER_SUPER_KEY=sk-...
BOBBER_SUPER_MODEL=<大模型>
```

---

## 原理解析

![Bobber 架构图](plans/architecture.jpg)

1. **SOP 定义流程**：用纯自然语言编写 `sop.md`（流转规则）和 `agent-<角色>.md`（角色职责）。
2. **事件进入 daemon**：支持 4 种触发器（`interval`、`cron`、`webhook`、`watch`）、前端 WebSocket 消息，以及跨实例 `bobber emit`。
3. **两级调度（Router & Super）**：事件先交给 **Router**（轻量模型）判断下一步给谁；拿不准就升级给 **Super**（强模型）；本轮结束于 `stop`。
4. **现成 Agent 干活**：daemon 通过 ACP 调用 `agy acp` / `opencode acp`。内置表（`agents`、`messages`、`triggers`）由 daemon 统一维护；自定义业务表与 `files/` 由 agent 读写，SOP 目录下的 `index.html` 通过注入的 `window.bobber` 实时读表展示。

---

## 快速开始

```bash
bobber init ./my-flow                  # 生成 sop.md、agent-worker.md、index.html
bobber create my-flow --sop ./my-flow  # 创建实例（默认使用 "agy acp"）
bobber up my-flow                      # 启动 daemon 并打印前端地址
bobber emit "帮我总结一下 README" --instance my-flow
bobber down my-flow
```

完整使用指南与设计方案见 [skills/bobber-zh/SKILL.md](skills/bobber-zh/SKILL.md) 和 [plans/bobber-plan.md](plans/bobber-plan.md)。

English version: [README.md](README.md)
