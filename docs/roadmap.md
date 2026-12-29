# 路线图与当前状态

> **历史快照（2026-12-09 重构骨架期基线，未随版本更新）**：正文的“当前状态”停留在骨架阶段，后续 NSH 壳、Android APK、AI 真模型与 v0.13–v0.23 的功能均未反映在此。当前功能与进度以 [`README.md`](../README.md)、[`CHANGELOG.md`](../CHANGELOG.md) 与 [`docs/verification/`](./verification/) 为准；本文保留作为 M0–M5 里程碑定义与通过条件的基线。

状态含义：

- **未开始**：还没有对应的可运行功能或验证。
- **未验证**：代码或骨架存在，但没有通过真机/三端验证，不能算完成。
- **进行中**：已有部分实现，且未达到通过条件。
- **完成**：通过条件全部满足，并有 `docs/verification/` 记录或自动化测试证据。

> 当前仓库处于 **v2 重构框架骨架 + 第一批底层框架系统**：协议、领域规则、存储事务、内存服务端，以及任务/调度、番茄钟、同步补发与扇出、AI Run 骨架、长记忆检索、身份设备规则已落地并有自动化测试；**M0 未验证，M1 进行中，M2-M5 未开始**。骨架与单元测试不计入任何里程碑的通过。

## 里程碑总览

| 里程碑 | 目标 | 通过条件 | 当前状态 |
|---|---|---|---|
| **M0：NSH 技术验证** | 三端日程主页；AI 流式会话与跨端续流演示；签名插件加载/权限拒绝/卸载；Windows 双窗口、自定义标题栏与多显示器；Android 原生悬浮球 + `NshView` 展开（失败则原生面板兜底）；Web 动态拆包 | 不存在“必须修改 NSH 内核才能继续、且团队无法维护”的阻断项；否则启动 UI 替换 ADR，Rust 核心继续推进 | **未验证**（NSH 未接入、`apps/nsh-shell` 不可构建、Android 无工程、Web 无拆包） |
| **M1：同步骨架** | 账号/设备、日程本地库、单流序号、outbox、ACK、cursor、重连补发、事务 outbox、基础番茄钟 | 双设备离线交错操作、重复发送、进程崩溃和重连测试通过 | **进行中**（本地事务、outbox/ACK、内存定序、分页补发、保留窗口、同账号扇出与背压、命令流级白名单、`ticket` 握手认证与回环绑定保护、番茄钟端到端（命令→定序→ACK→另一设备补发）已有测试；仍无 PostgreSQL、默认无认证、无崩溃恢复、无真实双设备端到端） |
| **M2：AI Run** | 会话、服务端 Worker、delta、快照、取消、中断、最终消息、B 中途打开 | A 发起后退出/断网不影响服务端生成；B 可从当前快照续接；中断不伪装成功 | **进行中**（有 `RunStatus`、`RunWorker`、`EchoModel`、delta 合帧、`RunPublisher`、`run.*` 客户端投影与 `resume_text` 续接、中断保留文本；`POST /v1/runs` 同步落 `started` 后异步生成并逐条 `fanout`，`GET /v1/runs/{id}` 支持分页与状态推导，均有端到端测试；**模型是 dev 回显不是真实调用、无工具执行**；`features.ai_runs = "not_implemented"`） |
| **M3：插件与平台特色** | 插件清单、Host API、能力授权、签名/撤销、Windows 集成、Android 悬浮窗完善 | 插件越权在可信边界被拒绝；权限撤销即时生效；平台真实验证通过 | **未开始**（只有 `PluginRegistry`、`HOST_APIS`、`GrantTable`；无签名包加载、无原生能力；`rein-identity` 的设备/票据规则已接入网关 `ticket` 握手，但无持久化设备表与撤销管理 API） |
| **M4：业务插件与智能体** | 课表、营养、健身、长记忆、设备控制与审批 | 各插件只拥有自己的业务数据，日程投影可幂等重建；AI 权限、更正、遗忘和审计通过 | **未开始**（任务与调度的领域层、4 份 `manifest.json`、记忆/审批模型已有；无业务插件实现、无记忆持久化、无设备代理与执行审计） |
| **M5：发布加固** | 备份恢复、迁移、可观测性、性能、安全审查、崩溃恢复、文档和回滚包 | 规范 6.6 的发布阻断项全部关闭：无数据串号/越权；本地成功可恢复；AI 端侧风险明确；Android 真机验证；插件禁用即停；协议有版本策略；有备份/迁移恢复/服务端回滚方案 | **未开始** |

## 骨架已完成范围（不计入里程碑通过）

| 范围 | 已完成内容 | 证据 |
|---|---|---|
| 工程结构 | 单仓库 Cargo workspace（13 个 Cargo 包），`apps/`、`crates/`、`plugins/`、`web/`、`protocol/`、`docs/` 目录；`.gitattributes` 与 CI | `Cargo.toml`、`.github/workflows/ci.yml` |
| 分层检查 | `scripts/check-layering.mjs`：允许表、domain/protocol 平台禁令、crate 依赖环、未知内部 crate；失败退出 1 | `node scripts/check-layering.mjs` |
| 测试基线 | `cargo test --workspace` 当前共 **588** 个测试（单元 + 集成汇总；较骨架期 198 增加 390，全部为自动化测试：首批框架 118 + 缺陷修复 34 + 接线轮 50 + 业务面接线 43 + 发布就绪 46 + Run 异步化 10 + 设备持久化与可观测性 38 + 服务端持久化 51；不含未接入的 NSH/Android/Web） | `.github/workflows/ci.yml` 的 Test 步骤 |
| 领域 | UUIDv7 带前缀 ID、UTC `Timestamp`/`TimeZoneId`、`AgendaItem` 投影与投影键、按 UTC 周的 `RecurrenceRule`、`TimerDoc` 与六种语义命令（`Skip` 按完成轮次推进 `cycle_index`）、插件清单四态、`Version`；任务 `Task`/`TaskStatus` 迁移与幂等日程投影；冲突检测（相邻不算冲突、忽略全天与重复投影）、`FreeBusy`、`ReminderPlan`、不改输入且确定的可解释自动排程建议 | `crates/domain` 单元测试 |
| 协议 | 客户端 6 帧、服务端 9 帧、`EventEnvelope`、9 种已知事件、23 个错误码（含 2 个扩展码）、版本兼容、7 个 fixtures、2 个 JSON Schema | `crates/protocol/tests/frames.rs` |
| 存储接口 | `AgendaRepository`/`TimerRepository`/`CursorStore`/`OutboxStore`/`EventStore`/`AppliedOpStore` 同步 trait、错误分区、只向前迁移描述 | `crates/storage` |
| SQLite | `SqliteStore`、3 条迁移（v3 把 `applied_ops` 主键改为事件级 `(account_id, stream_id, seq)`）、`create_agenda_item_with_pending` 原子写投影与 outbox、`update_timer_doc_with_pending` 原子写番茄钟文档与 outbox、`apply_event` 单事务写业务数据 + 事件级 `applied_ops` + cursor（白名单 `agenda.*` + `timer.changed`）、未实现 kind 显式 `Unsupported` 且 cursor 不前进、重复/空洞判定、outbox 状态机（缺记录更新幂等） | `crates/storage-sqlite/tests/store.rs` |
| 客户端应用 | `AgendaService` 乐观写入与 outbox 同事务（kind = `agenda.item_upserted`）、ACK（accepted/duplicate/rejected）、先应用内嵌权威事件再标记状态、`Rejected` 回滚乐观投影、账号不匹配拒绝；`TimerService` 六种计时命令 + `timer.changed` outbox、ACK 应用与回滚（迟到 Rejected 不覆盖已到达权威事件） | `crates/client-core/tests` |
| 客户端同步 | `SyncPhase` 七态状态机、指数退避 + 抖动、`resume_frame` 携带每流 cursor | `crates/client-sync` |
| 插件宿主 | `PluginRegistry` 四态、8 个 Host API 的版本/超时/负载上限、`GrantTable` 按账号隔离且撤销即时生效 | `crates/plugin-host/tests/host.rs` |
| 智能体模型 | `RunRecord`/`RunStatus`、`ApprovalGrant`（账号/设备/动作/参数绑定，SHA-256 参数摘要）、`MemoryItem::visible_to(account, scope, now)` 过滤过期与作用域；`RunWorker` + `ModelClient`（中断保留文本、终态不可逆、幂等）、`DeltaCoalescer`（终帧不合并）、`MemoryIndex` 检索/更正/遗忘 | `crates/agent-core/tests` |
| 服务端应用 | `CommandService` 幂等提交（SHA-256 request hash 含 `expected_revision`）、duplicate 返回首次 event/revision、revision 校验、`CommandPolicy` 白名单先于定序（零副作用）、`agenda:` 流账号归属校验、按流定序、权威事件内嵌 ACK；`RunPublisher` 为 Worker 产出 `run.*` 事件 | `crates/server-core/tests/command.rs`、`crates/server-core/src/run.rs` |
| 任务存储与投影 | `TaskRepository` + `tasks` 表（v5）+ `last_projection_key`；`create_task_with_pending` 同事务写任务行 + 投影 + outbox；改期换键时先删旧投影（不依赖幂等覆盖）；取消/无截止时间不投影 | `crates/storage-sqlite/tests/store.rs` |
| AI Run 接线 | `runs` 表（v6）+ `run.started/delta/snapshot/completed/interrupted` 投影（delta 追加、snapshot 替换、终态保留文本、终态后 delta 不回退状态）；`RunPublisher` 定序写事件；`RunTracker::resume_text` 支持 B 中途打开续接 | `crates/client-core/tests/run_e2e.rs` |
| 服务端同步替身 | `InMemoryBackend` 实现 5 个 port 并模拟唯一约束、`OutboxEntry`、`Hub` 同账号/同频道订阅表；分页补发与 `after_seq` 排他、`RetentionPolicy` 超窗返回 `SnapshotRequired`（不返回残缺历史）、快照 `seq` 必须等于流 cursor、`BoundedMailbox`（Critical 不丢 / Delta 合并计数 / Normal 丢弃标记需快照）、`Hub` 扇出报告 | `crates/server-sync/tests` |
| 服务端网关 | `/healthz`、`/v1/protocol`（帧/错误码/真实 `auth_mode`）、`/v1/ws`（hello 门控、二次 hello 拒绝、command → ACK、ping/pong）；`REIN_AUTH_MODE=ticket` 时握手需 `?ticket=`，验签失败 401；命令经 `CommandPolicy` 白名单后才定序；ACK 后同账号扇出（排除发送者）；订阅严格三分支（相等 ready / 超前 resync / 落后补发），超窗 resync；慢客户端溢出发 error 并断开 | `apps/server/tests/http.rs` |
| 身份与设备 | `DeviceRecord` 校验/能力版本/撤销/活跃度、`DeviceRegistry`（跨账号 `AccountMismatch`、多设备淘汰）、`SessionTicket` 签发与验签（签名→过期→设备→撤销→账号）、能力协商、账号数据目录与连接绑定；**已接入网关 `ticket` 模式握手**，且 `insecure-dev` 强制回环绑定（非回环需显式覆盖并告警） | `crates/identity/tests`、`apps/server/tests/http.rs` |
| Windows 适配骨架 | 纯 Rust `WindowPlacement`/`Rect`/`DisplayInfo` 放置与离屏回收、`CAPABILITIES` 设备能力目录、`DesktopHost` 端口与 `UnavailableDesktopHost` 占位宿主；窗口回收与能力目录已有实现与测试，**不是纯占位** | `crates/windows-integration/tests/placement.rs`（未调用 Win32） |
| UI 骨架 | NSH 主壳的日程页、AI 页、插件错误视图、主题与路由源码 | `apps/nsh-shell`（未接入、不可构建） |
| Web 骨架 | IndexedDB 对象仓库与索引草案 | `web/storage-indexeddb/schema.ts` |
| 文档 | README、架构、ADR 索引与 ADR-0001、协议说明、验证模板、M0 清单、本路线图 | 本目录 |

## 明确未完成（不要误读为已支持）

- **认证与安全**：`REIN_AUTH_MODE=ticket` 已接入网关握手（票据经 `?ticket=` 传入，验签失败返回 401，hello 账号降级为防串号断言）；**默认仍是 `insecure-dev`**，但已强制只能绑定回环地址（非回环需 `REIN_ALLOW_INSECURE_BIND=1` 且每次启动告警），应用户仍可显式放开。无 TLS；签名是开发期 SHA-256 对称绑定（不是 HMAC/Ed25519）；设备注册表是进程内存，无持久化与撤销管理 API；票据固定 5 分钟 TTL、无密钥轮换。
- **命令白名单**：`CommandPolicy::strict_local()` 允许 `agenda:acc_<uuid>` + `agenda.*`、严格 `timer:main` + `timer.changed`、`conv:conv_<uuid>` + `message.created`，且 `agenda:`/`conv:` 流校验归属（未登记 = `AccountMismatch`，fail closed）；**插件自有流（如 `fitness`）仍被拒**。策略只做最小形状校验，按 kind 的完整 JSON Schema 校验未实现。
- **数据库与服务端事务**：无 PostgreSQL、无 Redis、无服务端持久化；`InMemoryBackend` 重启即丢。`CommandPorts` 尚未提供事务/UnitOfWork 抽象，真实 PostgreSQL 必须把事件、outbox 与幂等记录放进同一事务（当前只是逻辑顺序，无崩溃恢复）。
- **同步与网关**：已有分页补发、保留窗口、严格订阅三分支（相等才 ready / 超前重同步 / 落后才补发）、同账号扇出与有界队列（内存实现）；仍无跨实例扇出、无后台按时间裁剪任务、无多页循环补发（单页 200）、快照 payload 需业务层提供、`requested > 高水位` 一律重同步而不直接发快照。
- **AI**：有 `RunWorker`、`ModelClient` 抽象、`EchoModel`、delta 合帧、`RunPublisher`、`runs` 表投影、`resume_text` 续接，以及异步 `POST /v1/runs`（同步落 `started` 后后台生成、逐条 `fanout`）与 `GET /v1/runs/{id}?after_seq=&limit=`；**模型是 dev 回显，不是真实调用；无工具执行；后台任务为进程内 `tokio::spawn`，重启即丢**；`features.ai_runs = "not_implemented"`。
- **会话与消息**：`conversations`/`messages` 表（v7）、`message.created` 投影、`ConversationService`（消息行与 outbox 同事务）、会话归属端口与 `POST /v1/conversations`；**乐观消息用 `seq=0` 标记未确认，`messages()` 在 `after==0` 时从 outbox 回补**（首页可能多于 `limit`）；无消息删除接口（拒绝时写哨兵 `seq`）；无 `conv:` 的 update/delete。
- **任务与调度**：有领域模型、状态机、冲突检测、自由/忙碌、提醒计划、可解释自动排程建议，以及 `TaskRepository` + `tasks` 表 + 改期删旧投影键；**无服务端任务命令处理、无 UI 接线**（同步只走 `agenda.item_upserted` 投影）。
- **番茄钟**：本地服务层、SQLite 文档与 outbox、`timer.changed` 事件投影、`expected_revision` 随 outbox 持久化，端到端（命令→定序→ACK→另一设备补发）已有测试；ACK 回滚按整份文档等价 + `updated_by` 判断；**无服务端番茄钟命令处理（outbox 载荷仍是完整文档快照）、无 UI 接线**。
- **插件**：无可加载 TSX 包、无签名校验、无沙箱、无数据命名空间与迁移执行。
- **平台**：`windows-integration` 只做到纯 Rust 放置/回收模型、能力目录与占位宿主端口，未调用 Win32、未真机验证；Android 已能出签名 APK 并在 Android 15 x86_64 模拟器跑通（`scripts/build-android-apk.mjs` → `com.gozaoo.rein.v3`，系统栏/手势条/键盘让位已修，见 `docs/verification/2026-12-12-android-apk-and-system-bars.md`），但**无 Gradle/Kotlin 原生宿主工程、未真机验证**；Web 无运行时与 WASM 桥接。
- **验证**：本轮新增系统只有单元/集成测试证据，三端日程、AI 续流、签名插件、Windows 双窗口 DPI、Android 悬浮窗真机、Web 拆包均**未验证**。

## 下一次状态更新的规则

1. 只有 `docs/verification/` 中有对应记录（或 CI 中稳定的自动化测试）时，才能把某项从“未验证/未开始”改为“完成”。
2. 里程碑通过条件必须整组满足；不能因为“主要功能可用”就提前标记通过。
3. 状态变更与代码、文档在同一 PR 内提交；不允许只改路线图不改证据。
4. 发现回归时立即把状态改回“进行中/未验证”，并保留失败记录。
