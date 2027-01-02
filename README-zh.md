# Bobber

[English](README.md)

Bobber 用普通 HTML 展示项目数据，定期复盘并维护记忆。项目 ID 独立于 Agent、会话和工作目录。业务执行和外部事件接入交给各自的工具。

## 快速开始

安装 [Bun](https://bun.sh)。使用记忆总结时才需要安装并登录 Codex CLI。只注册自己信任的本地项目。

```sh
cd cli
bun install
bun link
bobber up
bobber create ./demo
bobber register demo ./demo
bobber sql demo "CREATE TABLE IF NOT EXISTS tasks (title TEXT, done INTEGER)"
bobber sql demo "INSERT INTO tasks VALUES (?, ?)" --params '["核对发布结果",0]'
printf '%s' '{"team":"示例项目"}' | bobber file put demo info.json
bobber ls
```

打开 `ls` 返回的地址或访问[本地管理页](http://127.0.0.1:7500/)。可用 `bobber up --port 7800` 指定其他端口。重复启动会复用已有服务。`bobber status` 查看状态，`bobber down` 关闭服务。服务关闭时仍可用 CLI 访问数据、手动总结。

## 项目

`bobber create [dir]` 只补齐缺失的蓝图模板，保留已有文件，不自动注册。新生成的 AGENTS.md 引导 Agent 用 `bobber ls` 匹配蓝图路径，获取项目 ID 后读取记忆。

已有蓝图直接执行 `bobber register <id> [dir]`。目录必须已存在，注册不会在里面增改文件。没有 views/index.html 时，服务直接展示内置视图。两个命令省略目录时都使用当前目录。ID 使用字母、数字、连字符和下划线，以字母或数字开头。每个 ID 关联一个独立目录。

| 用户管理的蓝图 | 内容 |
| --- | --- |
| AGENTS.md | 项目说明与读取记忆的命令 |
| EVOLVE.md | 复盘策略和可选的执行周期 |
| tables/*.sql | 按文件名顺序加载的 CREATE TABLE/INDEX IF NOT EXISTS 声明 |
| views/index.html | 入口页面，可配合同目录下的资源和其他页面 |

直接编辑蓝图文件。注册、普通 CLI SQL、加载视图和复盘时，Bobber 在事务中应用建表声明。现有表的结构变更要单独执行迁移 SQL，修改建表声明不会改动已有表。

`bobber ls` 列出 ID、蓝图路径和服务运行时的访问地址。`bobber unregister <id>` 只取消登记。再次注册同一 ID 会接续原来的全部数据和记忆，其他项目请使用新 ID。

登记表位于 `~/.bobber/projects.json`。每个项目的 `memory/`、`sql/` 和 `files/` 放在 `~/.bobber/data/<id>/`。可设置 BOBBER_HOME 隔离不同安装。服务进程信息和日志也放在 Bobber 主目录。数据读写走 CLI，备份时同时保留蓝图和 Bobber 主目录。

## 数据和 HTML

```sh
bobber sql demo 'SELECT * FROM tasks WHERE done=?' --params '[0]'
bobber file ls demo
bobber file put demo images/chart.png < chart.png
bobber file get demo images/chart.png > copy.png
bobber file rm demo images/chart.png
```

结构化结果默认输出格式化的 JSON，记忆正文、帮助和版本号以纯文本输出。每次执行一条 SQL，结果包含数据行或变动数量。文件可以是任意格式，使用相对路径。拒绝点开头的路径、绝对路径和符号链接。put 原子替换文件，get 始终输出原始字节。完整命令见 `bobber --help`。

Bobber 自动为 HTML 注入只读客户端。完成快速开始后，可将以下内容写入 views/index.html。

```html
<!doctype html>
<meta charset="utf-8">
<h1></h1><ul></ul>
<script>
async function render() {
  const info = await bobber.json("info.json");
  const rows = await bobber.sql("SELECT title FROM tasks WHERE done=?", [0]);
  document.querySelector("h1").textContent = info.team;
  document.querySelector("ul").replaceChildren(...rows.map(row => {
    const li = document.createElement("li");
    li.textContent = row.title;
    return li;
  }));
}
bobber.on("change", render);
render();
</script>
```

用 `bobber.id` 获取项目 ID，`bobber.read(path)` 读文本，`bobber.url(path)` 获取图片地址，`fetch(bobber.url(path))` 读取二进制。变更监听会轮询 SQL 和文件更新，返回取消监听的函数。修改 HTML 后刷新页面。依赖放在本地，可使用 /mermaid.js。业务页面在沙箱中运行，只能通过项目专属数据地址和只读 SQLite 连接访问业务数据，不提供记忆和管理 API。请保持回环服务私有，同一账号的本地进程仍能访问本地文件。

## 记忆

```sh
bobber memory get demo
bobber memory evolve demo
bobber memory status demo
bobber memory history demo
```

管理页可以查看记忆、总结记录、立即总结和编辑 EVOLVE.md。新项目默认手动总结。要开启定时总结，在 YAML 文件头写入 interval。

```markdown
---
interval: 24h
harness: codex
model: default
---
查看 tasks 和 info.json，保留已验证、能复用的经验。排除个人信息和一次性例外。
```

目前支持 Codex。harness 和 model 都可省略。每次总结在蓝图目录新开只读的 `codex exec` 会话。Bobber 提供上次成功时间、当前记忆和策略。要看哪些材料由策略定义，不会自动采集聊天记录。Codex 返回结构化结果，Bobber 校验后才替换 memory.md。失败或无需更新时保留原记忆，history.json 记录结果和可获取的会话 ID。CLI 不提供直接写记忆的命令。单次总结超时为 30 分钟。

周期支持正整数秒、分钟、小时或天（s/m/h/d）。服务启动时检查一次，之后约每 interval/100 检查，最短 1 秒、最长 5 分钟。首次启用且没有成功记录时立即执行。关机错过多轮只补一次。手动和定时总结都从成功完成时重新计时。失败后从 30 秒开始退避重试，最长一小时。同一项目禁止并发总结。时间戳为 Unix 毫秒。

## 升级与开发

0.3 版 CLI 取消实例、网关、分组、会话和触发器命令。原有实例目录原样保留，不自动导入。旧插件和分组蓝图仍依赖旧版 API。请用新蓝图登记项目，按需单独导入业务数据。外部监听器独立运行。

在 cli 目录执行 `bun run typecheck` 和 `bun test`。测试使用临时项目、回环端口和模拟 Codex CLI。
