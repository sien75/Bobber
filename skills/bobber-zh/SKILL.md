---
name: bobber-zh
description: bobber 技能的中文翻译版，仅供人阅读参考，不安装、不作为 skill 加载。英文原版见 ../bobber/SKILL.md。
---

# Bobber

Bobber 是一个常驻运行的多 agent 协作运行时。每个实例跑一个 daemon，负责接收各类事件（触发器、用户消息、agent 回复、跨实例转发），先交给调度器（**router**，拿不准再升级给 **super**）判断下一步交给谁，再把任务派给 ACP agent（`agy acp`、`opencode acp` 等）。所有记录都存在 SQLite 里，前端直接读表展示。

先确认你当前的角色：
- **你正在运行中的工作流里干活**（首条消息说明了你是 Bobber workflow 中的 agent，或环境变量 `BOBBER_AGENT` 已设置）-> 读 **「作为 agent」**。
- **你在帮用户设计、搭建或操作工作流** -> 读 **「作为开发者」**。

---

## 作为 agent（`BOBBER_AGENT` 已设置）

你只管做好自己的任务，下一步交给谁由调度器决定。环境变量 `BOBBER_INSTANCE` 已自动设置，`sql`、`file`、`trigger`、`log` 都会直接作用在当前实例上。

轮到你处理时，如需了解上下文，先查最近 10 条消息：
```bash
bobber sql 'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'
```

### 存结果

按你所在角色文件里的约定建表和写入：

```bash
bobber sql "CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY, pr TEXT, verdict TEXT, risks TEXT, report TEXT)"
bobber sql "INSERT INTO reviews (pr, verdict, risks) VALUES (?, ?, ?)" --params '["#12","ok","none"]'
bobber sql "SELECT * FROM reviews ORDER BY id DESC LIMIT 5"
```

- 关键的结构化文本优先存进表里。
- 只有非文本文件或大段长文本才存文件：`bobber file put ./report.md` 会打印存放后的文件名（例如 `report-3f9a2c.md`），把这个名字记进表的一行即可。

### 注册触发器（让 daemon 帮你盯着）

监控类工作交给 daemon 跑，不要自己 sleep 或死循环轮询：

```bash
bobber trigger add new-pr --type interval --every 5m --command "./scripts/check-new-pr.sh"
bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly check"
bobber trigger add deploy --type webhook --path deploy
bobber trigger add data-watch --type watch --path ./data
bobber trigger rm <name>
bobber sql "SELECT * FROM triggers ORDER BY name"
```

### 查看其他实例或跨实例转发

```bash
bobber ls [--json]                              # 查看本机有哪些实例及各自 SOP 简介
bobber emit "<text>" --instance <target-name>   # 把事件转发给另一个实例
bobber sql "SELECT * FROM agents"               # 只读查看当前实例的 agent
bobber log [--agent <name>]                     # 只读查看当前实例日志
```

*（`init/create/rm/up/down/reload` 和 `agent add/retire` 在 agent 内被禁用。）*

### 收尾格式

每次回复末尾必须附上一行总结（不超过 100 字）：

```text
[summary] <进度或结果>; <问题或请求>
```

如果需要其他能力配合或遇到卡点，直接写在这一行里。不要替其他 agent 规划工作。

---

## 作为开发者（帮用户从零搭建并运行工作流）

当用户想用 Bobber 搭建一套自动化工作流时，按这 4 步引导用户理清并落地：

### 第一步：理清工作流与实例边界（`sop.md`）

帮用户想清楚：
- **用一个实例还是拆成多个？** 每个实例最好专注做一件事（因为 router/super 统一读取该实例最近 100 条消息）。如果业务独立，或者需要一个独立的 `im` 实例来过滤、分类消息再转发给业务实例，就拆成多个实例。
- **事件从哪来？** 人工触发（`bobber emit` / 前端 `bobber.send`），还是自动触发（`interval`、`cron`、`webhook`、`watch`）？
- **什么时候结束（`stop`）？** 如果需要给人发通知（比如通过 IM 发消息，或往前端自定义通知表插记录），必须在 `sop.md` 里明确让对应 agent 在 `stop` 前完成通知。

用 `bobber init <dir>` 生成骨架，再用简短具体的自然语言写好 `sop.md`（router 每次收到事件都会读它）。

### 第二步：设计角色分工与存储（`agent-<角色>.md`）

每个角色写一个 `agent-<角色>.md`。**第一行必须是一句话简介**（router 只看第一行；agent 看不到 `sop.md`，只能看到自己的角色文件）。

在角色文件里写清楚：
- 这个角色负责什么任务。
- 建哪张**自定义业务表**（`CREATE TABLE IF NOT EXISTS ...`）、怎么通过 `bobber sql` 读写。
- 什么时候用 `bobber file put` 存大文件或二进制文件。
- 是否需要挂触发器（`bobber trigger add`）或跨实例转发（`bobber ls --json` + `bobber emit --instance <目标>`）。

### 第三步：设计前端看板（可选，`index.html`）

问清楚用户想在网页上看到什么（任务看板、结果表、通知列表、内部 `messages` 流、或手动触发按钮），在 SOP 目录的 `index.html` 中使用自动注入的 `window.bobber`：

- `await bobber.ready` — 等待 WebSocket 连接就绪
- `await bobber.sql(sql, params)` — 读返回 `{rows}`，写返回 `{changes, tables}`（内置表只读）
- `await bobber.send(text)` — 给 daemon 发送事件（`user:fe`）
- `bobber.on("table", ({tables}) => ...)` — 任意表写入时触发，用于实时刷新界面
- `bobber.fileUrl(name)` — 获取 `bobber file put` 所存文件的 URL

### 第四步：启动、挂触发器与联调（CLI 配合方式）

按阶段使用对应命令：

- **创建与启动**：
  ```bash
  bobber create my-flow --sop ./my-flow [--cmd "agy acp"] [--cwd ~/code/repo] [--port 7801]
  bobber up my-flow                 # 打印前端地址 http://127.0.0.1:<port>
  ```
- **注册动态触发器**（触发器不在 SOP 文件里声明）：
  ```bash
  bobber trigger add <name> --type interval --every 5m --command "<cmd>" --instance my-flow
  bobber trigger add <name> --type cron --expr "*/5 * * * *" [--text "<文本>"] --instance my-flow
  bobber trigger add <name> --type webhook --path <p> --instance my-flow
  bobber trigger add <name> --type watch --path <file-or-dir> --instance my-flow
  bobber trigger rm <name> --instance my-flow
  ```
- **测试与排查**：
  ```bash
  bobber emit "review PR #12" --instance my-flow
  bobber sql 'SELECT id, "from", "to", summary, reason FROM messages ORDER BY id DESC LIMIT 20' --instance my-flow
  bobber log --instance my-flow [-f]
  bobber log --agent worker-1 --instance my-flow
  bobber ls [--json]
  ```
- **更新与维护**：
  ```bash
  bobber reload my-flow             # 修改 SOP 目录里的文件后执行
  bobber agent add --profile <role> [--name <n>] [--cmd <cmd>] [--cwd <dir>] --instance my-flow
  bobber agent retire <name> --instance my-flow
  bobber down my-flow | rm my-flow
  ```

**模型配置**：router 和 super 使用 OpenAI 兼容的 chat 接口，在 `~/.bobber/.env` 或 shell 环境变量中配置：
`BOBBER_ROUTER_URL`、`BOBBER_ROUTER_KEY`、`BOBBER_ROUTER_MODEL`（轻量模型）以及 `BOBBER_SUPER_URL`、`BOBBER_SUPER_KEY`、`BOBBER_SUPER_MODEL`（强模型）。

### 内置表结构（`sql` 中只读）

- **`messages`**（`id, ts, from, to, content, summary, reason`）：
  - `from`：`trigger:<name>` / `user:fe` / `user:cli` / `instance:<name>` / `agent:<name>` / `router` / `super`
  - `to`：`router` / `super` / `agent:<name>` / `stop`
  - 每轮调度结束于 `stop`；router 和 super 都会读取最近 100 条消息。
- **`agents`**：`name, profile, cmd, cwd, status, created_by, created_at, last_active_at`
- **`triggers`**：`name, type, spec, created_by, enabled, last_fired_at`
