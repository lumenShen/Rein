# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；版本号遵循语义化版本。
当前未发布任何版本，内容归入 `Unreleased`。

## [Unreleased]

### 新增

**存取层**
- `rein-domain`：`Task`/`TaskStatus` 与状态机、任务到日程的幂等投影；`TimeInterval`/`Conflict`/`FreeBusy`/`ReminderPlan`/`AutoScheduleSuggestion`（相邻不算冲突、忽略全天、不改输入且确定性）。
- `rein-storage`：`TaskRepository`、`RunRepository`、`ConversationRepository`、`MessageRepository`；`PendingOp` 增加 `expected_revision`/`correlation_id`；`append_message_with_pending` 提供消息与 outbox 的原子写。
- `rein-storage-sqlite`：迁移 **v4**（outbox 并发元数据）、**v5**（`tasks`）、**v6**（`runs`）、**v7**（`conversations`/`messages`）；`apply_event` 支持 `timer.changed`、`run.*`、`message.created`；改期换键时按 `last_projection_key` 删除旧投影。

**客户端**
- `rein-client-core`：`TimerService`（六种命令 + `timer.changed` outbox + ACK 回滚）；`ConversationService`（消息发送、`seq=0` 未确认、`Rejected` 先于 apply）；`RunTracker`（`run.*` 投影、`resume_text` 续接）。

**服务端**
- `rein-server-core`：`CommandPolicy`（kind + 流级 + payload 最小形状；拒绝发生在分配 `seq` 之前）；`agenda:`/`conv:` 流归属校验；`RunPublisher`。
- `rein-server-sync`：分页补发、保留窗口、`SnapshotRequired`、`BoundedMailbox`（Critical 不丢 / Delta 合并并标记重同步 / Normal 丢弃标记需快照）、`Hub` 扇出（入队与唤醒同锁）、`ConversationPort` 归属表。
- `apps/server`：`ticket` 握手认证（`?ticket=`）、`insecure-dev` 回环绑定保护、订阅严格三分支、`POST /v1/conversations`、`POST /v1/runs`（dev 回显）、`GET /v1/runs/{id}`。

**其他**
- `rein-identity`（新 crate）：设备记录、注册表、会话票据、能力协商、账号目录约定。
- `rein-agent-core`：`RunWorker` + `ModelClient`、`DeltaCoalescer`、`MemoryIndex` 检索/更正/遗忘。
- `rein-plugin-host`：插件包完整性与路径校验（哈希/路径穿越/Windows 保留名/体积上限）。

### 变更（行为）

- `CommandPolicy` 从「前缀放行」收紧为「流级 + 账号归属」；`timer:` 必须精确 `timer:main`。
- 订阅 `cursor` 语义：只有 `state == ready` 才可采纳 `cursor`；`resync_required` 时必须重新取快照或从流头订阅。
- `SyncSession::on_subscriptions_ready` 新增带 `ReadyState` 的版本；`resync_required` 不再落回 `Ready`。
- `MemoryIndex::insert` 对跨账号重复 id 统一返回 `MemoryNotFound`（防跨账号探测）。

### 修复

- 网关 `subscribe`/`resume` 在 `cursor >= 高水位` 时直接回 `ready`，导致客户端 cursor 永久卡死（改为严格三分支）。
- `CommandService` 无 kind 白名单，任意命令可写入客户端无法投影的事件并使该流永久不可用。
- 会话账号来自客户端自报，订阅可读取任意账号历史事件（新增 `ticket` 握手与归属校验）。
- 番茄钟 `Rejected` 用 `revision` 相等判断，跨设备碰撞会误删权威快照（改为整份文档等价 + `updated_by`）。
- 日程 `Rejected` 先应用内嵌事件再撤销，造成 cursor 已越过而投影被删的永久空洞（拒绝分支提前）。
- `replay` 只校验首条事件，页内中段空洞被当成完整补发。
- delta 合并制造 `seq` 空洞却报告干净扇出（合并同时标记需重同步）。
- `drain_mailbox` 按整会话清队列，跨频道静默丢事件（改为按频道粒度）。
- 下发补不齐缺口的过期快照，造成无限重同步循环。
- `with_backend_mut` 在 `f` panic 后丢失后端，进程继续用空后端服务。

### 已知限制

见 [`docs/release-readiness.md`](docs/release-readiness.md)。要点：无 TLS、无 PostgreSQL、服务端重启即丢、默认仍是 `insecure-dev`、AI Run 端点是 dev 回显、三端未验证。

### 发布就绪（L2，代码层）

- `REIN_ENV=production` 强制 `ticket` + 64 位十六进制密钥 + 禁自助注册 + 覆盖开关失效，任一不满足拒绝启动（子进程实测 5 组配置）。
- `GET /metrics`：命令结果、策略拒绝、补发页、Run 生命周期、会话队列深度、uptime（Prometheus 文本，无新依赖）。
- 按账号写命令令牌桶：默认 20/s、突发 40，`REIN_WRITE_RATE_LIMIT` 可调，非法值拒绝启动；超限 `RATE_LIMITED` 且**不占 seq**。
- 结构化审计日志（`audit = true`）：限流、策略拒绝、归属失败、票据缺失/无效（WS 与 HTTP 两个入口）。
- `rein-plugin-host`：插件包完整性与路径校验（SHA-256、路径穿越、Windows 保留名、体积上限）。
- `rein-identity`：`DeviceSnapshot` 持久化格式（显式版本、稳定导出、坏记录跳过、跨账号不夺号）。
- `rein-agent-core`：`EchoModel`（确定性 dev 模型，按 `char` 切块，可驱动 `RunWorker`）。
- `POST /v1/runs` 改为「同步落 `run.started` + 异步 `RunWorker` 生成 + 逐条 `fanout`」；`GET /v1/runs/{id}` 支持 `after_seq`/`limit` 与状态推导。

### 仍未实现（发布阻塞）

TLS、PostgreSQL/`UnitOfWork`、服务端崩溃恢复、设备快照的文件读写与启动加载、追踪导出与告警、设备/插件维度配额、插件公钥签名与沙箱、三端渲染与真机验收。
