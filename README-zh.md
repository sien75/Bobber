# Bobber

[English](README.md)

Bobber 用 SQLite 和文件保存项目数据，用独立的 HTML 页面展示数据。你可以在项目的 AGENTS.md 里约定 Agent 何时读写哪些数据，在页面里决定如何展示。每个项目有独立的 ID，可以跨工具和会话使用。

## 快速开始

Bobber 是单个可执行文件，内置 SQLite、首页和项目模板，无需安装 Bun。已下载对应平台的压缩包时，解压后把 `bobber` 放到 PATH 中即可。升级前先运行 `bobber down`。只注册自己信任的本地项目。

从源码构建需要 [Zig](https://ziglang.org/) 0.17.0、Python 3 和 `brotli` 命令。首次构建会下载并校验指定版本的 SQLite 源码。

```sh
cd cli
zig build
mkdir -p "$HOME/.local/bin"
install -m 755 zig-out/bin/bobber "$HOME/.local/bin/bobber"
export PATH="$HOME/.local/bin:$PATH"
cd ..
```

启动服务并创建示例项目。

```sh
bobber up
bobber create demo ./demo
bobber sql demo "CREATE TABLE IF NOT EXISTS tasks (title TEXT, done INTEGER)"
bobber sql demo "INSERT INTO tasks VALUES (?, ?)" --params '["核对发布结果",0]'
printf '%s' '{"team":"示例项目"}' | bobber file put demo info.json
bobber ls
```

打开 `ls` 返回的地址或访问[本地管理页](http://127.0.0.1:7500/)。可用 `bobber up --port 7800` 指定其他端口。重复启动会复用已有服务。`bobber status` 查看状态，`bobber down` 关闭服务。服务关闭时仍可用 CLI 读写数据。

## 项目

`bobber create <id> [dir]` 一次完成项目创建和注册。项目 ID 必须显式指定，可以和目录名不同。例如，`bobber create demo` 在当前目录创建并注册项目 `demo`。同一 ID 和目录重复执行时只补齐缺失模板，保留已有文件。如果 ID 或目录已被其他项目占用，命令会报错。新生成的 AGENTS.md 引导 Agent 阅读 [bobber skill](skills/bobber-zh/SKILL.md)，了解 CLI 命令和 `window.bobber` 接口。

已有蓝图直接执行 `bobber register <id> [dir]`。目录必须已存在，注册不会在里面增改文件。没有 views/index.html 时，服务直接展示内置视图。两个命令省略目录时都使用当前目录。ID 使用字母、数字、连字符和下划线，以字母或数字开头。每个 ID 关联一个独立目录。

| 用户管理的蓝图 | 内容 |
| --- | --- |
| AGENTS.md | skill 引用和项目自己的数据读写、展示约定 |
| tables/*.sql | 按文件名顺序加载的 CREATE TABLE/INDEX IF NOT EXISTS 声明 |
| views/index.html | 入口页面，可配合同目录下的资源和其他页面 |

直接编辑蓝图文件。注册项目、通过 CLI 执行 SQL 或加载视图时，Bobber 在事务中应用建表声明。现有表的结构变更要单独执行迁移 SQL，修改建表声明不会改动已有表。

`bobber ls` 列出 ID、蓝图路径和服务运行时的访问地址。`bobber unregister <id>` 只取消登记。再次注册同一 ID 会接续原来的数据库和文件，其他项目请使用新 ID。

登记表位于 `~/.bobber/projects.json`。每个项目的 `sql/data.sqlite` 和 `files/` 放在 `~/.bobber/data/<id>/`。可设置 BOBBER_HOME 隔离不同安装。服务进程信息和日志也放在 Bobber 主目录。数据读写走 CLI，备份时同时保留蓝图和 Bobber 主目录。

## 数据和 HTML

```sh
bobber sql demo 'SELECT * FROM tasks WHERE done=?' --params '[0]'
bobber file ls demo
bobber file put demo images/chart.png < chart.png
bobber file get demo images/chart.png > copy.png
bobber file rm demo images/chart.png
```

结构化结果默认输出格式化的 JSON，帮助和版本号以纯文本输出。每次执行一条 SQL，结果包含数据行或变动数量。文件可以是任意格式，使用相对路径。拒绝点开头的路径、绝对路径和符号链接。put 原子替换文件，get 始终输出原始字节。完整命令见 `bobber --help`。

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

用 `bobber.id` 获取项目 ID，`bobber.read(path)` 读文本，`bobber.url(path)` 获取图片地址，`fetch(bobber.url(path))` 读取二进制。变更监听会轮询 SQL 和文件更新，返回取消监听的函数。修改 HTML 后刷新页面。项目自行选择依赖。脚本可以内嵌在 HTML 中，也可以放在 `views/` 下，用相对路径引用。业务页面在沙箱中运行，只能通过项目专属数据地址和只读 SQLite 连接访问业务数据。请保持回环服务私有，同一账号的本地进程仍能访问本地文件。

文件名和用途由项目决定。比如在 AGENTS.md 中约定何时更新 `notes.md`，通过 `bobber file put demo notes.md < notes.md` 保存。页面可用 `await bobber.read("notes.md")` 读取，用 `textContent` 展示。项目页面可以读取该项目文件区内的所有普通文件，私密材料请另行保存。

## 升级与开发

旧版生成的额外文件会保留在原处，不会自动复制到页面可以读取的文件区。升级时请检查现有 AGENTS.md 中的命令是否仍然适用。

0.3 版 CLI 取消实例、网关、分组、会话和触发器命令。原有实例目录原样保留，不自动导入。旧插件和分组蓝图仍依赖旧版 API。请用新蓝图登记项目，按需单独导入业务数据。外部监听器独立运行。

在 `cli` 目录执行 `zig build test`。测试使用临时项目和本机回环端口。默认构建保留运行时安全检查。用 `zig build -Doptimize=small --prefix zig-out/small` 另外生成体积优先的版本，该版本默认关闭运行时安全检查。

打包时只需包含可执行文件，例如在 Apple Silicon Mac 上执行 `tar -czf zig-out/bobber-macos-arm64.tar.gz -C zig-out/bin bobber`。项目蓝图和用户数据都留在本地。

如果 Zig 下载 SQLite 时连接中断，在 `cli` 目录执行以下命令。用 curl 下载同一份源码，解压后用 `build.zig.zon` 中的哈希值校验，再构建。

```sh
(set -e
tmp=$(mktemp -d)
curl -fLSs --retry 3 https://www.sqlite.org/2025/sqlite-amalgamation-3510100.zip -o "$tmp/sqlite.zip"
unzip -q "$tmp/sqlite.zip" -d "$tmp/src"
hash=$(zig fetch "$tmp/src")
grep -F "\"${hash}\"" build.zig.zon
mkdir -p zig-pkg
if [ ! -d "zig-pkg/$hash" ]; then mv "$tmp/src" "zig-pkg/$hash"; fi
zig build)
```
