---
name: bobber-zh
description: bobber 技能的中文翻译版，仅供人阅读参考，不安装、不作为 skill 加载。英文原版见 ../bobber/SKILL.md。
---

# Bobber

Bobber 是一个常驻运行的多 agent **应用（App）**运行时。你用静态**蓝图（Blueprint：`sop.md`、`agent-*.md`、`index.html`、脚本）**定义应用，再拉起一个或多个**实例（Instance：独立 daemon + SQLite 数据目录）**接收各类事件（`stream`、`interval`、`cron`、`webhook`、`watch` 触发器、用户消息、agent 回复、跨实例转发），先交给调度器（**router**，拿不准再升级给 **super**）判断下一步交给谁，再把任务派给 ACP agent（`agy acp`、`opencode acp` 等）。所有记录都存在 SQLite 里，前端直接读表展示。

先确认你当前的角色：
- **你正在运行中的 Bobber 应用实例里干活**（首条消息说明了你是 Bobber app 中的 agent，或环境变量 `BOBBER_AGENT` 已设置）-> 读 **「作为 agent」**。
- **你在外部操作/管理已有的 Bobber 实例**（查状态、读写数据、发事件、改配置、查日志、启停）-> 读 **「作为运维/外部操作者」**。
- **你在帮用户设计或搭建 Bobber 应用蓝图** -> 读 **「作为开发者」**。

### 先查后用原则（所有外部 Harness 必遵）

在查询、派发、创建或启动任何 Bobber 实例之前，必须先检查当前运行状态：
1. **先查状态**：
   ```bash
   bobber ls --json
   bobber gateway status --json
   ```
2. **已运行直接复用**：若目标实例已是 `"status": "up"`，直接通过 `bobber sql ... --instance <name>` 或 `bobber emit ... --instance <name>` 交互，优先使用 `gatewayUrl`（`http://127.0.0.1:<gwPort>/instance/<name>/`），不要盲目重启或重复新建实例。
3. **未运行再启动**：
   - 若实例存在但为 `"status": "down"`，执行 `bobber up <name>`（会自动拉起统一网关）。
   - 若仅网关未启动，执行 `bobber gateway up`（支持 `bobber gateway [up|down|status] [--port <n>]`）。
   - 只有确认没有匹配的现有实例时，才执行 `bobber create`。
4. **端口约定**：统一网关默认从 `7500` 起监听（被占自动 `+1` 顺延），按 `/instance/<name>/` 路径转发所有实例；实例内部 daemon 默认从 `7501` 起分配（被占自动顺延）。

---

## 作为 agent（`BOBBER_AGENT` 已设置）

你只管做好自己的任务，下一步交给谁由调度器决定。环境变量 `BOBBER_INSTANCE` 已自动设置，`sql`、`file`、`trigger`、`log` 都会直接作用在当前实例上。实例级配置目录为 `$BOBBER_CONFIG_DIR`（`~/.bobber/instances/<name>/config/`），脚本运行时状态/缓存目录为 `$BOBBER_STATE_DIR`（`~/.bobber/instances/<name>/state/`）。

派活消息里已经直接附带了 `run_id`、入站消息 `id`、`from` 和事件正文。如需查看跨轮次的上下文，先查最近消息：
```bash
bobber sql 'SELECT id, run_id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'
```

### 存结果（先查后写）

按你所在角色文件里的约定建表和写入。对于有状态的跟踪表、聚类话题表或分类表，**写入前必须先 `SELECT` 已有活跃记录**，把同一主题的后续消息合并进去，避免重复建单：

```bash
bobber sql "CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY, pr TEXT, verdict TEXT, risks TEXT, report TEXT)"
bobber sql "SELECT id, pr, verdict FROM reviews ORDER BY id DESC LIMIT 20"
bobber sql "INSERT INTO reviews (pr, verdict, risks) VALUES (?, ?, ?)" --params '["#12","ok","none"]'
```

- 关键的结构化文本优先存进表里。
- 只有非文本文件或大段长文本才存文件：`bobber file put ./report.md` 会打印存放后的文件名（例如 `report-3f9a2c.md`），把这个名字记进表的一行即可。

### 注册触发器（让 daemon 帮你盯着）

监控类工作交给 daemon 跑，不要自己 sleep 或死循环轮询：

```bash
bobber trigger add im-stream --type stream --command "./scripts/listen-im.sh"
bobber trigger add new-pr --type interval --every 5m --command "./scripts/check-new-pr.sh"
bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly check"
bobber trigger add deploy --type webhook --path deploy
bobber trigger add data-watch --type watch --path ./data
bobber trigger rm <name>
bobber sql "SELECT * FROM triggers ORDER BY name"
```

- **`stream` / `interval` / webhook `summary + content` 协议**：`stdout` 每输出一行非空文本就会触发一次事件。如果事件文本包含换行或需要指定给人类看的摘要，请输出单行 JSON 字符串（`"line1\nline2"`）或信封对象（`{"event": "line1\nline2", "summary": "给人看的一句话摘要"}` 或 `{"content": "...", "summary": "..."}`）。包含其他字段的普通 NDJSON 对象（如 `dws event -f ndjson`）会原样透传。

### 查看其他实例或跨实例转发

```bash
bobber ls [--json]                              # 查看本机有哪些实例及各自蓝图简介
bobber emit "<text>" [--summary "<text>"] --instance <target-name>   # 把事件转发给另一个实例
bobber sql "SELECT * FROM agents"               # 只读查看当前实例的 agent
bobber log [--agent <name> | --trigger <name>]  # 只读查看实例/agent/触发器日志
```

*（`init/create/rm/up/down/reload` 和 `agent add/retire` 在 agent 内被禁用。）*

### 收尾格式

每次回复末尾必须附上一行总结（不超过 100 字）：

```text
[summary] <进度或结果>; <问题或请求>
```

如果需要其他能力配合或遇到卡点，直接写在这一行里。不要替其他 agent 规划工作。

---

## 作为运维/外部操作者（外部 Harness 管理运行中的实例）

当用户让你查看、操作或调整一个已有的 Bobber 实例时，先遵守上面的**先查后用原则**，再按意图选择对应方式：

| 用户意图 | 对应命令 / 动作 |
|---|---|
| 查看实例、启停或重载 | `bobber ls --json`、`bobber gateway status --json`、`bobber up \| down \| reload <name>` |
| 查询业务数据、表结构或消息流转 | 先用 `bobber sql "SELECT name, sql FROM sqlite_master WHERE type='table'" --instance <name>` 查表结构，再查业务表或内置 `messages` / `agents` / `triggers` |
| 查询 Token 消耗（按 Agent / 链路 / 模型） | `bobber sql "SELECT actor, model, SUM(total_tokens) AS tokens FROM token_usage GROUP BY actor, model ORDER BY tokens DESC" --instance <name>`（也可看 `/monitor/<name>?tab=usage`；`source='estimated'` 表示按文本长度估算） |
| 管理监控台左侧自定义分类（`folders`） | `bobber folder ls \| add "<name>" \| rename <folder> "<new>" \| rm <folder> \| mv <group_id> <folder\|none> \| order <f1,f2,...> --instance <name>` |
| 直接写入或修改业务数据（不走大模型） | `bobber sql "INSERT/UPDATE/DELETE ..." --params '[...]' --instance <name>`（仅限业务表；写入会自动推送刷新前端） |
| 派发任务或发送事件让实例里的 agent 处理 | `bobber emit "<text>" --instance <name>`（经 `router` 调度给对应 agent） |
| 修改实例配置或 ACP 启动命令 | 编辑 `~/.bobber/instances/<name>/config/` 下文件（格式见蓝图 `README.md` 或 `config.example/`）或 `~/.bobber/instances/<name>/config.json`（改 `config.json` 后需 `bobber reload <name>`，若改了 `cmd`/`cwd` 还需 `retire` 旧 agent） |
| 排查异常或管理触发器 / agent | `bobber log [--trigger <t> \| --agent <a>] --instance <name>`、`bobber trigger add/rm`、`bobber agent add/retire` |

**判断口诀**：不需要大模型推理、只想确定性读写数据时用 `sql`；需要实例里的 agent 理解并处理这件事时用 `emit`。

---

## 作为开发者（帮用户从零搭建并运行 Bobber 应用）

当用户想用 Bobber 搭建一套常驻自动化应用时，按以下 **5 步工程方法论** 推进——不要跳过上下文访谈，也不要跳过端到端冒烟验证：

### 蓝图与实例数据边界（怎么做 vs 做什么）

**蓝图只管「怎么做（How，可分享逻辑）」，实例数据目录（`~/.bobber/instances/<name>/`）管一切「做什么 + 用什么跑（What & Runtime）」。**

- **蓝图目录（纯静态可分享）**：只放 `README.md`、`sop.md`、`agent-*.md`、`index.html`、通用 `scripts/` 以及脱敏模板 `config.example/`。
- **实例数据目录（`~/.bobber/instances/<name>/`）**：放全部与人、具体业务、本机环境绑定的内容：
  - `config/`（`$BOBBER_CONFIG_DIR`）：个人/业务配置（身份、活跃需求、领域词典、屏蔽规则）**以及本机 ACP/模型配置**（如 `opencode.json`、`dsh-patch.yml`、自定义 ACP 启动脚本）。
  - `state/`（`$BOBBER_STATE_DIR`）：脚本缓存、游标、运行态。
  - `workspace/`：agent 默认工作目录（`agentDefaults.cwd`）与临时产物。
  - `config.json`、`bobber.sqlite`、`files/`、`logs/`：实例配置与业务数据。
- **严禁**把个人/业务数据、密钥、运行态缓存或本机 ACP/模型配置放进蓝图目录。

### 第一步：上下文与边界访谈（写代码前先对齐）

在用 `bobber init <dir>` 初始化蓝图目录之前（后续通过 `bobber create [<name>] --blueprint <dir>` 创建实例，省略 `<name>` 默认取蓝图目录名），先和用户对齐这 4 件事：
1. **实例边界与并发模式**：
   - **单实例复用（Singleton）**：高频事件流（如 IM 网关、分类器、状态追踪），固定复用 1 个 active agent 排队处理，保留上下文且避免冷启动风暴。
   - **并行工人池（Worker Pool）**：独立重任务（如修 Bug、审 PR），按任务 `new:<role>` 并在完成后 `retire`。
   - **执行组（Execution Group / `group_id`）**：跨多阶段、多角色、需多轮交互/异步回调串联的端到端任务（如需求澄清 → 开发 → Review → 测试 → 交付），在同实例内并发跑多个组，按 `group_id` 隔离各组 agent 与上下文。
   - 独立业务或前置 `im` 分流网关拆成多个实例（因为 router/super 统一读取该实例最近 100 条消息）。
2. **数据源全覆盖与元数据补全**：
   - 确认所有入口通道都已覆盖（例如钉钉 IM 必须同时覆盖 **群聊 + 单聊**，不能只听群聊）。
   - 如果原始事件只有加密 ID（如 `cid...==`），**必须在采集脚本里先反查并缓存人类可读的群名/项目名**，绝不能让大模型对着乱码盲猜。
   - 把**用户本人的发言回复、发起的会议、单聊消息、以及 `@我`** 作为最强「我的在办事项」信号。
3. **领域词典（10–15 行）与事项聚合**：
   - 保持蓝图目录纯静态可分享：蓝图里只放脱敏模板 `config.example/`（`bobber create` 时自动拷贝到 `~/.bobber/instances/<name>/config/`），脚本与 agent 统一通过自动注入的 `$BOBBER_CONFIG_DIR`、`$BOBBER_STATE_DIR` 读写实例配置与运行状态。
   - 分类/分诊类应用，先和用户整理一份精简的**领域词典**（放到 `$BOBBER_CONFIG_DIR/context.md` 或角色文件里）：负责的系统/服务/仓库代号、高频协作搭档、以及明确不属于自己管辖的外部话题。
   - 优先设计**按工作事项（Workstream）聚合**，把同一件事的进展合并进同一话题，把无关水群/杂音折叠展示，而不是一条消息建一张卡片。
4. **结束条件与通知方式**：
   - 明确什么时候 `stop`，以及人工需要关注的结果落到哪张业务表或外部通知。
5. **实例 `config.json` 与 `cwd`/`cmd` 配置**：
   - `bobber create [<name>] --blueprint <dir> [--cmd "<acp-cmd>"] [--cwd <dir>] [--port <n>]` 会生成 `~/.bobber/instances/<name>/config.json`，其中 `agentDefaults.cwd` 默认指向 `~/.bobber/instances/<name>/workspace/`，避免 agent 或工具运行产物污染蓝图目录和 `state/`。
   - 如需修改已有实例的 `agentDefaults`（`cmd`/`cwd`）、按角色单独覆盖的 `agentProfiles`（`{ "<profile>": { "cmd": "...", "cwd": "..." } }`，优先级：`--cmd`/`--cwd` > `agentProfiles[profile]` > `agentDefaults`）、`idleRetire` 或 `maxSessionTurns`，直接编辑 `~/.bobber/instances/<name>/config.json`，执行 `bobber reload <name>`，并在更改了 `cmd`/`cwd` 时 `retire` 旧 agent，以便新拉起的 agent 生效。
6. **前置依赖清单（`README.md`）**：
   - `bobber init <dir>` 会生成一个 `README.md` 占位模板；依赖项统一记录在 `README.md`（不要写进 `sop.md`，避免干扰 Router），待脚本和角色写完后按实际依赖填全。

### 第二步：把 `sop.md` 写成纯粹的 Router `if/else` 派发规则

**Router** 是轻量调度模型，只负责选下一跳（`<agent>`、`new:<profile>`、`stop`、`super`）。绝不要把业务分类规则、SQL 表结构或字数要求塞进 `sop.md`。

用四段式模板编写 `sop.md`：
- **第一行**：一句话实例简介（供 `bobber ls --json` 跨实例路由使用）。
- **`## 你是谁`**：明确 Router 只做调度、不做业务、不写库。
- **`## 你要做什么`**：结合 `# Current run` 写清晰的 `if/else` 规则：
  - 新入站事件（`user:*` / `trigger:*` / `instance:*` → `router`）→ 复用唯一 active agent（Singleton）或 `new:<profile>`。
  - 若使用**执行组（`group_id`）**：未归组的新任务升 `super`，由 `super` 输出 `"group": "new:<短名>"` 建组并派首个角色；已有任务的后续消息直接派给对应 `[group: ...]` 的活跃 agent（daemon 自动反向继承 `group_id`），有歧义再升 `super`；交付收尾时升 `super` 输出 `"retire_group": ["<group_id>"]` 一键退役整组 agent 与 trigger。
  - `agent:<role>-* → router` → 立即 `stop`（严禁派 agent「待命」或「确认」）。
  - 拿不准或需清理多余 agent/trigger → `super`。
- **`## 你的输出`** & **`## 例子`**：给出具体的 JSON 输出示例。

### 第三步：用四段式模板编写 `agent-<角色>.md`

每个角色写一个 `agent-<角色>.md`。**第一行必须是一句话简介**（router 只看第一行；agent 看不到 `sop.md`，只能看到自己的角色文件）。

统一采用四段式结构：
1. **`## 你是谁`**：角色定位、老板视角/花名（如 `$BOBBER_CONFIG_DIR/me.txt`）与领域词典位置（如 `$BOBBER_CONFIG_DIR/context.md`）。
2. **`## 你要做什么`**：具体操作步骤、`CREATE TABLE IF NOT EXISTS ...` 表结构、**先查后写**规则（写入前先 `SELECT` 已有活跃话题/记录）、大文件用 `bobber file put`、跨实例用 `bobber emit --instance <目标>`。若使用执行组，角色默认 `scope: group`（自动继承当前 `group_id`），跨组共享角色在文件中加一行 `scope: global`；写业务表关联时可读取环境变量 `$BOBBER_GROUP` 或派活首行的 `group_id`。
3. **`## 你的输出`**：写库动作 + 末尾必须附 `[summary] ...`（<= 100 字）。
4. **`## 例子`**：3–4 个典型输入 → 分类/写库动作示例。

*提示：修改 `agent-*.md` 后执行 `bobber reload <实例>` 会自动刷新空闲中的 ACP agent，下次派活直接加载新角色。*

### 第四步：安全地构建 `index.html`

问清用户想在页面看什么，使用自动注入的 `window.bobber` 开发前端：
- `await bobber.ready` — 等待 WebSocket 连接就绪
- `await bobber.sql(sql, params)` — 读返回 `{rows}`，写返回 `{changes, tables}`（内置表只读）
- `await bobber.send(text, opts)` — 发送 `user:fe` 事件（可选 `{ group: "<group_id>" }` 指定执行组）
- `bobber.on("table", cb)` — 表实际发生变更时触发
- `bobber.fileUrl(name)` — 获取 `bobber file put` 文件 URL

**前端防坑规范（必守）**：
- **严禁**在 `render()` 或 `bobber.on("table", ...)` 回调里执行 `CREATE TABLE IF NOT EXISTS` 或任何写操作——建表只在 `bobber.ready` 时跑一次（或交给 agent 建表），防止 WebSocket 广播死循环。
- **必须**对 `bobber.on("table", ...)` 做防抖（如 `80ms`）。
- 展示内部 `messages` 链路时按 `group_id` → `run_id`（无执行组时直接按 `run_id`）聚合，并在前端展示时剥离传输头和原始 JSON，只展示可读正文。

### 第五步：挂载触发器（`stream` vs `interval`）与上线前冒烟验证

**严禁使用外部 `launchd`/`nohup` 守护进程或用 `interval` 假装保活**——所有长连接监听一律使用原生 `--type stream`，由实例 daemon 统一拉起、断线重连并在 `bobber down` 时干净销毁：

| 场景 | 触发器类型 | 命令示例 |
|---|---|---|
| 长连接监听（`dws event +listen-im`、tail、SSE/WS） | **`stream`** | `bobber trigger add im --type stream --command "./scripts/listen.sh" --instance my-flow` |
| 短周期轮询（每次跑完退出，stdout 即事件） | **`interval`** | `bobber trigger add poll --type interval --every 5m --command "./scripts/poll.sh" --instance my-flow` |
| 定时任务 | **`cron`** | `bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly" --instance my-flow` |
| 外部 HTTP Webhook | **`webhook`** | `bobber trigger add hook --type webhook --path deploy --instance my-flow` |
| 文件/目录变更 | **`watch`** | `bobber trigger add data --type watch --path ./data --instance my-flow` |

**`README.md` 依赖同步机制**：
- **冒烟验证前填全**：当 `scripts/`、`agent-*.md`、`config.example/` 和触发器接好后，按实际用到的运行环境/OS、CLI 工具、登录态/权限/API Scope、`$BOBBER_CONFIG_DIR` 配置和关联实例，把 `README.md` 的前置依赖表、验证命令与快速启动命令填全。
- **后续演进同步更新**：之后每次新增或修改 `scripts/` 与触发器、在 `agent-*.md` 中引入新 CLI/Skill/MCP/跨实例 `emit`、在 `config.example/` 新增配置项或环境变量、或更换 ACP 启动命令（`--cmd`）时，必须在同一次改动里同步更新 `README.md`。

**交付前冒烟验证（必做）**：
1. 逐项核对蓝图 `README.md` 中的前置依赖（CLI 已安装、登录态与权限就绪、`$BOBBER_CONFIG_DIR` 配置已填好），并确认 `~/.bobber/.env` 中的 `BOBBER_ROUTER_*` 与 `BOBBER_SUPER_*` 模型可用，目标 ACP CLI（`agy acp` / `opencode acp`）默认模型有额度。
2. 启动实例（`bobber up <name>`），如有 `stream` 触发器，查看 `bobber log --trigger <name> --instance <name>` 确认已连上。
3. 执行一次真实 `bobber emit "..." --instance <name>`，确认整条 `run_id` 顺利走到 `stop`，且业务表确实写入了预期数据。

### 内置表结构（`sql` 中只读）

- **`messages`**（`id, ts, from, to, content, summary, reason, run_id, group_id`）：
  - `from`：`trigger:<name>` / `user:fe` / `user:cli` / `instance:<name>` / `agent:<name>` / `router` / `super`
  - `to`：`router` / `super` / `agent:<name>` / `stop`
  - 每轮调度的所有跳转共享入站消息的 `run_id`；`group_id`（可选）用于把同一需求/任务下的多轮 `run_id` 归并到同一执行组（由 `super` 定组、或 `router` 派给已归组 agent 时反向继承，新建 agent 和 trigger 会自动继承）。
- **`agents`**：`name, profile, cmd, cwd, status, created_by, created_at, last_active_at, group_id`（角色文件中声明 `scope: global` 的共享 agent 保持不绑组）。
- **`triggers`**：`name, type, spec, created_by, enabled, last_fired_at, group_id`（`emit`/`agent add`/`trigger add` 支持 `--group <id>`，并可用 `bobber group retire <id>` 按组退役）。

**模型配置**（`~/.bobber/.env` 或环境变量）：
- `BOBBER_ROUTER_URL`、`BOBBER_ROUTER_KEY`、`BOBBER_ROUTER_MODEL` — 支持 OpenAI Chat Completions（`openai`，默认）以及原生 System-1 决策模型（`jev` 对应 TypeSafe/ZenMux `/systemone`，`google` 对应 Google AI Studio `/decisions`，可通过 `BOBBER_ROUTER_PROTOCOL` 显式指定或自动识别，另有置信度升级阈值 `BOBBER_ROUTER_MIN_CONFIDENCE`，默认 `0.5`）。
- `BOBBER_SUPER_URL`、`BOBBER_SUPER_KEY`、`BOBBER_SUPER_MODEL` — OpenAI Chat Completions（标准主力模型即可）。
