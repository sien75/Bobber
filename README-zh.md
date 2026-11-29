# Bobber

让现有的 coding agent（`agy`、`opencode` 等）变成能持续协作的常驻团队。

平时用 coding agent 只能你问一句它答一句。Bobber 的做法是：你用自然语言写一份 **SOP**（流程规则 + 角色分工），再起一个轻量 **daemon** 常驻运行——有事件进来就自动流转，该干活时派给现成 agent，拿不准时逐级上报。

![Bobber 架构图](plans/architecture.jpg)

## 它是怎么跑起来的

1. **写一份 SOP**：用纯自然语言写清楚流程规则（`sop.md`）和各个角色的分工（`agent-<角色>.md`）。
2. **事件触发**：定时任务、文件变化、Webhook 或你在页面/命令行发消息，都会变成一条事件进入 daemon。
3. **两级调度（Router + Super）**：事件先交给 **Router**（轻量模型）快速判断下一步给谁；拿不定就升级给 **Super**（强模型）；本轮处理结束（或达到上限）时止于 **`stop`**。如果需要通知人（通过 IM 或前端自定义表），在 SOP 里让对应 agent 在结束前处理即可。
4. **现成 Agent 干活**：daemon 通过 ACP 协议调用 `agy acp` / `opencode acp` 干活。所有过程和业务数据都落进 SQLite，前端或 IM 直接读表展示。

完整设计方案见 [plans/bobber-plan.md](plans/bobber-plan.md)。

```text
cli/       bobber CLI + daemon（Bun + TypeScript + SQLite）
skills/    bobber skill，安装时会复制到各 agent 的 skills 目录
plans/     方案文档与架构图
```

---

## 安装

### 方式一：交给你的 coding agent 安装（推荐）

把下面整段话发给你的 coding agent（Claude Code / opencode / agy 等），把第一行的路径换成本仓库的本地路径或 git 地址即可：

```text
请帮我安装 Bobber。Bobber 仓库：<本仓库的本地路径或 git 地址>

步骤：
1. 如果给的是 git 地址，先 clone 到 ~/GithubCode/Bobber；如果是本地路径，直接使用。
2. 确认已安装 Bun（bun --version）。没有就运行：curl -fsSL https://bun.sh/install | bash
3. 在仓库的 cli 目录执行：bun install && bun link
4. 确认 ~/.bun/bin 在 PATH 里，执行 bobber --version 能输出版本号。
5. 把仓库里的 skills/bobber 复制到你的 coding agent 对应的 skills 目录（如 ~/.agents/skills/bobber 或 ~/.claude/skills/bobber）。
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
cd <Bobber 仓库>/cli
bun install && bun link          # 安装全局命令 bobber（链接到 ~/.bun/bin）
bobber --version
```

如果需要让 coding agent 读取 Bobber skill，把 `skills/bobber` 复制到对应工具的 skills 目录即可（例如 `~/.agents/skills/bobber` 或 `~/.claude/skills/bobber`）。

### 配置模型

**router** 和 **super** 都通过 **OpenAI 兼容的 chat completions 接口**（`POST {URL}/chat/completions`）调用。配置写在 `~/.bobber/.env` 或运行 `bobber up` 的 shell 环境变量里（环境变量优先）：

```bash
BOBBER_ROUTER_URL=https://api.openai.com/v1
BOBBER_ROUTER_KEY=sk-...
BOBBER_ROUTER_MODEL=<flash 级模型>

BOBBER_SUPER_URL=https://api.openai.com/v1
BOBBER_SUPER_KEY=sk-...
BOBBER_SUPER_MODEL=<大模型>
```

---

## 快速开始

```bash
# 1. 生成 SOP 骨架目录（包含 sop.md、agent-worker.md、index.html）
bobber init ./my-flow

# 2. 创建实例（默认使用 "agy acp"，可用 --cmd / --cwd 修改）
bobber create my-flow --sop ./my-flow

# 3. 启动 daemon（会打印前端地址：http://127.0.0.1:<port>）
bobber up my-flow

# 4. 发一条事件试试，并查看消息流转记录
bobber emit "帮我总结一下 README" --instance my-flow
bobber sql 'SELECT "from", "to", summary, reason FROM messages ORDER BY id' --instance my-flow

# 5. 停止 daemon
bobber down my-flow
```

在浏览器打开 `bobber up` 打印的地址，就能看到 SOP 目录里的 `index.html`（已自动注入 `window.bobber`）。自带的模板页面可以直接给 daemon 发请求、查看业务结果和 agent 间的内部消息流。

---

## SOP 目录结构

```text
my-flow/
  sop.md            # 流程规则 + 存储约定，纯自然语言（给 router 和 super 看）
  agent-<角色>.md    # 一个角色一个文件，第一行是一句话简介（agent 只看自己这份）
  index.html        # 可选，自定义前端页面
```

- **触发器（trigger）**：不在文件里写死，运行时用 `bobber trigger add` 动态注册（人或 agent 都可以注册）。
- **业务表**：由 agent 按角色描述里的约定自行创建（`CREATE TABLE IF NOT EXISTS`）。
- **热更新**：改完 SOP 目录里的文件后执行 `bobber reload <name>`（实际上 `sop.md` 和角色文件每次调度都会重新读取）。

---

## CLI 速查

```text
# 实例管理
bobber init <dir>
bobber create <name> --sop <dir> [--cmd "agy acp"] [--cwd <dir>] [--port <n>]
bobber ls [--json] | rm <name> | up <name> | down <name> | reload <name>

# 运行时操作（需要 --instance <name> 或环境变量 BOBBER_INSTANCE，agent 内会自动注入）
bobber emit "<text>"                         # 发送事件给 daemon
bobber sql "<SQL>" [--params '<json>']       # 内置表 agents / messages / triggers 只读
bobber file put <path>                       # 存为 <原名>-<hash><ext>，返回存储文件名

bobber trigger add <name> --type interval --every 5m --command "<cmd>"
bobber trigger add <name> --type cron --expr "*/5 * * * *" [--text "<文本>"]
bobber trigger add <name> --type webhook --path <p>    # POST http://127.0.0.1:<port>/hooks/<p>
bobber trigger add <name> --type watch --path <文件或目录>
bobber trigger ls | rm <name>

bobber agent add --profile <角色> [--name] [--cmd] [--cwd] | ls [--all] | retire <name>
bobber log [--agent <name>] [-f]
```

---

## 数据存储

每个实例在 `~/.bobber/instances/<name>/` 下独立存放数据（可通过 `BOBBER_HOME` 修改根目录）：

```text
config.json     # { sop, port, agentDefaults: { cmd, cwd }, idleRetire: "24h" }
bobber.sqlite   # 内置表（agents / messages / triggers）+ 你的业务表
files/          # 通过 bobber file put 上传的文件
logs/           # daemon.log、agent-<name>.log
daemon.pid
```

**`messages` 表字段**：`id, ts, from, to, content, summary, reason`。
- `to = 'stop'` 表示本轮流转结束。router 和 super 每次读取最近 100 条消息。

---

## 测试

```bash
cd cli
bun test            # 单元测试 + 端到端测试（真实 daemon 进程 + mock 模型接口 + mock ACP agent）
bunx tsc --noEmit
```

---

## 当前状态与实现说明（v0.1）

- **模型接口**：目前按 OpenAI 兼容的 chat completions 实现；如果后续接入其他格式（如 Jev 自定义格式），只需修改 `cli/src/llm.ts`。
- **调度与兜底限制**：
  - **Router** 可输出 `<agent>`、`new:<角色>`、`stop` 或 `super`；如果输出无效目标（如不存在的 agent），会自动升级给 **super**。
  - **Super** 可输出 `<agent>`、`new:<角色>` 或 `stop`，并可附带 `retire`、`trigger_add`、`trigger_rm` 动作由 daemon 执行；如果出错会兜底结束于 `stop`。
  - 单轮事件处理最多允许 **20 次调度**、最多 **3 次升级给 super**，超出上限会自动结束于 `stop`。
- **Agent 生命周期**：第一次派活时才拉起进程；角色说明会拼在每个 session 的第一条 prompt 前面；同一 agent 串行处理任务；权限请求默认自动放行；空闲超过 `idleRetire`（默认 `24h`）自动退役。
- **Agent 权限隔离**：当设置了 `BOBBER_AGENT` 环境变量时，`sql`/`file`/`trigger`/`agent ls`/`log` 会锁定在当前所属实例（忽略 `--instance`），放开只读的 `ls` 以及跨实例 `emit --instance <目标>`，并禁止执行生命周期命令（`init/create/rm/up/down/reload`）和 `agent add/retire`。
- **前端能力**：daemon 托管 SOP 目录下的静态文件，并在 HTML 中注入 `window.bobber`（提供 `sql`、`send(text)`、`on("table", cb)`、`fileUrl`、`ready`）。任意表发生写入都会实时推送 `table` 事件。
- **启动行为**：`bobber up` 启动后不会自动发出初始事件，需要人工或 trigger 触发第一条任务。
- **ACP 验证**：本机已验证 `agy acp` 与 `opencode acp` 握手成功，`agy acp` 已跑通完整一轮对话并正确收集回复。
- **待办**：IM（钉钉）适配尚未实现，详见 [plans/dingtalk-adapter.md](plans/dingtalk-adapter.md)。

English version: [README.md](README.md)
