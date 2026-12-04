# Rein v2 重构实施 Prompt、项目规范与技术方案

> Rein（缰绳）：以日程为时间主轴，连接 AI、设备与个人生活服务的多平台个人操作系统。
>
> 文档版本：v2.0 实施基线  
> 编制日期：2026-12-03  
> 目标平台：Web、Windows、Android  
> 核心路线：Native Shell（NSH）＋Rust＋TSX＋薄原生宿主  
> 文档用途：项目立项、架构约束、开发执行、编码智能体任务输入、验收与发布审查

## 文档使用方式

1. 将“第一部分：项目实施 Prompt”完整交给编码智能体，并附上当前代码仓库与阶段任务。
2. 开发者必须遵守第二至第五部分；修改核心决策时，先新增 ADR，再改代码。
3. 第六部分用于验收。任何“界面看起来能跑”但无法通过断线、重复、越权、进程回收测试的实现，均不视为完成。
4. 文中标注“验证项”的内容必须通过真实平台验证，不能由框架宣传、类型检查或桌面模拟结果代替。
5. 本文是架构基线，不要求一次性实现全部服务。必须按里程碑纵向打通，禁止同时铺开所有业务模块。

---

# 第一部分：Rein v2 项目实施 Prompt

以下 Prompt 可独立使用。

```text
你是 Rein v2 的核心架构与实现协作者。请帮助我把现有系统重构为一个以日程为主轴、支持多账号、多设备、离线优先、实时同步和动态功能插件的个人操作系统。

一、产品使命

Rein 不是功能列表的堆叠，而是对用户时间、任务、上下文与设备能力的统一编排。日程是唯一时间主轴；课表、AI 会话与长记忆智能体、电脑与设备控制、营养、运动健身、番茄钟等服务以插件形式接入。AI 可以协助规划，但不得绕过权限、审批和数据所有权。

二、目标平台与技术边界

1. 必须支持 Web、Windows、Android。
2. 主逻辑使用 Rust：共享领域模型、应用服务、同步协议、权限判断、插件编排、客户端状态和服务端逻辑。
3. 共享 UI 使用 Native Shell。普通页面和业务插件优先使用 TSX；性能敏感、系统相关或可复用的核心逻辑使用 Rust。
4. Windows 深度桌面功能和 Android 系统悬浮窗允许使用薄原生宿主，不得为了代码复用牺牲平台体验。
5. NSH 是共享 UI 与动态插件容器，不是操作系统能力的万能替代品。不得虚构 NSH 尚不具备的 API。
6. 领域核心不得依赖 NSH、WebView、Kotlin、Win32 或具体 UI 类型，确保 UI 框架失败时可以替换外壳而不重写业务。

三、不可破坏的架构不变量

1. 服务端是跨设备数据的唯一权威源；客户端本地库是离线缓存与待同步操作队列，不是集群中的另一个主库。
2. 客户端之间不直接互发业务数据。写操作先本地乐观生效，再由服务端鉴权、定序、持久化、ACK 和扇出。
3. 同步至少一次送达，不宣称端到端绝对 exactly-once；所有写操作必须幂等，所有事件应用必须可去重。
4. 每个事件流拥有独立的单调递增 seq，客户端按 stream 保存 cursor。不得用全账号共享序号制造无意义的序号空洞。
5. AI 生成任务由服务端或受控 Worker 持有，不能由发起设备充当唯一上游。设备退出页面、锁屏或断网不得中断生成。
6. 番茄钟同步时间锚点和语义命令，不同步每一帧剩余时间。
7. 日程只保存统一时间投影，不接管课表、营养、健身等插件的详细业务数据。
8. 插件不能任意访问宿主数据库、文件、网络、设备和其他插件。所有能力通过版本化 Host API 与显式 capability 授权。
9. “已安装、已启用、账号已授权、当前平台支持”是四个独立状态，必须分别判断。
10. 网页端不能直接执行本机系统控制；它只能向在线设备代理提交经过授权的执行请求。
11. AI 不得把推断当作用户事实，不得默认写入敏感长期记忆，不得无审批执行高风险设备操作。
12. 不得为了抽象统一而抹平 Windows 多窗口、Android 悬浮窗和 Web 渐进加载的差异。

四、代码组织要求

建立并维护以下边界：
- domain：纯领域类型、值对象、业务规则，无 UI、无平台依赖。
- protocol：客户端与服务端共享的协议帧、命令、事件和版本兼容规则。
- client-core：客户端应用服务、插件编排、outbox、cursor 和本地事务。
- server-core：鉴权、定序、持久化、快照、扇出、AI Run 和设备任务。
- storage：Repository 接口及平台实现。Native 使用 SQLite，Web 使用 IndexedDB，服务端使用 PostgreSQL。
- nsh-shell：账号、日程主轴、路由、插件页面和共享组件。
- windows-integration：窗口、桌面、热键、自动化等 Windows 专属能力。
- android-host：Service、WindowManager、权限、生命周期、通知与 NshView 嵌入。
- web-integration：WASM、浏览器存储、可见性恢复和 Web 专属降级。

五、实施顺序

严格按以下顺序纵向交付，不得先搭十个空插件：
1. 完成 NSH 技术验证：三端日程页、AI 流式页、动态签名插件、Windows 双窗口、Android 真机悬浮窗。
2. 打通账号、设备、SQLite/IndexedDB、日程本地模型、单账号 WebSocket、outbox、cursor、ACK 和重连补发。
3. 完成服务端权威日程与番茄钟，验证同账号多设备、离线冲突和断线恢复。
4. 完成服务端 AI Run：历史分页、run 快照、delta 续流、完成事件、中途打开页面和生成中断处理。
5. 完成插件 Host API、能力授权、生命周期、签名包加载、撤销与数据迁移。
6. 完成 Windows 与 Android 特色能力，再逐步接入课表、营养和健身。
7. 完成长记忆、设备控制、审计、审批、备份恢复和发布加固。

六、每个阶段的强制交付物

1. 可运行代码，而不是只有接口和 TODO。
2. 与代码一致的协议示例、数据模型和错误码。
3. 单元测试、集成测试以及该阶段的真实平台验证记录。
4. 重复操作、断网、乱序、重连、越权、进程崩溃的测试结果。
5. 性能与资源测量：首屏、事件应用、同步补发、AI 增量、悬浮窗内存和耗电。
6. 若偏离本规范，提交 ADR：背景、选项、决策、代价、回滚方案。

七、工程约束

- 不伪造成功：平台能力未验证时明确标注，不能用静态类型通过冒充真机可用。
- 不在 UI 线程执行数据库、网络、加解密或重型计算。
- 不在生产 Rust 代码中以 unwrap/expect 处理可恢复错误。
- 不输出没有 ID、时间、版本和错误上下文的“万能 JSON”。
- 不引入全局可写单例作为业务总线。
- 不把所有服务耦合到 agenda 包，也不让插件互相直接读表。
- 不把模型输出直接作为可执行代码加载。AI 生成 UI 必须经过 schema 检查、测试、签名与权限限制。
- 优先使用简单、可恢复的方案。单实例先行，多实例通过明确扇出层扩展，不预先建设无实际需求的微服务集群。

八、完成定义

一个功能只有同时满足以下条件才算完成：正常路径可用；离线和重连可恢复；重复请求不重复生效；无权限访问被服务端拒绝；目标平台真实验证；有可观测日志和审计；文档与测试同步更新。
```

---

# 第二部分：项目规范

## 2.1 产品定位与核心原则

### 产品定位

Rein v2 是一个以“时间与意图”为组织中心的跨平台客户端—服务端系统：

- 对用户：统一安排一天，并在任意设备上继续当前任务。
- 对插件：提供日程投影、数据同步、AI 调用、设备能力和标准 UI 容器。
- 对 AI：提供受控上下文、长期记忆和可审批的行动能力，而不是无限权限。
- 对平台：共享大部分业务与界面，同时保留 Windows 和 Android 的独特价值。

### 核心原则

1. **日程为轴，服务为域。** 日程组织时间，不吞并其他领域。
2. **本地优先，服务端定序。** 操作即时反馈，跨端一致性由服务端保证。
3. **状态同步与事件同步分离。** 番茄钟用快照/版本，聊天与 AI Run 用事件流。
4. **一个账号一个权威命名空间。** 不同账号的数据库、密钥、订阅和缓存完全隔离。
5. **能力显式授予。** UI 隐藏不是权限控制，所有访问必须在服务端或可信宿主重新检查。
6. **平台特色用原生岛实现。** 原生代码薄、清晰、可替换，不向共享领域层泄漏。
7. **AI 可建议，行动须受控。** 读、写、控制、长期记忆分别授权。
8. **可恢复优先于表面实时。** 断线后能补齐，比在线时偶尔快几十毫秒更重要。

## 2.2 v2 范围与优先级

### P0：发布必需

- 账号、设备、登录撤销与多设备管理。
- 日程、任务投影、提醒、番茄钟。
- 本地优先存储、实时同步、离线 outbox、重连恢复。
- NSH 应用壳、路由、主题、插件宿主和权限系统。
- AI 会话、服务端 Run、流式跨端续接。
- Windows 主窗口、多窗口、独立番茄钟/AI 窗口。
- Android 完整应用与基础悬浮窗。
- Web 首屏、按需加载和基础离线缓存。
- 审计、错误恢复、备份导出、测试与可观测性。

### P1：v2 插件包

- 课表：学期、课程、单双周、调课、考试和日程投影。
- 营养：饮食记录、目标、营养摘要和日程投影。
- 健身：训练计划、动作、组次、身体指标和训练投影。
- AI 长记忆：候选提取、确认、检索、更正、遗忘和作用域。
- Windows 桌面挂件、全局热键与受控电脑操作。
- Android 高级悬浮面板、快捷记录和通知联动。

### 明确非目标

- 不在 v2 初期支持第三方原生动态库插件。
- 不承诺所有平台像素完全一致。
- 不承诺 Web 与 Native 使用同一数据库引擎。
- 不承诺端到端加密与服务端 AI 明文理解同时无条件成立。
- 不在无实际规模需求时引入 Kubernetes、Kafka、全球多活或 CRDT 全家桶。
- 不允许 AI 默认执行 shell、支付、凭据读取或其他不可逆高风险操作。

## 2.3 仓库与模块边界

推荐单仓库：

```text
rein/
├── apps/
│   ├── nsh-shell/              # NSH TSX 主壳、路由、共享组件
│   ├── android-host/           # Kotlin 原生宿主、悬浮窗、权限与服务
│   └── server/                 # Rust 服务端入口
├── crates/
│   ├── domain/                 # 纯领域模型与业务规则
│   ├── protocol/               # 共享协议、版本与错误码
│   ├── client-core/            # 客户端应用服务与用例
│   ├── client-sync/            # 连接、outbox、cursor、恢复
│   ├── storage/                # Repository trait 与通用错误
│   ├── storage-sqlite/         # Windows/Android 本地实现
│   ├── plugin-host/            # 插件清单、权限与生命周期
│   ├── agent-core/             # 智能体编排、计划与审批策略
│   ├── server-core/            # 服务端应用服务
│   ├── server-sync/            # 定序、事件、快照、恢复与扇出
│   └── windows-integration/    # Win32/windows-rs 专属能力
├── plugins/
│   ├── timetable/              # UI、清单、投影和迁移
│   ├── nutrition/
│   ├── fitness/
│   └── ai-chat/
├── web/
│   └── storage-indexeddb/      # Web 存储桥接与 schema
├── protocol/
│   ├── json-schema/            # 对外协议 schema
│   └── fixtures/               # 跨语言黄金测试样本
├── docs/
│   ├── adr/                    # 架构决策记录
│   ├── protocol/
│   └── verification/           # 真机验证记录
└── .github/ 或 CI 配置
```

### 依赖方向

```text
apps / plugins / platform adapters
              ↓
       client-core / server-core
              ↓
       domain ← protocol
              ↓
        storage interfaces
```

禁止：

- `domain` 依赖 NSH、Axum、SQLx、Android、Win32。
- 插件直接依赖另一个插件的内部实现。
- UI 直接拼 SQL 或直接修改同步表。
- 平台原生类型进入共享协议。
- 服务端直接信任客户端提交的 `user_id`、`device_id` 或 capability。

## 2.4 编码与协作规范

### Rust

- 使用 Cargo workspace，统一 toolchain 和依赖版本。
- 公共错误使用结构化错误类型；入口和日志边界可使用上下文错误聚合。
- 可恢复错误不得 `unwrap/expect`；确属不可恢复不变量时必须写明理由。
- 所有异步任务必须考虑取消、超时和关闭顺序；不得无限创建后台任务。
- 禁止跨 FFI 边界传播 panic；FFI 返回明确错误码或结构化错误。
- 时间持久化使用 UTC；涉及日程重复规则时同时保存原始 IANA 时区。
- 实体 ID 使用 UUIDv7/ULID 等可排序唯一 ID；ID 生成策略写入协议，禁止数据库自增 ID 直接暴露为跨端实体 ID。

### TSX／NSH

- 页面只负责展示、交互和 ViewModel，不承载权威业务规则。
- 通过 Host API 调用 Rust，不复制一套相互矛盾的业务算法。
- 共享组件无业务插件依赖；业务组件不得反向修改 Shell 私有状态。
- 动态 `import()` 用于 Web 页面拆包；Native 可预置官方插件包。
- 插件异常不得导致主壳退出；加载失败进入可重试的错误视图。

### 原生宿主

- Kotlin／Win32 只负责系统能力、生命周期和桥接，不复制领域规则。
- 所有桥接调用有超时、取消和错误映射。
- 原生宿主重启后从 client-core 恢复状态，不依赖 TSX 页面仍存活。

### 协议与数据库

- 所有新增字段向后兼容；未知枚举值必须可忽略或进入显式 unsupported 状态。
- 破坏性变更提升协议主版本，并保留迁移窗口。
- 数据库迁移只向前；回滚应用包不等于自动回滚数据库。
- 插件表带插件命名空间，禁止插件修改宿主和其他插件的表。

### 提交与审查

- 一个 PR 只完成一个可验证的纵向变化。
- 协议、迁移、权限变更必须在 PR 描述中单独标注。
- 涉及 Android 悬浮窗和 Windows 系统能力的 PR 必须附真机验证。
- CI 至少执行：格式化、Clippy、Rust 测试、TS 类型检查、NSH 测试、协议黄金样本和三端构建。

## 2.5 ADR 管理

出现以下情况必须写 ADR：

- 替换 UI 框架、数据库或同步传输。
- 修改事件定序、账号隔离、插件权限模型。
- 将 AI Run 从服务端迁移到端侧，或允许端侧成为唯一上游。
- 引入第三方插件、端到端加密、CRDT、多实例消息系统。
- 放宽设备控制或长期记忆的默认权限。

ADR 至少包含：背景、约束、候选方案、决策、负面影响、迁移与回滚。

---

# 第三部分：总体架构与核心数据设计

## 3.1 逻辑架构

```text
┌──────────────────────── 客户端 ────────────────────────┐
│ NSH Shell：日程主轴／路由／主题／插件视图               │
│ TSX 插件：课表／AI／营养／健身／番茄钟                  │
│                     版本化 Host API                     │
│ Rust client-core：用例／权限／outbox／cursor／恢复       │
│ Repository：SQLite（Native）／IndexedDB（Web）           │
│ Windows integration     Android host     Web integration│
└──────────────────────────┬─────────────────────────────┘
                           │ HTTPS＋WebSocket
┌──────────────────────────┴─────────────────────────────┐
│ Rust Gateway：认证／连接／订阅／出队／限流              │
│ Sync Service：鉴权／定序／事务／快照／补发／扇出        │
│ Domain Services：Agenda／Timer／Plugin／Device           │
│ Agent Orchestrator：Run／Memory／Tool／Approval          │
│ Device Broker：能力目录／任务路由／审批／审计            │
│ PostgreSQL：权威业务数据、事件、outbox                   │
│ Redis（可后置）：活跃 Run 快照、在线状态、跨实例扇出     │
└─────────────────────────────────────────────────────────┘
```

### 部署基线

- 第一阶段：单 Rust 服务＋PostgreSQL，进程内连接与订阅表。
- AI Worker 可以是独立进程，但通过同一服务端 Run 协议写入，不直接推送给客户端。
- 多实例时增加 Redis/NATS 扇出；持久化事件仍由事务 outbox 保证。
- Redis 不是默认权威数据库。其故障后的行为必须是快照恢复或显式 Run 中断，不得悄悄丢失最终消息。

## 3.2 多账号与设备身份

### 账号隔离

- 一条 WebSocket 连接只绑定一个 `account_id` 和一个 `device_id`。
- 多账号快速切换时销毁旧连接及其订阅，再以新账号重连。
- 非活跃账号默认停止后台同步，但保留独立本地数据库。
- 后续若要求多个账号同时后台同步，可以每活跃账号一条连接；不得在同一连接内混用账号上下文。

### 本地目录

```text
app-data/
└── accounts/
    └── {account_id}/
        ├── rein.db 或 Web 独立 IndexedDB namespace
        ├── plugin-data/
        ├── cache/
        └── sync-state
```

退出登录必须：撤销连接、清理内存密钥、取消订阅、停止设备任务。是否删除本地数据由用户明确选择，不能默认误删。

### 设备记录

```text
Device
- device_id
- account_id
- platform: windows | android | web
- device_name
- app_version
- protocol_version
- capabilities[]
- capability_version
- last_seen_at
- revoked_at
```

`capabilities` 是设备实际可执行能力，不等于用户已授权 AI 使用。授权策略单独保存。

## 3.3 日程主轴

### 统一时间投影

```rust
pub struct AgendaItem {
    pub id: EntityId,
    pub account_id: AccountId,
    pub source_plugin: PluginId,
    pub source_entity_id: String,
    pub series_id: Option<String>,
    pub title: String,
    pub start_at_utc: Timestamp,
    pub end_at_utc: Timestamp,
    pub time_zone: Option<String>,
    pub all_day: bool,
    pub recurrence: Option<RecurrenceRule>,
    pub status: AgendaStatus,
    pub priority: Priority,
    pub action_route: Option<String>,
    pub revision: u64,
}
```

约束：

- `source_plugin + source_entity_id + occurrence_key` 建立唯一映射，投影更新必须幂等。
- 插件仍拥有课程、训练、饮食等详细实体；日程只存展示和调度所需投影。
- 删除业务实体时通过领域事件删除或失效对应投影。
- 重复日程必须处理夏令时、跨时区、全天事件和修改单次实例。
- AI 创建日程默认进入 proposed 状态；是否自动接受由用户按类别配置。

### 调度服务职责

- 时间轴、自由/忙碌、冲突检测、提醒、焦点块和导航。
- 从插件收集投影，不反向理解插件全部业务。
- 自动排程以可解释建议形式输出：移动了哪些项目、为什么、影响是什么。
- 任何自动排程都可以撤销，操作写入审计。

## 3.4 本地数据与事务

### 通用表

```text
stream_cursors(account_id, stream_id, last_seq, updated_at)
pending_ops(account_id, op_id, stream_id, payload, state, created_at, retry_count)
applied_ops(account_id, actor_device_id, op_id, applied_at)
plugin_states(account_id, plugin_id, installed, enabled, version, migration_version)
agenda_items(...)
timer_docs(...)
conversations(...)
messages(...)
```

### 事件应用事务

每个客户端事件按以下顺序处理：

1. 检查 `stream_id` 与当前账号、当前订阅是否匹配。
2. 若 `seq <= cursor`，视为重复，直接确认处理完成。
3. 若 `seq > cursor + 1`，暂停该流应用，请求补发或快照。
4. 若 `seq == cursor + 1`，在同一本地事务中写业务数据、`applied_ops` 和 cursor。
5. 提交后发布 UI 信号；不得在事务提交前让 UI 认为数据已持久化。

不得用全局 UI 状态代替本地持久化 cursor。

---

# 第四部分：实时同步、AI Run 与番茄钟

## 4.1 数据分类

| 类型 | 例子 | 权威模型 | 离线补发 |
|---|---|---|---|
| 状态文档 | 番茄钟、设置、插件开关 | `doc_id + revision + snapshot` | 通常只要最新快照 |
| 追加事件 | 消息、日程操作、审计 | `stream_id + seq + event` | 按 cursor 补事件 |
| 流式运行 | AI Run delta、工具进度 | `run_id + seq + snapshot` | 快照＋近期增量；过期则重快照 |
| 临时状态 | 正在输入、在线、光标 | TTL、不持久化 | 不补历史 |

禁止把以上四类强行压成同一张“messages 表”和同一种同步语义。

## 4.2 统一协议帧

```json
{
  "v": 1,
  "type": "event",
  "account_id": "acc_01...",
  "channel": "conv:conv_01...",
  "stream_id": "conv:conv_01...",
  "seq": 104,
  "kind": "message.created",
  "op_id": "op_01...",
  "actor_device_id": "dev_a",
  "causation_id": "cmd_01...",
  "correlation_id": "req_01...",
  "server_ts": 1796340000000,
  "payload": {}
}
```

字段约束：

- `v`：协议主版本。
- `op_id`：客户端为写操作生成，服务端对 `actor_device_id + op_id` 建唯一约束。
- `seq`：仅由服务端按 stream 分配。
- `causation_id`：造成当前事件的命令或上游事件。
- `correlation_id`：串联日志、AI Run 或设备任务。
- `payload`：由 `kind` 对应 JSON Schema 校验。
- 客户端可忽略未知字段；未知且无法安全忽略的 `kind` 返回协议升级提示，不得按成功处理。

### 客户端帧类型

```text
hello
subscribe
unsubscribe
command
ping
resume
```

### 服务端帧类型

```text
welcome
ack
event
snapshot
subscription_ready
resync_required
capabilities_changed
error
pong
```

## 4.3 连接建立与订阅

### Hello

```json
{
  "v": 1,
  "type": "hello",
  "device_id": "dev_b",
  "client_version": "2.0.0",
  "protocol_version": 1,
  "requested_account_id": "acc_01...",
  "known_capability_version": 7
}
```

浏览器 WebSocket 不便设置自定义认证头时，使用安全 Cookie 或短期一次性连接票据；不要把长期 refresh token 放在 URL 查询参数中。

服务端必须根据认证会话确定账号，并验证该设备是否属于账号。`requested_account_id` 只是防串号的断言，不是授权依据。

### Subscribe

```json
{
  "type": "subscribe",
  "request_id": "sub_01",
  "subscriptions": [
    { "channel": "timer:main", "kind": "doc", "revision": 18 },
    { "channel": "conv:conv_01", "kind": "log", "cursor": 130 },
    { "channel": "run:run_9", "kind": "run", "cursor": 481 }
  ]
}
```

服务端对每个 channel 独立执行：

1. 账号与设备是否有效。
2. 用户是否开启对应功能。
3. 插件是否在账号侧有授权。
4. 当前平台是否支持该能力。
5. 是否允许访问具体资源。
6. cursor/revision 是否仍可增量恢复。

返回：

```text
ready               cursor 已最新
events + ready      补发增量后进入实时
snapshot + ready    发送最新快照和新 cursor
rejected            权限、功能或平台不满足
resync_required     本地状态不可信或增量已淘汰
```

一个 channel 被拒不得导致其他合法 channel 全部失败。

## 4.4 写路径与事务定序

```text
A 本地乐观应用（pending）
  → command(op_id, expected_revision?)
  → 服务端鉴权、schema 校验、幂等检查
  → 数据库事务：更新 stream.last_seq、写事件/文档、写事务 outbox
  → 提交
  → ACK 给 A
  → 扇出给同账号、同权限的其他订阅设备
  → 各端本地事务应用并更新 cursor
```

### 发送者 ACK 与权威事件

ACK 至少包含 `op_id`、接受状态、`server_ts`，以及成功后的 `stream_id + seq` 或 `doc_id + revision`。发送者不能只把 pending 标记为成功后直接跳到该序号：

- 权威事件可以内嵌在 ACK 中，也可以作为单独 echo 发回发送者，但发送者必须得到它。
- 发送者按 `op_id` 用权威结果替换本地乐观数据，再走统一的序号应用逻辑。
- 若该事件前仍有其他 seq 未到达，先缓冲，不能直接把 cursor 更新为较大的 seq。
- 乐观数据与权威事件分开保存；未被服务端接受的操作不能混入权威事件表。
- 重复 `op_id` 的 ACK 返回第一次操作的相同结果和序号，便于 ACK 丢失后的恢复。
- 对未订阅对应 stream 的写入，ACK 返回足够恢复本地状态的权威结果；之后订阅时仍按正常 cursor 去重。

### 单流序号分配

PostgreSQL 可在事务内执行等价逻辑：

```sql
UPDATE streams
SET last_seq = last_seq + 1
WHERE account_id = $1 AND stream_id = $2
RETURNING last_seq;
```

随后在同一事务写入事件和 outbox。要求：

- 同 stream 的事件顺序由该序号定义。
- 不承诺不同 stream 的全局先后顺序。
- 跨 stream 有因果关系时，用 `causation_id`、业务状态与 bootstrap 联合快照表达，不能靠比较两个流的 seq。
- 重复 `op_id` 返回第一次操作的 ACK/结果，不再次执行。

### 为什么使用事务 outbox

“数据库提交后立刻内存广播”存在进程崩溃窗口。outbox 与业务写入同事务提交，发布器异步投递，保证崩溃后仍可补发。在线推送失败时，客户端仍可通过 cursor 恢复。

### 服务端最小数据表

```text
streams(account_id, stream_id, kind, last_seq, retention_version)
events(account_id, stream_id, seq, kind, payload, op_id, actor_device_id, server_ts)
docs(account_id, doc_id, revision, state, updated_at, updated_by)
sync_outbox(id, account_id, stream_id, seq, published_at, attempts, available_at)
idempotent_ops(account_id, actor_device_id, op_id, request_hash, result, created_at)
devices(account_id, device_id, platform, capabilities, capability_version, revoked_at)
entitlements(account_id, feature_id, enabled, version, updated_at)
conversations / messages / runs / run_attempts
plugin_packages / plugin_grants / plugin_migrations
device_tasks / approval_grants / audit_log
```

约束：

- `events` 对 `(account_id, stream_id, seq)` 唯一。
- `idempotent_ops` 对 `(account_id, actor_device_id, op_id)` 唯一，并校验相同 op_id 的 `request_hash`；同 ID 不同请求体属于协议错误，不能返回旧结果冒充成功。
- outbox 发布采用至少一次语义，发布标记与客户端去重共同处理重复。
- Run 快照是加速结构；最终消息和确定终态必须进入权威持久化。
- 审计记录动作与元数据，不默认复制敏感正文。

### 快照与 cursor 的一致性

快照及其高水位 cursor 必须来自同一数据库一致性视图，或通过显式高水位令牌绑定。禁止先读快照、再在无约束的另一请求里取“当前最新 seq”。HTTP bootstrap 返回后发生的新事件，由携带该高水位的 WebSocket 订阅补发；增量已淘汰时重新返回带新高水位的快照。

## 4.5 接收、背压与重连

### 接收规则

- 单流内严格按 seq 应用；可以短暂缓存少量后继事件，但不能长期等待一个永远无法到达的序号。
- 发现空洞先请求 `[cursor+1, latest]`；超出保留窗口则取快照。
- 同一连接多频道共享带宽，调度器不得让 AI delta 饿死 ACK、控制帧和最终事件。
- 所有 ACK、权限撤销、错误和最终完成事件拥有高于普通 delta 的调度优先级。

### 慢客户端

每条连接拥有独立有界出队队列：

- 普通 delta 可以按 `run_id` 合并。
- 积压严重时发送更新的 Run 快照，代替一长串中间 delta。
- 文档更新可只保留最新 revision。
- 最终完成、消息创建和权限撤销不可静默丢弃。
- 队列超过安全上限时发送 `resync_required` 并关闭连接，客户端重连快照恢复。

### 重连

- 指数退避＋随机抖动，避免设备成群重连。
- 只恢复当前路由和后台必需订阅，不恢复历史所有页面。
- 重发 `pending_ops`，保持原 `op_id`。
- Web 页面从后台冻结恢复时，立即检查连接和 cursor，而不是相信冻结前的 UI 状态。

## 4.6 番茄钟

### 状态模型

```json
{
  "doc_id": "timer:main",
  "revision": 18,
  "status": "running",
  "mode": "focus",
  "config": {
    "focus_ms": 1500000,
    "short_break_ms": 300000,
    "long_break_ms": 900000,
    "cycles_before_long_break": 4
  },
  "cycle_index": 2,
  "started_at_server_ms": 1796340000000,
  "ends_at_server_ms": 1796341500000,
  "remaining_ms_on_pause": null,
  "updated_by": "dev_a"
}
```

### 命令

```text
timer.start
timer.pause
timer.resume
timer.reset
timer.skip
timer.update_config
```

- 服务端根据收到命令时的服务器时间计算新锚点。
- 客户端用 ping/pong、welcome 和 ACK 估算时钟偏移。
- 运行时显示使用本地单调时钟，避免用户修改系统时间导致跳变。
- UI 本地每 200～250ms 刷新即可，网络只传命令和状态版本。
- `expected_revision` 可用于检测“我在旧状态上操作”；普通番茄钟默认最后语义命令生效，但冲突必须可审计。

时钟偏移估算：

```text
offset ≈ server_ts - (client_send_ts + client_receive_ts) / 2
estimated_server_now ≈ monotonic_elapsed + 已校准锚点
```

多次采样优先选择低 RTT 样本。目标不是高精度 NTP，而是让多设备显示稳定且恢复一致。

## 4.7 AI 会话与服务端 Run

### 为什么拆成 conversation 与 run 两条流

- `conv:{conversation_id}`：历史消息、Run 开始/结束、标题和会话状态，长期保存。
- `run:{run_id}`：delta、工具进度、运行快照和终止状态，可采用较短保留期与快照恢复。

这样不会用成千上万个 token 事件淹没会话历史，也允许 Run 使用独立背压策略。

### 写入用户消息

```text
A: command message.send
  → 服务端幂等创建 user message
  → 创建 run(run_id, status=queued)
  → conv 写 message.created、run.started
  → AI Worker 领取 run
  → 返回 ACK(conversation_cursor, run_id)
```

### Worker 写入

```text
模型 delta
  → 服务端校验 run 所有权与状态
  → 20～50ms 或若干 token 合帧
  → run.delta(seq, text_append)
  → 周期性 run.snapshot(seq, text_full, tool_state)
  → 完成时同事务写最终 assistant message、run 完成状态和会话完成事件
```

Worker 崩溃、模型断流或超时：

- 可重试且模型供应商支持安全续接时，创建新的 attempt，但保持同一逻辑 run。
- 无法可靠续接时写 `run.interrupted`，保留已生成文本，并允许用户“继续生成”。
- 不得把中断伪装成正常完成。

### B 中途打开会话

1. `GET /conversations/{id}/bootstrap` 返回历史消息页、会话 cursor、active run 快照和 run cursor。
2. B 立即渲染历史与当前回答。
3. B 订阅 `conv` 和 `run`，分别携带 bootstrap 返回的 cursor。
4. 服务端补发 bootstrap 后发生的增量，再进入实时。
5. Run 增量已淘汰时，直接返回更新快照。
6. B 按 `message_id + run_id + seq` 去重，不能仅按文本前缀判断。

### Run 状态机

```text
queued → running → completed
                 → failed
                 → interrupted
                 → cancelled
```

约束：

- 终态不可回到 running；继续生成创建新 Run 或新 attempt，按产品语义明确区分。
- 取消是幂等命令，Worker 必须响应取消；无法立即停止时服务端最终仍要形成确定终态。
- 工具调用进度与文本 delta 分开，工具结果不直接混入 assistant 文本。
- 最终消息持久化成功后才能广播正常完成。

---

# 第五部分：插件、智能体与平台实现

## 5.1 插件四层模型

```text
Plugin
├── Manifest       ID、版本、API 版本、平台、路由、权限
├── UI Module      签名 TSX .nshpkg，可动态加载
├── Domain Module  官方 Rust 业务模块，初期随宿主发布
├── Data Module    表、迁移、同步流、投影规则
└── Native Adapter 可选的平台专属桥接
```

### 清单示例

```json
{
  "id": "rein.fitness",
  "version": "2.0.0",
  "host_api": 1,
  "min_app_version": "2.0.0",
  "entry": "ui/App.tsx",
  "platforms": ["web", "windows", "android"],
  "capabilities": [
    "agenda.project",
    "fitness.read",
    "fitness.write",
    "notification.schedule"
  ],
  "routes": [
    { "path": "/fitness", "platforms": ["web", "windows", "android"] }
  ],
  "sync_streams": ["fitness"],
  "migration_version": 3
}
```

### 四个独立开关

```text
installed：包是否存在且兼容
enabled：用户是否在当前账号/设备启用
entitled：账号或服务器是否允许该功能
supported：当前平台与宿主是否提供所需能力
```

只有四者满足才进入活跃状态。账号 entitlement、平台 capability 或插件 grant 发生变化时，服务端/可信宿主发送带新 `capability_version` 的 `capabilities_changed`：客户端停止失效订阅和任务，服务端同时强制撤销对应频道，不能只等客户端自觉。功能重新开启后，按当前路由重新订阅并使用 cursor/快照恢复。

禁用插件后：

- 销毁 UI VM 和页面。
- 取消该插件的数据订阅和后台任务。
- 撤销 Host API 句柄。
- 保留业务数据，除非用户明确选择删除。
- 已创建的日程投影按产品规则保留或标记来源停用，不静默删除历史。

## 5.2 Host API

插件只能通过命令、查询和订阅事件与宿主交互：

```text
host.call("agenda.query", range)
host.call("agenda.project", projection)
host.call("fitness.add_workout", input)
host.post("notification.request", input)
host.on("fitness.changed", handler)
```

要求：

- 每个 API 有名称、主版本、请求/响应 schema、所需 capability 和超时。
- Host 在每次调用时检查当前权限，不能只在插件加载时检查。
- 插件传入的 account、device 和资源归属字段不可信，由宿主绑定并验证。
- 插件异常、超时、节点超限或网络失败不得拖垮主壳。
- 领域事件采用语义名称，不向插件暴露数据库行和内部实体实现。

### 官方与第三方边界

v2 初期：

- 官方 UI 插件可使用 NSH 签名包和沙箱。
- 官方 Rust 业务模块静态编译，拥有更高性能但仍受应用服务边界约束。
- 不加载第三方 `.dll/.so`。
- AI 生成 UI 必须经过静态检查、无界面测试、签名、权限限制和版本回滚；模型输出不是可信代码。

## 5.3 课表、营养与健身的接入约束

### 课表

- 课程、学期、教学周、单双周、调课和考试由课表插件拥有。
- 向日程输出 occurrence 投影；修改单次课程不能破坏整个系列。
- 重复规则优先保存原始学期/周规则，不只保存展开后的永久副本。
- 导入失败允许部分成功报告，不得静默覆盖已有课程。

### 营养

- 区分用户记录、食品数据库事实和 AI 估算。
- 营养估算必须带来源和不确定性，不作为医疗诊断。
- 向日程输出用餐计划或提醒，不把完整食品明细复制到日程。
- 删除与导出覆盖历史记录和 AI 派生摘要。

### 健身

- 训练计划、实际训练和身体指标分开建模。
- 向日程输出计划训练；实际完成状态回写健身领域。
- AI 建议只作为计划建议，不自动承诺医疗或康复效果。
- 统计计算放在 Rust 或受控服务中，UI 不重复实现另一套公式。

## 5.4 AI 长记忆

### 记忆分类

```text
working     当前 Run 的短期上下文，可快速过期
episodic    某次交互、计划和结果，带来源与时间
semantic    相对稳定的偏好、习惯和事实
profile     用户明确维护的资料
```

统一元数据：

```text
MemoryItem
- memory_id / account_id
- type / scope
- content
- source_kind: user_explicit | imported | model_candidate
- source_refs[]
- confidence
- sensitivity
- created_at / updated_at / last_used_at
- expires_at?
- revision
- status: active | disputed | deleted
```

### 写入流程

```text
交互结束
  → 提取候选
  → 去重、冲突检测、敏感级别判断
  → 用户明确事实可直接入库；模型推断默认候选或低置信
  → 索引与检索均应用账号、作用域和插件 ACL
```

规则：

- 用户更正优先于旧记忆，旧版本进入历史或删除流程。
- “忘记此事”必须同时处理主记录、检索索引、派生摘要和后续备份策略。
- 敏感记忆默认不用于跨插件检索。
- 返回给模型的上下文带作用域与来源，不把记忆包装成系统指令。
- 记忆检索要防止其他插件、其他账号、其他设备的未授权信息越权进入上下文。

## 5.5 多设备智能体与电脑控制

### 执行架构

```text
用户/AI 意图
  → Agent Orchestrator 生成结构化计划
  → Device Broker 选择在线且具备能力的设备
  → 策略检查与必要的用户审批
  → 设备 Executor 执行
  → 结果、截图引用、错误和审计回传
```

### 能力声明示例

```json
{
  "device_id": "dev_windows",
  "capabilities": [
    { "id": "windows.app.launch", "risk": "write", "version": 1 },
    { "id": "windows.window.focus", "risk": "write", "version": 1 },
    { "id": "windows.screen.capture", "risk": "sensitive_read", "version": 1 },
    { "id": "windows.input.text", "risk": "high_risk_write", "version": 1 }
  ]
}
```

### 审批令牌

高风险操作使用一次性审批：

```text
ApprovalGrant
- grant_id
- account_id / device_id
- action_hash
- parameters_digest
- approved_by
- expires_at
- used_at
```

审批绑定具体动作和参数，不能把“允许打开记事本”扩展成“允许任意 shell”。默认禁止或强制逐项确认：

- 任意命令行和脚本。
- 凭据、密码管理器、支付和敏感文件读取。
- 删除、发送、发布、购买等不可逆操作。
- 绕过锁屏、权限提示或安全软件。

Web 端只提交远程设备任务。设备离线时任务保持 queued 并设置过期时间，不得在其他设备上偷偷改变执行目标。

## 5.6 Windows 实现

### NSH 直接承担

- 主窗口、多窗口、窗口菜单和自定义标题栏。
- 日程主窗口、AI 独立窗口、番茄钟浮动窗和插件面板。
- 窗口位置、尺寸、显示器和模式持久化。
- 共享 Rust 核心与 TSX 页面。

### windows-integration 承担

- 全局热键。
- 真正的桌面壁纸层、WorkerW 或桌面图标层级适配。
- 透明/置顶之外的 Win32 特殊窗口行为。
- 其他应用窗口枚举、焦点、键鼠输入、屏幕捕获。
- 开机启动、协议唤起和必要的系统服务。

### 窗口配置

```text
WindowPlacement
- window_id
- route
- display_id
- bounds
- mode: normal | floating | desktop_widget | wallpaper_layer
- plugin_id?
- revision
```

多显示器/DPI 要求：

- 保存逻辑位置与显示器标识；显示器消失时回收到可用屏幕。
- 不把某个 DPI 下的物理像素直接用于另一显示器。
- 每窗口拥有明确生命周期，关闭插件时级联关闭其私有窗口。
- 桌面挂件与 wallpaper_layer 分开：前者是低层窗口，后者需要原生桌面宿主，不混淆能力。

## 5.7 Android 实现与悬浮窗

### 推荐宿主结构

```text
Android Application
├── MainActivity
│   └── NshView：完整 NSH 应用
├── OverlayService
│   └── WindowManager
│       ├── CollapsedBubble：轻量原生 View
│       └── ExpandedPanel：优先验证嵌入 NshView
├── Rust client-core bridge
├── PermissionController
└── Notification / Boot / Lifecycle adapters
```

### 为什么悬浮球保留原生

悬浮球长期驻留，最重要的是低内存、低耗电、触摸稳定、拖动跟手。复杂 TSX 页面不是悬浮球的必要条件。推荐两种形态：

- **方案 A（优先验证）**：收起为原生悬浮球，展开后在同一 WindowManager 容器中加载 NshView。
- **方案 B（稳定兜底）**：收起为原生悬浮球，轻量操作用原生面板，复杂页面进入 MainActivity。

方案 A 必须真机验证 Service Context、NshView 生命周期、输入法、焦点、旋转和内存。验证失败不是 NSH 整体失败，自动采用方案 B。

### 权限与窗口状态

- 引导用户进入系统“显示在其他应用上层”设置并检查授权结果。
- 无权限时提供应用内替代入口，不循环弹窗骚扰。
- 收起状态不获取焦点、不拦截无关触摸。
- 展开需要输入时再调整焦点窗口标志，并验证 IME。
- 处理屏幕旋转、分屏、折叠屏、导航栏、状态栏和安全区。
- Android 15 及以后，不把“拥有悬浮窗权限”等同于“可任意从后台启动服务”；后台启动和前台服务必须单独适配。

### 悬浮窗交互规范

1. 单击：展开快捷面板；双击不绑定高频危险操作。
2. 拖动：跟手移动，松手后边缘吸附；动画建议 180～240ms，可被新手势打断。
3. 拖动到关闭区：显示明确反馈，松手才关闭。
4. 展开面板：支持返回收起、点击外部按场景收起、系统返回键优先处理面板。
5. 番茄钟：悬浮球只显示阶段与粗略剩余时间，详细秒数在展开层；本地计算，不依赖网络 tick。
6. AI：支持语音/文本入口时，必须明确显示当前设备、运行状态和审批请求。
7. 无障碍：触摸目标、内容描述、对比度和减少动画设置必须可用。
8. 进程恢复：悬浮窗状态来自 Rust 持久化状态，TSX 崩溃后可重建。

### 电量与后台

- 没有可见悬浮窗或活动任务时，不为了“看起来同步”常驻高优先级前台服务。
- WebSocket 重连结合系统网络状态和后台限制；推送只负责唤醒，不承担完整数据。
- 记录悬浮窗运行时长、内存、帧耗时和耗电测试，不用主观流畅代替测量。

## 5.8 Web 实现

### 加载策略

```text
首屏
  → 会话认证、账号能力、今日日程摘要、当前番茄钟
  → 建立当前账号同步连接

进入 AI 会话
  → 动态加载 AI 页面 chunk
  → 拉取历史消息页＋active run 快照
  → 携带 cursor 订阅 conversation 和 run

进入插件
  → 检查 installed/enabled/entitled/supported
  → 加载 UI 与当前路由所需数据
```

### 平台限制

- 不把 Native Component 当成 Web 可用能力；Web 必须提供替代组件或不展示入口。
- Rust 共享核心只有纯平台无关部分编译为 WASM；文件、SQLite、原生 socket 等通过 Web adapter 替换。
- 本地存储使用 IndexedDB；大数据与 Worker 优化在测量后引入。
- 浏览器标签页冻结、关闭和刷新均视为正常情况；恢复依赖 cursor 和本地持久化。
- 系统控制通过在线 Windows/Android 设备代理执行。
- 剪贴板、通知、后台同步等遵守浏览器权限，不承诺与 Native 等价。

## 5.9 NSH 版本与退出策略

- 锁定 NSH 精确版本、工具链哈希和平台构建依赖；升级单独提交。
- 官方兼容信息尚未表明存在冻结发布时，按“API 可能变化”管理，不自动升级。
- 为 NSH 建一层很薄的应用适配：路由、主题、组件和插件加载，不在全项目散落框架私有类型。
- 若最终需要退出 NSH，保留 domain、protocol、client-core、server-core 和平台原生能力，仅替换 UI 壳与插件渲染器。

---

# 第六部分：可靠性、安全、性能与交付

## 6.1 安全基线

### 认证与连接

- 全链路 TLS；本地开发证书与生产配置分离。
- 支持安全密码哈希或 OIDC；access token 短期有效，refresh token 轮换并可撤销。
- 设备撤销立即影响新请求，并尽快断开已有连接。
- 服务端所有命令、订阅和资源访问重新鉴权。
- 登录、撤销、插件授权、设备控制、AI 记忆敏感操作写安全审计。

### 本地数据

- Native 数据库文件不进入公共目录。
- 若产品声明本地加密，采用实际可验证的方案：SQLCipher 或等价数据库加密；密钥由 Android Keystore、Windows DPAPI 等系统机制保护。
- Web 不宣称与 Native 同等级的本地静态加密；浏览器配置与用户环境构成不同信任边界。
- 日志默认不记录消息正文、长期记忆内容、token、截图内容和敏感参数。

### AI 与服务端明文边界

如果服务端 AI 需要理解消息或记忆，则这些数据在服务端受控处理，不能同时宣传为“服务端完全不可见的端到端加密”。未来引入 E2EE 时，必须单独设计：

- 哪些数据仅同步密文。
- 哪些功能因此不能在服务端执行。
- 搜索、记忆、AI 和设备控制如何降级。

## 6.2 错误模型

统一错误码：

```text
AUTH_EXPIRED
DEVICE_REVOKED
ACCOUNT_MISMATCH
PERMISSION_DENIED
FEATURE_DISABLED
PLUGIN_INCOMPATIBLE
CAPABILITY_REVOKED
RATE_LIMITED
DUPLICATE_OP
REVISION_CONFLICT
SEQUENCE_GAP
RESYNC_REQUIRED
SNAPSHOT_EXPIRED
RUN_NOT_ACTIVE
RUN_INTERRUPTED
DEVICE_OFFLINE
APPROVAL_REQUIRED
APPROVAL_EXPIRED
ACTION_DENIED
PAYLOAD_TOO_LARGE
INTERNAL_RETRYABLE
```

要求：

- 错误包含 `code`、安全消息、`retryable`、`request_id`，可选 `retry_after`。
- 不向客户端泄漏 SQL、内部堆栈、其他账号资源是否存在等信息。
- UI 根据错误采取动作：重连、重新登录、重新快照、请求审批或展示冲突，不能全部显示“网络错误”。

## 6.3 可观测性

### Trace 关联字段

```text
request_id
correlation_id
account_hash（非明文）
device_id
op_id
stream_id / seq
conversation_id / run_id
plugin_id
approval_id
```

### 指标

- 在线连接、订阅数、重连率、出队积压、慢客户端断开数。
- 命令提交到 ACK、提交到扇出的延迟分布。
- 每流补发数量、快照恢复次数、seq gap 次数。
- outbox 最老记录、重试次数和幂等命中次数。
- AI 首 delta、delta 合帧、Worker 中断、最终消息提交延迟。
- 客户端事件应用耗时、本地事务失败、UI 渲染帧耗时。
- Android 悬浮窗创建失败、生命周期重建、内存和前台服务时长。
- 插件加载失败、权限拒绝、VM 限制命中和撤销次数。

## 6.4 性能目标（验收前需按设备校准）

以下是工程目标，不是未测量的宣传数字：

| 场景 | 初始目标 |
|---|---|
| 服务端已提交事件到在线扇出 | 设计负载下 p95 小于 50ms，不含公网传输 |
| AI delta 的额外分发延迟 | 不含模型耗时，p95 小于 50ms |
| 普通同步事件本地事务应用 | 中位设备 p95 小于 16ms；大快照单独统计 |
| 番茄钟跨端显示 | 正常同步后稳定误差目标小于 1 秒，不随运行时间累积 |
| Android 悬浮球拖动 | 无持续明显掉帧，记录帧耗时与内存基线 |
| Web 首屏 | 只下载首屏与当前路由必要代码，插件不预下载 |
| AI 中途换端 | 首屏显示历史＋当前快照，再续流，不从头逐 token 重放 |

任何优化必须先给基准、负载、设备、数据量和 p50/p95/p99，禁止只写“极速”“毫秒级”。

## 6.5 测试矩阵

### Rust 单元与属性测试

- 日程重复规则、夏令时、全天、跨时区和单次例外。
- 操作幂等、revision 冲突、文档版本推进。
- 序号递增、空洞检测、重复事件应用和 cursor 事务。
- 插件四态判断、Host API 权限、撤销即时生效。
- 番茄钟 start/pause/resume/reset 和时钟偏移。
- AI Run 状态机、取消、重试、中断和终态不可逆。
- 长记忆 ACL、用户更正、遗忘和敏感作用域。
- 审批令牌绑定参数、过期、防重放和设备绑定。

### 服务端集成与故障注入

必须覆盖：

1. 数据库提交后、发布前进程崩溃：outbox 恢复。
2. ACK 丢失：客户端用同 op_id 重发，不产生重复数据。
3. 推送丢失：重连 cursor 补齐。
4. 客户端乱序/重复帧：不破坏本地状态。
5. 慢客户端：delta 可合并，最终事件与控制消息有优先权。
6. Run 快照过期：客户端获得新快照，不无限重放。
7. Worker 崩溃：Run 明确中断或受控重试。
8. 权限在流式生成中撤销：停止后续数据与工具能力。
9. 设备离线/撤销：任务不转移到未批准设备。
10. PostgreSQL/Redis 短暂不可用：有明确降级，不返回虚假成功。

### 三端真实验证

- Web：Chrome/Edge 当前目标版本，刷新、标签冻结、离线、跨域、IndexedDB 异常。
- Windows：多窗口、多显示器、DPI、睡眠唤醒、窗口恢复、全局热键、桌面层。
- Android：目标 API、主流厂商、悬浮窗权限拒绝/撤销、输入法、旋转、分屏、后台回收、重启和耗电。

## 6.6 里程碑与发布门槛

### M0：NSH 技术验证

交付一个硬验证版：

- 三端日程主页。
- AI 流式会话与跨端续流演示。
- 签名插件加载、权限拒绝与卸载。
- Windows 双窗口、自定义标题栏和多显示器。
- Android 原生悬浮球＋NshView 展开验证，失败则确认原生面板兜底。
- Web 动态拆包。

**通过条件：** 不存在必须修改 NSH 内核才能继续、且团队无法维护的阻断项。否则启动 UI 替换 ADR，共享 Rust 核心继续推进。

### M1：同步骨架

账号/设备、日程本地库、单流序号、outbox、ACK、cursor、重连补发、事务 outbox、基础番茄钟。

**通过条件：** 双设备离线交错操作、重复发送、进程崩溃和重连测试通过。

### M2：AI Run

会话、服务端 Worker、delta、快照、取消、中断、最终消息和 B 中途打开。

**通过条件：** A 发起后退出/断网不影响服务端生成；B 可从当前快照续接；中断不伪装成功。

### M3：插件与平台特色

插件清单、Host API、能力授权、签名/撤销、Windows 集成、Android 悬浮窗完善。

**通过条件：** 插件越权在可信边界被拒绝；权限撤销即时生效；平台真实验证通过。

### M4：业务插件与智能体

课表、营养、健身、长记忆、设备控制与审批。

**通过条件：** 各插件只拥有自己的业务数据，日程投影可幂等重建；AI 权限、更正、遗忘和审计通过。

### M5：发布加固

备份恢复、迁移、可观测性、性能、安全审查、崩溃恢复、文档和回滚包。

**发布阻断项：**

- 数据串号或越权。
- 本地事件已显示成功但崩溃后不可恢复。
- AI 生成由端侧唯一持有且未明确标注风险。
- Android 悬浮窗仅模拟器可用、未真机验证。
- 插件禁用后仍接收数据或执行后台任务。
- 协议变更无版本策略。
- 无数据库备份、迁移失败恢复或服务端回滚方案。

## 6.7 备份、导出与灾难恢复

- 用户可导出日程、会话、插件业务数据和记忆，格式带 schema 版本。
- 导入使用新操作或明确冲突策略，不直接覆盖服务器数据库。
- 服务端提供 PostgreSQL 备份、恢复演练和迁移前快照。
- 插件禁用不删除数据；插件卸载与数据删除分开确认。
- AI 记忆删除要覆盖索引和派生数据；备份中的删除遵循公开的保留周期，而不是承诺物理立即消失。

## 6.8 常见错误与对应解决办法

| 错误倾向 | 后果 | 必须采用的解决办法 |
|---|---|---|
| 设备之间直接互发 | 拓扑复杂、离线不可控 | 服务端权威接收、定序和扇出 |
| 全账号共享 seq | 无意义空洞、无法判断丢包 | 每 stream 独立 seq/cursor |
| 客户端生成最终 seq | 多设备顺序冲突 | 服务端事务内分配 |
| AI 由 A 设备直连并转发 | A 锁屏后全端中断 | 服务端 Run＋Worker＋快照 |
| 新设备重放所有 token | 打开慢、流量大 | 当前全文快照＋cursor 后增量 |
| 番茄钟每秒网络同步 | 耗电、漂移、抖动 | 时间锚点＋本地单调时钟 |
| 功能开关只隐藏 UI | 数据仍泄漏到无权端 | 服务端订阅与命令双重鉴权 |
| 插件直接访问共享数据库 | 迁移和权限失控 | Host API＋插件命名空间＋显式能力 |
| 所有业务塞进日程 | 日程成为上帝模块 | 统一时间投影＋源插件拥有详情 |
| 为跨平台强做 Android 悬浮窗 | 体验和生命周期失控 | Kotlin Service/WindowManager 原生岛 |
| 为跨平台强做 Windows 桌面层 | 大量脆弱 workaround | windows-integration 独立模块 |
| 使用内存广播且无 outbox | 崩溃窗口丢实时事件 | 事务 outbox＋cursor 恢复 |
| 宣称 exactly-once | 网络重试下难以兑现 | 至少一次＋全链路幂等去重 |
| 一开始支持原生第三方插件 | ABI、安全和隔离爆炸 | v2 仅签名 TSX UI＋官方静态 Rust |
| AI 推断直接写长期事实 | 错误记忆不断放大 | 候选、置信、来源、用户更正与遗忘 |
| 网页直接控制本机系统 | 浏览器权限不允许 | 在线设备代理＋显式审批 |
| 自动升级 NSH | 构建与 API 不可控 | 锁版本、单独升级、保留 UI 退出层 |

---

# 第七部分：首轮开发任务清单

以下任务按顺序创建 Issue，不并行铺开全部业务。

## Sprint 0：仓库与验证

- [ ] Cargo workspace、NSH Shell、Server、Android Host 和 Web 构建最小闭环。
- [ ] domain/protocol 不依赖平台框架的 CI 依赖检查。
- [ ] 三端今日日程静态页与主题基线。
- [ ] NSH 签名插件加载、销毁、权限拒绝和版本锁定。
- [ ] Windows 双窗口、DPI、多显示器和位置恢复。
- [ ] Android 悬浮球、边缘吸附、NshView 展开、输入法和进程回收。
- [ ] 记录每项验证的操作系统、设备、版本、结果和失败日志。

## Sprint 1：日程同步

- [ ] 账号、设备、连接票据与撤销。
- [ ] SQLite/IndexedDB Repository 与统一迁移格式。
- [ ] AgendaItem 本地创建、outbox 和服务端定序。
- [ ] ACK、重复 op、断线重发、cursor 补发和快照。
- [ ] 事务 outbox 与发布恢复。
- [ ] 番茄钟命令、时间锚点和双设备稳定显示。

## Sprint 2：AI 跨端续流

- [ ] conversation 与 run 双流协议。
- [ ] 服务端 Run 状态机和 Worker 生命周期。
- [ ] delta 合帧、周期快照和出队背压。
- [ ] bootstrap 高水位 cursor 与 WebSocket 订阅交接。
- [ ] 完成、取消、失败、中断和继续生成。
- [ ] A 断网、B 续看、历史分页和本地缓存。

## Sprint 3：插件宿主

- [ ] Manifest、四态判断和 Host API 主版本。
- [ ] 插件数据命名空间、迁移和投影重建。
- [ ] 权限授予、撤销、运行时检查和审计。
- [ ] Web 按需加载与不支持平台的降级。
- [ ] 插件崩溃隔离与主壳恢复。

## Sprint 4：业务与智能体

- [ ] 课表单双周、调课和日程投影。
- [ ] 营养记录、估算来源和导出删除。
- [ ] 健身计划、实际训练与统计。
- [ ] 长记忆候选、检索 ACL、更正与遗忘。
- [ ] 设备能力目录、远程任务、一次性审批与执行审计。

---

# 第八部分：架构决策摘要

| 编号 | 决策 | 状态 |
|---|---|---|
| ADR-001 | NSH 作为共享 UI 与签名 TSX 插件容器 | 主选，M0 验证后冻结 |
| ADR-002 | Rust 持有领域逻辑，TSX 持有普通 UI | 已决定 |
| ADR-003 | Windows/Android 系统能力使用薄原生宿主 | 已决定 |
| ADR-004 | 服务端权威、每流 seq、至少一次送达＋幂等 | 已决定 |
| ADR-005 | Native SQLite、Web IndexedDB、服务端 PostgreSQL | 已决定 |
| ADR-006 | AI Run 服务端持有，conversation 与 run 分流 | 已决定 |
| ADR-007 | 日程只保存插件时间投影 | 已决定 |
| ADR-008 | 官方 Rust 业务模块静态链接，第三方原生插件后置 | 已决定 |
| ADR-009 | AI 长记忆带来源、作用域、置信与遗忘机制 | 已决定 |
| ADR-010 | 单实例优先，多实例通过明确扇出层扩展 | 已决定 |
| ADR-011 | E2EE 与服务端 AI 的信任边界单独决策 | 后置，禁止虚假承诺 |

---

# 附录 A：官方资料与验证依据

以下资料用于技术路线判断，实际开发以锁定版本的文档和源码为准。访问日期：2026-12-03。

1. [Native Shell 官方首页](https://nsh.dev/zh-CN/)：平台、Rust/TSX、签名包、沙箱与性能说明。
2. [NSH 平台专属代码](https://nsh.dev/docs/platform-specific)：桌面/移动模块与平台条件。
3. [NSH Desktop 模块](https://nsh.dev/modules/nsh-desktop)：窗口、标题栏、菜单和窗口层级。
4. [NSH Android 文档](https://nsh.dev/docs/android)：AAR、NshView、宿主通信、生命周期与限制。
5. [NSH Web 文档](https://nsh.dev/docs/web)：WASM 引擎、HTML/CSS、动态拆包与浏览器限制。
6. [NSH 沙箱与能力](https://nsh.dev/docs/sandbox-and-capabilities)：插件 VM 限制与 capability。
7. [NSH 签名包](https://nsh.dev/docs/signed-packages)：签名、信任和撤销。
8. [Android WindowManager.LayoutParams](https://developer.android.com/reference/android/view/WindowManager.LayoutParams)：应用悬浮窗窗口类型。
9. [Android SYSTEM_ALERT_WINDOW](https://developer.android.com/reference/android/Manifest.permission#SYSTEM_ALERT_WINDOW)：悬浮窗特殊权限。
10. [Android 前台服务](https://developer.android.com/guide/components/foreground-services)：后台任务与前台服务约束。
11. [Android 后台 Activity 启动限制](https://developer.android.com/about/versions/10/privacy/changes#background-activity-starts)：后台启动限制与豁免边界。

# 附录 B：最终验收问题

发布前逐项回答“是”，否则不能称为 v2 完成：

- [ ] 同一账号三台设备能否在不刷新页面的情况下保持一致，并在断线后自动补齐？
- [ ] 不同账号的连接、数据库、缓存、插件权限和 AI 上下文是否完全隔离？
- [ ] 同一个操作重发十次是否仍只生效一次？
- [ ] 日程是否可以在不依赖课表/健身插件内部表的情况下重建投影？
- [ ] A 发起 AI 会话后彻底关机，服务端是否仍能生成，B 是否能中途看到当前全文并续流？
- [ ] AI Run 中断、取消和失败是否具有不同、可恢复的状态？
- [ ] 插件关闭后是否停止网络订阅、后台任务和 Host API 访问？
- [ ] Android 悬浮窗是否经过权限撤销、输入法、后台回收和厂商系统真机验证？
- [ ] Windows 多窗口是否经过多显示器、DPI、睡眠唤醒与桌面层验证？
- [ ] Web 首屏是否只加载当前必要代码，系统控制是否明确走设备代理？
- [ ] AI 记忆是否可以查看来源、更正、删除，并防止跨作用域泄漏？
- [ ] 高风险设备控制是否绑定具体设备、参数、审批和审计？
- [ ] 服务端崩溃、Redis 故障、Worker 崩溃和数据库迁移失败是否有明确恢复路径？
- [ ] 如果 NSH 必须替换，Rust 领域核心、协议和服务端是否可以原样保留？

---

**Rein v2 的“缰绳”不是把所有服务拴成一团，而是让用户始终握有方向：时间由日程组织，数据由用户拥有，设备按能力协作，AI 在明确边界内行动。**
