# Bobber

English version: [README.md](README.md)

**把 coding agent 变成常驻应用：不用你盯着催，也不用切回聊天记录翻上下文。**

现在的 AI Agent 能力很强，但用起来依然很累，主要卡在两件事上：
- **主动推进的心智负担太重**：Agent 不会自己动。你得记着什么时候去触发、做到哪一步该接下一棒、卡住了怎么补一句——人不知不觉成了 Agent 的“监工”。
- **上下文切换的脑力损耗太大**：同时开几个任务，每个都埋在各自的终端或长聊天记录里。想看一眼进度或结果，得来回切窗口、翻对话、在脑子里重新拼出上下文，甚至忍不住问 Agent 一句“哎，刚才我们聊啥了？”。

对你的 coding agent 说一句“帮我盯着我的 PR，逐个审查，再给我一个看板看结果”，Bobber 就会把它变成一个常驻应用，把这两件事接管下来：

### 1. 事件驱动，不用你盯着推
定时、webhook、文件变化、流式消息等事件一来，就自动唤起现成的 ACP agent（`agy`、`opencode` 等）并自动路由下一步，不用你一句句去催。每一次调度决策和 agent 对话，都能在运行时监控里回放。

### 2. 结果进表，看看板不翻聊天记录
agent 的结构化产出直接写进应用自己的 SQLite 表，你定制的 `views/index.html` 看板实时读表展示。状态与结论集中在一页里，不用再去翻聊天记录拼凑上下文。

一个应用就是一份用大白话写成的蓝图（`groups/<kind>/router.md` + `groups/<kind>/roles/<role>.md` + `groups/<kind>/views/index.html`），由你的 coding agent 借助 Bobber skill 帮你写好，作为本地 daemon 运行。

---

## 安装

**环境要求：**
- **系统**：macOS 或 Linux（含 WSL2）
- **运行时**：[Bun](https://bun.sh)
- **后台干活的 Agent**：至少一个支持 ACP 的 agent（如 `agy`、`opencode` 等）——它负责在后台执行任务，与你用来安装或编写蓝图的 coding agent（Claude Code、`agy`、`opencode` 等）是两件事
- **路由模型（可选）**：在 `~/.bobber/.env` 中配置 `BOBBER_ROUTER_*`（支持 `jev`/`google` 决策模型或 OpenAI 兼容聊天模型）；留空则各群按 `router.md` 的 `fallback` 规则确定性兜底路由。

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
8. 创建 ~/.bobber/.env（已存在就只补缺的字段），写入这 4 个占位项：BOBBER_ROUTER_URL、BOBBER_ROUTER_KEY、BOBBER_ROUTER_MODEL、BOBBER_ROUTER_PROTOCOL。用通俗的话告诉我：BOBBER_ROUTER_* 可选，可填决策模型（BOBBER_ROUTER_PROTOCOL 设为 jev 或 google）或普通 OpenAI 兼容聊天模型（openai）；留空则各群按 fallback 规则确定性派发，并提示我直接去 ~/.bobber/.env 文件里填写，不要在对话里发 Key。
9. 在 ~/.bobber/src/cli 目录执行 bun test，确认全部通过。
10. 告诉我安装/升级结果、当前版本号，以及 skill 装到了哪些目录。
```

<details>
<summary>手动安装</summary>

```bash
git clone https://github.com/sien75/Bobber ~/.bobber/src
cd ~/.bobber/src/cli && bun install && bun link
mkdir -p ~/.agents/skills && cp -r ~/.bobber/src/skills/bobber ~/.agents/skills/bobber

cat <<'EOF' > ~/.bobber/.env
BOBBER_ROUTER_URL=
BOBBER_ROUTER_KEY=
BOBBER_ROUTER_MODEL=
BOBBER_ROUTER_PROTOCOL=
EOF
```

确认 `~/.bun/bin` 在 `PATH` 中，填写好 `~/.bobber/.env` 后执行 `bobber --version` 验证安装。

</details>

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

### 常用命令

在分组详情页切换「工作台」和「Token 消耗」时，只有左侧内容会切换，右侧的 Bobber 群聊保持原来的开关状态和宽度。点击顶部按钮可打开或收起群聊。拖动分隔线可调整群聊宽度，最小为 400px，最大为页面宽度的 40%。浏览器会记住调整后的宽度。页面宽度低于 1000px 时，群聊默认收起，打开后悬浮在当前页面上方，不占用左侧空间。输入框中按 Enter 发到当前 Bobber 组，按 Shift+Enter 换行。消息由当前组的路由规则处理。

在群聊输入 `@` 可查看当前群的所有角色，继续输入可筛选。点击角色，或用上下方向键选中后按 Enter 或 Tab 插入。按 Esc 可关闭列表。

统一网关默认监听 `http://127.0.0.1:7500`，可访问各应用看板与运行时监控。

| 命令 | 用途 |
|---|---|
| `bobber ls` | 查看实例列表、状态和看板地址 |
| `bobber up \| down \| reload <name>` | 启动、停止或重载实例 |
| `bobber emit "<text>" --instance <name>` | 向指定实例发送一条事件 |
| `bobber emit "<text>" --group <id> --to <role> --instance <name>` | 向已有且未归档组的指定 Agent 角色派发一轮，跳过模型路由。返回消息入队 ID，执行结果需另查。 |
| `bobber emit --group <id> --to <role> --route-after --instance <name> -- "<text>"` | 指定首轮角色，回复后在同一轮任务中恢复组路由。首轮计入 `max_turns`。需要配置路由模型才能继续交接，路由不可用时按组员回复后的兜底规则停止。 |
| `bobber sql "<query>" --instance <name>` | 直接查询或更新业务表 |
| `bobber log --instance <name>` | 查看最近的触发器与 agent 日志 |

在 `groups/<kind>/router.md` 的文件头中设置 `default_folder: Reviews`，可以按类型为新组指定默认文件夹。在首页选择该类型建组或运行 `bobber group create "<标题>" --kind <kind>` 时，Bobber 会复用同名文件夹，缺失时自动创建。手动指定的文件夹优先，已有组的位置保持不变。

蓝图视图只用 HTML 文件，页面专属脚本和样式写在 HTML 内。Bobber 提供通用前端功能，群聊会自动格式化收到的消息和听记。在视图中用 `const chat = await bobber.chat()` 获取消息工具，调用 `chat.messagesFor(row)` 解析记录，用 `chat.renderBody(text)` 渲染链接和图片预览。需要流程图时用 `const mermaid = await bobber.mermaid()` 按需加载本地渲染库。

---

## 原理解析

![Bobber 架构图](plans/architecture.jpg)

1. **蓝图（Blueprint）定义应用**：用纯自然语言编写 `groups/<kind>/router.md`（群类型路由规则，含 `default`/`inbound`/`fallback`/`user_role` 配置）、`groups/<kind>/roles/<角色>.md`（角色职责）和 `groups/<kind>/views/index.html`（群专属实时前端界面）。
2. **事件进入实例 daemon**：支持 5 种触发器（`stream`、`interval`、`cron`、`webhook`、`watch`）以及跨实例 `bobber emit`。
3. **按群类型隔离路由**：每个群按 `kind` 匹配对应 `groups/<kind>/router.md`，仅在该群类型的角色间流转；拿不准或未配路由模型时按 `fallback` 兜底，本轮结束于 `stop` 或 `user`。 首轮路由失败、置信度不足或未配置模型时，只有 `fallback` 指向本组有效角色才会兜底派发。省略该字段或角色不存在时，本轮停止，原因见 `messages.reason`。显式 `--to` 仍会投递。
4. **现成 Agent 干活**：daemon 通过 ACP 调用 `agy acp` / `opencode acp`。蓝图目录保持静态（可附带 `knowledge.example/`），每个实例在 `~/.bobber/instances/<name>/` 下固定为干净的 4 项（`config.json`、`knowledge/` 长期记忆、`workspace/` 短期会话工作区，以及收纳 SQLite、`daemon.pid`、`state/`、`logs/`、`files/` 的 `storage/`），蓝图目录下的 `views/index.html` 通过注入的 `window.bobber` 实时读取展示。

### 按上次成功时间调度

```sh
bobber trigger add daily-review --type interval --every 24h --check-every 1h --group inbox --to reviewer --text "复盘新条目"
```

配置 `--check-every` 后，守护进程在注册、启动、重载时立即检查，此后按指定周期检查。检查本身不调用模型。首次立即执行，以后从 `triggers.last_success_at` 起算 `--every`。错过多次只补一次，执行中不重入，失败后下次检查重试。未配置时仍等待一个 `--every` 周期才首次触发。

`interval` 在 `--text` 和 `--command` 中二选一。启用检查时，命令成功退出且没有事件就算完成。有消息时等待角色执行完成，任务失败的回复以 `[error]` 开头供下次重试。所有触发器都可以用 `--group <id> --to <role>` 直达已有未归档组的角色，跳过 Router，只执行一轮。

### ACP 会话

实例 `config.json` 中的 `maxSessionTurns` 默认为 `0`，即不按轮数切换会话。角色可单独覆盖，包括显式设为 `0`。把以下配置合并到原有配置中，就只有分拣员每完成 40 轮才切换一次会话。

```json
{
  "maxSessionTurns": 0,
  "agentProfiles": { "classifier": { "maxSessionTurns": 40 } }
}
```

修改后执行 `bobber reload <name>`。Bobber 在 SQLite 中按 Agent 保存会话 ID 和已完成轮数。重启后首次接到任务时，按执行器支持的能力尝试 `session/resume` 或 `session/load`。对话内容由执行器保存。会话不可恢复、轮数达到上限，或角色指令、注入的上下文、执行器配置发生变化时，Bobber 会用当前指令新建会话。Agent 退役时清除会话引用。路由的 `max_turns` 独立限制单次任务的派发轮数。

## 群目录与视图复用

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
