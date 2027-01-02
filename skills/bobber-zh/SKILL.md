---
name: bobber
description: 用 bobber CLI 管理项目、SQLite 数据、业务文件和独立 HTML 视图。
---

# Bobber

先执行 `bobber ls` 和 `bobber status`，按蓝图路径或项目 ID 匹配。遵循项目 AGENTS.md 中的数据读写约定。不同会话复用同一注册信息。

## 项目

- 用 `bobber create <id> [dir]` 一次完成创建和注册，无需再执行 `register`。同一 ID 和目录重复执行时只补齐缺失模板，保留已有文件。
- 如需原样注册可信的已有蓝图，用 `bobber register <id> [dir]`，不会补模板。两个命令都必须显式指定项目 ID，省略目录时使用当前目录。每个 ID 和目录只能对应一个项目。
- 需要查看页面时执行 `bobber up`。使用 `bobber ls` 返回的地址。管理页默认是 http://127.0.0.1:7500/ 。已有服务会复用。只有明确需要停止共享服务时才执行 `bobber down`。
- `bobber unregister ID` 只取消登记，保留蓝图和数据。只有要复用同一项目的数据库和文件时才复用 ID。
- 外部监听器与 Agent 独立运行。钉钉接入可以使用独立的 [dws-adapter](https://github.com/sien75/dws-adapter)，提供 stream、minutes、notify 命令。Bobber 不投递消息。

## 数据与视图

- 直接编辑原始蓝图里的 tables/*.sql 和 views/*.html。使用可重复执行的 CREATE TABLE/INDEX IF NOT EXISTS 声明，迁移另行执行。
- 使用 `bobber sql ID 'SELECT * FROM tasks WHERE done=?' --params '[0]'`。每次一条语句，返回数据行或变动数量。改动前先查现有数据。
- 使用 `bobber file ls ID [path]`、`bobber file put ID path < local-file`、`bobber file get ID path > local-file` 与 `bobber file rm ID path`。使用相对路径，保留二进制流。业务数据统一走 CLI。

## HTML 视图和 `window.bobber`

从 `bobber ls` 返回的项目地址打开页面。Bobber 会在每个 HTML 视图的脚本执行前注入 `window.bobber`。直接打开本地 HTML 文件时没有这个对象。入口文件是 `views/index.html`，脚本可内嵌，也可以用相对路径引用 `views/` 下的资源。

视图只读，写入项目数据请用 CLI。下表中的文件路径均相对于项目文件区。页面可读取其中的所有普通文件，私密材料请另行保存。用 `textContent` 展示外部文本。

| 接口 | 返回值 |
| --- | --- |
| `bobber.id` | 当前项目 ID |
| `await bobber.sql(statement, params = [])` | 单条只读 SQL 的结果行数组。用 `?` 占位符绑定参数。 |
| `await bobber.read(path)` | 文件的文本内容 |
| `await bobber.json(path)` | 解析后的 JSON 值 |
| `bobber.url(path)` | 文件地址，可用作图片地址，或配合 `fetch` 读取二进制内容 |
| `bobber.on("change", fn)` | 订阅数据库和文件变化，返回取消监听的函数 |

如果项目有 `tasks(done)` 表，可以这样展示未完成的任务数。页面加载时先调用一次 `render`。订阅后约每 1.5 秒检查一次，数据变化时再次调用 `render`。移除组件时调用 `unsubscribe()`。修改 HTML 后需刷新页面。

```html
<output id="count"></output>
<script>
  const count = document.getElementById("count");
  async function render() {
    try {
      const [row] = await bobber.sql("SELECT count(*) AS n FROM tasks WHERE done = ?", [0]);
      count.textContent = String(row.n);
    } catch (error) {
      count.textContent = error.message;
    }
  }
  render();
  const unsubscribe = bobber.on("change", render);
</script>
```
