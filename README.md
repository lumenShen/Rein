# Rein

Rein 是**以日程为时间主轴的跨平台个人操作系统**：日程负责组织时间，插件（课表、营养、健身、AI）拥有各自业务数据并向日程输出时间投影，Rust 核心持有领域规则与同步语义，AI 在明确边界内行动。

当前阶段：**v2 重构的框架骨架 + 第一批底层框架系统 + 两轮接线**。crate 边界、协议、存储事务、内存服务端，以及任务/调度、番茄钟（端到端）、专注排程与专注历史、同步可靠性与认证、AI Run（端到端投影与续接）、会话与消息、长记忆检索、身份设备规则已经落地并通过自动化测试。这**不是可发布的产品版本**——发布就绪度按层级评估见 [`docs/release-readiness.md`](docs/release-readiness.md)：**L1 框架/SDK 可发布（预发布标签），L2 服务端与 L3 产品不可发布**。

- M0（NSH 技术验证）**未验证**：NSH 未接入、三端未渲染、签名插件未加载。
- M1（同步骨架）**进行中**：本地事务、outbox、ACK、cursor、分页补发、保留窗口、同账号扇出与背压、命令 kind 白名单与流级校验、`ticket` 握手认证与 loopback 绑定保护、**会话归属 + `conv:` 消息写路径（建会话 → 发消息 → ACK → 另一设备补发）**已有实现与测试；仍**无 PostgreSQL、无崩溃恢复、无真实双设备进程级端到端**。
- AI Run **已有端到端接线且生成与客户端解耦**：`POST /v1/runs` 同步落库 `run.started` 后 `tokio::spawn` 后台任务，由 `RunWorker` + `EchoModel` 逐条产出 `run.delta`，**每条写库后立即 `fanout`**，客户端离线不影响生成；`GET /v1/runs/{id}?after_seq=&limit=` 支持分页与状态推导；客户端 `RunTracker::resume_text` 支持 B 中途打开续接。但**没有真实模型调用**（`EchoModel` 只回显），没有工具执行，`/v1/protocol` 仍返回 `features.ai_runs = "not_implemented"`。
- 身份层：设备注册表/票据/能力协商已接入网关 `REIN_AUTH_MODE=ticket` 握手；**默认 `insecure-dev` 仍无认证**，但已强制只能绑定回环地址（非回环需显式覆盖并告警）；设备注册表与票据 TTL 未持久化。
- 插件只有清单与 UI 说明，**没有可加载的 TSX 包**；Android 宿主只有文档，没有 Gradle 工程；Windows 适配只有纯 Rust 模型，未调用 Win32、未真机验证。

## 目录结构

```text
Rein_v3/
├── apps/
│   ├── nsh-shell/              # NSH TSX 主壳骨架：路由、日程页、AI 页、插件错误视图（未接入 NSH，不可构建）
│   ├── android-host/           # Kotlin 原生宿主说明与悬浮窗设计（仅有文档，未生成工程）
│   └── server/                 # rein-server：HTTP + WebSocket 内存网关（开发骨架）
├── crates/
│   ├── domain/                 # 纯领域模型：ID、时间、日程投影、番茄钟、插件四态
│   ├── protocol/               # 客户端/服务端共享帧、事件信封、错误码与版本规则
│   ├── storage/                # Repository trait、存储错误与迁移描述（不绑定引擎）
│   ├── storage-sqlite/         # Windows/Android 本地 SQLite 实现与事件应用事务
│   ├── client-core/            # 客户端应用服务：乐观写入、outbox、ACK 与权威事件应用
│   ├── client-sync/            # 连接状态机、指数退避与重连恢复位置（不持有 socket）
│   ├── plugin-host/            # 插件注册表、Host API 目录、能力授权表
│   ├── agent-core/             # AI Run 状态机、审批令牌、长记忆条目与可见性
│   ├── server-core/            # 服务端命令提交：幂等、revision、定序与权威事件
│   ├── server-sync/            # 内存定序/幂等/事件/outbox、增量补发与快照协商、Hub 扇出与有界队列
│   ├── identity/               # 设备注册表、连接票据、能力协商与账号目录约定（纯逻辑，不接网关）
│   └── windows-integration/    # Windows 薄原生适配骨架：窗口放置、显示器回收、能力目录（未调用 Win32）
├── plugins/
│   ├── focus/                  # 专注：清单、排程与记账边界（领域规则与计划端点已实现）
│   ├── timetable/              # 课表：清单、能力、日程投影约定（UI 未实现）
│   ├── nutrition/              # 营养：清单、能力、导出/删除约定（UI 未实现）
│   ├── fitness/                # 健身：清单、能力、统计边界（UI 未实现）
│   └── ai-chat/                # AI 会话：清单、能力、双流消费约定（UI 未实现）
├── web/
│   └── storage-indexeddb/      # Web IndexedDB 对象仓库草案（schema.ts 不执行任何访问）
├── protocol/
│   ├── fixtures/               # 跨语言黄金样本：hello/subscribe/command/ack/event/snapshot/error
│   └── json-schema/            # EventEnvelope 与错误对象的外部 schema
├── docs/                       # 架构、ADR、协议、验证记录与路线图
├── scripts/check-layering.mjs  # CI 分层依赖检查
└── .github/workflows/ci.yml    # Rust fmt / clippy / test / layering
```

## 依赖方向

```text
apps / plugins / platform adapters
              ↓
       client-core / server-core
              ↓
      domain ← protocol
              ↓
       storage interfaces
```

> 上图是规范 2.3 的概念分层（箭头表示职责流向，不完全是 Cargo 依赖方向）。实际依赖以 `scripts/check-layering.mjs` 的允许表为准：`rein-storage` 依赖 `rein-domain`/`rein-protocol`（接口返回领域类型），`rein-storage-sqlite` 依赖 `rein-storage`。

实际允许表以 `scripts/check-layering.mjs` 为准，CI 会拒绝越界依赖：

- `rein-domain` 不依赖 UI、网络、数据库或平台：禁止 axum / tokio / rusqlite / sqlx / windows / android / nsh（含包名子串匹配）。
- `rein-protocol` 只依赖 `rein-domain` 与序列化/错误库，同样禁止平台与运行时依赖。
- 插件不直接依赖另一个插件的内部实现；跨插件协作只能走 Host API 与日程投影。
- UI 不拼 SQL、不直接改同步表；所有写操作经 `client-core` 与 outbox。
- 平台原生类型不进入共享协议；服务端不信任客户端自报的 account / device / capability。

## 快速开始

要求：Rust 1.96（CI 固定版本；`Cargo.toml` 的最低支持版本为 1.85）与 Node（仅用于分层检查）。

```bash
# 1) 全部 Rust 测试（当前工作区骨架）
cargo test --workspace

# 2) 分层依赖检查
node scripts/check-layering.mjs
# 通过时输出：layering check passed (13 crates)

# 3) 启动内存服务端；默认只绑本机 127.0.0.1:8080
cargo run -p rein-server

# 可选：REIN_BIND=127.0.0.1:9090 cargo run -p rein-server
```

`GET /healthz` 返回真实字段（`uptime_ms` 随运行时间变化）：

```json
{
  "status": "ok",
  "service": "rein-server",
  "version": "0.1.0",
  "protocol_version": 1,
  "uptime_ms": 1234
}
```

`GET /v1/protocol` 返回协议自述。`env` 反映 `REIN_ENV`（`dev` / `production`）；`auth_mode` 反映真实配置：默认 `insecure-dev` 表示**没有认证**，禁止暴露到网络；`REIN_AUTH_MODE=ticket` 时为 `ticket`：

```json
{
  "protocol_version": 1,
  "min_supported_version": 1,
  "client_frames": ["hello", "subscribe", "unsubscribe", "command", "ping", "resume"],
  "server_frames": [
    "welcome", "ack", "event", "snapshot", "subscription_ready",
    "resync_required", "capabilities_changed", "error", "pong"
  ],
  "error_codes": ["AUTH_EXPIRED", "DEVICE_REVOKED"],
  "auth_mode": "insecure-dev",
  "features": {
    "realtime": "in-memory",
    "persistence": "in-memory",
    "ai_runs": "not_implemented"
  }
}
```

> `/v1/protocol` 实际返回 23 个错误码，上面只列出前两个；完整列表与说明见 `docs/protocol/README.md`。

WebSocket 入口是 `ws://127.0.0.1:8080/v1/ws`。连接后**必须先发 `hello`**，否则其他帧返回 `PROTOCOL_INVALID_FRAME`（message = `先发送 hello`）。最小 `hello`：

```json
{
  "v": 1,
  "type": "hello",
  "device_id": "dev_0190f0e0-0000-7000-8000-000000000002",
  "client_version": "0.1.0",
  "protocol_version": 1,
  "requested_account_id": "acc_0190f0e0-0000-7000-8000-000000000001",
  "known_capability_version": 0
}
```

服务端回 `welcome`（字段与 `rein_protocol::Welcome` 一致）：

```json
{
  "v": 1,
  "type": "welcome",
  "session_id": "sess_1",
  "account_id": "acc_0190f0e0-0000-7000-8000-000000000001",
  "device_id": "dev_0190f0e0-0000-7000-8000-000000000002",
  "server_ts": 1796340000000,
  "capability_version": 0,
  "protocol_version": 1,
  "heartbeat_interval_ms": 25000
}
```

用 Node（22+ 自带 WebSocket）快速验证：

```bash
node -e "const ws=new WebSocket('ws://127.0.0.1:8080/v1/ws');ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'hello',device_id:'dev_0190f0e0-0000-7000-8000-000000000002',client_version:'0.1.0',protocol_version:1,requested_account_id:'acc_0190f0e0-0000-7000-8000-000000000001',known_capability_version:0}));ws.onmessage=e=>{console.log(e.data);ws.close()}"
```

> 注意：默认 `insecure-dev` 模式下服务端把 `hello.requested_account_id` 直接当作账号，**没有认证、没有设备归属校验**，任何能连到端口的人都能读任意账号；设置 `REIN_AUTH_MODE=ticket` 并配置 `REIN_SERVER_SECRET` 后，握手必须带 `?ticket=`（`TicketIssuer` 签发的 `SessionTicket` JSON 小写十六进制），验签失败返回 401，`hello` 的账号/设备只作为防串号断言（不一致返回 `ACCOUNT_MISMATCH`）。已绑定连接收到第二次 `hello` 会返回 `PROTOCOL_INVALID_FRAME`，切换账号必须新建连接。订阅按严格三分支处理：`cursor == last_seq` 才回 ready，`cursor > last_seq` 回 `resync_required`（不直接补快照），`cursor < last_seq` 才分页补发（单页上限 200）、超窗回 `resync_required`。ACK 后按账号+频道扇出（排除发送者），每会话有界队列；但**默认模式仍无认证、没有后台按时间裁剪、没有跨实例扇出**。重启进程后内存序号清零，客户端 cursor 无法对齐。以上均为 M1 范围。

## 已实现 / 未实现

| crate / 入口 | 已实现（有代码与测试） | 未实现 / 明确缺失 |
|---|---|---|
| `rein-domain` | UUIDv7 带前缀实体 ID 与 UTC `Timestamp`/`TimeZoneId`；`AgendaItem` 投影、投影键幂等与按 UTC 周的 `RecurrenceRule`；`TimerDoc` 锚点与六种语义命令（`Skip` 按完成轮次推进 `cycle_index` 并决定长短休）；插件 `installed/enabled/entitled/supported` 四态；任务 `Task` 与 `TaskStatus` 状态机、任务到日程的幂等投影；`TimeInterval`/冲突检测（相邻不算冲突、忽略全天与重复投影）、`FreeBusy`、`ReminderPlan`、不改输入且确定性的可解释自动排程建议 | IANA 时区展开与夏令时（含单次实例例外）；任务的服务端定序、执行与 UI；跨账号（多日历所有者）冲突语义 |
| `rein-protocol` | 客户端 6 帧、服务端 9 帧（`serde` 扁平 `type` 标签）；`EventEnvelope` 与 9 个已知事件种类；23 个错误码（含 2 个扩展码）；`PROTOCOL_VERSION = 1` 兼容校验、7 个 fixtures 与 2 个 JSON Schema | 每个 `kind` 的完整 payload schema；Run/工具事件 schema；跨语言代码生成 |
| `rein-storage` | 10 个同步 Repository trait（`AgendaRepository`/`TimerRepository`/`TaskRepository`/`RunRepository`/`ConversationRepository`/`MessageRepository`/`CursorStore`/`OutboxStore`/`EventStore`/`AppliedOpStore`）；`append_message_with_pending` 提供消息与 outbox 的原子写；`ProjectionSync`（`Projected`/`Removed`/`Unchanged`）与 `RunView`/`run_state` 常量；`PendingOp` 携带 `expected_revision`/`correlation_id`；存储错误分区；只向前迁移描述与连续版本校验 | IndexedDB 与 PostgreSQL 后端（SQLite 具体实现放在 `rein-storage-sqlite`，本 crate 不绑定引擎） |
| `rein-storage-sqlite` | `SqliteStore` 打开/内存模式、6 条迁移与 `PRAGMA user_version`（v3 事件级 `applied_ops` 主键；v4 `pending_ops` 加 `expected_revision`/`correlation_id`；v5 `tasks` 表 + `last_projection_key`；v6 `runs` 表；v7 `conversations` + `messages` 表）；`create_agenda_item_with_pending` 原子写乐观投影与 outbox；`update_timer_doc_with_pending` 原子写番茄钟文档与 outbox；`create_task_with_pending` 在同事务内写任务行 + 投影 + outbox，并按 `last_projection_key` 删除改期前的旧投影（改期换键不能靠幂等覆盖）；`apply_event` 单事务写业务数据 + 事件级 `applied_ops` + cursor，白名单为 `agenda.*`、`timer.changed`、`run.started/delta/snapshot/completed/interrupted`、`message.created`（校验流后缀与 `conversation_id` 一致、`role` 未知即 `Unsupported`、消息与会话行同事务）（校验流与载荷 `run_id` 一致；delta 追加、snapshot 替换、终态保留文本、终态后 delta 不回退状态）；其它 kind 返回 `Unsupported` 且 cursor 不前进 | 加密（SQLCipher）；后台迁移编排；插件表的事务化写入；番茄钟的服务端命令推导（当前 outbox 载荷是操作后的完整文档快照） |
| `rein-client-core` | `AgendaService` 乐观创建 + outbox 入队（kind = `agenda.item_upserted`）同事务；`acknowledge` 对 `Rejected` **先撤销后不应用**内嵌事件，撤销要求整份条目等价；`TimerService` 六种计时命令与 `timer.changed` outbox、ACK 应用/回滚（整份 `TimerDoc` + `updated_by` 判断，迟到 Rejected 不覆盖已到达权威事件）；`RunTracker` 复用 `EventStore::apply_event` 应用 `run.*`，`resume_text` 支持 B 中途打开续接；`ConversationService` 发送消息（`seq=0` 表示本地未确认、消息行与 outbox 同事务）、`Rejected` 先于 apply 且按 role/text 等价撤销 | 通用命令服务；插件会话服务层；网络发送（由连接层负责）；番茄钟的 `expected_revision` 协商（服务端命令处理未实现） |
| `rein-client-sync` | `SyncPhase` 七态状态机；指数退避 + 抖动（`Backoff`）；`resume_frame` 携带每流 cursor；非法迁移显式报错 | socket/心跳/收发；outbox 重发；订阅恢复的实际调度 |
| `rein-plugin-host` | `PluginRegistry` 四态与卸载；8 个 Host API 的版本/超时/负载上限；`GrantTable` 按 `(account, plugin)` 隔离，每次调用检查、撤销立即生效且不影响其它账号；**插件包完整性与路径校验**（SHA-256 清单、路径穿越、Windows 保留名、体积上限，一次返回全部违规） | **无公钥签名与撤销列表**（当前是哈希，不是签名，不能证明发布者）；插件 VM/沙箱；真实数据命名空间与迁移执行 |
| `rein-agent-core` | `RunRecord` 状态机（终态不可逆、取消幂等）；`ApprovalGrant` 绑定账号/设备/动作/参数（SHA-256 摘要），`verify`/`consume` 均需 `account_id`；`MemoryItem::visible_to(account, scope, now)` 过滤跨账号、已删除与已过期；`RunWorker` + `ModelClient` 抽象（未完成→进行→delta→完成/中断，中断保留已生成文本且幂等）；`EchoModel`（确定性 dev 模型，按 `char` 切块，可驱动 `RunWorker`）；`DeltaCoalescer` 三种上限合帧且终帧不合并；`MemoryIndex` 检索（强制 `visible_to`、作用域/置信度/时间打分）与更正/遗忘 | 真实模型调用与工具执行；记忆持久化与向量检索；Worker 的取消信号与超时（当前由调用方驱动 `step`） |
| `rein-server-core` | `CommandService` 幂等提交（`op_id` + SHA-256 request hash，含 `expected_revision`）；`expected_revision` 校验；`CommandPolicy` 白名单（kind + 流级 + payload 非空 object）先于定序；`agenda:` 流账号归属校验；按流定序并把权威事件内嵌 ACK；`RunPublisher` 为 Worker 产出 `run.*` 事件（不走 policy/幂等，空 delta 不占序号） | 鉴权上下文注入；真实事务端口/UnitOfWork；PostgreSQL 实现；`RunPublisher` 未接入网关 |
| `rein-server-sync` | `InMemoryBackend` 实现 5 个端口并模拟唯一约束；outbox 条目与发布标记；`Hub` 同账号/同频道订阅表；`replay`（分页补发、`after_seq` 排他、保留窗口 `RetentionPolicy`、超窗返回 `SnapshotRequired` 而不是残缺历史、快照 `seq` 必须等于流 cursor）；`BoundedMailbox`（`Critical` 永不丢、`Delta` 满则合并且计数、`Normal` 丢弃后标记需快照）；`Hub` 扇出报告与每会话有界队列 | 持久化、崩溃恢复、跨实例扇出；后台按时间裁剪任务；快照 payload 的业务生成 |
| `apps/server` | 内存后端开发网关：`/healthz`、`/v1/protocol`（`env`/`auth_mode` 反映真实配置）、`/metrics`（Prometheus 文本）、`/v1/ws`；`REIN_ENV=production` 强制 `ticket` + 64 位十六进制密钥 + 禁自助注册 + 覆盖开关失效（任一不满足拒绝启动）；`REIN_AUTH_MODE=insecure-dev`（默认）信任 `hello.requested_account_id` 且**只能绑定回环地址**（非回环需 `REIN_ALLOW_INSECURE_BIND=1` 并每次启动告警），`ticket` 模式要求 `/v1/ws?ticket=<hex(SessionTicket JSON)>` 并通过 `rein_identity::TicketIssuer::verify` 建立会话（缺票据/验签失败 → HTTP 401），hello 的账号/设备降级为防串号断言；命令经 `CommandPolicy` 白名单后才定序，`agenda:`/`conv:` 流校验会话账号归属；`POST /v1/conversations` 显式登记会话归属、`POST /v1/runs` 先同步落 `run.started` 再异步由 `RunWorker` 生成并逐条扇出、`GET /v1/runs/{id}` 按账号分页读事件并推导状态（HTTP 端点账号来自 `?ticket=` 或 `x-rein-account`）；`GET /metrics` 输出 Prometheus 文本、`GET /healthz`（仅存活）、`GET /readyz`（探测存储可用性，失败 503）；`REIN_TLS_MODE` 声明 TLS 终止方（production 必填）；`REIN_LOG_SINK=file:<path>` 日志落盘；按账号写命令令牌桶（默认 20/s、突发 40，`REIN_WRITE_RATE_LIMIT` 可调，超限 `RATE_LIMITED` 且不占 seq）；ACK 后按账号+频道扇出（入队与唤醒同锁产出）；`subscribe` 严格三分支（相等才 ready，超前/超窗发 `resync_required`，落后才补发）；慢客户端按频道粒度清理并只对受影响的频道发 resync；补不齐缺口的快照不下发 | 真实认证仍非默认；设备注册表是进程内存；票据 TTL 固定 5 分钟；多页循环补发（单页 200）；跨实例扇出；`insecure-dev` 下 HTTP 写端点无法认证；Run 后台任务为进程内 `tokio::spawn`，进程重启即丢 |
| `rein-identity` | 设备记录（platform/app_version/protocol_version/capabilities/capability_version/last_seen_at/revoked_at）与校验；能力集合变更才递增版本；`DeviceRegistry` 的注册/查询/撤销/活跃度/多设备淘汰，跨账号一律 `AccountMismatch`（不泄漏设备存在性）；`SessionTicket` 签发与验签（顺序：签名→过期→设备存在→未撤销→账号一致，常量时间比较）；能力协商增量；账号数据目录约定与连接绑定；`DeviceSnapshot` 持久化格式（显式版本、稳定导出、坏记录跳过、跨账号不夺号） | 生产级签名（现在是 SHA-256 对称绑定，明确不是 HMAC/Ed25519）；**快照的文件读写与启动加载未接**；撤销管理 API；票据 TTL 固定 5 分钟、无密钥轮换；能力协商的 `added/removed` 无历史快照（客户端需全量替换） |
| `apps/nsh-shell` | 日程页、AI 页、番茄钟页、插件页、设置页、插件错误视图与主题骨架（TSX 源码） | NSH 接入、依赖安装、构建、类型检查、三端渲染（M0 未验证） |
| `apps/android-host` | 宿主结构、权限与悬浮窗设计文档 | Gradle 工程、Kotlin 代码、APK、真机验证 |
| `plugins/*` | 5 份 `manifest.json`（host_api=1）与各自的插件边界说明（`focus` 另有已实现的领域规则与计划端点） | 可加载的 TSX UI、数据模块、迁移、签名包 |
| `web/storage-indexeddb` | 对象仓库与索引草案 | 打开数据库、迁移执行器、WASM 桥接 |
| `windows-integration` | 纯 Rust 的 `WindowPlacement`/`Rect`/`DisplayInfo` 放置模型与离屏回收（有集成测试）；`CAPABILITIES` 设备能力目录；`DesktopHost` 端口及 `UnavailableDesktopHost` 占位宿主（窗口放置/回收与能力目录本身有实现，不是纯占位） | Win32 调用、真实显示器枚举/`SetWindowPos`、全局热键、桌面层、输入注入与屏幕捕获；真机 DPI 验证 |

## 开发规范摘要

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
node scripts/check-layering.mjs
```

- 不伪造成功：未运行的测试、未做的真机验证、未实现的功能必须写“未验证 / 未实现”，不能只写“已完成”。
- 协议与错误码变更：先改 `crates/protocol`（帧/`EventKind`/`ErrorCode`），同步更新 `protocol/fixtures`、`protocol/json-schema` 与 `docs/protocol/README.md`；破坏性变更提升主版本并保留迁移窗口。
- 新增事件种类必须同时更新 `KNOWN_KINDS`、fixtures、schema 与文档。
- 数据库迁移只向前；回滚应用包不等于回滚数据库。
- 写路径顺序不可交换：领域校验 → 本地乐观应用 + outbox（同一事务，原 `op_id`）→ 服务端幂等/定序/事务 → ACK（先应用内嵌权威事件，再按 accepted/duplicate/rejected 更新状态；`Rejected` 还要撤销乐观投影）。
- 详细约束见 `docs/Rein_v2_重构实施Prompt与技术规范.md`（规范原文）与 `docs/architecture.md`（本仓库落地说明）。

## 文档索引

| 文档 | 内容 |
|---|---|
| `docs/architecture.md` | 分层、四类数据、写路径时序、seq/cursor、事务规则、番茄钟与任务调度投影、AI Run 双流、账号隔离、身份规则、插件四态 |
| `docs/adr/README.md` | ADR 索引（ADR-001..011）与新增规则 |
| `docs/adr/0001-workspace-layering.md` | 单仓库 Cargo workspace、六层边界、同步存储 trait、每流 seq |
| `docs/protocol/README.md` | 帧列表、`EventEnvelope` 字段、错误码、fixtures、版本兼容 |
| `docs/verification/TEMPLATE.md` | 真机验证记录模板 |
| `docs/verification/m0-checklist.md` | M0 验证清单（未验证 = 未完成） |
| `docs/verification/2026-12-09-framework-systems.md` | 第一批底层框架系统的自动化测试证据与已知限制 |
| `docs/verification/2026-12-09-framework-fixes.md` | 审查发现的 6 个缺陷、修复内容与回归证据（保留失败记录） |
| `docs/verification/2026-12-09-wiring.md` | 接线轮：outbox 并发元数据、番茄钟/任务/AI Run 端到端、网关加固、策略收紧 |
| `docs/verification/2026-12-09-conversation.md` | 业务面接线：会话归属、消息投影、`conv:` 写路径、Run 端点 |
| `docs/release-readiness.md` | **发布就绪度评估**：L1/L2/L3 逐项状态、阻塞原因与本环境无法验证的项 |
| `docs/deployment.md` | 部署指南：生产配置门槛、TLS 前置代理、指标抓取、数据与持久化现状 |
| `docs/backup-restore.md` | 备份与恢复：为什么不能 `cp`、脚本用法、已验证场景、演练清单与未实现项 |
| `docs/performance.md` | 性能基线与优化记录：探针用法、21× 改动、语义代价、评估后不做的项 |
| `docs/verification/2026-12-10-http-and-nsh-network.md` | HTTP 消息端点与 NSH 网络栈实证（含 `nsh test` 无网络栈的发现）|
| `docs/roadmap.md` | M0-M5 目标、通过条件与当前状态 |
| `docs/Rein_v2_重构实施Prompt与技术规范.md` | v2 实施 Prompt 与技术规范全文（只读基线） |
