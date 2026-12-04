# ADR-0001：单仓库 Cargo workspace 与六层依赖边界

- 状态：已接受
- 日期：2026-12-03
- 相关：规范 2.3（仓库与模块边界）、2.4（编码与协作规范）、3.4（本地数据与事务）、4.4（写路径与事务定序）；规范 ADR-002/004/005
- 实施：`Cargo.toml`、`crates/*`、`apps/server`、`scripts/check-layering.mjs`、`.github/workflows/ci.yml`

## 背景

v2 需要同时支撑 Web、Windows、Android 与一个 Rust 服务端，并共享领域规则、协议和同步语义。重构前的主要风险是：

- 业务规则散落在 TSX 页面、原生宿主与服务端，跨端行为不一致；
- UI 直接访问数据库或同步表，迁移、权限与崩溃恢复无法收敛；
- 客户端自行生成序号或使用全账号共享序号，导致无法判断丢包与乱序；
- 存储接口绑定某个引擎（SQLite），Web 与 PostgreSQL 无法复用同一套用例。

为此需要先固定“代码放在哪里、谁能依赖谁、存储接口长什么样、序号按什么粒度分配”，再填充业务。

## 约束

1. 单一仓库、单一 CI：团队规模小，多仓库会放大版本对齐与联调成本。
2. 领域逻辑必须可单测、确定性、无 I/O；不能依赖运行时或平台。
3. 同一套客户端用例要能跑在 Windows/Android 的 SQLite 与 Web 的 IndexedDB 上；服务端 PostgreSQL 也复用同一组接口。
4. 序号由服务端按流分配；客户端不得生成最终 `seq`。
5. 迁移只向前；回滚应用包不等于回滚数据库。
6. CI 必须能机器检查边界，不能只靠评审记忆。

## 候选方案

### 方案 A：多仓库（core / server / clients 分开）

- 优点：仓库权限与发布节奏独立。
- 缺点：协议 crate 与客户端 crate 的版本对齐成本高；跨仓库改动需要多次 PR；CI 无法一次验证分层。
- 结论：不采用。当前团队与发布频率不支持多仓库的协调成本。

### 方案 B：单仓库但不分层（一个 `src/` 或少数 crate）

- 优点：起步快，改动路径短。
- 缺点：领域、协议、存储、平台代码互相引用；测试需要启动数据库/运行时；边界最终靠自觉。
- 结论：不采用。v2 的核心目标之一就是消除这类耦合。

### 方案 C：单仓库 Cargo workspace + 多 crate + 机器检查边界

- 优点：一次 `cargo test --workspace` 覆盖全部 Rust 代码；crate 依赖即边界；可用脚本静态检查。
- 缺点：workspace 共享依赖版本与编译配置；crate 数量增加会拉长首次编译。
- 结论：采用。

### 存储接口的候选

- **异步 trait + 运行时**：调用方可以直接 `.await`，但把 Tokio 带进接口，Web/WASM 与同步测试变复杂，且不同后端要各自实现 Future。
- **同步 trait + 调用方调度**：接口不引入运行时；SQLite 用专用线程/阻塞池，IndexedDB 与 PostgreSQL 由适配层桥接；用例代码三端复用，测试可用内存实现。
- 结论：采用同步 trait。接口只表达“做什么”，线程模型由适配层决定。

### 序号的候选

- **全账号共享 `seq`**：实现简单，但不同流之间会产生无意义空洞，无法判断某条流是否丢包。
- **客户端生成 `seq`**：多设备并发时顺序冲突，服务端无法权威定序。
- **服务端按 `stream_id` 分配 `seq`**：每流独立递增，客户端按 `(account_id, stream_id)` 保存 cursor；跨流因果用 `causation_id` 表达。
- 结论：采用每流 `seq`。

## 决策

### 1. 单仓库 Cargo workspace

根 `Cargo.toml` 使用 `resolver = "3"`、`edition = "2024"`、`rust-version = "1.85"`，成员包括：

```text
apps/server
crates/domain、protocol、storage、storage-sqlite
crates/client-core、client-sync
crates/plugin-host、agent-core
crates/server-core、server-sync
crates/windows-integration
```

第三方依赖集中在 `[workspace.dependencies]`，成员一律 `workspace = true`；`[workspace.lints]` 统一 `unsafe_code = "forbid"` 与 Clippy 基线（`unwrap_used`、`expect_used`、`manual_let_else`、`needless_pass_by_value` 为 warn）。NSH 壳（`apps/nsh-shell`）、Android 宿主与 `web/` 不进入 Cargo workspace，由各自的工具链管理。

### 2. 六层边界

自上而下（编号越大越靠近稳定核心）：

| 层 | crate / 目录 | 允许依赖 | 禁止 |
|---|---|---|---|
| L1 入口与平台适配 | `apps/server`、`apps/nsh-shell`、`apps/android-host`、`plugins/*`、`crates/windows-integration` | L2-L6、平台 SDK | 直接拼 SQL、直接改同步表、把平台类型带入协议 |
| L2 传输与同步编排 | `crates/client-sync`、`crates/server-sync` | L3-L6 | 领域规则、UI、直接暴露给插件 |
| L3 应用服务 | `crates/client-core`、`crates/server-core` | L4-L6 | HTTP/WS 细节、数据库驱动、UI |
| L4 存储接口 | `crates/storage` | L6（领域、协议）、序列化/错误库 | 具体数据库引擎、网络、运行时 |
| L5 存储实现 | `crates/storage-sqlite`（未来 IndexedDB/PostgreSQL） | L4、L6、具体驱动 | 领域规则、UI、反向依赖 L1-L3 |
| L6 领域与协议 | `crates/domain`、`crates/protocol` | 序列化/错误库；`protocol` 可依赖 `domain` | axum、tokio、sqlite/sqlx、windows、android、nsh（含包名子串） |

依赖只能指向编号更大的层，或引用允许表登记的同层 crate；可以跳过中间层（例如 `windows-integration` 只依赖 `rein-domain`）。`domain` 与 `protocol` 是最底层，不得依赖任何上层。`storage` 接口依赖领域/协议（trait 签名使用 `AgendaItem`、`EventEnvelope` 等类型），`storage-sqlite` 再依赖接口——这与规范 2.3 的概念图方向不同，但 Cargo 依赖以允许表为准。

`scripts/check-layering.mjs` 维护允许表，并额外检查：

- 允许表之外的依赖；
- `rein-domain` / `rein-protocol` 的禁用语（字符串匹配）；
- crate 之间的依赖环（实际依赖图 + 允许表本身）；
- 引用了不存在的内部 crate。

违规输出 `LAYERING VIOLATION: <crate> -> <dep> (<原因>)` 并以 1 退出；CI 在测试之后执行。

### 3. 同步存储 trait

`rein-storage` 只定义同步接口与错误分区：

```text
AgendaRepository  upsert_agenda_item / get_agenda_item / list_agenda_between / delete_agenda_item
CursorStore       cursor / set_cursor
OutboxStore       enqueue_pending / pending_ops / update_pending_state
EventStore        apply_event -> ApplyOutcome
AppliedOpStore    is_applied（事件级记录查询）
```

- 实现类型必须 `Send + Sync`，内部可变性由实现自己用互斥锁等机制提供；`SqliteStore` 使用 `Mutex<rusqlite::Connection>`。
- `apply_event` 的事务契约写在 trait 文档里：业务投影、`applied_ops` 与 cursor 必须同事务提交；重复事件不重复生效；序外事件不写任何表；未实现 kind 返回 `StorageError::Unsupported` 且不推进 cursor。客户端 `applied_ops` 是事件级记录 `(account_id, stream_id, seq)`，不是 op 级幂等表。
- 接口不出现 `async`，避免把运行时带入领域与 Web；调用方负责把阻塞操作放到 UI 线程之外。
- 迁移用 `Migration { version, name, sql }` 描述，`validate_migrations` 强制版本从 1 连续递增；不提供 down 迁移。

### 4. 每流 `seq` / cursor

- `StreamId` 是受校验的字符串：`timer:main`、`agenda:{account}`、`conv:{conversation}`、`run:{run}`；插件自有流用简单名。
- 服务端 `Sequencer::next_seq(account_id, stream_id)` 按流分配，从 1 开始；`events` 对 `(account_id, stream_id, seq)` 唯一。
- 客户端按 `(account_id, stream_id)` 持久化 cursor；`ApplyOutcome` 明确区分 `Applied`/`Duplicate`/`Gap`，`Gap` 时 cursor 不前进。
- 不承诺跨流全局顺序；跨流因果用 `causation_id`、业务状态与 bootstrap 联合快照表达。
- 服务端幂等由 `idempotent_ops` 的 `(account_id, device_id, op_id)` 唯一约束与 `request_hash`（含 `expected_revision`）校验保证；重复 `op_id` 返回第一次结果（含首次权威事件与 revision），不重新分配 `seq`。客户端 `applied_ops` 只按事件 `(account_id, stream_id, seq)` 去重，不承担 op 级幂等。

## 负面影响

1. **工具链耦合**：workspace 共享 `rust-version`、edition 与依赖版本；升级需要一次覆盖全部 crate，不能单独升级某一个。
2. **编译时间**：crate 数量增加会拉长首次与全量编译；但增量编译与 `-p` 定向构建可缓解。
3. **同步接口的代价**：调用方必须自己安排线程/阻塞池；异步后端（IndexedDB、PostgreSQL）需要适配层做 Future→同步或专用线程桥接，可能引入额外拷贝。
4. **每流序号的代价**：没有全局顺序，调试跨流问题时必须依赖 `causation_id` 与业务状态；跨流快照需要显式高水位。
5. **允许表维护成本**：新增依赖必须改脚本并评审；这是刻意的摩擦，但会给紧急修复增加一步。
6. **L1 合并了平台适配与入口**：`windows-integration` 与 `apps/server` 同层，但二者互不依赖；层内仍要靠允许表约束，不能理解为可以随意互引。

## 迁移与回滚

- **拆分仓库**：若未来必须多仓库，先冻结协议 crate 的版本与发布流程，再按“入口与适配 / 传输编排 / 应用服务 / 存储接口与实现 / 领域协议”切分；本 ADR 的允许表可直接转为各仓库的依赖约束。拆分前需新增 ADR。
- **异步化存储接口**：若 Web/WASM 或 PostgreSQL 证明同步适配不可行，新增并行 trait（如 `AsyncEventStore`）而不是原地修改同步 trait；旧实现保留一个迁移窗口，调用方按后端选择。
- **存储引擎替换**：`storage` 接口不变，新增实现 crate；SQLite 数据通过导出/重放事件重建，不直接复制表。
- **序号策略变更**：属于破坏性协议变更，必须提升协议主版本并保留迁移窗口；不能在同一主版本内混用全局序号与每流序号。
- **回滚**：应用包回滚不自动回滚数据库；迁移只向前，回滚前需备份并确认旧程序能读取当前 schema（`migrate` 会在数据库版本高于程序支持版本时返回 `StorageError::Unsupported`）。
- **边界回滚**：若某条允许表规则被证明过严，先改本 ADR 与 `scripts/check-layering.mjs`，再改代码；不允许在代码里用 `#[allow]` 或路径别名绕过检查。
