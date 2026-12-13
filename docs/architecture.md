# 架构说明

本文描述 **本仓库当前代码** 如何落实 v2 规范（`docs/Rein_v2_重构实施Prompt与技术规范.md`）。类型名、字段与行为以 `crates/*/src` 为准；尚在设计或未实现的条目会明确标注。

## 1. 分层与依赖

```text
apps / plugins / platform adapters
              ↓
       client-core / server-core
              ↓
      domain ← protocol
              ↓
       storage interfaces
```

> 上图沿用规范 2.3 的概念分层：箭头表示职责流向，不是严格的 Cargo 依赖方向。实际依赖以 `scripts/check-layering.mjs` 为准——`rein-storage` 依赖 `rein-domain`/`rein-protocol`（接口签名使用领域类型），`rein-storage-sqlite` 依赖 `rein-storage`。

| 层 | crate | 职责 | 不能做 |
|---|---|---|---|
| 领域 | `rein-domain` | 纯类型与规则：`AccountId`/`DeviceId`/`EntityId`/`OpId`/`ConversationId`/`RunId`/`MessageId`（UUIDv7 带前缀）、`Timestamp`、`StreamId`、`AgendaItem`、`RecurrenceRule`、`TimerDoc`、`Task`、`TaskStatus`、`TimeInterval`/`FreeBusy`/`ReminderPlan`/`AutoScheduleSuggestion`、`PluginManifest`、`Version` | 任何 I/O、UI/平台/网络/数据库类型；领域函数显式接收 `Timestamp`，仅 `Timestamp::system_now` 便捷入口读取系统时间（供进程边界使用） |
| 协议 | `rein-protocol` | `ClientFrame`（6 变体）、`ServerFrame`（9 变体）、`EventEnvelope`、`EventKind`、`ErrorCode`、`Ack`、`Subscription`、`ensure_supported` | 鉴权、事务、存储、运行时 |
| 存储接口 | `rein-storage` | 同步 trait：`AgendaRepository`、`TimerRepository`、`CursorStore`、`OutboxStore`、`EventStore`、`AppliedOpStore`；`StorageError`；`Migration` 与 `validate_migrations` | 绑定 SQLite/IndexedDB/PostgreSQL、async runtime |
| 存储实现 | `rein-storage-sqlite` | `SqliteStore`：迁移、日程/番茄钟读写、cursor、outbox、单事务事件应用（`agenda.*` + `timer.changed`） | 领域规则、网络 |
| 客户端应用 | `rein-client-core` | `AgendaService`/`TimerService`：乐观写入、outbox、ACK 处理、权威事件应用 | 直接收发 socket、拼 SQL |
| 客户端连接 | `rein-client-sync` | `SyncSession`/`SyncPhase` 状态机、`Backoff` 退避、`resume_frame` | 持有 socket、直接重发 outbox、执行 I/O |
| Windows 适配 | `rein-windows-integration` | `WindowPlacement`/`Rect`/`DisplayInfo` 放置与回收、`CAPABILITIES`、`DesktopHost` 端口 | 调用 Win32、泄漏 `HWND`/`HMONITOR`、复制领域规则 |
| 插件宿主 | `rein-plugin-host` | `PluginRegistry`、`HOST_APIS`、`GrantTable`、`check_payload` | 加载第三方原生库、绕过 Host API |
| 智能体 | `rein-agent-core` | `RunRecord`/`RunStatus`、`RunWorker`、`ModelClient`、`EchoModel`（dev）、`DeltaCoalescer`、`ApprovalGrant`、`MemoryItem`、`MemoryIndex` | 调用真实模型、执行工具、持久化 |
| 身份与设备 | `rein-identity` | `DeviceRecord`/`DeviceRegistry`、`SessionTicket`/`TicketIssuer`、`CapabilityNegotiation`、`ConnectionBinding`、账号数据目录约定 | 网络、数据库、读取系统时钟、签发真实凭据（未接网关） |
| 服务端应用 | `rein-server-core` | `CommandService`：`Submission` + `CommandContext` → `Ack`；端口 `Sequencer`/`IdempotencyStore`/`EventSink`/`OutboxQueue`/`RevisionStore`/`ReplayWindow` | HTTP/WS、数据库事务实现 |
| 服务端同步 | `rein-server-sync` | `InMemoryBackend`（5 端口的进程内实现）、`replay` 补发与保留窗口、`StreamSnapshot`、`BoundedMailbox`、`Hub` 扇出 | 持久化、崩溃恢复、跨实例扇出 |
| 入口 | `apps/server` | `/healthz`、`/v1/protocol`、`/v1/ws`，握手门控、命令提交、ACK 后扇出、subscribe 补发/resync、慢客户端队列 | 真实认证、跨进程存储 |

依赖边界由 `scripts/check-layering.mjs` 强制：允许表之外的依赖、`domain`/`protocol` 的平台/网络/数据库依赖、crate 依赖环、引用不存在的内部 crate，都会让 CI 失败。`rein-domain` 与 `rein-protocol` 是纯 crate，任何平台豁免都必须先改 ADR。

## 2. 四类数据

| 类型 | 例子 | 权威模型 | 代码落点 | 当前状态 |
|---|---|---|---|---|
| 状态文档 | 番茄钟、设置、插件开关 | `doc_id + revision + snapshot`；只保留最新 | `TimerDoc`、`Snapshot`、`ChannelKind::Doc`；SQLite `timer_docs`/`plugin_states` 表已建 | 客户端 `TimerRepository`（乐观写 + outbox 同事务）与 `timer.changed` 投影已有并测试；服务端文档写路径未实现 |
| 追加事件 | 消息、日程操作、审计 | `stream_id + seq + event`；按 cursor 补发 | `EventEnvelope`、`ChannelKind::Log`、`EventStore::apply_event` | 单流应用事务已实现（投影 `agenda.*`、`timer.changed`、`run.*`、`message.created`，其它 kind 显式 `Unsupported` 且不推进 cursor）；服务端分页补发与超窗重快照提示已实现（内存实现） |
| 流式运行 | AI Run delta、工具进度 | `run_id + seq + snapshot`；快照 + 近期增量，过期重快照 | `RunStatus`、`RunRecord`、`RunWorker`、`DeltaCoalescer`、`RunPublisher`、`RunTracker`、`runs` 表（v6）、`run.*` 事件、`ChannelKind::Run` | `RunPublisher` 定序、`runs` 投影与 `resume_text` 续接已实现并有端到端测试；真实模型调用、工具执行、`message.created` 投影与网关 Run 端点未实现 |
| 临时状态 | 正在输入、在线、光标 | TTL、不持久化 | 尚未建模 | 未实现 |

四类数据**不得**压成同一张表或同一种同步语义：文档可以丢弃中间 revision，日志必须逐条按 `seq` 应用，Run 可以合并 delta 但终态不可丢，临时状态不补历史。

## 3. 统一协议

### 3.1 帧

`ClientFrame` 使用 `#[serde(tag = "type", rename_all = "snake_case")]`，线上形状是 `type` 字段 + 该 struct 的字段，没有额外嵌套：

```text
客户端：hello / subscribe / unsubscribe / command / ping / resume
服务端：welcome / ack / event / snapshot / subscription_ready / resync_required / capabilities_changed / error / pong
```

所有帧的 `v` 缺省为 `PROTOCOL_VERSION`（当前 1）；`ensure_supported(v)` 只接受 `[MIN_SUPPORTED_VERSION, PROTOCOL_VERSION]`，否则转换为 `PROTOCOL_UPGRADE_REQUIRED`。

### 3.2 事件信封

`EventEnvelope` 字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `v` | `u16` | 协议主版本 |
| `account_id` | `AccountId` | 账号，服务端从会话绑定 |
| `channel` | `StreamId` | 投递频道；当前通常等于 `stream_id` |
| `stream_id` | `StreamId` | 序号所属流 |
| `seq` | `u64` | 服务端按流分配，从 1 开始；客户端不得生成 |
| `kind` | `EventKind` | `domain.action` 形式，已知 9 种 |
| `op_id` | `Option<OpId>` | 写操作幂等 ID；Worker 生成的事件可为空 |
| `actor_device_id` | `Option<DeviceId>` | 事件来源设备；服务端事件可为空 |
| `causation_id` | `Option<String>` | 造成当前事件的命令或上游事件 |
| `correlation_id` | `Option<String>` | 串联日志、Run、设备任务 |
| `server_ts` | `Timestamp` | 服务端时间（UTC 毫秒） |
| `payload` | `serde_json::Value` | 由 `kind` 对应 schema 校验 |

`EventKind::is_known()` 只判断是否属于 v2 已知的 9 种，**不代表本端已实现该 kind 的投影**。客户端 SQLite 当前只投影 `agenda.item_upserted`/`agenda.item_deleted`；`message.created`、`timer.changed`、`run.*` 以及任何其它非 `agenda.*` 的 kind（无论是否已知）都会返回 `StorageError::Unsupported`，事务回滚且 cursor 不前进。当前没有“安全忽略并推进 cursor”的实现；协议层无法安全忽略时才映射为 `PLUGIN_INCOMPATIBLE`。

### 3.3 ACK

`Ack` 包含 `op_id`、`status`（`accepted`/`duplicate`/`rejected`）、`server_ts`，成功时附带 `stream_id`、`seq`、`revision` 和内嵌的权威 `event`；拒绝时附 `error: ServerError`。`duplicate` 与 `accepted` 一样携带**首次提交**的 `stream_id`、`seq`、`revision` 和 `event`（不重新分配 `seq`），便于 ACK 丢失后恢复。发送者必须用内嵌事件走统一的序号应用逻辑，不能只把 pending 标成功就跳到较大 `seq`。

## 4. 写路径时序

```text
UI / 插件
  → client-core：领域校验（AgendaItem::validate）
  → 本地乐观写入 + 同一 op_id 入队 outbox（SqliteStore::create_agenda_item_with_pending，同一事务）
  → 连接层发送 command(op_id, stream_id, kind, expected_revision?, payload)
  → server-core：会话绑定 account/device
      → 计算 request_hash（`stream_id|kind|expected_revision|payload` 的 SHA-256 十六进制，字段带长度前缀）
      → 幂等查询：同 hash 返回首次结果（AckStatus::Duplicate，内嵌首次 event/revision，不再分配 seq）
      → expected_revision 校验
      → CommandPolicy 校验（kind 白名单 + 流前缀匹配 + payload 必须非空 object；失败即拒，不分配 seq、不写任何表）
      → Sequencer::next_seq 分配 seq
      → 构造 EventEnvelope（account/device 来自会话，不读 payload）
      → EventSink::append → OutboxQueue::enqueue → IdempotencyStore::record
  → ACK（Accepted / Duplicate，内嵌首次权威事件）
  → outbox 扇出同账号、同频道的订阅设备（已接入网关：同账号过滤 + 排除发送者 + 每会话有界队列）
  → 各端 EventStore::apply_event 单事务应用并推进 cursor
```

代码对应关系：

- 客户端：`rein_client_core::AgendaService::create_item` → `acknowledge` → `apply_authoritative`。
- 服务端：`rein_server_core::CommandService::submit` 严格按“幂等查询 → revision → 定序 → 事件/outbox/幂等记录”顺序执行。`CommandPorts` 的五个 trait 只表达单次调用，**trait 本身不表达事务边界**；`InMemoryBackend` 只是逻辑顺序，**没有真实事务与崩溃恢复**。真实 PostgreSQL 必须提供 UnitOfWork（或在适配层把 `append`/`enqueue`/`record` 放进**同一事务**）；这是已知限制，不是当前已完成能力。
- 网关：`apps/server` 只从已建立的 `Session` 读取账号与设备，未 `hello` 的 `command` 返回 `PROTOCOL_INVALID_FRAME`；已建立会话后第二次 `hello` 同样被拒绝，切换账号必须新建连接。

## 5. 每流 seq 与 cursor

- `StreamId` 是字符串值对象：`timer:main`、`agenda:acc_...`、`conv:conv_...`、`run:run_...`，插件自有流用简单名（如 `fitness`）。`channel_kind()` 返回冒号前的前缀；简单名没有前缀，返回自身。
- `seq` 只在同一 `account_id + stream_id` 内单调递增；**不承诺跨流全局顺序**。跨流因果用 `causation_id` 与业务状态表达，不能比较两个流的 `seq`。
- 客户端按 `(account_id, stream_id)` 保存 cursor（`CursorStore`，SQLite 表 `stream_cursors`）。
- `EventStore::apply_event` 返回 `ApplyOutcome`：
  - `Applied { cursor }`：`seq == cursor + 1`，业务数据、`applied_ops`、cursor 已在**同一事务**提交；
  - `Duplicate { cursor }`：`seq <= cursor`，不写任何表；
  - `Gap { cursor, got }`：`seq > cursor + 1`，不写任何表，cursor 不前进，调用方请求补发或快照；
  - `Err(StorageError::Unsupported)`：`seq == 0`、kind 未实现或结构非法；不写任何表，cursor 不前进。
- 所有 ACK、权限撤销、错误和终态事件优先于普通 delta；慢客户端可合并 delta 或改发快照，但终态与消息创建不可静默丢弃。网关已用每会话 `BoundedMailbox` 落实：`Critical` 永不丢弃（队满则断开并要求重连补发）、`Delta` 队满则合并并**同时标记该频道需要重同步**（合并会破坏 `seq` 连续性，客户端据此改发 `resync_required` 再按 cursor 补回被折叠的 `seq`）、`Normal` 丢弃后把会话标记为“需要快照”。`PublishReport::needs_resync()` 对 `dropped` 与 `merged` 都为真，避免把一次潜在空洞记成干净扇出。

## 6. 事件应用事务规则

`rein-storage-sqlite` 的 `SqliteStore::apply_event` 是当前唯一实现：

1. `BEGIN IMMEDIATE` 先取写锁，再读 cursor，避免“读旧 cursor 再写新事件”的竞态；
2. 重复事件直接返回 `Duplicate`，空事务回滚；
3. 空洞返回 `Gap`，不应用后继事件；
4. 按 `kind` 应用业务投影：白名单当前是 `agenda.item_upserted`/`agenda.item_deleted`/`timer.changed`；未实现的 kind（包括已知的 `message.created`、`run.*`）直接返回 `StorageError::Unsupported`，事务不提交、cursor 不前进；
5. 写 `applied_ops`：主键是事件级 `(account_id, stream_id, seq)`（v3 迁移重建）；`op_id` 为空时用 `seq:<stream>:<seq>` 占位，仅本表使用；
6. 更新 `stream_cursors.last_seq`；
7. 提交后才允许 UI 看到持久化结果；任何失败整体回滚，cursor 不前进。

`applied_ops` 是**事件级去重表**，不是 op 级幂等表：同一 op 的多条事件各占一行，cursor 被快照调低后重放旧事件也不会撞主键。op 级幂等由服务端 `idempotent_ops`（唯一键 `(account_id, device_id, op_id)` + `request_hash`）与客户端 `pending_ops`/ACK 负责；`AppliedOpStore::is_applied(account_id, op_id)` 只回答“该账号是否应用过携带此 op_id 的事件”，不能当作“该操作只执行过一次”的依据。

账号校验在 `AgendaService::apply_authoritative` 与 SQLite 应用函数中各做一次：事件账号与本端会话不一致时拒绝，绝不写入本地库。

## 7. 番茄钟锚点

`TimerDoc` 同步的是**时间锚点 + 语义命令**，不是每秒剩余时间：

```text
doc_id = timer:main
revision、status(idle/running/paused)、mode(focus/short_break/long_break)
config: focus_ms / short_break_ms / long_break_ms / cycles_before_long_break
cycle_index、started_at_server_ms、ends_at_server_ms、remaining_ms_on_pause、updated_by
```

- 命令枚举 `TimerCommand`：`Start`、`Pause`、`Resume`、`Reset`、`Skip`、`UpdateConfig`；`apply()` 在成功后自增 `revision`，非法迁移返回 `DomainError` 且不改变文档。
- `Skip` 不是单纯切换阶段：完成一次 Focus 时先把 `cycle_index` 加一，再按新计数决定短休/长休（`new_cycle % cycles_before_long_break == 0` 进长休）；从休息 Skip 回 Focus 时计数保持不变；`Start` 与 `Reset` 把计数归零，避免每轮休息都清零或永远进不了长休。
- 服务端按收到命令时的服务器时间重算 `ends_at_server_ms`；客户端用 `remaining_ms(now)` 显示，运行中以 `ends_at_server_ms - now` 计算，暂停返回冻结值。
- 运行时显示用本地单调时钟，多次采样 `ping`/`pong`、`welcome` 和 ACK 估算偏移，优先低 RTT 样本；不把网络 tick 当权威。
- 配置校验：单阶段 1s..=4h，`cycles_before_long_break` 1..=12；运行中修改配置只影响下一阶段。
- 应用层（`rein-client-core::TimerService`）：六个用户操作各生成一个**新的** `OpId`，与 `timer_docs` 写入在**同一事务**内入队 outbox（kind = `timer.changed`，stream = `timer:main`）。乐观路径（`upsert_timer_doc`/`update_timer_doc_with_pending`）严格拒绝 revision 回退；权威事件路径（`apply_event` → `timer.changed`）无条件覆盖快照，因为事件按 `seq` 严格有序。`Rejected` 撤销乐观写入用“删除文档”而不是“写回旧快照”——revision 只进不退，写回会被 `Conflict` 拒绝；代价是回滚后从 revision 0 重新开始，真实环境需要 `expected_revision` 或快照恢复（服务端命令处理未实现）。
- 当前 outbox 载荷是**操作后的完整 `TimerDoc` 快照**，命令名与事件名同为 `timer.changed`（沿用日程的既有简化）；服务端如何从快照推导语义命令仍未定义。

## 7.1 专注排程与专注记录

番茄钟只回答「现在还剩多久」，**不回答**「我这些时间能排几颗、末颗多长、几点结束」。后者是
`rein-domain` 的 `focus` 模块（从 v2 的 `src/utils/focusPlan.ts` 移植），与 `TimerDoc`
分工明确：文档管相位，排程管计划。

- 纯函数、不读时钟：`now` 与日程窗口都由调用方显式传入。三条入口是 `plan_count`
  （按颗数，夹在 1..=24）、`plan_until`（到点，不足 10 分钟返回 `None` 而不是排一颗几秒的
  番茄）、`resolve_smart_plan`（智能）。
- 智能排程读的是**日程**，不是 `TimerDoc`：有进行中的条目就按**最晚结束**的那条排到它结束
  （并列的条目如实放进 `covered`）；没有进行中但有下一个就排到「它开始 − 缓冲」；都没有就
  4 颗兜底。窗口由调用方按本地日期筛好再传入——时区不属于领域层。
- 口径（改动必须同步改文档）：整颗专注沿用 `TimerConfig`，**只有末颗**可按剩余时间缩短且
  缩短后至少 10 分钟；计划里的休息**抬到至少 5 分钟**（配置允许 1 秒，但排进计划的 1 分钟
  休息比不排更糟）；长休按 `(已完成轮次 + 计划内轮次) % cycles_before_long_break == 0`
  判定，与 `TimerDoc::next_phase` 同一口径；「预计结束」是**最后一颗专注结束**，不含收尾休息。
- 端点 `GET /v1/timer/plan?mode=smart|until|count` 把「服务端日程 + 番茄钟配置 + 服务端时刻」
  喂进上述函数，返回计划与「为什么这么排」的素材（`kind`、`chosen`、`covered`、`next`、
  `available_ms`、`buffer_ms`、`deadline_ms`）。**只读**：不写事件、不落库——计划是「如果
  现在开始会这么排」的预览，把它做成同步文档会引入第二份「当前计划是什么」的状态。
- 计划**驱动执行**：`POST /v1/timer` 接受 `start_plan { rounds }`，把排好的颗列表写进文档的
  `plan: { rounds, index }`。此后 `skip` 在计划内按颗推进——专注结束进这一颗声明的休息
  （`long_break` 决定长短），休息结束进下一颗并**用下一颗自己的 `focus_ms`**（末颗因此可以是
  12 分钟，而用户保存的 `config.focus_ms` 仍是 25）。计划走完自动回 `idle` 并清空计划。
  `plan: None` 时行为与只有单阶段循环的旧文档完全一致（向后兼容的关键）。
- **正计时**（`TimerMode::CountUp`）：`start_count_up` 进入，不倒数、没有终点锚点，
  `remaining_ms` 恒为 `null`、读数由 `elapsed_ms` 给出；暂停冻结在 `elapsed_ms_on_pause`，
  续跑把起点前移已累计毫秒（读数因此连续，不需要第二累加器）；`skip` 结束正计时回 `idle`
  并按实际投入写一条**完整**的专注记录（用户主动收尾，不该记成「中途停下」）。
- 协议形状的取舍写在 [`docs/adr/0002`](adr/0002-focus-plan-and-count-up.md)：新字段一律
  `Option` + `skip_serializing_if`，旧快照解析后行为不变；新增模式属于**需要升级客户端**的
  变更，已在 ADR 与发布说明里标注。
- 壳侧有两条与锚点配合的纪律（都在 `apps/nsh-shell`）：①**读数按锚点重算**——`GET` 给的
  `remaining_ms` 只是取的那一刻的值，`liveTimerTick` 每秒按 `ends_at_server_ms` / `elapsed_ms`
  推进，暂停原地不动；②**页面说的是执行中的计划**——`GET /v1/timer` 带上文档里的
  `plan { rounds, index }`，环内「第 N 颗 / 共 M 颗」用它而不是「如果现在开始会怎么排」的预览。
- 暂停看门狗（累计 9 分钟自动结束本段）在壳侧计时，**不进**文档：它约束的是「这台设备前有
  没有人」，进同步流会让两台设备的暂停计时互相打架。
- 读数归零时由壳**自己收尾**（发 `skip` → 服务端按实际 elapsed 记账 → 读回新阶段 → 发通知），
  因为服务端不会自动推进；正计时没有终点，不走这条。通知走平台能力，发不出去时界面留一句话。
- **专注记录不是独立表**：一段专注结束（`skip` / `complete`）时，`POST /v1/timer` 向
  `agenda:<账号>` 追加一条 `source_plugin = "rein.focus"` 的条目，`source_entity_id` 由该段
  起点派生（`focus:timer:main:<started_at_ms>`，同一段永远同一个键）。标题取**实际 elapsed**
  （跑满「专注 25 分钟」，中途停下「专注 3 分钟（中止）」），短于 1 秒的误点不记录。标题与
  分钟数由 `rein_domain::focus` 的 `focus_title` / `focus_minutes` 统一产出，读侧（壳的今日
  记录、统计）用同一组函数——两处各拼一次中文就会出现「列表里有中止段、统计里没有」。
- 记录是**派生读**：`FocusRecord::from_agenda_item` 与 `focus_stats` 从日程条目算出
  「今日 N 轮 / 实际投入 / 中止段数」，口径与 v2 一致（`focus_ms` 含中止段，`rounds` 只数
  完整段）。没有 `pomodoro_sessions` 表：独立表会让同一件事有两个来源。

## 7.2 任务与调度投影

任务拥有自己的业务数据，只向日程输出时间投影（规范 3.3）：

- `Task` 的 `due_at` 存在且状态不是 `Cancelled` 时，才生成 `AgendaItem`：起点 = `due_at - estimated_ms`（缺省 30 分钟），`source_plugin = rein.task`，`action_route = /task/{id}`，并强制通过 `AgendaItem::validate()`。取消或无截止时间的任务不占时间轴。
- `TaskStatus` 是状态机：`Todo ↔ InProgress`，两者都可到 `Done`/`Cancelled`；终态不可回退。非法迁移返回 `DomainError::InvalidTransition` 且不改变实体。
- 冲突检测只比较可见、非全天条目，**相邻不算冲突**（`a.end <= b.start`），同一投影键的重复投影先按 `(plugin, source_entity_id, occurrence_key)` 去重；结果稳定排序。
- `FreeBusy::compute` 把可见条目裁剪到窗口内再合并，`free` 是窗口的互补区间。
- `ReminderPlan::plan` 只做纯计算（UTC 毫秒 + 提前量），不读系统时钟；本地 09:00 一类语义属于尚未实现的时区层。
- `suggest_auto_schedule` 只移动 `Proposed` 或 `priority <= Normal`、非全天、无重复规则的条目，产出 `moves` + `unresolved` + 中文 `rationale`，**不修改输入**且同样输入必得同样输出；`reversible` 恒为 true，因为建议本身不是写入。
- 这些规则目前只在 `rein-domain` 有单元测试；没有服务端命令处理、持久化表与 UI 接线。

## 8. AI Run 双流

```text
conv:{conversation_id}  → 历史消息、run 开始/结束、标题与状态，长期保存（ChannelKind::Log）
run:{run_id}            → delta、工具进度、运行快照、终止状态，可短保留（ChannelKind::Run）
```

- 事件种类：`message.created`、`run.started`、`run.delta`、`run.snapshot`、`run.completed`、`run.interrupted`。
- `RunStatus`：`queued → running → completed | failed | interrupted | cancelled`；`is_terminal()` 之后不可回到 `running`，重复写同一终态幂等成功，取消幂等。
- 中断不得伪装成正常完成：`interrupted` 保留已生成文本，允许“继续生成”创建新 Run/attempt。
- 客户端中途打开会话时，先取历史 + 活动 Run 快照与 cursor，再分别订阅 `conv` 与 `run`，按 `message_id + run_id + seq` 去重，不能只比较文本前缀。
- 当前状态：`rein-agent-core` 已有状态机、审批与记忆模型、`RunWorker` + `ModelClient` 抽象、`EchoModel`（确定性 dev 模型）、`DeltaCoalescer` 合帧与 `MemoryIndex` 内存检索；`server-core` 有 `RunPublisher` 把 Worker 产出定为 `run.*` 事件，`client-core` 有 `RunTracker` 把事件投影成 `runs` 行并支持 `resume_text` 续接（B 中途打开），`apps/server` 已暴露 Run 端点。这些都有端到端测试。**真实模型调用与工具执行仍未实现**（端点是 dev 回显），`/v1/protocol` 仍返回 `features.ai_runs = "not_implemented"`。

## 9. 账号隔离目录

约定（规范 3.2；路径常量与 `account_data_dir` 已由 `rein_identity::account` 给出，**运行时尚未创建任何目录**）：

```text
app-data/
└── accounts/
    └── {account_id}/
        ├── rein.db            # Windows/Android SQLite
        ├── plugin-data/       # 插件命名空间
        ├── cache/
        └── sync-state/        # cursor、订阅与恢复状态
```

- 一条 WebSocket 连接只绑定一个 `account_id` 与一个 `device_id`；服务端拒绝同一连接上的二次 `hello`（`PROTOCOL_INVALID_FRAME`），多账号切换必须销毁旧连接与订阅后重连。
- Web 使用独立 IndexedDB namespace（`web/storage-indexeddb/schema.ts` 目前只有仓库草案，未打开数据库）。
- 退出登录必须撤销连接、清理内存密钥、取消订阅、停止设备任务；是否删除本地数据由用户明确选择。
- 当前 `apps/server` 的 `auth_mode = "insecure-dev"`：账号直接取自 `hello.requested_account_id`，**没有真实隔离**，只可用于本机开发。
- `rein-identity` 已提供可测试的设备注册表、会话票据与能力协商（`DeviceRecord`/`DeviceRegistry`/`TicketIssuer`/`CapabilityNegotiation`/`ConnectionBinding`），并已接入网关的 `ticket` 模式：`/v1/ws?ticket=<hex(SessionTicket JSON)>` 在 upgrade 阶段验签（失败返回 401，不建立 WebSocket），会话账号来自 `VerifiedSession`，`hello.requested_account_id` 降级为防串号断言（不一致返回 `ACCOUNT_MISMATCH`）。**默认模式仍是 `insecure-dev`**：`/v1/ws` 直接信任 `hello.requested_account_id`，任何能连到端口的人都能读任意账号。票据签名是开发期 SHA-256 对称绑定，**不是 HMAC 也不是 Ed25519**；替换为生产方案时必须提升协议版本并保留迁移窗口。跨账号查询统一返回 `AccountMismatch`，避免被用来探测别的账号是否存在某台设备。

## 10. 插件四态与能力授权

四态定义在 `PluginStates`，由 `PluginManifest::evaluate(installed, enabled, entitled, platform, host_api, app_version)` 计算：

```text
installed：包是否存在且兼容
enabled：用户是否在当前账号/设备启用
entitled：账号或服务端是否允许该功能
supported：当前平台、Host API 版本与最低应用版本是否满足
```

只有四者全为 `true` 才 `active`；阻塞原因按固定顺序记录在 `ActivationBlocker`（`NotInstalled`、`Disabled`、`NotEntitled`、`UnsupportedPlatform`、`HostApiMismatch`、`AppTooOld`），便于 UI 稳定展示。

- `PluginRegistry` 保存 `PluginRecord`（清单 + 四态），`active_routes()` 只返回四态满足且声明当前平台的路由；`uninstall()` 只移除注册，不删除业务数据。
- `HostApi` 目录（`HOST_APIS`）为每个 API 固定声明名称、主版本、所需 capability、超时与 128 KiB 负载上限；`HostApiCatalog::lookup` 未知名称返回 `None`。
- `GrantTable` 按 `(account_id, plugin_id)` 保存授权：每次 `authorize(account_id, plugin, api)` 都检查，`revoke_all(account, plugin)` 只影响该账号且立即生效，已发放句柄下一次调用即失败；换账号不会继承授权。插件传入的 account/device/资源归属一律不可信，由宿主绑定。
- 四态判断只用于 UI 展示与本地资源调度，**隐藏 UI 不是权限控制**；真实授权由服务端/可信宿主按当前 entitlement、设备 capability 与插件 grant 重新检查。
- 插件禁用后：销毁 UI VM、取消订阅与后台任务、撤销 Host API 句柄，保留业务数据；日程投影按产品规则标记来源停用，不静默删除历史。

## 11. 智能体审批与长记忆（模型层）

- `ApprovalGrant` 绑定 `grant_id`、account/device、`action_hash`、`parameters_digest`、`approved_by`、`expires_at`、`used_at`；`verify(account_id, now, device_id, action_hash, parameters_digest)` 按固定顺序检查账号 → 过期 → 已用 → 设备 → 动作 → 参数摘要，`consume` 用同一组参数校验成功后写 `used_at`，再次消费返回 `ApprovalAlreadyUsed`。`digest_parameters` 先递归规范化 JSON（对象键排序、数组保序），再计算 SHA-256 小写十六进制摘要；该摘要只用于绑定与防重放，不是机密性保护。
- `MemoryItem` 区分 `MemoryKind`（working/episodic/semantic/profile）、`MemorySource`（user_explicit/imported/model_candidate）、`MemorySensitivity` 与 `MemoryStatus`；`validate()` 只校验 ID/内容非空与置信度在 `0.0..=1.0` 内，**不检查过期、状态或作用域**；`visible_to(account_id, plugin_scope, now)` 依次过滤跨账号、`Deleted`、已过期（`expires_at <= now`），敏感记忆仅当 `plugin_scope == Some(scope)` 时可见。检索与注入上下文必须调用 `visible_to`，不能只看 `validate()`。
- `MemoryIndex` 是内存实现：`insert` 拒绝跨账号覆盖同一 `memory_id`；`search` 强制先过 `visible_to`，再按 `kinds`/`min_confidence` 过滤，按“作用域精确匹配 > 置信度 > 更新时间”打分并稳定排序；`forget` 走 `Deleted` 且幂等；`correct` 替换内容并保留账号/作用域/状态。文本匹配是大小写不敏感的子串扫描，**只是占位实现**，生产应替换为索引/向量检索。
- `RunWorker` 已实现“queued → running → delta → completed/interrupted”的编排骨架与 `ModelClient` 抽象，但**没有任何真实模型调用、工具执行、Run/消息持久化或网关订阅**：Worker 由调用方驱动 `step`，本地 delta 序号与服务端 `seq` 不同。中断保留已生成文本且幂等，终态后 `step` 拒绝继续；这些属于 M2。

## 12. 当前实现边界（不要误读）

| 能力 | 状态 |
|---|---|
| 协议帧形状、错误码、fixtures | 已实现并有测试 |
| 领域规则（日程投影/重复/番茄钟/专注排程/四态/任务/调度） | 已实现并有测试；冲突检测、自由/忙碌、提醒计划与可解释自动排程建议均在 `rein-domain`，未接服务端与 UI |
| SQLite 本地事务应用 | 已实现并有测试（事件级 `applied_ops`；投影 `agenda.*` 与 `timer.changed`，其它 kind 显式 `Unsupported` 且不推进 cursor） |
| 客户端乐观写入 + outbox + ACK 应用 | 已实现并有测试（日程与番茄钟；乐观写入与 outbox 同事务；`Rejected` 回滚；先应用内嵌事件再标记状态） |
| 服务端幂等命令 + 内存定序 + 内存 outbox | 已实现并有测试；`CommandPorts` 不表达事务边界，`InMemoryBackend` 无崩溃恢复，PostgreSQL UnitOfWork 未实现 |
| 增量补发 + 保留窗口 + 快照协商 | 已实现并有测试（内存）；超窗返回 `SnapshotRequired` 而非残缺历史，快照 payload 需业务层提供，无后台按时间裁剪任务 |
| 扇出 + 慢客户端背压 | 已实现并有测试（同账号、排除发送者；Critical 不丢、Delta 合并、Normal 丢弃后要求重快照；溢出断开） |
| AI Run Worker + delta 合帧 + 记忆检索 | 已实现并有测试（纯逻辑/内存）；无模型调用、工具执行、持久化、网关订阅 |
| AI Run 投影与续接 | 已实现并有端到端测试（`RunPublisher` → `run.*` → `runs` 表 → `resume_text`）；无真实模型、无工具执行、无网关 Run 端点 |
| 任务存储与投影 | 已实现并有测试（`tasks` 表 v5、改期删旧投影键、同事务 outbox）；无服务端任务命令、无 UI |
| 专注排程与计划端点 | 已实现并有测试（`rein-domain::focus` 的三种排法 + `GET /v1/timer/plan`，含「只读不写事件」「已取消条目不占时间」「长休按已完成轮次偏移」） |
| 正计时与计划执行 | 已实现并有测试（`TimerMode::CountUp` + `TimerDoc.plan` + `start_count_up` / `start_plan`；末颗用计划时长、计划走完自动清空、坏计划 400 且不写事件） |
| 专注历史 | 已实现并有测试（结束专注段追加 `rein.focus` 日程条目、幂等键、中止段标题、短于 1 秒不记录）；统计是派生读，无 `pomodoro_sessions` 表 |
| 会话与消息 | 已实现并有测试（`conversations`/`messages` 表 v7、`message.created` 投影、`append_message_with_pending` 同事务、`seq=0` 标记未确认）；无消息删除接口、无 update/delete |
| 会话归属 | 已实现并有测试（`ConversationPort` + `register_conversation` + `submit` 归属校验 + `POST /v1/conversations`）；归属表仅进程内，重启需重新登记 |
| Run 端点 | 已实现并有测试（`POST /v1/runs` 同步落 `run.started` 后异步由 `RunWorker` + `EchoModel` 生成并逐条 `fanout`；`GET /v1/runs/{id}?after_seq=&limit=` 分页与状态推导）；**不是模型调用**，后台任务是进程内 `tokio::spawn` |
| 身份与设备（注册表/票据/能力协商） | 已实现并有测试（纯逻辑）；已接入网关 `ticket` 模式握手，默认仍是 `insecure-dev`；签名是开发期 SHA-256 对称绑定 |
| 命令白名单与最小形状校验 | 已实现并有测试（`CommandPolicy::strict_local`；拒绝发生在分配 `seq` 之前，零副作用）；完整 JSON Schema 校验未实现 |
| HTTP/WS 网关 | 已实现骨架与 `ticket` 握手认证（默认 `insecure-dev` 仍无认证）；订阅严格三分支、超窗 resync、同账号扇出、有界队列与背压已接入；命令白名单先于定序；仍无 TLS 与跨实例扇出 |
| 真实认证、TLS、PostgreSQL、Redis | 未实现 |
| 签名插件包加载、插件沙箱、数据命名空间 | 未实现 |
| Windows/Android 原生能力 | Windows 有纯 Rust 放置/回收模型、能力目录与占位宿主端口（`UnavailableDesktopHost` 统一返回 `Unsupported`，未调用 Win32）；Android 只有文档 |
| NSH 构建、三端渲染、Web 拆包 | 未验证（M0） |
