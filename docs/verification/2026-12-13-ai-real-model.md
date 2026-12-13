# 接真模型（deepseek-v4.1-flash / OpenAI 兼容）+ 账号级放行（2026-12-13）

配套设计：[`../design/ai-assistant-rollout.md`](../design/ai-assistant-rollout.md) 的 S2 前半。

## 1. 新增：`crates/model-openai`

`OpenAiModel` 实现 `rein_agent_core::ModelClient`，走 `POST {base}/chat/completions`。
选"OpenAI 兼容"而不是绑某一家：这个形状已是事实标准（OpenAI / DeepSeek / 各家网关 /
本地 vLLM 都认），换供应商只换 base URL 与模型名。

```rust
pub struct OpenAiConfig {
    base_url, api_key, model,
    extra_headers,        // 网关的额外要求（本项目需要 x-opencode-session）
    max_tokens, timeout, chunk_chars,
}
```

配置全部来自环境变量（`.env` 已 gitignore）：

| 变量 | 说明 |
| --- | --- |
| `REIN_AI_BASE_URL` | 形如 `https://host/v1`，**不含** `/chat/completions` |
| `REIN_AI_API_KEY` | Bearer |
| `REIN_AI_MODEL` | 缺省 `deepseek-v4.1-flash` |
| `REIN_AI_SESSION` | 缺省 `rein-<pid>`（网关要求，见 §2） |
| `REIN_AI_MAX_TOKENS` | 缺省 4096 |

**没配 `REIN_AI_BASE_URL` 时退回 `EchoModel`**（把 prompt 切块吐回）：这让整条链路
能在没有密钥、没有网络时被验证。**只配了地址没配钥匙是错误**，不是"未启用"——
静默回显会让用户以为"模型答得真快"。

选型在 `routes_run::build_model()`，运行时决定（`Box<dyn ModelClient + Send>`）。
为此把 `RunWorker::step` 的签名从 `&mut impl ModelClient` 改成 `&mut dyn ModelClient`。

## 2. 网关踩到的两个坑（都写进了代码注释）

1. **必须带 `x-opencode-session`**。不带直接 400：
   `MissingSessionID: Request is missing x-opencode-session and cannot be routed efficiently`。
   客户端默认生成 `rein-<pid>`，可用 `REIN_AI_SESSION` 覆盖。
2. **它是推理模型**：响应里同时有 `reasoning_content`（思考）与 `content`（回答），
   **两者共用 `max_tokens`**。给 64 个 token 时 `finish_reason=length` 且 `content` 为空——
   表现为"模型什么都没说"。所以默认 4096，并且把"content 为空"当成**显式错误**，
   在错误信息里报告思考了多少字、finish_reason 是什么。

## 3. 账号级「以后都不用问」

`agent-core::approval`：

```rust
pub struct StandingApproval { account_id, tool_name, created_at, origin_device_id, revoked_at }
pub struct StandingTable { entries: BTreeMap<(AccountId, String), StandingApproval> }
```

**判断标准只有"哪个工具"，不看参数**——这是产品明确要的语义：用户点一次
「以后都不用问」，这个工具以后做任何事都直接执行。

**策略与令牌分离**：`ToolRegistry::call_with_standing` 命中放行时，自动签发一张
**绑定当前设备 + 当前参数**的一次性令牌并立即消费。执行路径与人工审批完全相同，
`ApprovalGrant::verify` 的校验顺序一行没改。

保留下来的不是限制，是让"我不管"收得回来：

- `revoke` 立即生效（下次调用就重新弹窗）；
- `ToolOutcome::auto_approved` 让审计能区分"用户点的"与"规则替他点的"；
- `active_for(account)` 供设置页列出"这几个步骤已放行"。

7 条用例（`crates/agent-core/tests/standing_approval.rs`）把语义钉住，其中两条是
**产品决定的证据**：`standing_approval_skips_prompt_for_same_tool_with_different_parameters`
与 `standing_approval_covers_destructive_tools_too`。谁想收窄，必须先改用例。

## 4. 真机验证（真模型、真 HTTP）

服务端 `REIN_BIND=127.0.0.1:18091` + `.env` 加载，`POST /v1/runs`：

```
状态: completed | 事件数: 7 | delta块: 5
种类: run.started, run.delta, run.delta, run.delta, run.delta, run.delta, run.completed
回复: 番茄工作法是把工作拆成25分钟专注时段（一个"番茄钟"）加5分钟休息、
     每完成四个番茄钟再长休息一次的时间管理方法。
```

日志里出现 `使用远端模型 model="deepseek-v4.1-flash"`，确认不是回显。

消息侧（同一次对话）：

```
消息数: 2
 - user      | parts: ["text"] | state: final | 用一句话说明什么是番茄工作法
 - assistant | parts: ["text"] | state: final | 番茄工作法是把工作拆成…

搜索"番茄": 2 条
  * assistant | [番茄]工作法是把工作拆成25分钟专注时段…
  * user      | 用一句话说明什么是[番茄]工作法
```

即：**模型输出 → 事件流 → 消息行 → 结构化 parts → 全文索引 → 搜索命中** 一条链全通。

## 5. 顺手修的声明

`features.ai_runs` 从常量 `not_implemented` 改成函数：

- `echo`：没配模型；
- `model:<id>`：配了模型。

仍不用 `available`：`available` 表示"经过发布门槛验证的能力"，而这里只描述
"本进程接的是谁"。启动摘要与 `/v1/protocol` 用同一个函数，不可能互相矛盾。

## 6. 已知边界

1. **不是真流式**：一次请求拿完整回复再切块，用户看到"逐段出现"，但首字延迟等于整段生成时间。
   要真流式得把 `ModelClient` 改成异步/回调，属于接口变更。
2. **`block_in_place` 的取舍**：`ModelClient` 是同步的，网关是 async 的。生产（多线程运行时）
   用 `block_in_place`；`#[tokio::test]` 的单线程运行时会 panic，所以 `run_blocking`
   先判运行时类型。测试里走同步路径（回显模型是纯内存，无影响）。
3. **审计尚未落库**：`auto_approved` 已在返回值里，但还没有审计表。S2 后半与"设置页列出已放行"一起做。
4. **shell 未接真模型**：`nsh check` 仍被并行会话的 agenda 改动挡着，未见绿；
   本轮的服务端事实用 curl + 事件回放验证，不经壳。

## 7. 工具调用（S2c，本轮补完）

模型支持 OpenAI `tools` / `tool_calls`（实测 `finish_reason=tool_calls`），因此走的是
标准协议，不是"自己解析 JSON"的兜底方案。

### 新增

| 层 | 改动 |
| --- | --- |
| `agent-core` | `ToolPrompt`（拥有所有权的工具说明）、`ModelStep::{Text,ToolCall}`、`ModelClient::next_step`（**默认实现退回 `complete`**，所以 `EchoModel` 与所有既有实现零改动）；`utility_tools()` + `TimeNowTool`；`ToolRegistry` 的 `Box<dyn Tool>` 改为 `+ Send + Sync`（注册表进 `AppState` 的前提）；`prompts()` / `summary_of()` |
| `protocol` | 新增 `step.started` / `step.completed`（`KNOWN_KINDS` 10 → 12）；`KIND_HOME_CHANNEL` 归到 `run` |
| `server-core` | `RunPublisher::step_started` / `step_completed` |
| `server` | `drive_run` 里新增工具轮（上限 3 轮）、`OnceModel` 把最终回复灌回 Worker；`AppState` 持有 `ToolRegistry` + `StandingTable` |
| `layering` | 登记 `rein-model-openai`（→ agent-core/domain）与 `rein-server → rein-model-openai` |

### 三个设计决定

1. **工具执行不在 Worker 里**：Worker 是纯状态机（连 tokio 都不依赖），而工具要账号、设备、
   审批、注册表。执行留在服务端，最终回复用 `OnceModel` 灌回去，状态机仍然唯一权威。
2. **结果回灌拼进 prompt**，而不是 OpenAI 的 `role:"tool"` 消息：`ModelRequest` 只有单条
   prompt，没有多轮历史。单轮工具调用够用；要"多轮 + 工具历史"得给 `ModelRequest` 加
   `history`，那是接口变更。
3. **上限 3 轮**：防止"调工具 → 拿结果 → 再调同一个工具"打转；用尽后强制要一次纯文本，
   避免整个 Run 失败。

### 真机验证

```
提示词：先用工具查现在时间，再用一句话告诉我
事件：run.started → step.started → step.completed → run.delta ×N → run.completed
      step.started: "获取当前时间（Unix 毫秒时间戳）…" (time.now)
      step.completed: time.now ok=true
回答：当前毫秒时间戳为 1797148734886，换算后是 UTC 时间 2026 年 12 月 13 日 07:58:55
```

落库后的消息（读端点）：

```
user      | parts ["text"]
assistant | parts ["step","text"]   ← 步骤进了消息，历史里能看到"它做了什么"
```

### 这一轮踩的坑

`max_tokens=2048` 时模型把额度全烧在 `reasoning_content`（实测 4771 字思考），
`content` 为空、`finish_reason=length`，于是 Run 被中断。默认值已提到 **16384**，
并且把"只有思考没有回答"明确报成错误（错误信息里带思考字数）。

### 仍未做

- 只有 `time.now` 一个工具：`focus_tools` 需要 `FocusRecordPort`，端口还没接到服务端。
- 工具上下文里的 `device_id` 是占位：接口层还没有把"这次请求来自哪台设备"传下来。
  当前只读工具不需要它；一旦注册写类工具，必须先补上，否则审批作用域是假的。
- 审批 UI（审批卡 + 「以后都不用问」弹窗）还没接：需要写类工具先落地才有意义。


## 8. 写工具与审批握手（S2d）

### 新增

| 层 | 改动 |
| --- | --- |
| `agent-core` | `NotesPort`（写笔记的端口）+ `SaveNoteTool`（`WritesOwnData`）；`ToolContext.notes`；`AgentError::ToolUnavailable`；`ToolRegistry::risk_of` |
| `server` | `ApprovalDesk`（登记/查询/决定/清理）；`FileNotes`（追加 `notes.jsonl`）；`GET /v1/runs/{id}/approvals`、`POST …/{request_id}`；`x-rein-device` 请求头；`AppState::allow_standing` |
| `routes_run` | 工具轮改成 async：需要审批时**先等，再造上下文** |

### 一个必须记住的编译约束

`ToolContext` 里挂着 `&dyn FocusRecordPort`（不是 `Sync`），一旦它跨 `.await` 存活，
`tokio::spawn` 的 future 就不再 `Send`。所以顺序被固定成：

```
判断是否需要审批 → await 用户决定 → 造 ToolContext → 同步执行
```

把 await 全部放在前面，同步段只碰纯数据。这条写进了 `execute_tool` 的文档注释。

### 真机验证（一次完整的人机握手）

```
提示词：帮我记一下：明天出门带伞
待审批：notes.save | 把用户让你记下的内容写进笔记… | writes_own_data
决定：  {"decision":"once"}
事件：  run.started → step.started → step.completed（time.now 自动通过）
        → step.started → step.completed（notes.save，人工同意后执行）
        → run.delta ×8 → run.completed
落盘：  /tmp/rein-cfg3/notes.jsonl
        {"at":…,"id":"note_…","text":"2026-12-14（明天）出门带伞"}
回答：  记好了 ✅ - 内容：明天出门带伞 - 备注编号：note_…
```

注意模型先调了 `time.now`（只读，不打扰用户），把"明天"算成具体日期，再写笔记。

### 三种决定与三种结局

| 决定 | 结果 |
| --- | --- |
| `once` | 签一张绑定**当前设备 + 当前参数**的一次性令牌并立即执行 |
| `always` | 写入账号级放行表（`StandingApproval`），以后这个工具不再询问 |
| `deny` / 超时 | 这一步按失败收尾，原因回灌给模型，由它如实告诉用户 |

拒绝与超时的文案是分开的（"你拒绝了这一步" vs "等待确认超时，这一步没有执行"）——
混为一谈会让用户以为是系统故障。

### 仍未做

- 审批**卡片**：后端已经有 `GET /v1/runs/{id}/approvals`，壳还没有渲染。
- 「以后都不用问」的**警告弹窗**：产品要求过，属于 UI。
- 放行表只在内存里（进程重启丢失）：需要和 `providers.json` 一样落盘。


## 9. 审批卡与「以后都不用问」的落盘（S2e）

### 界面

`AiPage.ApprovalCard`：AI 想动你的数据时，在输入框上方出现一张卡。

```
需要你同意
把用户让你记下的内容写进笔记
notes.save · 会修改你的数据
[同意这一次]  [以后都不用问]  [拒绝]
```

三个按钮的位置是刻意的：
- 「同意这一次」最左、最常用；
- 「以后都不用问」居中，**并且要先过一层确认**——它是账号级、覆盖这个工具的**任何参数**，
  误点一次代价很大；确认文案直接写明"以后做任何事都不再询问你，可以在设置里撤销"；
- 「拒绝」最右。

壳每秒轮询 `GET /v1/runs/{id}/approvals`（只在有活跃 Run 时），一次只弹一条——
同时弹两张卡会让用户不知道自己在同意什么。

### 落盘

放行表进 `providers.json` 的 `standing` 段（与模型配置同一份文件：它们是同一件事的两半，
"AI 能做什么"与"它做这些事要不要问我"）。启动时 `load_standing_from_disk()` 装载；
读不出来按"什么都没放行"处理——**忘记放行只会多问一次，错误放行会替用户点头**。

### 真机验证：跨重启的记忆

```
第一次 Run（服务端 A）
  待审批：是 → {"decision":"always"}
  磁盘：  providers.json → standing[{account_id, tool_name:"notes.save", revoked_at_ms:null}]

杀掉进程，重启（服务端 B，同一个 REIN_CONFIG_DIR）
  日志：  "已装载账号级放行"
  第二次 Run：待审批 0 条
  step.completed: time.now ok=true
  step.completed: notes.save ok=true   ← 没再问，直接执行
  终态：  completed
```

这就是用户要的语义：点一次「以后都不用问」，从此这个工具的任何操作都直接执行，
**跨会话、跨重启**。


## 10. 记忆（S4a）

### 存储

`apps/server/src/memory_store.rs`：`memory.jsonl`，一行一条 `MemoryItem`（agent-core 的类型，
本身可序列化）。删除靠**整份原子重写**（追加写表达不了"去掉一行"）。

`MemoryStore` 自己留一份 `BTreeMap<String, MemoryItem>`，因为 `MemoryIndex` 只提供"按 id 取"
和"检索"，没有"遍历全部"——而列表、计数、重写都需要它。

### 检索：一个必须知道的坑

`MemoryIndex` 的文本匹配是**整串子串匹配**（`content.contains(query)`）。用"我叫什么？今晚九点半
给我排个会可以吗？"去搜，**永远 0 命中**——记忆等于没注入，而且不报错。

第一次真机验证就是这么失败的：模型回答"我不知道你的名字"，而库里明明有一条"用户的名字叫李雷"。

修法是**不动 `MemoryIndex`**（它是文档里写明的"内存占位实现"），在 `MemoryStore::retrieve` 里：

1. 取本账号全部有效记忆（不做文本过滤）；
2. 用**字符二元组重叠**排序（中文没有空格，分词器是新依赖 + 词典；二元组对实词够用）；
3. 无重叠时按置信度兜底，绝不返回空。

有专门的回归用例 `chinese_sentence_finds_the_related_memory` 钉住这一点。

### 注入

`run_tool_rounds` 用**用户这一轮的原始 prompt** 检索（不是被工具结果改写后的），
取前 5 条塞进 `ModelRequest.context`，由 `OpenAiModel` 放进 system 消息。

用原始 prompt 的理由：工具输出会淹没检索词，"我刚才说过什么"就找不回来了。

### 真机验证

```
写入：用户的名字叫李雷 / 用户最讨厌晚上九点之后安排任何会议
提问：我叫什么？今晚九点半给我排个会可以吗？用一句话回答
回答：你叫李雷；不过你向来不在晚上九点之后安排会议，所以今晚九点半的会我就不给你约了。
```

两条记忆都用上了，而且第二句不是复读——它把"讨厌九点后开会"应用到了新的时间上。

### 一个操作教训

`cargo test` **不会重建 bin 目标**。改完服务端代码后要 `cargo build -p rein-server`
再跑真机验证，否则验证的是旧二进制。第一次的记忆验证失败就是因为这个。

### 仍未做

- `memory.remember` 工具（AI 主动记）：现在写入只有 `POST /v1/memories` 与将来的 reflect。
- 记忆的界面（查看/删除面板）：接口已就绪。
- S7 每日 reflect：把当天的事件变成记忆条目。


## 11. 每日 reflect（S7）

### 流程

```
当天 message.created（会话正文）+ 用户手写笔记
        ↓
一轮独立模型调用："今天有什么值得我一直记得？"（最多 5 条，只输出 JSON）
        ↓
敏感串过滤（密钥/密码/token 一律不落）
        ↓
写入记忆（source = model_candidate，置信度 0.5）
```

### 三个决定

| 决定 | 理由 |
| --- | --- |
| **独立一轮**，不搭对话的顺风车 | 对话时模型只看得到本轮，判断不了"三个月后还重要吗" |
| **幂等**，日期记在 `reflect.json` | 否则每次启动都多一批重复记忆 |
| **`?force=true` 不写标记** | 手动重跑成功不能把定时任务的失败掩盖掉 |

定时器在本地 21 点后跑（不是 00:00）：一天没过完就总结会漏掉晚上的事；
21 点是折中——不等到半夜（用户可能已关机）。需要 `REIN_REFLECT_ACCOUNT` 显式指定账号：
本服务还没有"账号清单"，猜一个账号去总结别人的对话是绝对不行的。

### 真机验证

```
素材：2 轮对话（3 条 message.created）
触发：POST /v1/reflect
结果：写入 5 条，素材 3 条，跳过 0

库中记忆：
  用户叫李雷。
  用户在杭州工作。
  用户是后端开发工程师。
  用户习惯早上六点起床跑步。
  用户晚上九点后不工作。

再触发：{"already_ran_today":true,"written":5}   ← 幂等生效
```

注意 5 条是从 2 句话里拆出来的（"李雷 / 杭州 / 后端开发"被拆成三条）——这正是
"提炼"而不是"抄写"。也正是为什么它值得单独跑一轮。

### 又踩到一个静默 bug

第一次跑的结果是 `memory_ids` 有 3 个、库里只有 2 条：**两条记忆在同一毫秒生成，
`mem_<ms>` 撞了 ID，后一条覆盖了前一条**，而且没有任何错误。

修法：ID 加去重后缀（`mem_<ms>_1`、`_2`…）。回归用例 `same_millisecond_writes_do_not_collide`
钉住这个场景——一次 reflect 连写多条是**常态**，不是边角。

### 仍未做

- 记忆界面（查看/删除面板）：接口 `GET/POST/DELETE /v1/memories` 已就绪。
- reflect 的"看它记了什么"预览：现在只能跑完再去看列表。
- 时区：固定 +8，多时区要账号级设置。


## 12. 日程读取（S4c）

### 新增

| 层 | 改动 |
| --- | --- |
| `agent-core` | `AgendaPort`（只读）+ `AgendaEntry` + `ListAgendaDayTool`（`ReadOnly`，参数 `day_offset`）；`ToolContext.agenda` |
| `server` | `agenda_port::ProjectionAgendaPort` 复用 `routes_agenda::fold_stream`；注册 `ListAgendaDayTool`；工具上下文注入端口 |

### 三个决定

1. **复用 `fold_stream`**，不另写一份折叠。"事件流怎么变成日程列表"只能有一个实现——
   否则"AI 说的安排"和"界面上的安排"迟早对不上。
2. **读失败报错，不返回空列表**。返回空会让模型对用户说"你今天没有任何安排"，
   把一次读取失败伪装成事实。工具宁可失败，让模型说"我没查到"。
3. **用天偏移（`day_offset`）而不是绝对日期**。模型算日期经常出错，而"明天 = +1"永远对。

### 真机验证

```
建日程：产品周会 15:00–16:00
提问：  我今天下午有什么安排？

事件：  run.started
        → step.started → step.completed  (time.now)
        → step.started → step.completed  (agenda.list_day，count=1)
        → run.delta ×5 → run.completed

回答：  今天下午有 1 项安排：
        - **15:00–16:00** 产品周会（地点：3-401），状态：已确认
```

模型先查了时间（决定"今天"是哪天），再查日程——两步都是它自己决定的。

### 时区的诚实说明

`day_bounds` 固定 +8。多时区需要账号级设置，而"猜一个时区"比"永远用 +8 并写清楚"更糟。


## 13. 系统提示与技能（S6）

### 四段内容，各自解决一个具体失败

| 段落 | 没有它会怎样 |
| --- | --- |
| 行为准则 | 模型倾向补全，把"我不知道"写成一段合理但错误的话 |
| 当前时间锚点 | "今天/明天"没有参照，模型要么瞎猜日期，要么每次都花一次工具调用 |
| 工具清单（带风险） | 模型会承诺做不到的事；也不知道哪些操作会打扰用户 |
| `skills/*.md` | 领域流程每次从零想，输出格式飘 |

刻意**不写**语气指令（"要热情""要简洁"）：那是用户设置，硬编码等于替用户决定。

### 实现要点

- `ModelRequest` 新增 `system: Option<String>`，与记忆片段合并成**一条** system 消息。
  两条 system 消息在兼容实现里顺序不保证，而"先看到时间还是先看到记忆"会影响模型先做什么。
- 日期换算手写（Howard Hinnant 的 `civil_from_days`），不引 chrono：只需要年月日时分 + 星期。
- 技能：按文件名排序（保证每次顺序一致）、单文件截 1200 字、总量 3000 字；
  目录不存在 = 没有技能，不是错误。

### 真机验证

```
问：今天是几号、星期几？直接回答，不要调用任何工具
工具：（未调用）
答：今天是 2026 年 12 月 13 日，星期日。          ← 时间锚点生效

技能文件 skills/周报.md 内容：三段式（本周完成 / 下周计划 / 风险），不写客套话
问：帮我写一下这周的周报…
答：**本周完成** - 登录模块重构 / 埋点接入
    **下周计划** - 性能优化
    **风险** - 测试环境不稳定                        ← 技能被严格执行，没有"还需要我补充吗"
```

第二条特别值得看：模型**没有**在结尾问"还需要我补充吗"——技能文件里明确禁止了这一点，
而它照做了。这就是"技能"与"提示词"的区别：前者是用户可写、可改的文件，后者写死在代码里。


## 14. 日程写入与一个"模型自己发现"的 bug（S4d）

### 新增

| 层 | 改动 |
| --- | --- |
| `agent-core` | `AgendaWritePort` + `AddAgendaItemTool`（`WritesOwnData`，参数 `title/day_offset/start_hour/duration_minutes`）；`ToolContext.agenda_write` |
| `server` | `agenda_port` 同时实现读写两个端口；写走与 `POST /v1/agenda` **完全相同**的 `parse_upsert` + `submit_upsert` |
| `agent-core` | **`ToolSpec.parameters` 从 `&[&str]` 改成 `&[ToolParam]`（名字 + 类型）**；`ParamKind::{Text,Integer,Number,Boolean}` |

### 那个 bug 值得单独记下来

第一次真机跑：

```
模型调用 agenda.add_item → 审批 → 执行成功
日历：需求评审 2026-12-13 09:00（今天上午）   ← 错了，应该是明天 15:00
模型说：「这条已经写进去了，但返回的时间对不上——转换出来是今天上午，已经过去了。
        我不确定是工具那边把日期算错了，还是参数没传对。」
```

**模型自己发现了错误并如实上报**，而不是把"加好了"报给用户。

根因不是模型：`ToolPrompt.parameters` 当时是 `Vec<String>`，`build_body` 把所有参数
一律声明成 `"type": "string"`。于是模型按 schema 发来 `"start_hour": "15"`，
工具里 `as_f64()` 拿到 `None`、**静默退回默认值 9.0**；`day_offset` 同理退回 0。

三处一起改：

1. `ToolSpec.parameters` 带类型：`ToolParam { name, kind }`；
2. `ToolPrompt.parameters: Vec<(String, &'static str)>`（JSON 类型名）；
3. `build_body` 按声明输出真实类型。

修完再跑：

```
模型调用 agenda.add_item → 审批（writes_own_data）→ 同意一次 → 执行
回答：已加好了：明天（12 月 14 日，周一）15:00–16:00，需求评审。
日历：需求评审 2026/12/14 15:00:00 → 2026/12/14 16:00:00     ← 正确
```

### 顺手修掉的一个重复确认

第一次跑时模型在文字里先问"要我现在加进去吗？"，而工具本身还会弹审批卡——用户被问两次。
系统提示里加了一条硬规则：

> 3. 需要修改用户数据的操作，直接调用工具——系统会自动弹出确认卡片让用户点头；
>    不要在文字里先问一句「要我加进去吗」，那等于让用户确认两次。

这条是**产品语义**，不是提示词美化：审批卡就是"确认"这件事的唯一入口。

### 仍未做

- 删除 / 修改日程的工具（现在只有新增）。
- 设备归属：写日程时 `device_id` 是临时生成的（`x-rein-device` 到工具层的传递还没做）。
