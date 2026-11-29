# Bobber 钉钉适配方案（后续，本期不做）

> 主方案见 [bobber-plan.md](bobber-plan.md)。本期先打通前端链路，钉钉适配后续再做。

## 1. 目标

- router 输出 `to: human` 时，把通知推到钉钉。
- 用户在钉钉里直接回复，回复作为 `user:im` 事件交给 router。
- 做一层薄的 IM 适配层，以后可以换别的 IM。

## 2. 方案：应用机器人单聊

通过本地 `dws` CLI，用**应用机器人**单聊通知人，人直接在单聊里回复，回复再通过同一个机器人的 Stream 长连接收回。

### 2.1 发送身份对比（`dws chat +messages-send`）

| 身份 | 谁发 | 发给谁 | 需要什么 | 能否收到回复 |
|---|---|---|---|---|
| `--as user` | 用户本人（dws 登录账号） | 某个人或群 | 不需要机器人 | 不适合，消息算"自己发的" |
| `--as bot` | 应用机器人 | 指定人单聊（`--users`）或群（`--groups`，最多 100 个） | `--robot-code` | 可以 |
| `--as webhook` | 群自定义机器人 | 只能发到 token 所在的群 | `--webhook-token` | 不能，只能发 |

结论：用 `--as bot` 单聊。

### 2.2 机器人管理（开发时，由用户或 harness 操作）

Bobber 运行时不自动建机器人（`submit` 是高风险写操作，需要用户确认）。开发时建好，把凭证配进 instance。

| 操作 | 命令 |
|---|---|
| 创建（异步） | `dws dev app robot submit --name <应用名> --robot-name <机器人名> --desc "<描述>"`，再用 `dws dev app robot result` 轮询拿 clientId / clientSecret |
| 改应用名 | `dws dev app update --unified-app-id <ID> --name <新名>` |
| 改机器人显示名 | `dws dev app robot config --unified-app-id <ID> --name <新名>` |
| 停用 / 启用机器人 | `dws dev app robot disable --unified-app-id <ID>` / `... robot enable ...` |
| 删除（不可逆） | `dws dev app delete --unified-app-id <ID> --confirm-name <应用名>`，会连应用一起删 |
| 查应用 ID | `dws dev app list` |

- 创建时应用名 2-20 字，企业内唯一。
- 删除时 `--confirm-name` 要填当前的应用名（改过名就填新名）。

### 2.3 限制只和指定的人交互

dws 没有"机器人只能发给谁"的设置，分三层控制：

1. **发送**：instance 配置里写死接收人 `im.users`（userId 列表），daemon 只发给这些人。
2. **接收**：只接受 `im.users` 里的人发来的消息，其他忽略。如果用 `dws dev connect`，对应 `--allowed-users` / `--allowed-groups`。
3. **平台（可选）**：开放平台应用的"可见范围"。dws CLI 里没找到对应命令，可能要去开发者后台设置。

### 2.4 instance 配置（草案）

```json
{
  "im": {
    "provider": "dingtalk",
    "robotCode": "...",
    "clientId": "...",
    "clientSecret": "...",
    "users": ["<userId>"]
  }
}
```

## 3. 待确认

- **怎么收回复**：`dws event`（事件订阅）还是 `dws dev connect`（Stream 建联）。`connect` 的模式是"来一条消息调一次 agent、把输出回发"，和 Bobber"转给 router、需要时再主动推"不完全一致，需要细看。
- **单聊权限**：机器人能否主动单聊用户，是否要求用户在可见范围内或先和机器人说过话。
- **开发者权限**：建机器人是否需要组织开发者权限。

以上信息基于本机 `dws` v1.0.62 的 `--help`，未实际执行写操作。
