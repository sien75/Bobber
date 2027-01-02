# Bobber

AI 做得越来越快，靠一问一答，越来越难跟上。

Bobber 让 AI 持续记录工作进展，并以你想要的方式直观地展示出来。

[English](README.md)

## 为什么用 Bobber？

你在和 AI 讨论一个需求时，另一个需求的测试跑完了，第三个需求的代码评审也有了新意见。

你当然可以问「现在进展怎么样了？」可过一会儿，答案又变了。

**有些信息，你希望抬眼就能看到。**

![待处理事项示例，包括高优告警、待评审、待开发和用户反馈](imgs/work-zh.svg)

AI 每次把进展写入 Bobber，页面就会更新。

## 安装

把这段话发给能操作本机的 AI 助手。

```text
帮我安装 Bobber 和中文 skill。
下载地址是 https://github.com/sien75/Bobber/releases/latest

1. 从最新 Release 下载适合本机系统和架构的预编译包，记下版本标签。
2. 用同一版本的 SHA256SUMS 校验，确认匹配后把 bobber 安装到 PATH。
3. 从该标签的源码单独下载 skills/bobber-zh/SKILL.md，
   保存到当前 AI 工具全局 skills 目录下的 bobber/SKILL.md。
4. 运行 bobber --version，核对已安装的 skill 文件与中文版一致。
5. 启动服务，打开首页，告诉我安装的版本和 skill 路径。
```

手动安装时，从 [GitHub Releases](https://github.com/sien75/Bobber/releases/latest) 下载并校验压缩包，解压后将 `bobber` 放入 `PATH`。无需安装 Zig。

压缩包只含命令行程序。请另取同一版本的 [中文 skill](skills/bobber-zh/SKILL.md)，保存为全局 skills 目录下的 `bobber/SKILL.md`。

| 系统 | ARM64 | x64 |
| --- | --- | --- |
| macOS | [Apple 芯片](https://github.com/sien75/Bobber/releases/latest/download/bobber-macos-arm64.tar.gz) | [Intel](https://github.com/sien75/Bobber/releases/latest/download/bobber-macos-x64.tar.gz) |
| Linux | [aarch64](https://github.com/sien75/Bobber/releases/latest/download/bobber-linux-arm64.tar.gz) | [x86_64](https://github.com/sien75/Bobber/releases/latest/download/bobber-linux-x64.tar.gz) |

[下载 SHA256SUMS 校验文件](https://github.com/sien75/Bobber/releases/latest/download/SHA256SUMS)

## 如何使用

在[本地首页](http://127.0.0.1:7500/)点击「如何使用」，可以复制提示词或查看命令。

### 发给 AI

<details open>
<summary>本地服务</summary>

**启动服务**

```text
帮我启动本地的 Bobber 服务，把首页链接发给我。如果已经在运行，直接给我链接就行。
```

**查看状态**

```text
帮我看一下 Bobber 服务在不在运行。如果在，把进程 ID、端口和访问地址发给我。
```

**停止服务**

```text
帮我停掉本机的 Bobber 服务，确认停好后告诉我。
```

</details>

<details>
<summary>项目与蓝图</summary>

**创建项目**

```text
帮我在当前目录创建并注册一个 Bobber 项目，保留已有文件。如果我没指定项目 ID，先问我。
```

**注册已有蓝图**

```text
把当前目录的蓝图原样注册到 Bobber。如果我没指定项目 ID，先问我。
```

**列出项目**

```text
列一下我在 Bobber 里注册的项目。把项目 ID、蓝图目录和能打开的页面链接放在一张表里。
```

**取消注册**

```text
把当前目录对应的项目从 Bobber 里取消注册。蓝图、数据库和文件都留着，把原来的项目 ID 发给我。
```

</details>

<details>
<summary>数据与文件</summary>

**查询和修改数据**

```text
查一下这个 Bobber 项目里跟我们刚才讨论的改动有关的记录。先把改动前后的值列给我看，等我确认后再更新。
```

**浏览文件**

```text
帮我列一下这个 Bobber 项目里有哪些文件和子目录，带上相对路径。
```

**读取文件**

```text
从这个 Bobber 项目里读出我刚才提到的文件，把原文件保存到当前目录，告诉我存在哪儿了。
```

**写入文件**

```text
把我刚发的文件存到当前 Bobber 项目里，沿用原文件名。如果有同名文件，先问我是否覆盖。
```

**删除文件**

```text
从当前 Bobber 项目里删掉我刚才指定的文件。如果有多个同名文件，先把路径列出来让我选。
```

</details>

### CLI Help

<details>
<summary><code>bobber --help</code></summary>

```text
Bobber 0.3.0 — Data and visualization for AI projects

Usage: bobber <command> [options]

Server
  up [--port 7500]               Start the local server
  down                           Stop the server
  status                         Show server status

Project
  create <id> [dir]              Create and register a project (default: cwd)
  register <id> [dir]            Register an existing blueprint (default: cwd)
  unregister <id>                Keep the blueprint and data, remove registration
  ls                             List project IDs, blueprint paths and view URLs

Data
  sql <id> <statement>           Run one statement [--params '[...]']
  file ls <id> [path]            List files
  file get <id> <path>           Write raw bytes to stdout
  file put <id> <path>           Store bytes from stdin
  file rm <id> <path>            Remove one file

Options
  -h, --help                     Show help
  -v, --version                  Show version
```

</details>

[给 AI 的使用指南](skills/bobber-zh/SKILL.md) · [源码构建说明](cli/BUILD-zh.md)
