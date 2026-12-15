# AI 助手落实施工清单（2026-12-13）

> 配套设计：[`ai-assistant-integration-plan.md`](./ai-assistant-integration-plan.md)（决策、架构、取舍都在那边）。
> 本文只回答三个问题：**按什么顺序做、每步改哪些文件、怎么算做完。**

## 进度（滚动更新）

| 切片 | 状态 | 证据 |
| --- | --- | --- |
| P0-1 回复不设时长上限（WS） | ✅ 完成（壳内未真机跑） | `apps/nsh-shell/src/host/ws.ts`（新）、`App.tsx`；`nsh check` 通过；真机 WS 冒烟首块 30ms |
| P0-2 取消端点 + 停止接真 | ✅ 完成 | `routes_run.rs::cancel_run`、`state.rs` 取消集合；3 条测试 + 冒烟（终态 `interrupted`、原因 `用户取消`） |
| S1-1 消息模型 | ✅ 完成 | `crates/domain/src/message.rs`（新，8 条单测）；`cargo test -p rein-domain` 119 passed |
| S1-2 存储（v9/v10 + FTS） | ✅ 完成 | 迁移 v9（parts/state/run_id/search_text）+ v10（FTS5 trigram + 触发器）；`MessageContent` 读写、`search_messages`（≥3 字走 FTS、<3 字走 LIKE）；`cargo test -p rein-storage-sqlite` 62 passed |
| S1-3 协议/策略 | ✅ 完成 | `message.committed` 进协议（KNOWN_KINDS 9→10）；`conv` 允许两种事件、移出 `SINGLE_KIND_CHANNELS`；客户端 `sync_repo` 白名单 + `apply_message_committed`（找不到消息行时显式失败、cursor 不动）；2 条投影测试 |
| S1-4 服务端写消息 | ✅ 完成 | `RunPublisher::commit_message`（created + committed）；`create_run` 先写**用户消息**再发 `run.started`；`drive_run` **先写 assistant 消息再发 `run.completed`**；2 条端到端测试；全仓 1139 tests 通过 |
| S1-5a 服务端搜索 + 读端带 parts | ✅ 完成 | `GET /v1/messages/search`（跨越会话或限定单个；百分号解码、空查询 400、别人的会话 403）；`list_messages` 合并 `message.committed` 的 parts/state/run_id；5 条测试 |
| S1-5b 前端 parts 注册表 + 搜索面板 | ✅ 完成 | `MessageDto.parts`；`AiPage` 新增 `PartView` 注册表（text/step/approval/card/attachment）；`toAiParts` 未知 kind 丢弃；`system` 角色不再降级；日期标签按本地日计算；历史面板接 `/v1/messages/search`（防抖 250ms + 序号丢弃过期响应） |
| S2a 账号级放行（agent-core） | ✅ 完成 | `StandingApproval` + `StandingTable` + `ToolRegistry::call_with_standing`（策略与令牌分离，自动签一次性令牌）；7 条用例钉住"不看参数、含 Destructive"的语义 |
| S2b 真模型接入 | ✅ 完成 | `crates/model-openai`（OpenAI 兼容、阻塞 HTTP）；`build_model()` 运行时选型；`features.ai_runs` 改为 `echo` / `model:<id>`；真机验证见 `verification/2026-12-13-ai-real-model.md` |
| S2c 工具轮 + 步骤事件 + 步骤进 parts | ✅ 完成 | `ModelStep`/`ToolPrompt`；`step.started/completed`；`drive_run` 工具轮（上限 3）；`time.now` 工具；真机验证 step→completed→回答 |
| S2d 写类工具 + 审批握手 | ✅ 完成 | `notes.save`（第一个写工具）+ `NotesPort`；`ApprovalDesk` + `GET/POST /v1/runs/{id}/approvals`；`x-rein-device`；「以后都不用问」写入账号级放行表。真机验证：time.now 自动通过 → notes.save 挂起待审批 → 同意 → 笔记落盘 → Run 完成 |
| S2e 审批卡 + 警告弹窗 + 放行落盘 | ✅ 完成 | `AiPage.ApprovalCard`（三键 + 「以后都不用问」二次确认）；壳每秒轮询待办；放行表进 `providers.json`，启动装载。真机验证：同意 always → 重启 → 第二次不再询问 |
| S4a 记忆存储与注入 | ✅ 完成 | `MemoryStore`（`memory.jsonl`，原子重写）+ 二元组重叠排序 + `ModelRequest.context` 注入（5 条）+ `GET/POST/DELETE /v1/memories`。真机验证：写入「名字叫李雷」「讨厌九点后开会」→ 提问 → 回答同时用到两条 |
| S7 每日 reflect | ✅ 完成 | `reflect.rs`：当天素材（会话正文 + 笔记）→ 模型提炼 ≤5 条 → 写入记忆（`model_candidate`）；`POST /v1/reflect`（幂等，`?force=true` 可重跑）；`daily_reflect_loop`（本地 21 点后，需 `REIN_REFLECT_ACCOUNT`）；敏感串过滤。真机验证：2 轮对话 → reflect → 5 条记忆落库 |
| S4b 记忆界面 | ✅ 完成 | AI 页「🧠 记忆 N」徽章 + 内联面板：每条标来源（你指定的 / AI 总结的）与置信度、可删除；坏行数与文件路径常驻显示。真机验证：写入 → 列出 → 删除 → 重复删除返回 `memory_not_found` → 磁盘 0 行 |
| S4c 日程读取工具 | ✅ 完成 | `AgendaPort` + `agenda.list_day`（只读，按天偏移）；服务端 adapter 复用 `routes_agenda::fold_stream`（唯一折叠实现）；读失败**报错而不是返回空**。真机验证：建 15:00 周会 → 问「今天下午有什么安排」→ `time.now` → `agenda.list_day` → 答「15:00–16:00 产品周会（3-401）」 |
| S6 系统提示 + 技能 | ✅ 完成 | `system_prompt.rs`：行为准则 + 当前时间锚点（手写 civil-from-days）+ 工具清单（带风险标注）+ `skills/*.md`（单文件 1200 字、总量 3000 字上限）；`ModelRequest.system` 新增字段，与记忆合并成一条 system 消息。真机验证：问日期不调工具即答对；技能文件里的三段式周报格式被严格执行 |
| S4d 日程写入工具 | ✅ 完成 | `AgendaWritePort` + `agenda.add_item`（审批后写入），走与 HTTP 完全相同的解析/提交通路；`ToolSpec.parameters` 改为带类型（修掉"数字被当字符串、静默退回默认值"的 bug）。真机验证：说「明天下午三点加个会」→ 审批 → 日历里 12/14 15:00–16:00 |
| P1 模型服务商接入（用户自助） | 🚧 部分完成 | 模型列表语法解析（12 单测）+ `ProviderRegistry`（打码/默认模型/requested_missing）+ `GET /v1/providers`；设计见 [`model-provider-onboarding.md`](./model-provider-onboarding.md)。待做：设置页、`POST /v1/providers`、连通性测试。已完成模型入口：输入条模型芯片 + 模型选择 Sheet + 控制中心渠道列表/详情子页（原 `AiPage.ModelBadge` 内联面板已移除） |

> 验证记录：[`../verification/2026-12-13-ai-run-ws-and-cancel.md`](../verification/2026-12-13-ai-run-ws-and-cancel.md)


---

## 0. 已锁定的前提

| # | 前提 | 来源 |
| --- | --- | --- |
| 1 | 双轨：`run.*` 管生成期，`message.committed` 管事实态 | 决议 ② |
| 2 | 「始终允许」= 按工具放行，**不看参数**，账号级 + 警告弹窗 | 决议 ③ |
| 3 | 卡片与工具**进索引**，全文搜索 | 决议 ④ |
| 4 | **回复不设时长上限**（删掉 60 轮轮询上限） | 决议 ⑤ |
| 5 | 每日 reflect：日记自动写，画像只出补丁 | 决议 ① |

**"不设上限"的准确含义**：没有"到点就收尾"这回事。生成多久就等多久。唯一的超时是**存活判定**——比如 60 秒收不到任何事件，就标 `interrupted` 并给「重试」，**绝不在正文里追加"（回复尚未结束）"这种伪造内容**。这是"不设上限"和"没有保护"的区别。

---

## 1. 施工顺序

```
P0 止血（1–2 天）→ S1 消息能装东西（6–8）→ S2 步骤与审批（7–9）
   → S3 能力目录（6–9）→ S4 记忆（5–7）→ S7 reflect（4–6）→ S5 设备（2–4）→ S6 技能（1–2）
```

P0 先做，因为**现在就在伤害用户**：回复 18 秒截断、停止按钮是假的。

---

## P0 止血

### P0-1 接上 WebSocket（回复不再被 18 秒截断）

**为什么**：`http.ts:3` / `App.tsx:730` 认为"NSH 没有 WebSocket"，但 `.nsh/types/nsh/globals.d.ts:421` 有 `WebSocket`，`docs/verification/2026-12-10-http-and-nsh-network.md:922` 已纠正。

**改哪些**：

| 文件 | 动作 |
| --- | --- |
| `apps/nsh-shell/src/host/ws.ts` | **新建**。`connect(url)` → `Hello`（带 `device_id`/`protocol_version`/`known_capability_version`）→ `Ping` 定时 → `Subscribe` → 事件分发到回调；断线重连交给现有 `client-sync` 的退避参数（`base_ms:500, max_ms:30_000`） |
| `apps/nsh-shell/App.tsx:732-761` | `pollRun` 改成 `subscribeRun(runId)`：订阅 `run:{runId}`，`run.delta` 追加、`run.completed` 收尾、`run.interrupted` 标中断；**删掉 `round < 60`** |
| `apps/nsh-shell/App.tsx:763-820` | `send()` 改用订阅；保留 `pollRun` 作为 WS 连不上时的降级（去掉 60 轮上限，改成"空闲 60s 才放弃"） |
| `apps/nsh-shell/src/host/http.ts:518` | `createRun` 之后立刻 `Subscribe`，不要等第一次事件 |

**验收**：
1. 手工造一条 5 分钟的回复（`ECHO_CHUNK_CHARS=8` + `STEP_INTERVAL` 调大），正文完整收尾，**不含"（回复尚未结束）"**。
2. 断网 10 秒再恢复 → 自动重连 + 从 cursor 补发，不重复、不丢尾。
3. `nsh check` 通过。

### P0-2 取消端点 + 停止按钮接真

**为什么**：`router.rs:93-94` 只有 `POST /v1/runs` 与 `GET /v1/runs/{id}`；`App.tsx:2245` 的停止只改本地布尔。

**改哪些**：

| 文件 | 动作 |
| --- | --- |
| `apps/server/src/routes_run.rs` | 新增 `cancel_run`：校验归属 → 发 `run.interrupted`（`RunPublisher::interrupted`，reason 复用 `MAX_REASON_CHARS=200` 约束）→ 标记取消标志 |
| `apps/server/src/router.rs:93` | 加 `.route("/v1/runs/{run_id}/cancel", post(routes_run::cancel_run))` |
| `apps/nsh-shell/src/host/http.ts` | 加 `cancelRun(runId)` |
| `apps/nsh-shell/App.tsx:2245` | `onStopRun` → 先 `cancelRun`，再清本地 `aiStreaming` |

**验收**：
1. 取消后，`GET /v1/runs/{id}` 的终态是 `interrupted`，且 `run.interrupted` 已落库。
2. 取消后不再产生新 delta（后台任务检查取消标志）。
3. 快速连点两次停止 → 幂等，不报错（`RunWorker::cancel` 已幂等）。

---

## S1 消息能装东西（parts + 索引）

**目标**：一条消息里能装文本、步骤、审批、卡片；搜索能命中步骤和卡片。

### 后端

| 文件 | 动作 |
| --- | --- |
| `crates/domain/src/message.rs` | **新建**。`Message{message_id, conversation_id, role, state, parts, run_id, created_at, revision}`、`MessagePart::{Text, Step, Approval, Card, Attachment}`、`MessageState::{Streaming, Final, Failed, Stopped}`、纯函数 `search_projection(&[MessagePart]) -> String` |
| `crates/domain/src/lib.rs` | 导出新模块 |
| `crates/storage-sqlite/src/migrations.rs` | **v9**：`messages` 加 `parts TEXT`、`state TEXT`、`is_final INTEGER`、`run_id TEXT`；**v10**：`messages_fts`（`content='messages'`，`tokenize='trigram'`） |
| `crates/storage-sqlite/src/message_repo.rs` | 加 `upsert_message`（与 FTS 同事务）、`search(q, conversation_id, limit)`；`MessageRow::into_view` 解析 parts |
| `crates/storage/src/repo/message.rs` | `MessageView` 加 `parts`/`state`/`run_id`（现在只有 `text`） |
| `crates/storage-sqlite/src/projection.rs` | `apply_event` 白名单加 `message.committed` |
| `crates/protocol/src/event.rs` | 加 `MESSAGE_COMMITTED` 常量 + `KNOWN_KINDS` 从 9 → 10 |
| `crates/protocol/src/channel.rs` | 无需改（`conv:` 已是 `Log`） |
| `crates/server-core/src/policy.rs` | `STRICT_LOCAL_RULES` 的 `conv` 允许表加 `message.committed`；`SINGLE_KIND_CHANNELS` 需要相应放宽（否则 `conv:` 只认 `message.created`） |
| `crates/server-core/src/run.rs` | Run 完成时除了 `run.completed`，再写一条 `message.committed`（parts = `[Text{全文}]`）；**同一个 `correlation_id = run_id`** |
| `apps/server/src/routes_run.rs` | `drive_run` 收尾处调用上面这条 |

### 前端

| 文件 | 动作 |
| --- | --- |
| `apps/nsh-shell/src/host/http.ts:23` | `MessageDto` 加 `parts`/`state`/`run_id` |
| `apps/nsh-shell/src/pages/AiPage.tsx:10` | `AiMessageView.text` → `parts: readonly AiPart[]`；`Message` 组件按 kind 分派（`Text`/`Step`/`Approval`/`Card`） |
| `apps/nsh-shell/App.tsx:1307` | `toAiMessage` 保留 `system` 角色、用服务端 `message_id`（修 `m${length}`） |
| `apps/nsh-shell/src/demo.tsx:679` | 历史搜索改读真实 `aiMessages()` |
| `apps/nsh-shell/App.tsx:2247` | `highlightId` 加 1.4s 计时器 |

### 验收

```bash
cargo test -p rein-domain -p rein-storage -p rein-storage-sqlite -p rein-protocol -p rein-server-core
cargo test -p rein-server            # 端到端：run.completed → message.committed 幂等重放
node scripts/check-layering.mjs
cd apps/nsh-shell && nsh check
```

- 表驱动：`search_projection` 五种 part 的投影结果。
- 搜索"课表"命中一条只有 `Step` 的消息。
- FTS5 探针：`SELECT sqlite_compileoption_used('ENABLE_FTS5')`，不可用则测试跳过并走 LIKE 分支。
- 一条消息的 `parts` 序列化 → 落库 → 读回，逐字段相等。

---

## S2 步骤与审批

| 文件 | 动作 |
| --- | --- |
| `crates/agent-core/src/approval.rs` | 新增 `StandingApproval{standing_id, account_id, plugin_id, tool_name, created_at, origin_device_id, revoked_at}`；**不含 parameters_digest** |
| `crates/agent-core/src/tools.rs` | `ToolContext` 加 `standing: Option<&StandingTable>`；`call` 在 `Error::ApprovalRequired` 之前先查放行表，命中则自动构造一次性 `ApprovalGrant` |
| `crates/agent-core/src/worker.rs` | `step` 支持"步骤轮"：模型返回 `tool_call` 时产出 `StepStarted`/`StepCompleted` 信号 |
| `crates/agent-core/src/error.rs` | 加 `StandingDestructive`? **不加**（按决议③，删除类也可放行） |
| `crates/protocol/src/event.rs` | 加 `step.started`/`step.completed`/`approval.requested`/`approval.resolved`/`standing_approval.changed` |
| `apps/server/src/routes_run.rs` | 工具轮编排：调 `ToolRegistry::call`，失败按 `AgentError` 映射成审批请求事件 |
| `apps/nsh-shell/src/components/ApprovalCard.tsx` | **新建**。两个按钮 + 一个勾选；未勾选时「以后都不用问」禁用 |
| `apps/nsh-shell/src/components/StandingApprovalDialog.tsx` | **新建**。警告文案见设计文档 §3.3 |

**验收**（核心用例）：
1. **同一工具换任意参数 → 不弹窗、直接执行。** 这是本切片存在的全部理由，必须有端到端测试。
2. 未放行的工具照常弹窗。
3. 撤销后**另一台设备**的下一个动作立即恢复询问。
4. 审计表里有记录（时间/设备/工具/参数摘要/结果），参数摘要**只记录不比对**。

---

## S3 能力目录（含首次接线）

| 文件 | 动作 |
| --- | --- |
| `apps/server/src/routes_plugins.rs` | **新建**。`GET /v1/plugins`（四态 + 已授权能力）、`POST /v1/plugins/{id}/enabled`、`POST /v1/plugins/{id}/grants` |
| `apps/server/src/router.rs` | 挂路由；`AppState` 持有 `PluginRegistry` + `GrantTable` |
| `crates/plugin-host/src/registry.rs` | 从清单构建 `ToolRegistry`（`from_manifest`） |
| `plugins/*/manifest.json` | 加 `tools[]`（`name`/`risk`/`summary`/`capability`） |
| `crates/windows-integration/src/capabilities.rs` | 已有 5 条能力，作为第一个"连接器"接进目录 |

**验收**：HTTP 请求 → 插件列表 → 授权 → 工具出现在 `ToolRegistry::specs()`（端到端，不能只测 crate 内部）；未授权插件的工具不出现；插件不能声明别人的工具名。

---

## S4 记忆 + S7 reflect

| 文件 | 动作 |
| --- | --- |
| `crates/storage-sqlite/src/migrations.rs` | **v11**：`memory_docs(account_id, path, markdown, revision, updated_at)`，主键 `(account_id, path)` |
| `crates/agent-core/src/memory.rs` | `MemoryItem` 加 `body_ref: Option<String>` |
| `apps/server/src/routes_memory.rs` | **新建**：`GET /v1/memories`、`GET/PUT /v1/memories/{path}`（`revision` 乐观并发）、`GET /v1/memories/editor/saves/{requestId}`（幂等查证） |
| `crates/server-core/src/policy.rs` | `STRICT_LOCAL_RULES` 加 `memory` 规则（否则 `memory:` 频道被拒，§9b） |
| `apps/server/src/reflect.rs` | **新建**：每日定时 + `reflect:{account}:{local_date}` 幂等键；产出 `diaries/{date}.md`（自动写）+ `profile.md` 补丁（待确认） |

**验收**：revision 冲突 409 且不覆盖；同 `requestId` 重放不写第二次；同日跑两次只产一条日记；跨时区不重复；模型失败不留半条。

---

## S5 设备在线态 / S6 技能

| 切片 | 动作 | 验收 |
| --- | --- | --- |
| S5 | 服务端在心跳与请求时调 `touch()`；由 `last_seen_at` + 存活会话推导 `online`；实现设备选择；`identity::Platform` 与 `domain::plugin::Platform` 做 `From` | 两设备能力不同 → 选对；离线立即报错；`last_seen_at` 会前进 |
| S6 | `plugins/*/skills/*.md` + frontmatter 解析 + prompt 组装过滤 | 给定输入与已授权能力，选出/过滤技能（纯函数） |

---

## 2. 我建议的第一批（现在就能动）

**P0-1 + P0-2**，因为：

- 改动小（3–4 个文件 + 一个新文件），不碰任何数据模型；
- **用户立刻能感觉到**：回复不再 18 秒截断，停止按钮真的停；
- 它还是 S1 的前置：S1 的 `message.committed` 要靠 WS 推给前端。

做完这两件，`features.ai_runs` 仍然保持 `not_implemented`（因为还没有真模型），但**交互层已经是真的**。

---

## 3. 每个切片的完成定义（统一）

一片算完成，必须同时满足：

1. `cargo test --workspace` 全绿，且新增测试覆盖本文列出的验收项；
2. 有端到端测试（HTTP 或 WS 到数据库），不是只测纯函数；
3. `node scripts/check-layering.mjs` 通过（分层不被破坏）；
4. 文档更新：`docs/design/ai-assistant-integration-plan.md` 的对应切片状态、`docs/roadmap.md` 的 M2/M4 行；
5. 回退路径写清楚（"关掉什么开关就回到旧行为"）。

---

## 4. 需要你确认的三件事（开工前）

1. **P0 做完要不要先发一版给人用？** 我觉得要——18 秒截断和假停止现在是线上体感最差的两点。
2. **`photos`/`agenda` 这类现有流要不要一起迁到 WS？** 现在日程也是轮询，改了是顺手的事，但会扩大 P0 的范围。我的建议：**先不迁**，P0 只动 AI。
3. **真模型什么时候接？** S1/S2 用 `EchoModel` + 一个假工具就能把链路验完，接入真模型可以压到 S2 之后，不影响进度。
