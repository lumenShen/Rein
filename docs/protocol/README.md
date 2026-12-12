# 协议说明（v1）

本文对应 `crates/protocol` 的当前实现与 `protocol/fixtures`、`protocol/json-schema` 中的黄金样本。协议主版本 `PROTOCOL_VERSION = 1`，最低支持版本 `MIN_SUPPORTED_VERSION = 1`。

所有帧都是 JSON 文本帧，顶层 `type` 为 snake_case 标签；除 `error` 外都带 `v`（缺省为 1）。客户端可忽略未知字段；服务端收到未知帧类型必须返回 `PROTOCOL_INVALID_FRAME`，不能静默忽略。

## 1. 帧列表

### 客户端 → 服务端（6）

| `type` | 结构体 | 字段 | 说明 |
|---|---|---|---|
| `hello` | `Hello` | `v`、`device_id`（`dev_`）、`client_version`、`protocol_version`、`requested_account_id`（`acc_`）、`known_capability_version` | 连接建立；`requested_account_id` 只是防串号断言。当前骨架阶段账号直接取自它，**未认证**；已建立会话后二次 `hello` 返回 `PROTOCOL_INVALID_FRAME`，切换账号需新建连接 |
| `subscribe` | `Subscribe` | `v`、`request_id`、`subscriptions[]`（`channel`、`kind`、`cursor?`、`revision?`） | 批量订阅；服务端对每个 channel 独立处理，一个被拒不影响其他频道 |
| `unsubscribe` | `Unsubscribe` | `v`、`request_id`、`channels[]` | 幂等；退订未订阅的频道不是错误 |
| `command` | `Command` | `v`、`op_id`（`op_`）、`stream_id`、`kind`、`expected_revision?`、`correlation_id?`、`payload` | 写命令；同一设备重试必须复用 `op_id` |
| `ping` | `Ping` | `v`、`client_send_ts` | 用于时钟偏移估算，不是权威时间 |
| `resume` | `Resume` | `v`、`cursors[]`（`stream_id`、`cursor`） | 重连后按 cursor 恢复；增量已淘汰时应返回 `resync_required` |

`Subscription.kind` 取值：`doc`（整份文档 + revision）、`log`（追加事件 + cursor）、`run`（AI Run 的临时流，可合并 delta、可用快照替换）。

### 服务端 → 客户端（9）

| `type` | 结构体 | 字段 | 说明 |
|---|---|---|---|
| `welcome` | `Welcome` | `v`、`session_id`、`account_id`、`device_id`、`server_ts`、`capability_version`、`protocol_version`、`heartbeat_interval_ms` | 握手成功；当前 `heartbeat_interval_ms = 25000` |
| `ack` | `Ack` | `v`、`op_id`、`status`、`server_ts`、`stream_id?`、`seq?`、`revision?`、`event?`、`error?` | `status`：`accepted` / `duplicate` / `rejected`；`accepted` 与 `duplicate` 都携带首次的 `stream_id`/`seq`/`revision` 与内嵌权威 `event`，`duplicate` 不重新定序；`rejected` 附 `error` |
| `event` | `EventEnvelope` | 见第 2 节 | 权威事件；`seq` 由服务端按流分配 |
| `snapshot` | `Snapshot` | `v`、`channel`、`kind`、`revision?`、`cursor`、`payload` | 快照覆盖到的高水位；之后从 `cursor + 1` 补发 |
| `subscription_ready` | `SubscriptionReady` | `v`、`request_id`、`channel`、`state`、`cursor` | `state`：`ready` / `resync_required`。**只有 `ready` 时**客户端才可用返回的 `cursor` 重置本地位置；`resync_required` 时 `cursor` 只是服务端高水位，客户端必须重新取快照或从流头订阅，不得采纳该值 |
| `resync_required` | `ResyncRequired` | `v`、`channel`、`reason`、`server_ts` | `reason`：`cursor_expired` / `local_state_unusable` / `version_mismatch` |
| `capabilities_changed` | `CapabilitiesChanged` | `v`、`account_id`、`device_id`、`capability_version`、`entitlements[]`、`revoked_capabilities[]`、`server_ts` | 撤销必须尽快生效，客户端停止使用已撤销能力 |
| `error` | `ServerError` | `code`、`message`、`retryable`、`request_id?`、`retry_after_ms?` | 注意：`error` 帧没有 `v` 字段 |
| `pong` | `Pong` | `v`、`client_send_ts`、`server_ts` | 回显客户端发送时间，服务端时间用于偏移估算 |

## 2. `EventEnvelope` 字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `v` | u16 | 否（缺省 1） | 协议主版本 |
| `account_id` | `acc_` + UUIDv7 | 是 | 账号；服务端从会话绑定，客户端不得伪造 |
| `channel` | `StreamId` | 是 | 投递频道；当前通常等于 `stream_id`，保留独立字段以便未来分离 |
| `stream_id` | `StreamId` | 是 | 序号所属流；同流内 `seq` 严格递增且唯一 |
| `seq` | u64 | 是 | 服务端分配，从 1 开始；`seq == 0` 视为非法载荷 |
| `kind` | `EventKind` | 是 | 小写点分名（`a-z0-9._-`，≤96 字符） |
| `op_id` | `op_` ID | 否 | 产生事件的写操作；Worker 生成的事件可为空 |
| `actor_device_id` | `dev_` ID | 否 | 事件来源设备；服务端事件可为空 |
| `causation_id` | string | 否 | 造成当前事件的命令或上游事件 |
| `correlation_id` | string | 否 | 串联日志、AI Run 或设备任务 |
| `server_ts` | i64（UTC 毫秒） | 是 | 服务端时间 |
| `payload` | object | 是 | 由 `kind` 对应 JSON Schema 校验 |

### 已知事件种类（9）

| `kind` | 用途 |
|---|---|
| `agenda.item_upserted` | 日程投影创建/更新（取消也走 upsert） |
| `agenda.item_deleted` | 日程投影硬删除 |
| `message.created` | 会话/日志流新增消息 |
| `run.started` | AI Run 开始 |
| `run.delta` | 流式增量，可按 `run_id` 合并 |
| `run.snapshot` | 阶段性快照，用于替换已合并的 delta |
| `run.completed` | 正常完成（终态不可逆） |
| `run.interrupted` | 中断（终态不可逆；不得伪装成完成） |
| `timer.changed` | 番茄钟状态文档变化 |

`is_known()` 只说明协议已登记该种类，**不代表客户端已实现投影**。当前客户端 SQLite 存储只投影 `agenda.item_upserted` / `agenda.item_deleted`；收到 `message.created`、`timer.changed`、`run.*` 等已知但未实现的 kind 时返回 `StorageError::Unsupported`，事务回滚且 cursor 不前进，调用方不得把它当成功、跳过或继续推进 cursor。`is_known()` 为 `false` 的未知 `kind` 仍可被协议层按形状解析，但当前客户端存储同样没有安全忽略路径，同样返回 `StorageError::Unsupported`；协议层无法安全忽略时映射为 `PLUGIN_INCOMPATIBLE`，不得按成功处理。

## 3. 错误码

`ServerError` 的稳定字段：`code`、安全 `message`、`retryable`、可选 `request_id`、可选 `retry_after_ms`。默认仅 `RATE_LIMITED`、`INTERNAL_RETRYABLE`、`DEVICE_OFFLINE` 可重试；服务端可在单次响应中覆盖 `retryable`。

| 错误码 | 含义 | 默认可重试 | 备注 |
|---|---|:---:|---|
| `AUTH_EXPIRED` | access token 过期，需静默刷新或重新登录 | 否 | |
| `DEVICE_REVOKED` | 设备已被撤销，停止重连并提示用户 | 否 | |
| `ACCOUNT_MISMATCH` | 会话账号与请求声明账号不一致 | 否 | |
| `PERMISSION_DENIED` | 无权限访问资源或执行命令 | 否 | |
| `FEATURE_DISABLED` | 账号/设备未开启对应功能 | 否 | |
| `PLUGIN_INCOMPATIBLE` | 插件版本与宿主/协议不兼容 | 否 | 未知且不可忽略的 `kind` 也映射到此码 |
| `CAPABILITY_REVOKED` | 能力在流式执行中被撤销 | 否 | |
| `RATE_LIMITED` | 触发限流 | 是 | 可带 `retry_after_ms` |
| `DUPLICATE_OP` | 幂等命中（通常随 `AckStatus::Duplicate`） | 否 | |
| `REVISION_CONFLICT` | `expected_revision` 与当前文档版本不一致 | 否 | |
| `SEQUENCE_GAP` | 序号空洞且无法用增量补齐 | 否 | |
| `RESYNC_REQUIRED` | 本地状态不可信，需要重新订阅/快照 | 否 | |
| `SNAPSHOT_EXPIRED` | 快照已过期 | 否 | |
| `RUN_NOT_ACTIVE` | 目标 Run 已不在可操作状态 | 否 | |
| `RUN_INTERRUPTED` | Run 被中断（Worker 崩溃、取消、权限撤销） | 否 | |
| `DEVICE_OFFLINE` | 目标设备离线 | 是 | 任务不得转移到未批准设备 |
| `APPROVAL_REQUIRED` | 需要用户审批 | 否 | |
| `APPROVAL_EXPIRED` | 审批令牌过期 | 否 | |
| `ACTION_DENIED` | 审批与参数不匹配或被策略拒绝 | 否 | |
| `PAYLOAD_TOO_LARGE` | 载荷超过上限 | 否 | Host API 单次上限 128 KiB |
| `INTERNAL_RETRYABLE` | 服务端临时故障 | 是 | |
| `PROTOCOL_UPGRADE_REQUIRED` | 客户端协议版本不受支持，必须升级 | 否 | **扩展，已登记**；`ensure_supported` 失败时使用 |
| `PROTOCOL_INVALID_FRAME` | 帧结构非法、`type` 未知或未先 `hello` | 否 | **扩展，已登记**；解析错误与 `UnknownFrame` 映射到此码 |

协议错误到错误码的映射：

```text
ProtocolError::UnsupportedVersion      → PROTOCOL_UPGRADE_REQUIRED
ProtocolError::MalformedPayload        → PROTOCOL_INVALID_FRAME
ProtocolError::UnknownFrame            → PROTOCOL_INVALID_FRAME
ProtocolError::UnsupportedKind         → PLUGIN_INCOMPATIBLE
```

## 4. Fixtures 与 schema

| 文件 | 覆盖内容 |
|---|---|
| `protocol/fixtures/hello.json` | 握手；含未知字段 `future_field`，验证旧实现可忽略 |
| `protocol/fixtures/subscribe.json` | 三种频道：`timer:main`（doc）、`conv:...`（log）、`run:...`（run） |
| `protocol/fixtures/command.json` | `op_id`、`stream_id`、`timer.start`、`expected_revision`、`correlation_id` |
| `protocol/fixtures/ack.json` | `accepted` + `stream_id` + `seq` + `revision` |
| `protocol/fixtures/event.json` | `message.created` 的完整 `EventEnvelope` |
| `protocol/fixtures/snapshot.json` | `timer:main` 文档快照（`revision` + `cursor` + 完整 `TimerDoc` 载荷） |
| `protocol/fixtures/error.json` | `RATE_LIMITED` + `retryable` + `request_id` + `retry_after_ms` |
| `protocol/json-schema/event-envelope.json` | `EventEnvelope` 的 draft-07 schema（必填字段与 ID 形状） |
| `protocol/json-schema/error.json` | `ServerError` 的 draft-07 schema |

`crates/protocol/tests/frames.rs` 会：

- 逐个解析并 round-trip 所有 fixtures；
- 断言客户端 6 个、服务端 9 个帧标签与结构体一致；
- 验证未知字段被忽略、未知 `type` 是解析错误、缺省 `v` 为 1；
- 校验线上 ID 前缀与 `EventKind` 形状；
- 用内置的 draft-07 子集校验器核对 fixtures 与 `json-schema`；
- 断言 23 个错误码与规范 6.2 的 21 个 + 2 个扩展码一一覆盖，扩展码不能只有枚举没有登记。

## 5. 版本兼容规则

1. **主版本**：`v` 与 `protocol_version` 表示不兼容的帧形状；`ensure_supported(v)` 只接受 `[MIN_SUPPORTED_VERSION, PROTOCOL_VERSION]`。不支持的版本返回 `PROTOCOL_UPGRADE_REQUIRED`，不得“尽力解析”。
2. **新增字段**：必须可选并带默认值；客户端与旧实现应忽略未知字段（当前 serde 不启用 `deny_unknown_fields`）。
3. **新增枚举值**：接收方必须有显式 unknown/unsupported 分支；无法安全忽略时返回协议升级提示，不能当成功。
4. **破坏性变更**：提升 `PROTOCOL_VERSION` 与 `MIN_SUPPORTED_VERSION`，保留迁移窗口；旧客户端必须收到明确的升级错误，而不是静默失败。
5. **事件种类**：新增 `kind` 必须同时更新 `KNOWN_KINDS`、fixtures、JSON Schema 与本文档；否则老客户端只能把它当未知种类。
6. **错误码**：新增错误码必须先登记到本文档并给出客户端可执行动作；扩展码需注明“扩展，已登记”。删除或改语义属于破坏性变更。
7. **黄金样本**：任何帧字段变化都必须先改 fixtures/schema 与 `crates/protocol/tests/frames.rs`，再改实现；协议测试失败时不得跳过或放宽断言。
8. **当前边界**：服务端 `/v1/protocol` 的 `client_frames`/`server_frames`/`error_codes` 是运行时自述，必须与 `crates/protocol` 保持一致（`apps/server` 有测试防止漂移）。
