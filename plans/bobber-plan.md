# Bobber 方案

## 1. 要解决什么

现在的 coding agent（Claude Code / Codex / Antigravity）有两个短板：

- **不能持续运行**：只能你问一句它答一句。做不到"盯着某件事，一有动静就自动干活，关键时刻叫人"。
- **没有可视化**：只有对话流，人很难一眼看清进度和关键信息。

Bobber 要做的是：**一个常驻运行的多 agent 协作框架。干活的直接用现成的 agent，进度用前端展示，关键节点通知人。**

## 2. 架构图

![Bobber 架构图](architecture.jpg)

## 3. 核心概念

| 概念 | 说明 |
|---|---|
| **SOP** | 一个自动化场景的定义：用自然语言写的流程规则、业务数据怎么存，以及若干 agent 角色描述（`agent-xxx.md`）。由用户在自己的 harness 里编写（开发时）。 |
| **instance（实例）** | 一个运行单元：一个 SOP + 一个 daemon + 一份存储。Bobber 可以同时跑多个 instance，彼此互不影响。 |
| **daemon** | instance 的常驻进程，是唯一的中转站。负责执行 trigger、接收消息、调度（router + super）、通过 ACP 调用 agent、托管用户的 `index.html` 并提供 WebSocket。 |
| **router** | daemon 内置的一级调度，用轻量模型（flash 级）。每个事件都先经过它，只做选择：交给已有 agent、按角色新建 agent、找人、停下，拿不定就交给 super。 |
| **super** | daemon 内置的二级调度，用大模型，带工具。只处理 router 拿不定的情况，能查全局、建/退役 agent、改 trigger，再决定下一步；它也拿不定才找人。 |
| **agent** | 通过 ACP 调用的现成 CLI agent（agy / opencode 等）。按 SOP 里的角色描述动态创建和退役，记录在 `agents` 表；只干自己的活，不感知其他 agent，干完简短回报进度交回 daemon。 |
| **trigger** | 监听器，存放在 trigger 列表里，由 daemon 执行。全部是动态的，由 agent 或用户在运行时注册，SOP 里不声明。触发后产生一条文本消息，交给 router。 |
| **存储** | SQLite + `files/` 目录。Bobber 只内置运行所需的表（agents、messages、triggers）；业务表怎么设计、什么放表什么放文件，全部由用户在 SOP 里定。 |
| **前端** | Bobber 不内置任何前端。用户在 SOP 旁边放一个 `index.html`，daemon 托管它并注入 `window.bobber`，页面通过它和 daemon 用 WebSocket 通信。展示什么由用户自己定。 |

## 4. 一轮循环

```mermaid
sequenceDiagram
  participant U as 用户（前端）
  participant T as trigger
  participant D as daemon
  participant R as Router
  participant A as agent
  participant S as 存储
  T->>D: 触发（一段文本）
  D->>S: 记录事件
  D->>R: SOP + agent 列表 + 最近 20 条消息
  R-->>D: {to: reviewer, message}
  D->>A: 通过 ACP 发送 message
  A->>D: 用 bobber CLI 写业务表 / 文件
  D->>S: 写入
  D-->>U: 推送表变化（window.bobber）
  A-->>D: 回复（结尾附 100 字内总结）
  D->>S: 记录回复
  D->>R: 下一步给谁？
  R-->>D: {to: human, message}
  D->>S: 记录（链暂停，等人）
  U->>S: 自行读表看到
  U->>D: 回复（带 chain_id）
  D->>S: 记录事件
  D->>R: 下一步给谁？
  R-->>D: {to: stop}
  Note over D: 本轮结束，等待下一个事件
```

规则：
- 事件来源有三种：trigger 触发、用户在前端发消息、agent 干完活回报。三种都是一段文本，统一交给 router。
- router 的去向：已有 agent、`new:<角色>`（新建后派活）、`human`（仅 SOP 明确要求找人时）、`stop`、`super`（拿不定时）。
- super 的去向：已有 agent、`human`、`stop`。super 的决定由 daemon 直接执行，不再回 router。
- 同一条事件链超过 20 跳，或交给 super 超过 3 次，强制转为 `human`。
- `human` 和 `stop` 都只是写进 `messages` 的一条记录（带 `reason`）：`human` 表示链暂停等人，人带上 `chain_id` 回复就接着这条链走；`stop` 表示链结束。
- Bobber 只负责落表，不管谁怎么消费（前端、IM、CLI 自行读表）。

## 5. 产品决策

1. **不自己做 agent，只复用**。干活的就是 agy / opencode 等现成 agent。
2. **开发时和运行时分开**：
   - 开发时：用户在自己的 harness 里写 SOP，通过 `bobber` CLI 查看和干预运行时。
   - 运行时：Bobber 只把需要人处理的事写进表，由前端（后续 IM，见 [dingtalk-adapter.md](dingtalk-adapter.md)）自行读表展示、回复。
3. **调度在 daemon 内部分两级**：router（轻量模型）处理每个事件，拿不定交给 super（大模型），super 拿不定再找人。agent 简短回报进度，可以提出自己的问题或请求，下一步交给谁由调度决定。
4. **消息全部是自由文本**。不设代码节点，不为消息设计数据格式。结构化的详细信息放在存储里，消息里只写文字。
5. **逐级升级**：router 拿不准交给 super；super 也拿不准，或循环次数超过上限，才转给 `human`。
6. **权限请求默认放行**，本期不做审批流。
7. **支持多实例**：一个 instance 跑一个 SOP，同时可以跑多个 instance。
8. **Bobber 只提供机制，不管业务**。不内置前端，不规定业务表结构和存储方式。SOP 怎么写、表怎么设计、什么放表什么放文件、前端展示什么，全部由用户在开发时写 SOP 和 `index.html` 时自己定。

## 6. 技术决策

### 6.1 调用 agent：ACP
- daemon 作为 ACP client，通过 stdio 启动 agent 进程。内置 agy / opencode 的预设，也允许自定义命令。
  - 预设只是记一条启动命令：agy → `agy acp`，opencode → `opencode acp`。
  - Bobber 不检查、不负责安装 agent，命令能不能跑由用户自己保证。
- 每个 agent 保持一个长期 session，自身上下文的压缩交给 harness 处理。
- 不同 agent 可以并行。同一个 agent 正在忙时，新消息直接插入；如果 agent 拒绝，就由 daemon 排队。
- agent 由某个角色（`agent-xxx.md`）创建，记录在 `agents` 表里。创建方：router / super 输出 `new:<角色>` 由 daemon 创建；其他 agent 或用户用 `bobber agent add`。
- 新建时名字自动生成（如 `reviewer-3`），启动命令和 `cwd` 不指定就用 instance 默认值（7.9）。
- 第一次派活时才拉起进程。退役：agent 或用户用 `bobber agent retire`；super 在输出里列出要退役的 agent，由 daemon 执行；空闲超时由 daemon 自动退役。
- 注入的上下文见 7.7。
- daemon 启动 agent 进程时注入环境变量 `BOBBER_INSTANCE`，agent 调用的 `bobber` CLI 只能作用于所属的 instance（有该变量时忽略 `--instance`）。

### 6.2 调度：router + super
两者都是 daemon 的一部分，都通过兼容 Jev 的接口调用模型，地址、key、模型分别用环境变量配置。
**两者都不读写数据**：输入由 daemon 的固定程序从表里读出、拼成文本；输出是一个决定，由 daemon 的固定程序解析后执行（写 `messages`、建 / 退役 agent、增删 trigger、派活）。
- router：`BOBBER_ROUTER_URL` / `BOBBER_ROUTER_KEY` / `BOBBER_ROUTER_MODEL`（flash 级）
- super：`BOBBER_SUPER_URL` / `BOBBER_SUPER_KEY` / `BOBBER_SUPER_MODEL`（大模型）

**router**
- 不保存状态，不带工具，一次调用出结果。输入长度有上限：最近 20 条消息，每条 ≤200 字。
- 上下文见 7.5。

**super**
- 每次升级时调用一次，不保存状态，不带工具，一次调用出结果。
- 比 router 输入更全（全部 agent、全部 trigger、整条事件链、角色描述全文），输出除了去向，还可以附带退役 agent、增删 trigger。
- 上下文见 7.6。

### 6.3 存储
- 每个 instance 一个 SQLite 库，再加一个 `files/` 目录。
- **内置表**三张：`agents`、`messages`、`triggers`，见 7.2-7.4。
- **业务表**由 SOP 用自然语言描述，agent 第一次需要时用 `bobber sql` 自己建。
- 什么放表、什么放文件也由用户在 SOP 里定。skill 文档里给一条推荐做法：
  - 文本形式的关键信息优先存表；非文本内容或大块文本才存文件，表里只存路径和简短说明。
  - 文件按 `原名-hash.扩展名` 命名（如 `review-report-3f9a2c.md`），避免重名覆盖。
- 所有写入都经过 daemon（CLI 也是调 daemon 的接口），daemon 因此能把表变化推给前端。

### 6.4 trigger
- 类型：`cron`（定时）、`interval`（定时执行一条命令，输出非空就触发，输出作为事件文本）、`webhook`、`watch`（文件变化）。
- 全部是动态的，SOP 里不声明。agent 或用户在运行时通过 `bobber trigger add` 注册。
- agent 不负责守着，只负责决定"要监听什么"。

### 6.5 instance
- SOP 目录和 instance 目录分开存放：
  - **SOP 目录**（7.1）：`sop.md` / `agent-*.md` / `index.html`，是定义，可共享（如放进 git）。
  - **instance 目录**（7.9）：SQLite、`files/`、日志，是运行数据，不共享。
  - 同一个 SOP 可以创建多个 instance，各自一份运行数据。
- instance 记录 SOP 目录的路径，而不是复制一份。用户在 harness 里改完 SOP 目录里的文件后执行 `bobber reload <instance>` 即可生效。
- 每个 instance 的 daemon 使用独立端口，前端地址互不冲突。

### 6.6 前端
- Bobber 不内置前端。用户把 `index.html` 和 SOP 放在同一个目录，daemon 托管这个目录，并在页面里注入 `window.bobber`。
- 页面通过 `window.bobber` 和 daemon 用 WebSocket 双向通信，接口见 7.8。页面展示什么、怎么交互，全部由用户自己写。
- 前端怎么展示 `human` 记录由用户决定；人的回复通过 `bobber.send(text, chainId)` 交回。

### 6.7 IM（本期不做）
- 钉钉适配拆到 [dingtalk-adapter.md](dingtalk-adapter.md)，前端链路打通后再做。
- IM 适配层也只是读 `messages` 里的 `human` 记录、把回复带 `chain_id` 交回，不需要 daemon 额外支持。

### 6.8 CLI
- instance 管理：`bobber create <name> --sop <SOP 目录>` / `bobber ls` / `bobber rm <name>`
- 运行：`bobber up <name>` / `bobber down <name>` / `bobber reload <name>`
- 注入事件：`bobber emit "<文本>" [--chain <id>]`（带 `--chain` 则接续该链，用于回复 `human`）
- 读写表：`bobber sql "<SQL>"`（经 daemon 执行，写入会触发前端推送）
- 存文件：`bobber file put <本地路径>`（按 `原名-hash` 存进 `files/`，返回存放路径）
- 运行日志：`bobber log [--agent <name>] [-f]`
- 监听：`bobber trigger add|ls|rm`
- agent：`bobber agent add --profile <角色> [--name] [--cmd] [--cwd]` / `retire <name>` / `ls`
- 除 instance 管理外，其他命令通过 `--instance <name>` 或环境变量 `BOBBER_INSTANCE` 指定作用于哪个 instance。
- agent 和开发时的 harness 都通过这套 CLI 操作。安装 `bobber` 时同时往用户目录下各 agent 的 skills 目录注入一份 bobber skill，教它们怎么用。

### 6.9 技术栈（建议）
- Bun + TypeScript + SQLite，单个可执行程序。

## 7. 数据格式

### 7.1 SOP 目录（可共享）
```
pr-review/
  sop.md              # 必需，流程规则和存储约定
  agent-reviewer.md   # 角色描述，一个角色一个文件
  agent-merger.md
  index.html          # 可选，前端页面
```
- 全部是自然语言，不做结构化声明。
- `agent-xxx.md` 只描述这个角色做什么、结果写到哪；建几个、什么时候建不在这里管。第一行是一句话简介，给调度用。

`sop.md` 示例：
```markdown
有新 PR 时，建一个 reviewer 审查，审完通知人确认。
人回复"合并"或"关闭"，交给 merger 执行，完成后退役相关 agent。
每 5 分钟检查一次新 PR。
```

### 7.2 内置表 `agents`
| 字段 | 说明 |
|---|---|
| `name` | 主键，如 `reviewer-3` |
| `profile` | 角色名，对应 `agent-<profile>.md` |
| `cmd` / `cwd` | ACP 启动命令 / 工作目录 |
| `status` | `active` / `retired` |
| `created_by` | `router` / `super` / `user` / `agent:<name>` |
| `created_at` / `last_active_at` | 创建时间 / 最近活跃时间（用于空闲退役） |

### 7.3 内置表 `messages`
| 字段 | 说明 |
|---|---|
| `id` / `ts` | 主键 / 时间 |
| `from` | `trigger:<name>` / `user:fe` / `agent:<name>` / `router` / `super` |
| `to` | `router` / `super` / `agent:<name>` / `human` / `stop` |
| `chain_id` | 事件链 ID，用来算跳数和升级次数 |
| `content` | 全文 |
| `summary` | ≤100 字总结 |
| `reason` | 调度理由（仅 `from=router/super`） |

### 7.4 内置表 `triggers`
| 字段 | 说明 |
|---|---|
| `name` | 主键 |
| `type` | `cron` / `interval` / `webhook` / `watch` |
| `spec` | JSON：cron `{expr}`；interval `{every, command}`；webhook `{path}`；watch `{path}` |
| `created_by` | `user` / `super` / `agent:<name>` |
| `enabled` / `last_fired_at` | 是否启用 / 上次触发时间 |

### 7.5 router 上下文
系统说明（固定）：
```
You are a dispatcher. Based on the SOP and recent messages, choose the next step:
- <agent name>: an existing agent fits; state clearly what it should do.
- new:<profile>: no existing agent fits but a profile does; a new agent will be created.
- human: only when the SOP explicitly requires a human here.
- stop: this round is done, or there is nothing to do.
- super: you are unsure about any of the above.
Do not do the work yourself. Output JSON only: {"to": "...", "message": "...", "reason": "..."}
```

输入：
```
# SOP
<full text of sop.md>

# Running agents
- reviewer-3 (reviewer): <first line of agent-reviewer.md>

# Profiles
- reviewer: <first line of agent-reviewer.md>
- merger: <first line of agent-merger.md>

# Recent messages (hop 3)
trigger:new-pr → router: found PR #12
router → reviewer-3: please review PR #12
agent:reviewer-3 → router: review done, 2 risks found
```
- daemon 读取：`agents` 里 `active` 的记录；`messages` 里本事件链最近 20 条，每条 ≤200 字；SOP 目录下的 `sop.md` 和 `agent-*.md` 第一行。

输出（daemon 解析执行）：
```json
{ "to": "<agent name> | new:<profile> | human | stop | super", "message": "text to forward", "reason": "short reason" }
```

### 7.6 super 上下文
系统说明（固定）：
```
You are the supervisor. The dispatcher could not decide the next step.
Based on the full state below, decide:
- <agent name>: hand the task to an existing agent.
- new:<profile>: create a new agent from a profile and hand the task to it.
- human: you cannot decide, or human judgment is required.
- stop: nothing more to do.
You may also retire agents and add or remove triggers.
Do not do the work yourself. Output JSON only.
```

输入：
```
# SOP
<full text of sop.md>

# Profiles
## reviewer
<full text of agent-reviewer.md>
## merger
<full text of agent-merger.md>

# Agents
- reviewer-3 (reviewer): active, last active 10m ago
- merger-1 (merger): retired

# Triggers
- new-pr: interval 5m, ./scripts/check-new-pr.sh

# Messages in this chain (hop 5, escalation 1)
...

# Why escalated
<router's reason>
```
- daemon 读取：`agents` 全部记录；`triggers` 全部记录；`messages` 里本事件链全部消息；SOP 目录全部 `.md` 全文。

输出（daemon 解析执行）：
```json
{
  "to": "<agent name> | new:<profile> | human | stop",
  "message": "text to forward",
  "reason": "short reason",
  "retire": ["<agent name>"],
  "trigger_add": [{ "name": "...", "type": "...", "spec": {} }],
  "trigger_rm": ["<trigger name>"]
}
```
- `retire` / `trigger_add` / `trigger_rm` 可选。

### 7.7 agent 上下文
启动时注入（固定模板）：
```
You are reviewer-3, an agent in a Bobber workflow.
Use bobber to read/write shared data, store files, and register triggers.

# Your role
<full text of agent-reviewer.md>

# Reply rule
Reply freely, but end with one line (≤100 chars):
[summary] <progress/result>; <questions or requests>
Next steps are decided by the dispatcher.
```
- 不注入 SOP、其他 agent，也不注入 CLI 用法（见 6.8 的 skill）。需要别人配合时，在回复里提出请求，由调度转交。

每次派活（调度给的 `message`，原样发送）：
```
Please review PR #12.
```

回复示例：
```
...review details...
[summary] Reviewed PR #12, wrote result to reviews table, 2 risks found; need human to confirm merge.
```
- daemon 提取 `[summary]` 行写入 `messages.summary`；缺失时取正文最后 200 字。

### 7.8 `window.bobber`
| 接口 | 说明 |
|---|---|
| `sql(sql, params?)` | 读写表 |
| `send(text, chainId?)` | 发给 router（`user:fe` 事件）；带 `chainId` 则接续该链 |
| `on('table', cb)` | 表被写入时回调 |
| `fileUrl(path)` | `files/` 路径转 URL |

### 7.9 instance 目录（不共享）
```
~/.bobber/instances/<name>/
  config.json     # { sop: "<SOP 目录>", port: 7801, agentDefaults: { cmd: "agy acp", cwd: "..." }, idleRetire: "24h" }
  bobber.sqlite   # agents / messages / triggers + 业务表
  files/          # 原名-hash 命名
  logs/           # daemon 与 agent 进程运行日志
```

## 8. 本期不做

- 自研对话 agent、代码节点、往 harness 里推消息、权限审批流、内置前端、内置业务表、多机部署。
- IM（钉钉）适配：见 [dingtalk-adapter.md](dingtalk-adapter.md)，前端链路打通后再做。

## 9. 已定参数与待确认

| 项 | 决定 |
|---|---|
| 人机交互 | 本期只走前端（`index.html` + `window.bobber`）；IM 后续做 |
| 调度 | router（flash 级）+ super（大模型），都在 daemon 内，兼容 Jev 接口，环境变量配置 |
| 循环上限 | 20 跳；同一事件链升级 super 最多 3 次 |
| 历史截取 | 最近 20 条 |
| 每条长度 | agent 总结要求 100 字以内；router 截取时放宽到 200 字 |
| 实例 | 一个 instance = 一个 daemon + 一个 SOP；Bobber 支持多 instance |
