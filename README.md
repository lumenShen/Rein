# Rein

Rein 是**以日程为时间主轴的跨平台个人操作系统**：日程负责组织时间，插件（课表、营养、健身、AI）拥有各自业务数据并向日程输出时间投影，Rust 核心持有领域规则与同步语义，AI 在明确边界内行动。

当前阶段：**v2 重构的框架骨架**。crate 边界、协议、存储事务、内存服务端已经落地并通过单元/集成测试；这**不是可发布版本**。

- M0（NSH 技术验证）**未验证**：NSH 未接入、三端未渲染、签名插件未加载。
- M1（同步骨架）**未开始**：无 PostgreSQL、无真实认证、无增量补发与快照、无跨进程恢复。
- AI Run / Worker **未实现**；`/v1/protocol` 明确返回 `features.ai_runs = "not_implemented"`。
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
│   ├── server-sync/            # 内存定序/幂等/事件/outbox 后端与订阅 Hub
│   └── windows-integration/    # Windows 薄原生适配骨架：窗口放置、显示器回收、能力目录（未调用 Win32）
├── plugins/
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
# 通过时输出：layering check passed (12 crates)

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

`GET /v1/protocol` 返回协议自述。`auth_mode` 为 `insecure-dev`，表示**没有真实认证**，禁止暴露到网络：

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

> 注意：当前服务端把 `hello.requested_account_id` 直接当作账号，**没有认证、没有设备归属校验**；已绑定连接收到第二次 `hello` 会返回 `PROTOCOL_INVALID_FRAME`，切换账号必须新建连接。订阅只回显 cursor，不鉴权、不补发、不快照；事件扇出尚未接入网关。重启进程后内存序号清零，客户端 cursor 无法对齐。以上均为 M1 范围。

## 已实现 / 未实现

| crate / 入口 | 已实现（有代码与测试） | 未实现 / 明确缺失 |
|---|---|---|
| `rein-domain` | UUIDv7 带前缀实体 ID 与 UTC `Timestamp`/`TimeZoneId`；`AgendaItem` 投影、投影键幂等与按 UTC 周的 `RecurrenceRule`；`TimerDoc` 锚点与六种语义命令（`Skip` 按完成轮次推进 `cycle_index` 并决定长短休）；插件 `installed/enabled/entitled/supported` 四态 | IANA 时区展开与夏令时（含单次实例例外）；冲突检测与自动排程 |
| `rein-protocol` | 客户端 6 帧、服务端 9 帧（`serde` 扁平 `type` 标签）；`EventEnvelope` 与 9 个已知事件种类；23 个错误码（含 2 个扩展码）；`PROTOCOL_VERSION = 1` 兼容校验、7 个 fixtures 与 2 个 JSON Schema | 每个 `kind` 的完整 payload schema；Run/工具事件 schema；跨语言代码生成 |
| `rein-storage` | 5 个同步 Repository trait（`AgendaRepository`/`CursorStore`/`OutboxStore`/`EventStore`/`AppliedOpStore`）；存储错误分区；只向前迁移描述与连续版本校验 | IndexedDB 与 PostgreSQL 后端（SQLite 具体实现放在 `rein-storage-sqlite`，本 crate 不绑定引擎） |
| `rein-storage-sqlite` | `SqliteStore` 打开/内存模式、3 条迁移与 `PRAGMA user_version`（v3 把 `applied_ops` 主键改为事件级 `(account_id, stream_id, seq)`）；`create_agenda_item_with_pending` 原子写乐观投影与 outbox；`apply_event` 在单事务内写业务数据 + 事件级 `applied_ops` + cursor；只投影 `agenda.*`，其它 kind 返回 `Unsupported` 且 cursor 不前进；重复/空洞判定与 outbox 状态机（`update_pending_state` 缺记录幂等成功） | 加密（SQLCipher）；后台迁移编排；计时器/插件表的事务化写入 |
| `rein-client-core` | `AgendaService` 乐观创建 + outbox 入队（kind = `agenda.item_upserted`）同事务；`acknowledge` 先应用 ACK 内嵌权威事件再标记状态；`Rejected` 按 outbox 原载荷删除乐观投影；duplicate 同样携带首次内嵌事件；应用与账号校验复用统一序号逻辑 | 通用命令服务；番茄钟与会话的服务层；网络发送（由连接层负责） |
| `rein-client-sync` | `SyncPhase` 七态状态机；指数退避 + 抖动（`Backoff`）；`resume_frame` 携带每流 cursor；非法迁移显式报错 | socket/心跳/收发；outbox 重发；订阅恢复的实际调度 |
| `rein-plugin-host` | `PluginRegistry` 四态与卸载；8 个 Host API 的版本/超时/负载上限；`GrantTable` 按 `(account, plugin)` 隔离，每次调用检查、撤销立即生效且不影响其它账号 | 签名包校验；插件 VM/沙箱；真实数据命名空间与迁移执行 |
| `rein-agent-core` | `RunRecord` 状态机（终态不可逆、取消幂等）；`ApprovalGrant` 绑定账号/设备/动作/参数（SHA-256 摘要），`verify`/`consume` 均需 `account_id`；`MemoryItem::visible_to(account, scope, now)` 过滤跨账号、已删除与已过期 | Worker、模型调用、工具执行、记忆检索索引与持久化 |
| `rein-server-core` | `CommandService` 幂等提交（`op_id` + SHA-256 request hash，含 `expected_revision`）；`expected_revision` 校验；按流定序并把权威事件内嵌 ACK；duplicate 返回首次 event/revision | 鉴权上下文注入；真实事务端口/UnitOfWork；PostgreSQL 实现 |
| `rein-server-sync` | `InMemoryBackend` 实现 5 个端口并模拟唯一约束；outbox 条目与发布标记；`Hub` 同账号/同频道订阅表 | 持久化、崩溃恢复、保留窗口、Hub 接入网关扇出、慢客户端背压 |
| `apps/server` | 内存后端开发网关（`auth_mode=insecure-dev`）：`/healthz`、`/v1/protocol`、`/v1/ws`；hello/command 的会话门控（二次 hello 被拒绝，切换账号须新建连接）；命令走 `CommandService` 并返回权威 ACK | 真实认证/连接票据；订阅鉴权与增量补发；快照；事件扇出；TLS |
| `apps/nsh-shell` | 日程页、AI 页、插件错误视图与主题骨架（TSX 源码） | NSH 接入、依赖安装、构建、类型检查、三端渲染 |
| `apps/android-host` | 宿主结构、权限与悬浮窗设计文档 | Gradle 工程、Kotlin 代码、APK、真机验证 |
| `plugins/*` | 4 份 `manifest.json`（host_api=1）与各自的插件边界说明 | 可加载的 TSX UI、数据模块、迁移、签名包 |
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
| `docs/architecture.md` | 分层、四类数据、写路径时序、seq/cursor、事务规则、番茄钟、AI Run 双流、账号隔离、插件四态 |
| `docs/adr/README.md` | ADR 索引（ADR-001..011）与新增规则 |
| `docs/adr/0001-workspace-layering.md` | 单仓库 Cargo workspace、六层边界、同步存储 trait、每流 seq |
| `docs/protocol/README.md` | 帧列表、`EventEnvelope` 字段、错误码、fixtures、版本兼容 |
| `docs/verification/TEMPLATE.md` | 真机验证记录模板 |
| `docs/verification/m0-checklist.md` | M0 验证清单（未验证 = 未完成） |
| `docs/roadmap.md` | M0-M5 目标、通过条件与当前状态 |
| `docs/Rein_v2_重构实施Prompt与技术规范.md` | v2 实施 Prompt 与技术规范全文（只读基线） |
