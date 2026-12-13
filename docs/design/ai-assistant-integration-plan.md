# AI 助手接入方案（提案 v2，2026-12-13 评审后）

> 目标：把竞品那套"消息 / 连接器 / 记忆"里的**可用部分**接进 Rein，而不是把 Rein 改造成聊天应用。
> 依据：`docs/competitor/` 三篇拆解 + 本仓库现状（`crates/`、`apps/nsh-shell`、`apps/server`）。
> **施工顺序、每个切片的文件清单与验收命令见 [`ai-assistant-rollout.md`](./ai-assistant-rollout.md)。**

---

## 决议记录（2026-12-13）

| # | 决议 | 影响 |
| --- | --- | --- |
| ① | **需要**每日 reflect 记忆生成 | 从"不做"移入切片 S7；画像只出补丁不自动改写 |
| ② | **D1 选双轨**（run 热路径 + message 事实态） | 不动 outbox/cursor 语义，只给消息补 `parts/state/is_final` |
| ③ | **"始终允许"改为账号级**，但必须加警告弹窗 | 审批从"设备级"扩到"账号级常设许可"；安全约束见 §3.3 |
| ④ | **卡片与工具必须进索引，加入全文搜索** | `messages.text` 改为派生投影；新增 FTS5（仓库此前零 FTS） |
| ⑤ | **AI 回复不设时长上限** | 删掉 60 轮 × 300ms ≈ 18 秒的截断（`App.tsx:732`），改 WS 流式；超时只产生"中断/可重试"，**绝不把半截正文当完整回复**（§9e） |

第 ③ 条有一个必须一起解决的矛盾：`ApprovalGrant` 绑 `device_id`（`approval.rs:33`），而"账号级"跨设备。解法是**策略与令牌分离**——常设许可记在账号上，命中时服务端**自动签发一张绑当前设备的一次性令牌**，执行路径完全不改（详见 §3.3）。

---

## 0. 结论先行

1. **不要把 AI 做成"聊天应用"，要做成"以消息为载体的动作通道"。** Rein 的主轴是日程/专注/训练，聊天只是入口。
2. **保留 `run.*` 作为生成期传输，只把"事实态"文档化。** Today 是"服务端持全量消息 + 客户端拉取"；Rein 是本地优先 + outbox/ACK + `seq/cursor`。同一问题已有解，只取它的结构（`parts`），不取传输。
3. **连接器 = 能力目录，技能 = 数据，设备 = 执行位。** 全部挂在现有 `plugin-host` 与 `identity` 上，不新建体系、不搞第二套授权。

```
现在                                         目标
POST /v1/runs ─ EchoModel ─ run.delta ─┐      POST /v1/runs ─ RunWorker ─ run.delta（热路径）
                                       ├─► messages(role,text)     │
                                       │                    run.completed
                                       │                          ↓
                                       │              message.committed（事实态）
                                       │              parts:[text, step, approval, card]
ToolRegistry(2 个 focus 工具)  ───────┘              ↑ 由 capability catalog 构建
MemoryItem(有模型无存储)  ────────────────────────────► memory_docs + 每日 reflect
HostApi 静态目录  ───────────────────────────────────► 能力目录（manifest 声明 + 设备矩阵）
messages.text（正文）  ──────────────────────────────► 派生投影 + FTS5 索引
```

---

## 1. 现有家底：哪些已经能直接用（带证据）

| 能力 | 已经有的 | 位置 | 缺口 |
| --- | --- | --- | --- |
| Run 状态机 | `queued/running/completed/failed/interrupted/cancelled`，终态不可逆、幂等 | `crates/agent-core/src/run.rs:25` | 无 |
| 生成骨架 | `RunWorker` + `ModelClient` 端口，中断保留文本、`Length` 不结终态 | `agent-core/src/worker.rs:145` | 真实模型实现 |
| 审批 | `ApprovalGrant`：绑定 **账号+设备+动作+参数摘要**，一次性消费 | `agent-core/src/approval.rs:27` | 无"常设许可"，无 UI 三态 |
| 工具门禁 | `ToolRisk`（只读/写自己/破坏性）+ `ToolRegistry::call` 先查存在再审批 | `agent-core/src/tools.rs:144` | 只有 **2 个**工具（`focus.list_records`/`focus.save_record`，`tools.rs:345`）；8 条是 Host API 目录，两者不是一回事 |
| 记忆模型 | `MemoryKind/Source/Sensitivity/Status` + `visible_to()` + `revision` | `agent-core/src/memory.rs:96` | 无持久化、无载体、无生成作业 |
| 同步协议 | 6 客户端帧 / 9 服务端帧、`op_id` 幂等、`expected_revision`、`cursor`、`resync_required` | `crates/protocol/src/frame.rs:26` | 无 message/parts 相关帧 |
| 撤销广播 | `CapabilitiesChanged`（含 `revoked_capabilities`） | `protocol/src/frame.rs:218` | 可复用于撤销常设许可 |
| 事件 | 9 种已知 kind（含 `run.*`、`message.created`） | `protocol/src/event.rs:37` | 缺 tool/approval/memory 事件 |
| 频道 | `ChannelKind::Doc/Log/Run` + `StreamId::{timer,agenda,conversation,run}` | `channel.rs:19`、`domain/src/ids.rs:179` | 无 `message:`/`memory:` 流 |
| 存储 | `messages(role,text,created_at,seq)`、`runs`、`pending_ops`、`applied_ops`、迁移到 v8 | `storage-sqlite/src/migrations.rs:202` | 消息只有 `text`；**无 FTS** |
| 插件 | 清单解析（在 `domain/plugin.rs:143`）、包哈希校验、8 个 Host API、`GrantTable` | `package.rs:82`、`host_api.rs:49` | **没有任何 crate 依赖 `rein-plugin-host`**（仅 workspace 成员），服务端无插件端点；`plugins/*` 只有清单 + README，没有包 |
| 设备 | `DeviceRecord` 已有 `platform`/`capabilities`/`capability_version`/`last_seen_at`/`revoked_at`、`ticket` 握手、设备列表 API | `identity/src/device.rs:111`、`server/src/router.rs:88` | **缺在线态**（`touch()` 在 `apps/server` 一次都没被调用）；**无设备选择逻辑**；`Platform` 在 identity 与 domain 各一份、无互转 |
| 前端 | `AiPage`（消息流视图模型，**已有 `highlighted` 字段**）+ `AiDock`（常驻输入框） | `AiPage.tsx:20/132`、`AiDock.tsx:27` | 只渲染 `text`，无 parts 注册表 |
| 服务端 | `run.started` 同步落库 + 异步生成 + 逐条扇出（M2 已验收） | `server/src/routes_run.rs` | `features.ai_runs = not_implemented` |

**关键结论**：Rein 不缺 AI 骨架，缺的是**消息的结构**、**记忆的落地**、**能力的来源**、**检索**。

---

## 2. 决策表（②③ 已定，其余待定）

| # | 决策 | 状态 | 结论 |
| --- | --- | --- | --- |
| D1 | run-delta vs message-parts | ✅ **已定** | **双轨**：`run.delta` 负责生成期，`run.completed → message.committed` 负责事实态 |
| D2 | 扩帧 vs 加流 | 建议采纳 | **加流**：`message:`（Log）+ `memory:`（Doc），复用 `op_id`/`expected_revision` |
| D3 | 工具来源 | 建议采纳 | **manifest 声明 `tools[]` → 运行时构建 ToolRegistry** |
| D4 | 记忆载体 | 建议采纳 | 条目做索引 + markdown 做正文；`revision` 复用；**+ 每日 reflect（已定为必做）** |
| D5 | 技能形态 | 建议采纳 | **先做数据**（`skills/*.md`），不加载代码 |
| D6 | 工具执行位置 | 建议采纳 | **设备执行 + 服务端编排**，补设备能力表 |
| D7 | 审批作用域 | ✅ **已定** | **账号级常设许可 + 警告弹窗**；令牌仍绑设备（§3.3） |
| D8 | 检索范围 | ✅ **已定** | **卡片与工具进索引**；`messages.text` 改为派生投影 + FTS5（§3.4） |

---

## 3. 目标架构

```
┌──────────────────────────── 对话层（前端） ────────────────────────────┐
│ AiPage: parts 注册表（text / step / approval / card / attachment）   │
│         + 搜索命中高亮（复用已有 AiMessageView.highlighted）              │
│ AiDock: 输入、停止（复用壳常驻输入区，不重建）                            │
└───────────────────────────────┬────────────────────────────────────────┘
                                │ WS 帧（复用现有 6+9 帧）
┌───────────────────────────────▼────────────────────────────────────────┐
│ 会话层  conversation: 流（Log）  message.committed / message.updated      │
│         run: 流（Run）          run.started/delta/completed/interrupted   │
├────────────────────────────────────────────────────────────────────────┤
│ 编排层  RunWorker（模型）→ 工具决策 → 审批门禁 → 工具执行 → 再生成        │
│         ApprovalGrant（设备级·一次性） ← StandingApproval（账号级·策略）   │
├────────────────────────────────────────────────────────────────────────┤
│ 能力层  capability catalog（manifest）→ ToolRegistry                     │
│         设备能力表（device → capabilities + online）                      │
│         技能（skills/*.md，注入 prompt）                                  │
├────────────────────────────────────────────────────────────────────────┤
│ 数据层  messages(parts + text 投影) / messages_fts / memory_docs          │
│         runs / outbox / diaries                                          │
└────────────────────────────────────────────────────────────────────────┘
```

### 3.1 消息模型

```rust
// crates/domain/src/message.rs（新）
pub struct Message {
    pub message_id: MessageId,
    pub conversation_id: ConversationId,
    pub role: MessageRole,          // User | Assistant | System
    pub state: MessageState,        // Streaming | Final | Failed | Stopped
    pub parts: Vec<MessagePart>,
    pub run_id: Option<RunId>,
    pub created_at: Timestamp,
    pub revision: u64,
}

#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MessagePart {
    Text { text: String, format: TextFormat },
    // 一步 = 一次动作；用户点"同意"同意的就是这个 part
    Step { title: String, tool: String, status: StepStatus },
    // ToolRisk 目前只有 Debug/Clone/Copy/Eq（tools.rs:42），进协议前需补 Serialize/Deserialize
    Approval { grant_id: String, name: String, risk: ToolRisk, state: ApprovalState },
    Card { card: CardPayload },          // 日程/专注/课表/训练摘要
    Attachment { kind: AttachmentKind, name: String, size: u64 },
}
```

**迁移 v9**：`messages` 加 `parts TEXT`、`state TEXT`、`is_final INTEGER`、`run_id TEXT`。`text` 列**保留但改语义**：从"正文"变成"可检索投影"（§3.4）。

### 3.2 事件与频道

| kind | 频道 | 语义 | 可合并 |
| --- | --- | --- | --- |
| `message.committed` | `conversation:<id>` | 消息最终事实（含 parts），**权威** | ❌ |
| `message.updated` | `conversation:<id>` | 流式期结构变化（工具行、审批卡） | ✅ |
| `step.started` / `step.completed` | `run:<id>` | 步骤过程（工具调用在步骤里） | ✅ |
| `approval.requested` / `approval.resolved` | `run:<id>` | 审批生命周期 | ❌ |
| `standing_approval.changed` | `account:` | 账号级常设许可增删（跨设备即时生效） | ❌ |
| `memory.changed` | `memory:<account>` | 记忆文档变更（带 revision） | ❌ |

### 3.3 审批 = 同意「这一步」；「始终允许」= 这类步骤以后别问我

**先把对象说清楚。** AI 干活是分步走的——"查一下今天日程"是一步，"把 14:00 那条挪到 16:00"是另一步。用户点的按钮不是"允许某个 API"，而是**"同意这一步"**。

所以只有两档：

| 按钮 | 语义 | 记住什么 |
| --- | --- | --- |
| 仅这一次 | 同意这一步 | 什么都不记 |
| 始终允许 | 这类步骤以后都同意 | 记住「哪个工具」= `account_id + plugin_id + tool_name` |

**判断标准就是「哪个工具」**：同一个工具，AI 传什么参数都直接执行——不比时间、不比时长、不看参数是否一致。用户说"这我不管"，就是真的不看了。

```rust
pub struct StandingApproval {
    pub standing_id: String,
    pub account_id: AccountId,
    pub plugin_id: PluginId,
    pub tool_name: String,             // ← 唯一判断标准
    pub created_at: Timestamp,
    pub origin_device_id: DeviceId,    // 首次批准来自哪台设备（审计用，不作作用域）
    pub revoked_at: Option<Timestamp>,
}
```

**执行怎么走**：命中「始终允许」时，服务端替用户签一张绑当前设备的一次性 `ApprovalGrant` 再执行（`ToolRegistry::call` 与 `verify` 的校验顺序一行不改）。用户看到的结果就是"没弹窗，直接做了"。

**三条不是限制，是让"我不管"收得回来**：

1. **能撤销**：设置 → 权限一个开关，关掉后**立刻**对账号下所有设备生效（复用 `GrantTable::revoke_all` 的模式 `host_api.rs:164` + `standing_approval.changed` 扇出）。
2. **能查**：每次自动执行记一条审计（时间、设备、工具、参数摘要、结果）。用户平时不看，出事时要能翻。
3. **能看见**：设置里明列"这几个步骤已放行"。

> 上一版我写的"参数变了要重审""删除类不给常设"——按你的话**都删了**。只留一条现实提醒：删除类动作**删了收不回**，所以它在审计里标红。将来若想单独关掉"删除类自动执行"，加个开关即可（`ToolRisk::Destructive` 现成，不用改结构）。

**警告弹窗**（照实说，不玩"仅此一次"的模糊）：

```
┌─ 以后这类步骤都不再问你？ ─────────────────────────┐
│ 正在允许：写入专注记录（focus.save_record）          │
│                                                    │
│ ⚠ 这个设置对你整个账号生效：                        │
│   · 所有已登录的设备                                │
│   · 以后新登录的设备                                │
│ ⚠ 以后 AI 用这个工具做任何事都不再询问，             │
│   包括修改和删除——删了收不回来。                    │
│                                                    │
│ ☐ 我明白其他设备也会这样                            │
│                                                    │
│ [仅这一次]   [以后都不用问]     随时可在设置中撤销    │
└────────────────────────────────────────────────────┘
```

一个勾选即可（原来说两个，砍掉"我不借设备"那条——那不是我们能保证的事）。**不做"以后不再提醒"**——那等于把警告装饰化。

### 3.4 检索：卡片与工具进索引

**现状**：`messages.text` 是正文；仓库**没有任何 FTS**（`storage-sqlite` 零 `fts` 痕迹，迁移到 v8）。

**第一步：`text` 改为派生投影。** 规则集中在一个纯函数里（可单测）：

| part | 进索引的文本 |
| --- | --- |
| `text` | 原文 |
| `step` | `[步骤] {title} {tool}` |
| `card` | `[卡片] {title} {body}` |
| `attachment` | `[附件] {name}` |
| `approval` | **不进**（状态易变，纯过程噪声；如后续要审计再单开表） |

**第二步：FTS5。** 迁移 v10：`messages_fts` 用 external content（`content='messages'`），写入与 `parts` 同一事务，保证"消息落库即被索引"。

- 中文分词：FTS5 默认 `unicode61` 按字切，中文效果差。用 **`tokenize='trigram'`**（SQLite 3.34+），可命中中文短语；代价是索引体积约为原文 3 倍。若体积不可接受，退回 `unicode61` + 前端 bigram 查询改写。
- **编译探针**：`rusqlite` 是 `bundled`（`Cargo.toml:64`），但 FTS5 是否编进 amalgamation 要以运行时为准。S1 里加一条 `SELECT sqlite_compileoption_used('ENABLE_FTS5')` 的测试；不可用则退化为 `messages_search_tokens(token, message_id)` 表 + `LIKE`。

**第三步：查询在本地做（不新增路由）。**

本仓库是本地优先，`messages` 表在客户端 `storage-sqlite` 里已有投影，所以**搜索是本地查询，不新增 `/v1/messages/search`**：

- `MessageRepository` 增加 `search(q, conversation_id, limit)` → `{message_id, conversation_id, snippet, parts_kinds}`；
- `snippet` 用 FTS5 的 `snippet()`；前端交给已存在的 `AiMessageView.highlighted` 定位（不用改视图模型）；
- 跨账号由 `account_id`（索引主键的一部分）保证，不靠应用层过滤；
- **已知边界**：新设备本地历史受补发保留窗口限制（默认 1000 条/24h，`server-sync/src/replay.rs:35`），旧消息可能搜不到——需要时再补服务端搜索（依赖 §9c 的事务修复）。

**索引位置**：本地 `storage-sqlite`。写入必须与 `parts` **同事务**（照抄 `create_agenda_item_with_pending` 的模式），否则会出现"消息在、搜不到"。

---

## 4. 切片计划（每片可独立验收、可回退）

### S1｜消息 parts + 索引（一个迁移搞定）

- **改动**：`domain/src/message.rs`（新）；`storage-sqlite` 迁移 v9（parts/state/is_final/run_id + `text` 投影）与 v10（`messages_fts`）；`MessageRepository` 加 `upsert_message`/`search`；`protocol` 加 `message.committed`；`apply_event` 白名单加该 kind；`CommandPolicy` 允许 `conv:` 上的 `message.committed`（`SINGLE_KIND_CHANNELS` 同步改）；`server-core` 在 run 完成时写 message；**前端 `MessageDto` 也要加 parts/state**（`apps/nsh-shell/src/host/http.ts:23`，现在只有 `text`）；`nsh-shell` parts 注册表 + 搜索高亮。**顺手修 §9a 的 delta 字段不一致。**
- **验收**：① 一条含 `text+step+card` 的消息序列化往返；② `text` 投影规则（纯函数表驱动测试）；③ 搜索"课表"能命中一个只有 `step` 的消息；④ `run.completed → message.committed` 幂等重放；⑤ FTS5 编译探针；⑥ **一条 5 分钟的回复能完整收尾，正文里不出现"（回复尚未结束）"这类伪造内容**（§9e + 决议⑤）。
- **顺手修**：§9e（WS 通道 + 轮询降级）、§9f（消息 id / system 角色 / 历史搜索读演示数据 / 高亮计时器）。
- **风险**：低（不动同步语义）。**回退**：`parts` 为空时按 `text` 渲染，等价现状；FTS 不可用则退化 LIKE；WS 不通则退回轮询。

### S2｜步骤可视化 + 审批两态（仅这一次 / 以后都不用问）

- **改动**：`RunWorker` 增加"步骤轮"；`protocol` 加 `step.*`/`approval.*`/`standing_approval.changed`；`agent-core` 新增 `StandingApproval`（按 `plugin_id + tool_name` 放行，**不看参数**）；服务端调用前查放行表，命中即自动签发一次性令牌再执行；**新增 `POST /v1/runs/{id}/cancel` 并把「停止」按钮接真（现在只清本地布尔，§9e）**；前端步骤 part + 审批弹窗（两个按钮 + 一个勾选）。
- **验收**：① **同一工具换任意参数 → 不弹窗、直接执行**（这是核心用例，也是这次改动的全部意义）；② 未放行的工具照常弹窗；③ 撤销后**其他设备**的下一个动作立即恢复询问（扇出 + 本地状态）；④ 每次自动执行都有审计条目（含参数摘要——记下来是为了能查，不是为了拦截）；⑤ 弹窗未勾选时"以后都不用问"按钮禁用。
- **风险**：中。放行面比"按参数"大，兜底靠三件事：**撤销即时生效 + 审计可查 + 设置里可见**。

### S3｜能力目录（manifest → ToolRegistry）

- **前置（原来漏了）**：`rein-plugin-host` **没有任何 crate 依赖它**，`apps/server` 也没有插件端点。所以 S3 第一步是**接线**：`server-core` 引入 `PluginRegistry` + `GrantTable`，暴露 `/v1/plugins`（列表/开关）与 `/v1/plugins/{id}/grants`（授权）。
- **改动**：清单加 `tools[]`（`name`/`risk`/`summary`/`capability`）；`plugin-host` 校验（名字格式、risk 必填、capability 必须已声明、工具名必须带插件前缀）；`ToolRegistry::from_manifest(granted)`；`/v1/protocol` 暴露 `features.ai_tools`。
- **能力目录的起点**：`windows-integration/src/capabilities.rs:33` 已有 5 条（`windows.app.launch` / `window.focus` / `screen.capture` / `input.text` / `hotkey.register`，带 `CapabilityRisk`）。先把它当第一个"连接器"，跑通"目录 → 工具 → 审批 → 执行"，再谈第二个。
- **验收**：未授权插件的工具不出现在 `specs()`；插件不能声明别的插件的工具名；risk 缺省视为非法（不默认 ReadOnly）。

### S4｜记忆落地（索引 + markdown + revision）

- **改动**：`memory_docs(account_id, path, markdown, revision, updated_at)`、`MemoryItem.body_ref`；REST：list/get/put；`memory.changed`；**`CommandPolicy::STRICT_LOCAL_RULES` 新增 `memory` 规则（否则 `memory:` 频道会被 `UnsupportedKind` 拦下，见 §9b）**；`MemoryIndex` 接存储。
- **验收**：① revision 冲突 → 409 且不覆盖；② 同 `requestId` 重放不写第二次；③ `Deleted` 不进上下文；④ 跨账号不可见由 `(account_id, path)` 主键保证。

### S5｜设备在线态与路由

- **改动**：`DeviceRecord` 的 `capabilities`/`last_seen_at` **已经有了**，不用加；缺的是三件——① 服务端在心跳/请求时调用 `touch()`（现在一次都没调，`last_seen_at` 只在注册时写）；② 由 `last_seen_at` + 存活会话推导 `online`（协议里没有心跳就不该假装有）；③ 设备选择逻辑（仓库里 `select/choose/target_device` 零命中）。另：`ToolContext` 加 `target_device`，离线给结构化 `ToolUnavailable`。
- **顺手统一**：`identity::Platform` 与 `domain::plugin::Platform` 是两套枚举且无 `From`，做映射时不能靠字符串比较。
- **验收**：两设备能力不同 → 选对设备；离线 → 立即报错而非 30s 超时；`touch()` 被调用后 `last_seen_at` 前进；令牌不跨设备复用（已有规则，补测试）。
- **注意**：撤销设备**不会**断开已建立的 WS 会话（`apps/server/src/devices.rs:555` `disconnected:false`），评估"撤销即时生效"时要把它算进去。

### S6｜技能（数据）

- **改动**：`plugins/*/skills/*.md`（frontmatter: `name`/`requires`/`triggers`）+ 解析器 + prompt 组装过滤。
- **验收**：给定输入与已授权能力，选出/过滤技能（纯函数测试）。

### S7｜每日 reflect（本次新增）

- **目标**：每天一次，把当天对话与日程沉淀成**日记** + **画像补丁**。
- **产物与边界**：
  - `diaries/{local_date}.md` — **自动写入**，append-only，不改已有文件；
  - `profile.md` — **只产出补丁**（diff），用户在记忆页一键接受/忽略。理由：画像错误会污染后续所有对话，不能自动改。
- **输入三条，且必须带来源**（学 Today 的纪律）：
  1. 当天 `conversation:` 流的 final 消息；
  2. 日程/专注/训练投影（`agenda_items`、`timer_docs`、`tasks`）；
  3. 已有记忆（防重复与矛盾）。
- **幂等**：键 `reflect:{account_id}:{local_date}`，一天只跑一次；失败可重试但结果覆盖同键，不写半条。
- **时区**：按账号 `TimeZoneId`（`domain` 已有）取"本地日"，跨时区不重复（这是最容易出错的地方，必须有测试）。
- **验收**：① 同日跑两次只产一条；② 跨时区不重复；③ 模型失败 → 无半成品（要么整条日记，要么没有）；④ 补丁应用的 revision 冲突可回退。
- **风险**：中。核心风险是"生成的记忆是错的" → 所以日记可读可删、画像必须确认。

**依赖图**：`S1 → S2 → (S3 ∥ S4 ∥ S7) → S5 → S6`。S1/S2 是主干；S3/S4/S7 可并行；S6 随时可插。

---

## 5. 与 Today 的取舍

| Today 的做法 | 我们采用 | 理由 |
| --- | --- | --- |
| 消息文档化 + `parts` | ✅ 结构 | 一条消息能装工具、审批、卡片 |
| 服务端持全量消息 + 客户端拉取 | ❌ | 与本地优先/outbox 冲突；`seq/cursor` 已达同目的 |
| `clientMessageId` 幂等 | ✅（我们叫 `op_id`） | 语义一致 |
| 工具审批三态 | ✅ 并扩成**账号级 + 警告弹窗** | Today 只有一次性；我们要跨设备 |
| `turn` part（工具步骤行） | ✅ | 比转圈更能说明 AI 在干什么 |
| 记忆 markdown + revision + 编辑协议 | ✅（含 `commitState` 语义） | `MemoryItem` 已有 kind/source/scope，只缺载体 |
| 每日 reflect | ✅ **本次定为必做** | 但要加"画像只出补丁"这道闸 |
| 连接器 6 种 authMethod | ⏸ 只做 `none` + `vault` | OAuth 需要回调域名与审核 |
| 技能 = 自然语言路由 | ✅ 数据形态 | 零构建成本 |
| `gref` 深引用 / 云电脑 / MCP | ⏸ 延后 | 一期不做 |

---

## 6. 明确不做（本期）

- 多账号连接器矩阵、授权配置中心（vault 表单三态）。
- MCP 客户端（等 S3 跑顺；MCP 只是另一种 manifest 来源）。
- AI 人格/关系度（`rapport`）、分享/点赞/投票。
- 自动改写 `profile.md`（**只出补丁**，这是安全闸，不是偷懒）。
- 不动 `Command`/`Subscribe`/`cursor` 的任何语义。

---

## 7. 工作量与顺序（粗估，需你校正）

| 切片 | 主要落点 | 粗估 |
| --- | --- | --- |
| S1 消息 parts + 索引 | domain + storage(v9/v10) + protocol + server + nsh | 6–8 人日 |
| S2 工具 + 审批 + 账号级 | agent-core + protocol + server + nsh | 7–9 人日 |
| S3 能力目录（**含首次接线**） | plugin-host + server-core + server + nsh | 6–9 人日 |
| S4 记忆落地 | storage + server REST + agent-core | 5–7 人日 |
| S5 设备在线态与路由 | identity + server + agent-core | 2–4 人日 |
| S6 技能 | plugins/*/skills + prompt | 1–2 人日 |
| S7 每日 reflect | server 定时 + storage + prompt | 4–6 人日 |

合计 **31–45 人日**。**如果只做一件事**：S1——它把"AI 只会吐文字"变成"消息里能装工具与卡片"，并顺带把搜索打通，且不动同步语义。

---

## 8. 仍然待你确认（2 项，都不阻塞 S1）

1. **真模型接哪家？** `ModelClient` 是同步无 tokio 的端口（`worker.rs:38`）。这决定 S2 要不要为"模型不支持 tool calling"留降级路径。
2. **reflect 的产物放哪？** 我建议日记进 `messages`（作为一条 system 消息，可在会话里读），画像补丁进 `memory_docs`。你如果想让日记完全独立成 `diaries` 表，也不影响其他切片。

> 原来的问题 2（"始终允许"按参数还是按工具）**已按你的话定案**：按工具放行，不看参数，见 §3.3。

---

## 9. 落地前必须处理的六个存量问题（核实时发现）

### 9a. delta 合帧从未生效（存量 bug）

`server-sync/src/mailbox.rs:34` 定义 `DELTA_TEXT_FIELD = "text_append"`，而 `server-core/src/run.rs:131` 写入的字段是 `"text"`。合并函数两行都取 `text_append`（`mailbox.rs:373`），取不到就返回 `None` → **每个 `run.delta` 都按独立帧投递**。

- 影响面：流式帧数 = 模型块数；`DeliveryClass::Delta`（`mailbox.rs:46`）形同虚设；M2 说的"delta 合帧"目前只在前端 `DeltaCoalescer` 生效。
- 处理：S1 顺手修（统一字段名），并补一条测试——"两条 `run.delta` 入队后 `mailbox_len` 只 +1"。

### 9b. 策略层会拦下新频道与新事件

`server-core/src/policy.rs:71` 的 `STRICT_LOCAL_RULES` 只允许 `agenda`/`timer`/`conv`，未知前缀一律 `UnsupportedKind`；而 `SINGLE_KIND_CHANNELS = ["conv"]`（`policy.rs:86`）意味着 `conv:` 流**只接受 `message.created`**。

- 所以 S1 的 `message.committed` 和 S4 的 `memory:` 都不是"加个常量"，而是**改两处规则**（允许表 + 单语义频道）。
- 已写进 S1/S4 的改动清单。

### 9c. 服务端写路径非原子

`server-store/src/lib.rs:16` 明确写着 `next_seq → append → enqueue → record` 是四个独立短事务，`UnitOfWork` 未实现，崩溃可留下合法的序号空洞。

- 所以 "消息落库即被索引" **只在本地 `storage-sqlite` 成立**（那边有 `create_agenda_item_with_pending` 这种同事务模式可照抄）。
- §3.4 因此把索引定在本地；服务端搜索后置。

### 9d. 插件体系是"零件齐全但没装上去"

- `rein-plugin-host` **没有任何 crate 依赖它**（`grep rein-plugin-host --include=Cargo.toml` 只命中它自己的包定义），`apps/server/src/router.rs` 里没有任何 plugin 端点。`PluginRegistry` / `GrantTable` / 包校验 / 验签全都只在测试里被调用。
- 前端 `apps/nsh-shell/src/host/client.ts:16` 的 `HostApiClient` 接口**没有任何文件 import**。
- `plugins/*` 五个目录里只有 `manifest.json` 和 README，`entry: "ui/App.tsx"` 是指向不存在的文件的字符串。
- 后果：S3 不是"扩展插件体系"，而是**第一次把它接上线**。这也意味着 S3 的验收不能只测 `plugin-host` 内部，必须有一个从 HTTP 到工具出现的端到端用例。

### 9e. 前端以为"没有 WebSocket"，所以还在轮询

- `apps/nsh-shell/src/host/http.ts:3-4` 和 `App.tsx:730` 都写着「NSH 只有 `fetch`，没有 WebSocket」。
- **这是错的**：`apps/nsh-shell/.nsh/types/nsh/globals.d.ts:421` 有 `declare class WebSocket extends EventTarget`（带网络能力校验）；`docs/verification/2026-12-10-http-and-nsh-network.md:922` 专设一节「一个重要纠正：NSH **有** WebSocket」，并给了 `connect(url)` + `write/read/close` 的 API。
- 后果（现在是用户在承受的）：
  - AI 回复走 `pollRun`，每轮 300ms、最多 60 轮（`App.tsx:732-761`）≈ **18 秒**上限，超了就把「（回复尚未结束）」当正文显示；
  - 服务端 `router.rs:93-94` **只有** `POST /v1/runs` 和 `GET /v1/runs/{id}`，**没有取消端点**，所以「停止」按钮只清本地 `aiStreaming`（`App.tsx:2245`），服务端 Run 照常跑完；
  - 服务端 Run 完成时**没有**往 `conv:` 流写 `message.created`，历史里能看见的 assistant 消息全靠前端自己拼。
- 处理：S1 把 WS 通道接上（协议帧 `Hello/Subscribe/Command/Ping/Resume` 与服务端 `/v1/ws` 都已存在），轮询保留为降级路径；S2 补 `POST /v1/runs/{id}/cancel` 并把停止按钮接真。

### 9f. 前端 AI 页的几处"假接线"（S1 顺手修）

| 位置 | 现状 | 后果 |
| --- | --- | --- |
| `App.tsx:774/798/810` | 消息 id 用数组长度拼 `m${base.length}` | 接上 parts / 幂等后会错乱，必须换服务端 `message_id` |
| `App.tsx:1307-1318` | `system` 角色被降级成 `user`；`dayLabel` 恒为"今天" | 历史消息全标今天 |
| `src/demo.tsx:679-698` | 历史搜索面板读 `state.messages`（演示数据） | 真实会话里搜出来的是假消息 |
| `App.tsx:2247` | `highlightId` 设了但**没有计时器** | 高亮不会消失 |
| `src/demo.tsx:771-802` | AI 设置三个开关（长记忆/跨端续接/完成通知）只改本地 state | 空开关，点了没用 |

> 另一条不算问题但影响选型：壳**没有 i18n**（`.nsh/types/nsh/translations.d.ts` 写明 "no translations in this app"），文案全硬编码中文；`AiDock` 用的是 `nsh/base` 的单行 `Input`，工具链里的 `RichEditor` 零引用。一期不需要富文本，`Input` 的 `multiline` 足够。

---

## 附：本文引用的事实清单

- `crates/agent-core/src/run.rs:25`、`worker.rs:38/145`、`approval.rs:27/33/59`、`tools.rs:18/42/144`、`memory.rs:96`
- `crates/protocol/src/frame.rs:26/122/218`、`event.rs:37`、`channel.rs:19`
- `crates/domain/src/ids.rs:124-136/179-199`、`plugin.rs:143`
- `crates/identity/src/device.rs:111-115`（`capabilities`/`last_seen_at` 已存在）
- `crates/storage-sqlite/src/migrations.rs:202`、`message_repo.rs:14`
- `crates/plugin-host/src/package.rs:82`、`host_api.rs:49/164`；`windows-integration/src/capabilities.rs:33`（5 条能力）
- `apps/nsh-shell/src/pages/AiPage.tsx:20/132`、`components/AiDock.tsx:27`、`host/http.ts:23`（`MessageDto`）、`host/client.ts:16`
- `apps/server/src/routes_run.rs`、`consts.rs:23`、`router.rs:88`、`devices.rs:555`
- `Cargo.toml:64`（rusqlite bundled，FTS5 需运行时探针确认）
- `docs/roadmap.md`（M2 进行中、M3/M4 未开始）

- `crates/agent-core/src/run.rs:25`、`worker.rs:38/145`、`approval.rs:27/33/59`、`tools.rs:18/42/144`、`memory.rs:96`
- `crates/protocol/src/frame.rs:26/122/218`、`event.rs:37`、`channel.rs:19`
- `crates/domain/src/ids.rs:124-136/179-199`
- `crates/storage-sqlite/src/migrations.rs:202`、`message_repo.rs:14`
- `crates/plugin-host/src/package.rs:82`、`host_api.rs:49/164`
- `apps/nsh-shell/src/pages/AiPage.tsx:20/132`、`components/AiDock.tsx:27`
- `apps/server/src/routes_run.rs`、`consts.rs:23`、`router.rs:88`
- `Cargo.toml:64`（rusqlite bundled，FTS5 需运行时探针确认）
- `docs/roadmap.md`（M2 进行中、M3/M4 未开始）
