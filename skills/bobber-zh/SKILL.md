---
name: bobber-zh
description: bobber 技能的中文翻译版，仅供人阅读参考，不安装、不作为 skill 加载。英文原版见 ../bobber/SKILL.md。
---

# Bobber

Bobber 是一个常驻运行的多 agent **应用（App）**运行时。你用静态**蓝图（Blueprint：`groups/<kind>/router.md`、`groups/<kind>/roles/<role>.md`、`groups/<kind>/views/index.html`、脚本）**定义应用，再拉起一个或多个**实例（Instance：独立 daemon + SQLite 数据目录）**接收各类事件（`stream`、`interval`、`cron`、`webhook`、`watch` 触发器、用户消息、agent 回复、跨实例转发），由该群类型对应的 **router**（带确定性 `fallback`）判断下一步交给谁，再把任务派给 ACP agent（`agy acp`、`opencode acp` 等）。所有记录都存在 SQLite 里，前端直接读表展示。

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
   - 在创建、启动、运维或修改任何蓝图/实例之前，**先阅读该蓝图目录下的 `README.md`（以及 `knowledge.example/README.md`，若有）**，确保不遗漏前置依赖、`$BOBBER_KNOWLEDGE_DIR` 长期知识/配置或必需触发器（如 `bobber-dws`）。
   - 若实例存在但为 `"status": "down"`，执行 `bobber up <name>`（会自动拉起统一网关）。
   - 若仅网关未启动，执行 `bobber gateway up`（支持 `bobber gateway [up|down|status] [--port <n>]`）。
   - 只有确认没有匹配的现有实例时，才执行 `bobber create`。
4. **端口约定**：统一网关默认从 `7500` 起监听（被占自动 `+1` 顺延），按 `/instance/<name>/` 路径转发所有实例；实例内部 daemon 默认从 `7501` 起分配（被占自动顺延）。

---

## 作为 agent（`BOBBER_AGENT` 已设置）

你只管做好自己的任务，下一步交给谁由调度器决定。环境变量 `BOBBER_INSTANCE` 已自动设置，`sql`、`file`、`trigger`、`log` 都会直接作用在当前实例上。长期共享知识目录为 `$BOBBER_KNOWLEDGE_DIR`（`~/.bobber/instances/<name>/knowledge/`），短期会话工作区为 `$BOBBER_WORKSPACE_DIR`（`~/.bobber/instances/<name>/workspace/`），脚本运行时状态/缓存目录为 `$BOBBER_STATE_DIR`（`~/.bobber/instances/<name>/storage/state/`）。

派活消息里已经直接附带了 `run_id`、入站消息 `id`、`from` 和事件正文。如需查看跨轮次的上下文，先查最近消息：
```bash
bobber sql 'SELECT id, run_id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'
```

### 存结果（先查后写）

按 tables/ 的表结构和角色约定写入。对于有状态的跟踪表、聚类话题表或分类表，**写入前必须先 `SELECT` 已有活跃记录**，把同一主题的后续消息合并进去，避免重复建单：

```bash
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
bobber trigger add daily-review --type interval --every 24h --check-every 1h --group inbox --to reviewer --text "复盘新条目"
bobber trigger add nightly --type cron --expr "0 2 * * *" --text "nightly check"
bobber trigger add deploy --type webhook --path deploy
bobber trigger add data-watch --type watch --path ./data
bobber trigger rm <name>
bobber sql "SELECT * FROM triggers ORDER BY name"
```

- 配置 `--check-every` 后，守护进程在注册、启动、重载时立即检查，此后按指定周期检查。检查本身不调用模型。首次立即执行，以后从 `triggers.last_success_at` 起算 `--every`。错过多次只补一次，执行中不重入，失败后下次检查重试。未配置时仍等待一个 `--every` 周期才首次触发。
- `interval` 在 `--text` 和 `--command` 中二选一。启用检查时，命令成功退出且没有事件就算完成。有消息时等待角色执行完成，任务失败的回复以 `[error]` 开头供下次重试。所有触发器都可以用 `--group <id> --to <role>` 直达已有未归档组的角色，跳过 Router，只执行一轮。
- **`stream` / `interval` / webhook `summary + content` 协议**：`stdout` 每输出一行非空文本就会触发一次事件。如果事件文本包含换行或需要指定给人类看的摘要，请输出单行 JSON 字符串（`"line1\nline2"`）或信封对象（`{"event": "line1\nline2", "summary": "给人看的一句话摘要"}` 或 `{"content": "...", "summary": "..."}`）。包含其他字段的普通 NDJSON 对象（如 `dws event -f ndjson`）会原样透传。

### 查看其他实例或跨实例转发

```bash
bobber ls [--json]                              # 查看本机有哪些实例及各自蓝图简介
bobber emit "<text>" [--summary "<text>"] --instance <target-name>   # 把事件转发给另一个实例
bobber sql "SELECT * FROM agents"               # 只读查看当前实例的 agent
bobber log [--agent <name> | --trigger <name>]  # 只读查看实例/agent/触发器日志
```

*（`init/create/rm/up/down/reload` 和 `agent add/retire` 在 agent 内被禁用。）*

### 回复摘要

群聊中可以在末尾另起一行写摘要，非群聊每次回复都要附上。摘要建议控制在 500 字以内，超出仍完整保留。省略摘要时，Bobber 使用完整回复作为摘要。

```text
[summary] <进度或结果>; <问题或请求>
```

在摘要中说明需要的协助或遇到的阻碍。群内交接请在正文中使用 `@角色`。不要替其他 agent 规划工作。

---

## 作为运维/外部操作者（外部 Harness 管理运行中的实例）

当用户让你查看、操作或调整一个已有的 Bobber 实例时，先遵守上面的**先查后用原则**，再按意图选择对应方式：

| 用户意图 | 对应命令 / 动作 |
|---|---|
| 查看实例、启停或重载 | `bobber ls --json`、`bobber gateway status --json`、`bobber up \| down \| reload <name>` |
| 查询业务数据、表结构或消息流转 | 先用 `bobber sql "SELECT name, sql FROM sqlite_master WHERE type='table'" --instance <name>` 查表结构，再查业务表或内置 `messages` / `agents` / `triggers` |
| 查询 Token 消耗（按 Agent / 链路 / 模型） | `bobber sql "SELECT actor, model, SUM(total_tokens) AS tokens FROM token_usage GROUP BY actor, model ORDER BY tokens DESC" --instance <name>`（也可在 `/group/<name>/<groupId>` 中查看；`source='estimated'` 表示按文本长度估算） |
| 管理监控台左侧自定义分类（`folders`） | `bobber folder ls \| add "<name>" \| rename <folder> "<new>" \| rm <folder> \| mv <group_id> <folder\|none> \| order <f1,f2,...> --instance <name>` |
| 直接写入或修改业务数据（不走大模型） | `bobber sql "INSERT/UPDATE/DELETE ..." --params '[...]' --instance <name>`（仅限业务表；写入会自动推送刷新前端） |
| 向分组发送任务、事件或替用户 `@角色` 发言 | 用 `bobber emit "<text>" --group <group_id> --instance <name>` 将用户请求发进指定组。用户也可在蓝图旁的 Bobber 群聊框中直接发言，Enter 发送，Shift+Enter 换行。 |
| `bobber emit "<text>" --group <id> --to <role> --instance <name>` | 向已有且未归档组的指定 Agent 角色派发一轮，跳过模型路由。返回消息入队 ID，执行结果需另查。 |
| `bobber emit --group <id> --to <role> --route-after --instance <name> -- "<text>"` | 指定首轮角色，回复后在同一轮任务中恢复组路由。首轮计入 `max_turns`。需要配置路由模型才能继续交接，路由不可用时按组员回复后的兜底规则停止。 |
| 修改蓝图或配置后重载并刷新 Bobber 面板 | 修改 `router.md` / `<role>.md` / `config.json` 后执行 `bobber reload <name>`；修改 `groups/<kind>/views/index.html` 或网关视图后，调用 `open_bobber` 并带上变化的查询参数（如 `/group/<name>/<groupId>?r=<ts>`）强制刷新插件 `iframe` |
| 修改实例长期知识或 ACP 启动命令 | 编辑 `~/.bobber/instances/<name>/knowledge/` 下文件（格式见蓝图 `README.md` 或 `knowledge.example/`）或 `~/.bobber/instances/<name>/config.json`（改 `config.json` 后需 `bobber reload <name>`，空闲 agent 会自动重启生效，无需 `retire`） |
| 排查异常或管理触发器 / agent | `bobber log [--trigger <t> \| --agent <a>] --instance <name>`、`bobber trigger add/rm`、`bobber agent add/retire` |

**判断口诀**：不需要大模型推理、只想确定性读写数据时用 `sql`；需要实例里的 agent 理解并处理这件事时用 `emit`。

---

## 作为开发者（搭建并运行 Bobber 应用）

按 5 步流程推进，不要跳过边界对齐与上线前冒烟验证。

### 蓝图与实例边界
蓝图是应用中纯静态、可分享的部分：说明文档、路由与角色文件、页面、通用脚本和脱敏的配置样例。实例是一份正在运行的副本，位于 Bobber 主目录下，存放所有个人或运行相关的内容：配置、缓存与游标、默认工作目录、数据库、文件和日志。严禁把密钥、个人上下文或本机 ACP 配置放进蓝图。

实例级覆盖写在 `config.json` 里：agent 档案覆盖默认值，命令行显式参数优先级最高。修改后重载实例即可，空闲的 agent 会自动重启并使用新配置，无需退役（正在运行任务的 agent 在下次空闲重载时生效）。

示例：
- 蓝图：`README.md`、`groups/<kind>/router.md`、`groups/<kind>/roles/<role>.md`、`groups/<kind>/views/index.html`、`scripts/`、`knowledge.example/`
- 实例（`~/.bobber/instances/<name>/`）：外层固定 4 项 —— `config.json`、`knowledge/`（`$BOBBER_KNOWLEDGE_DIR`，内部子目录由各蓝图自由组织）、`workspace/`（`$BOBBER_WORKSPACE_DIR`，Agent 默认 `cwd`，内部子目录自由组织）、`storage/`（`bobber.sqlite`、`daemon.pid`、`state/` → `$BOBBER_STATE_DIR`、`logs/`、按需创建的 `files/`）。`knowledge/` 对前端只读开放，凭据/密钥一律放 `storage/state/` 或 `~/.bobber/.env`。
- 覆盖：`agentProfiles: { "<profile>": { "cmd", "cwd", "model" } }`，优先级 `--cmd`/`--cwd` > `agentProfiles` > `agentDefaults`，然后执行 `bobber reload <name>`
- **会话轮换**：`maxSessionTurns` 默认为 `0`（不限轮数），可用 `agentProfiles.<角色>.maxSessionTurns` 覆盖，包括设为 `0`。`agents` 表中的 `acp_session_id` 和 `acp_session_turns` 在重启后保留。恢复需要执行器支持并保留历史。轮换、退役、启动指令或执行器配置变化都会阻止复用。

### 1. 动手前先对齐架构
先定下群类型与输出位置，再动手写文件。`bobber init <dir>` 只是把起始模板文件（`README.md`、`inbox/views/index.html`、`groups/default/router.md`、`groups/default/roles/worker.md`, `groups/default/tables/results.sql`、`groups/default/views/index.html`）放进指定目录，已存在的文件会跳过；它只是初始化目录，不会替你设计蓝图。

1. **群类型隔离（`groups/<kind>/`）**：不同业务流按目录隔离（例如 `groups/inbox/` 标 `inbound: true` 承接未归组事件分拣，`groups/dev/` 标 `default: true` 承接默认工作流）。群类型持久化在 `groups.kind`（也可用 `bobber group create "<title>" --kind <kind>` 指定）。
2. 采集与上下文：外部不透明 ID（群、仓库、工单）在采集脚本里先转成可读名称再发出；个人或业务词典放在实例配置目录。
3. 终止与输出：明确 `stop` / `user` 交接条件和结果落盘位置（SQLite 表、页面或外部通知）。

### 2. 编写 `groups/<kind>/router.md`
- **Frontmatter**：`inbound: true`（承接未归组 `emit`/触发器的群类型）、`user_role: <name>`（默认 `user`）、`fallback: <role>`、`max_turns: <n>`、`context: [...]`。
- **初始消息如何决定交给谁**：
  - **未带 `--group` 的入站事件**：自动落入标了 `inbound: true` 的群类型（`group_id = <kind>`）；若未标注则回退到 `default: true` → `default` → 字母序第一个群类型。
  - **带 `--group <id>` 的事件**：按优先级解析所属 `kind`：(1) SQLite `groups.kind` 记录，(2) 同名目录 `groups/<group_id>/router.md`，(3) `default: true` → `default` → 字母序第一个群类型。
  - **群内选人**：router 只在该 `kind` 的 `<role>.md`、`<user_role>` 与 `stop` 之间选择；若未配置路由模型或置信度过低，则按 `fallback` 确定性兜底。 首轮路由失败、置信度不足或未配置模型时，只有 `fallback` 指向本组有效角色才会兜底派发。省略该字段或角色不存在时，本轮停止，原因见 `messages.reason`。显式 `--to` 仍会投递。
- **正文**：纯 if/else 路由规则，仅在该群类型的 `<role>.md`、`<user_role>` 与 `stop` 之间流转；router 会看到本组最近 20 条消息与当前这一轮。

### 3. 编写 `groups/<kind>/roles/<角色>.md`
第 1 行（可选 YAML frontmatter 之后）是一句话角色简介：Router 与同组队友只看这一行，每个 agent 只看自己的角色文件及同 `kind` 队友。如需在 session 启动时自动注入 `$BOBBER_KNOWLEDGE_DIR` 下的配置/词典，同样可在顶部 frontmatter 中声明 `context: [file1, sub/file2]`。正文写操作步骤、缺表时建表，并且先查后写（写入前先检查已有的活跃记录）。大文件走文件存储，跨实例转发走 emit。

示例：
- 写明表名，`INSERT`/`UPDATE` 前先 `SELECT` 已有记录
- 大文件：`bobber file put`
- 跨实例转发：`bobber emit --instance <目标>`
- 群聊回复可在末尾另起一行写 `[summary] <结果>；<问题>`。

### 4. 安全构建 `groups/<kind>/views/index.html`

**蓝图视图必须遵守以下规则**

- `inbox/views/` 和 `groups/<kind>/views/` 只放 HTML 文件。脚本和样式内联在使用它们的 HTML 中。禁止在蓝图中创建、打包或引入独立的 `.js`、`.mjs` 文件。
- 复杂页面可以按功能拆成多个 HTML 文件。例如，`index.html` 可通过 `await bobber.mount("./graph.html", "#canvas")` 嵌入 `graph.html`。子视图自行管理结构、样式和交互，被挂载的 HTML 使用内联普通 `<script>`。
- 数据格式保持简洁。只存必要字段，复用已有 ID，展示值在渲染时计算，避免冗余字段和不必要的嵌套。

Bobber 提供通用前端功能，群聊会自动格式化收到的消息和听记。在视图中用 `const chat = await bobber.chat()` 获取消息工具，调用 `chat.messagesFor(row)` 解析记录，用 `chat.renderBody(text)` 渲染链接和图片预览。需要流程图时用 `const mermaid = await bobber.mermaid()` 按需加载本地渲染库。

每个群类型保留一个 `router.md`。角色、业务表和视图分别放入 `roles/*.md`、`tables/*.sql`、`views/*.html`。启动和重载时，在同一实例的 SQLite 库内按群类型和文件名顺序执行建表脚本。每张表一个文件，使用 `CREATE TABLE IF NOT EXISTS`，索引使用 `CREATE INDEX IF NOT EXISTS`。脚本失败则整批回滚，已有表不会自动迁移。没有 `roles/` 或 `views/index.html` 时分别回退到原来的角色目录或入口。

打开 `/` 或 `/hub` 总会先看到实例列表。即使只有一个实例，也需要点击运行中的实例才能进入首页。列表中可以启动或停止实例。停止前会要求确认，进行中的任务和事件监听会中断。`/hub?instance=<name>` 可直接打开指定实例，左上角的「实例列表」链接可返回列表。

新建蓝图时，`bobber init` 会生成 `inbox/views/index.html`。`inbox/` 与 `groups/`、`knowledge.example/` 并列。实例运行时，Hub 加载该首页，保留实例切换、新建分类、新建分组、归档和刷新。未提供首页时继续显示内置看板。首页可使用 `window.bobber`，初始没有选中的组。将数据库中的分类 ID 和组 ID 分别写入元素的 `data-bobber-folder` 和 `data-bobber-group` 属性，便可使用 Hub 右键菜单。将组标签写入 `data-bobber-tag` 可显示颜色标记。

单独提供视图不改变消息路由。要在根目录定义 `inbox` 群类型，可添加 `inbox/router.md`、`inbox/roles/` 和 `inbox/tables/`。根目录的路由优先于 `groups/inbox/router.md`。在路由中设置 `inbound: true` 可接收未指定目标组的事件。

蓝图首页右侧的 Bobber 群聊连接到接收未指定目标事件的组。切换首页中的主题不会改变发送目标。群聊宽度可从 400px 拖到页面宽度的 40%。页面窄于 1000px 时默认收起，打开后悬浮显示。

群页面打开 `views/index.html`。在任意视图内用 `await bobber.mount("./graph.html", "#canvas")` 复用同组 HTML，也可以跨组。挂载保留调用方的群上下文，使用 Shadow DOM 隔离样式。只挂载可信蓝图中的单文件 HTML，使用内联普通脚本、局部 document 查询和 addEventListener。顶层函数自动可用，异步初始化可定义 `async function ready()`，挂载会等待它完成。

```js
const graph = await bobber.mount("../../arch/views/graph.html", "#canvas");
graph.highlightPath(["client", "gateway", "decision"]);
```

页面通过注入的 `window.bobber` 访问所有数据（`bobber.sql(sql, params)` 返回 `{ rows }`）。群详情页 `/group/<instance>/<groupId>` 会按组类型以 `iframe` 嵌入 `groups/<kind>/views/index.html?group=<id>&embed=1`：检测到 `window.bobber.embedded` 为真时，应隐藏蓝图自带的冗余顶栏，并采用紧凑的响应式排版适配视口；独立打开时再展示完整顶栏。必守规则：严禁在渲染或表变更回调里建表或写 SQL（建表只在就绪时执行一次，或交给 agent）；表变更回调需要防抖（约 80ms）；消息按 `group_id`、再按 `run_id` 聚合。

示例：
- 接口：`bobber.ready`、`bobber.groupId`、`bobber.folderId`、`bobber.embedded`、`bobber.sql(sql, params)`、`bobber.send(text, opts)`、`bobber.on("table", cb)`、`bobber.fileUrl(name)`、`bobber.knowledge.{ls,read,url}`、`bobber.workspace.{ls,read,url}`
- 禁止：在 `render()` 或 `bobber.on("table", ...)` 里 `CREATE TABLE`

### 5. 挂载触发器、同步文档与冒烟验证
长连接监听一律使用 daemon 托管的 stream 触发器（禁止外部 `nohup`/`launchd` 或 interval 假保活），周期或事件任务使用 interval、cron、webhook、watch。每次增改脚本、触发器、外部 CLI 或配置项，同步更新 README 的前置依赖表。上线前做冒烟验证：核对环境文件与前置依赖，启动实例，查看日志，发一条真实测试事件，确认消息走到 `stop` 且业务表写入预期数据。

示例：
- 长连接监听：`--type stream`
- 优先复用已有外部适配器（避免重复写脚本）：
  - **钉钉（`dws`）**：`bobber-dws`（`https://github.com/sien75/bobber-dws-adapter`，可用 `which bobber-dws` 检查）提供 `bobber-dws stream --kind group|direct`、`bobber-dws minutes` 与 `bobber-dws notify`，通过 `--config-dir`（如 `$BOBBER_KNOWLEDGE_DIR/context`）与 `$BOBBER_STATE_DIR` 隔离配置与状态。
- 周期或事件：`interval` / `cron` / `webhook` / `watch`
- 冒烟验证：核对 `~/.bobber/.env` → `bobber up <name>` → `bobber log` → `bobber emit "..." --instance <name>` → `messages` 走到 `stop`；每次修改蓝图文件（`router.md`、`<role>.md`、`groups/<kind>/views/index.html`）后，都要 `bobber reload <name>` 并用 `open_bobber`（带 `?r=<ts>`）刷新 Bobber 面板。

### 内置只读表与 `.env`
`sql` 命令可以只读查询下列内置表；`.env` 用于配置可选的 Router 模型。

示例：
- **`messages`**（`id, ts, from, to, content, summary, reason, run_id, group_id`）：`from` = `trigger:*` / `user:fe|cli` / `instance:*` / `agent:*` / `router`；`to` = `router` / `agent:*` / `user` / `stop`。
- **`agents`**、**`triggers`**、**`groups`**（`id, title, folder_id, kind, archived, updated_at`）、**`folders`**、**`token_usage`**。
- **`.env`**：`BOBBER_ROUTER_{URL,KEY,MODEL}`（`BOBBER_ROUTER_PROTOCOL`: `jev` | `google` | `openai`；可选，不配则各群按 `fallback` 规则确定性派发，`BOBBER_ROUTER_MIN_CONFIDENCE` 默认 `0.5`）。
