# 路线图与当前状态

状态含义：

- **未开始**：还没有对应的可运行功能或验证。
- **未验证**：代码或骨架存在，但没有通过真机/三端验证，不能算完成。
- **进行中**：已有部分实现，且未达到通过条件。
- **完成**：通过条件全部满足，并有 `docs/verification/` 记录或自动化测试证据。

> 当前仓库处于 **v2 重构框架骨架**：协议、领域规则、存储事务与内存服务端已落地；**M0 未验证，M1-M5 未开始**。骨架不计入任何里程碑的通过。

## 里程碑总览

| 里程碑 | 目标 | 通过条件 | 当前状态 |
|---|---|---|---|
| **M0：NSH 技术验证** | 三端日程主页；AI 流式会话与跨端续流演示；签名插件加载/权限拒绝/卸载；Windows 双窗口、自定义标题栏与多显示器；Android 原生悬浮球 + `NshView` 展开（失败则原生面板兜底）；Web 动态拆包 | 不存在“必须修改 NSH 内核才能继续、且团队无法维护”的阻断项；否则启动 UI 替换 ADR，Rust 核心继续推进 | **未验证**（NSH 未接入、`apps/nsh-shell` 不可构建、Android 无工程、Web 无拆包） |
| **M1：同步骨架** | 账号/设备、日程本地库、单流序号、outbox、ACK、cursor、重连补发、事务 outbox、基础番茄钟 | 双设备离线交错操作、重复发送、进程崩溃和重连测试通过 | **未开始**（只有代码骨架：SQLite 单事务、客户端 outbox/ACK、服务端内存定序；无认证、无 PostgreSQL、无真实补发/快照） |
| **M2：AI Run** | 会话、服务端 Worker、delta、快照、取消、中断、最终消息、B 中途打开 | A 发起后退出/断网不影响服务端生成；B 可从当前快照续接；中断不伪装成功 | **未开始**（只有 `RunStatus` 状态机与事件种类；`features.ai_runs = "not_implemented"`） |
| **M3：插件与平台特色** | 插件清单、Host API、能力授权、签名/撤销、Windows 集成、Android 悬浮窗完善 | 插件越权在可信边界被拒绝；权限撤销即时生效；平台真实验证通过 | **未开始**（只有 `PluginRegistry`、`HOST_APIS`、`GrantTable`；无签名包加载、无原生能力） |
| **M4：业务插件与智能体** | 课表、营养、健身、长记忆、设备控制与审批 | 各插件只拥有自己的业务数据，日程投影可幂等重建；AI 权限、更正、遗忘和审计通过 | **未开始**（只有 4 份 `manifest.json` 与记忆/审批模型；无业务实现） |
| **M5：发布加固** | 备份恢复、迁移、可观测性、性能、安全审查、崩溃恢复、文档和回滚包 | 规范 6.6 的发布阻断项全部关闭：无数据串号/越权；本地成功可恢复；AI 端侧风险明确；Android 真机验证；插件禁用即停；协议有版本策略；有备份/迁移恢复/服务端回滚方案 | **未开始** |

## 骨架已完成范围（不计入里程碑通过）

| 范围 | 已完成内容 | 证据 |
|---|---|---|
| 工程结构 | 单仓库 Cargo workspace（12 个 Cargo 包），`apps/`、`crates/`、`plugins/`、`web/`、`protocol/`、`docs/` 目录；`.gitattributes` 与 CI | `Cargo.toml`、`.github/workflows/ci.yml` |
| 分层检查 | `scripts/check-layering.mjs`：允许表、domain/protocol 平台禁令、crate 依赖环、未知内部 crate；失败退出 1 | `node scripts/check-layering.mjs` |
| 测试基线 | `cargo test --workspace` 当前共 **198** 个测试（单元 + 集成汇总；不含未接入的 NSH/Android/Web） | `.github/workflows/ci.yml` 的 Test 步骤 |
| 领域 | UUIDv7 带前缀 ID、UTC `Timestamp`/`TimeZoneId`、`AgendaItem` 投影与投影键、按 UTC 周的 `RecurrenceRule`、`TimerDoc` 与六种语义命令（`Skip` 按完成轮次推进 `cycle_index`）、插件清单四态、`Version` | `crates/domain` 单元测试 |
| 协议 | 客户端 6 帧、服务端 9 帧、`EventEnvelope`、9 种已知事件、23 个错误码（含 2 个扩展码）、版本兼容、7 个 fixtures、2 个 JSON Schema | `crates/protocol/tests/frames.rs` |
| 存储接口 | `AgendaRepository`/`CursorStore`/`OutboxStore`/`EventStore`/`AppliedOpStore` 同步 trait、错误分区、只向前迁移描述 | `crates/storage` |
| SQLite | `SqliteStore`、3 条迁移（v3 把 `applied_ops` 主键改为事件级 `(account_id, stream_id, seq)`）、`create_agenda_item_with_pending` 原子写投影与 outbox、`apply_event` 单事务写业务数据 + 事件级 `applied_ops` + cursor、未实现 kind 显式 `Unsupported` 且 cursor 不前进、重复/空洞判定、outbox 状态机（缺记录更新幂等） | `crates/storage-sqlite/tests/store.rs` |
| 客户端应用 | `AgendaService` 乐观写入与 outbox 同事务（kind = `agenda.item_upserted`）、ACK（accepted/duplicate/rejected）、先应用内嵌权威事件再标记状态、`Rejected` 回滚乐观投影、账号不匹配拒绝 | `crates/client-core/tests` |
| 客户端同步 | `SyncPhase` 七态状态机、指数退避 + 抖动、`resume_frame` 携带每流 cursor | `crates/client-sync` |
| 插件宿主 | `PluginRegistry` 四态、8 个 Host API 的版本/超时/负载上限、`GrantTable` 按账号隔离且撤销即时生效 | `crates/plugin-host/tests/host.rs` |
| 智能体模型 | `RunRecord`/`RunStatus`、`ApprovalGrant`（账号/设备/动作/参数绑定，SHA-256 参数摘要）、`MemoryItem::visible_to(account, scope, now)` 过滤过期与作用域 | `crates/agent-core/tests/state.rs` |
| 服务端应用 | `CommandService` 幂等提交（SHA-256 request hash 含 `expected_revision`）、duplicate 返回首次 event/revision、revision 校验、按流定序、权威事件内嵌 ACK | `crates/server-core/tests/command.rs` |
| 服务端同步替身 | `InMemoryBackend` 实现 5 个 port 并模拟唯一约束、`OutboxEntry`、`Hub` 同账号/同频道订阅表 | `crates/server-sync/tests/backend.rs` |
| 服务端网关 | `/healthz`、`/v1/protocol`（帧/错误码/`insecure-dev` 自述）、`/v1/ws`（hello 门控、二次 hello 拒绝、command → ACK、ping/pong、subscribe 回显） | `apps/server/tests/http.rs` |
| Windows 适配骨架 | 纯 Rust `WindowPlacement`/`Rect`/`DisplayInfo` 放置与离屏回收、`CAPABILITIES` 设备能力目录、`DesktopHost` 端口与 `UnavailableDesktopHost` 占位宿主；窗口回收与能力目录已有实现与测试，**不是纯占位** | `crates/windows-integration/tests/placement.rs`（未调用 Win32） |
| UI 骨架 | NSH 主壳的日程页、AI 页、插件错误视图、主题与路由源码 | `apps/nsh-shell`（未接入、不可构建） |
| Web 骨架 | IndexedDB 对象仓库与索引草案 | `web/storage-indexeddb/schema.ts` |
| 文档 | README、架构、ADR 索引与 ADR-0001、协议说明、验证模板、M0 清单、本路线图 | 本目录 |

## 明确未完成（不要误读为已支持）

- **认证与安全**：无真实认证、无 TLS、无设备撤销、无连接票据；账号来自 `hello.requested_account_id`，`auth_mode = "insecure-dev"`。
- **数据库与服务端事务**：无 PostgreSQL、无 Redis、无服务端持久化；`InMemoryBackend` 重启即丢。`CommandPorts` 尚未提供事务/UnitOfWork 抽象，真实 PostgreSQL 必须把事件、outbox 与幂等记录放进同一事务（当前只是逻辑顺序，无崩溃恢复）。
- **同步与网关**：无增量补发、无快照、无保留窗口、无慢客户端背压；网关无事件扇出与补发；`Hub` 尚未接入网关；订阅不鉴权。
- **AI**：无 Worker、无模型调用、无工具执行、无 delta 合帧、无 Run 持久化。
- **插件**：无可加载 TSX 包、无签名校验、无沙箱、无数据命名空间与迁移执行。
- **平台**：`windows-integration` 只做到纯 Rust 放置/回收模型、能力目录与占位宿主端口，未调用 Win32、未真机验证；Android 无 Gradle/Kotlin/APK；Web 无运行时与 WASM 桥接。
- **验证**：三端日程、AI 续流、签名插件、Windows 双窗口 DPI、Android 悬浮窗真机、Web 拆包均**未验证**。

## 下一次状态更新的规则

1. 只有 `docs/verification/` 中有对应记录（或 CI 中稳定的自动化测试）时，才能把某项从“未验证/未开始”改为“完成”。
2. 里程碑通过条件必须整组满足；不能因为“主要功能可用”就提前标记通过。
3. 状态变更与代码、文档在同一 PR 内提交；不允许只改路线图不改证据。
4. 发现回归时立即把状态改回“进行中/未验证”，并保留失败记录。
