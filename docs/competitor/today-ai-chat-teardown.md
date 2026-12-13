# Today AI 聊天页拆解（2026-12-13）

样本：`C:/Users/Administrator/Downloads/today-windows-x64.exe`（183,520,992 B，v1.30.0，CompanyName `Today AI`）。
目的不是抄像素，而是把它的**消息模型、组件分层、发送与流式时序、卡牌交互契约**拿出来，对照 Rein_v3 现有 AI Run / 协议 / NSH 壳做取舍。

证据都留在本目录：`evidence/`（抓包样本、实时事件表）、`screens/`（运行截图）。

---

## 0. 怎么拿到这些结论的

| 步骤 | 手段 | 结果 |
| --- | --- | --- |
| 拆包 | NSIS 安装包（`NullsoftInstv`，NSIS-3 Unicode）→ `$PLUGINSDIR/app-64.7z` | 37 个文件 / 540 MB，典型 Electron 目录 |
| 二次拆包 | `resources/app.asar`（48.9 MB）、`resources/web-runtimes/prod.asar`（118 MB） | 主进程代码 + 整个 Next.js 前端 |
| 静态读 | 编译产物 / 路由清单 / Zod 契约 / i18n 字典 | 路由、消息 part 类型、实时事件表、UI 文案 |
| 运行 | 直接跑解包出来的 `TodayCN.exe --remote-debugging-port=9333`，用 CDP 驱动 + 抓包 | 真实交互、真实接口、真实 DOM |

关键事实：**它不是"Electron + 静态页面"，而是"Electron 壳 + 本地 Next.js 服务 + 远程 API"**。

```
TodayCN.exe (Electron)
  └─ 主进程 dist/app（index.js 13 MB、local-agent-host.cjs 635 KB、web-runtime-host.cjs）
  └─ 页面渲染进程 = http://today-desktop.localhost/...
       ├─ apps/web（Next.js App Router + Turbopack，standalone server.js + public 19 MB）
       └─ packages/today-widget-runtime（TCKB 小组件运行时，独立 asar）
  └─ 原生能力 resources/tools/windows/（TodayWindowsPlatformHost.exe、today-windows-foreground.node）
```

本地 origin 是 `today-desktop.localhost`，页面里所有业务请求打 `https://api.todayai.cn/v1/*`。
窗口不是一个：主窗（1200×750 CSS @1.5x）+ 悬浮小窗（520×682，路由 `/chat`）+ 设置面板（`/settings-panel`）等，共 17 个 `dist/pages/*` 辅助页（错误页、录屏胶囊、工具授权、更新、会议提醒…）。

---

## 1. 产品心智模型：三块，不是一块

进入应用后（首次是"让我在这台设备上也更了解你"的本地连接器引导），主界面是**固定两栏**：

```
┌──────────────────────── 600px ────────────────────────┬─ 592px ─────────────────────────┐
│  聊天栏 aside[aria-label=聊天]                          │  内容栏（Remix/Opal Pane）        │
│  ├ 头像 + 名字胶囊 + 在线小点                            │  ├ 顶部胶囊 Tab：Today / 记忆 / AI名 │
│  ├ 搜索 / 语音播报 / 设置（右上 3 个圆钮）                │  ├ 右侧 筛选、左缘 收起侧栏、中间拖拽分隔 │
│  ├ 消息流（max-w 830px，时间分隔条、消息、AI 生成声明）    │  └ Today 简报流 / 记忆 / AI 人格页   │
│  └ 底部：灵感按钮 + 输入框（+ 附件 / 语音 / 发送）        │                                   │
└────────────────────────────────────────────────────────┴─────────────────────────────────┘
```

所以它的"AI 聊天页"= **对话 + 内容面** 一个整体：

- **对话**负责"问我、给我截图式结论、帮我动手"；
- **右栏 Today** 是 AI 主动编排的产物（早间简报、周末取舍、可执行 CTA），每条都可回灌到对话（`问问 %AI_NAME%`）；
- **右栏 记忆 / AI 人格页**是第三块：AI 自己的头像、人格名、"从 2026年11月7日起陪伴 lumenshen"、动态/定时/**日记**（AI 用第一人称写"三句话，一天"），还有 `rapport.updated.v1` 这类关系度事件。

这三块共用一套消息/卡片模型，右栏的简报卡和左栏的问答卡在实现上是同一类"结构化 part"。

---

## 2. 聊天栏的组件树（来自实际 DOM）

```
aside[aria-label=聊天]
└ div.relative flex size-full min-w-0 flex-col
  ├ header
  │ ├ 头像按钮 aria="%AI_NAME% profile"（58×58，三层 img 叠放做加载渐变）
  │ ├ 名字胶囊 aria="%AI_NAME%" + 状态点（span tabular-nums）
  │ └ 右侧三钮：aria="搜索" / aria="语音播报" / aria="Open settings"（32×32 圆钮 + 白色玻璃底）
  ├ main.flex flex-1 flex-col overflow-hidden
  │ └ 滚动区（scrollbar-width:none，自定义滚动条 thumb）
  │   └ 逐条 block：div.mx-auto w-full max-w-[830px] px-5.25
  │     ├ 时间分隔：span.text-xs「12月11日周五 · 14:53」/「今天 12:48」
  │     ├ 消息块：div.group/message + items-start（AI）| items-end（用户）
  │     │ ├ div.relative w-full min-w-0 → 内容（按 part 渲染）
  │     │ └ div.mt-1 flex flex-wrap gap-1.5 ps-1.5 → 悬停动作行
  │     │     aria="复制" "回复" "朗读" "分享" "点赞" "更多"
  │     └ 结尾：span「内容由 AI 生成」
  └ footer.pointer-events-none absolute inset-x-0 bottom-0 z-20（渐变从聊天区淡出）
    └ div.max-w-207.5 px-5.25
      ├ 「✦ 灵感」launcher（按钮 yWscpW_launcher，79×40，位于输入框右上）
      └ 输入框 div.grid grid-cols-[auto_minmax(0,1fr)_auto]（背景 rgba(255,255,255,.8)）
        ├ aria="添加附件"（28×28）
        ├ div[role=textbox][aria-label=Message] contenteditable（Lexical：class DdqCvq_lexicalInput，内部 <p><br>）
        │   + 占位文字「和%AI_NAME%聊天」（独立绝对定位层，不是 placeholder 属性）
        └ aria="语音消息"（28×28）+ aria="发送"（28×28，发送/停止复用同一钮）
```

几个直接可抄的细节：

- **占位文字是独立层**：`contenteditable` 不能靠 `placeholder`，它用绝对定位的 `pointer-events-none` 文本层。
- **消息动作行常驻 DOM、悬停才显**（`group/message` + `mt-1`），不是弹层。
- **滚动区自带自定义滚动条**且内容底部留 `pb-7` 给输入框让位（footer 是 absolute 覆盖层，不是 flex 子项）。
- 消息列表宽度固定 `830px` 居中，与栏宽解耦，所以窗口变宽时气泡不会无限拉伸。

---

## 3. 消息模型：`body.parts[]` 判别联合（核心）

抓到的真实响应（`evidence/messages-response.sample.json`）：

```jsonc
{
  "id": "msg_aw_a6d7…",
  "conversationId": "QdcpIYNeiw49OMonC4Nfmg2815suRBEZ",
  "threadId": "01a26dc9-7d57-742e-b0c4-aafdf7dcb202",
  "cursor": "eyJ2IjoxLCJ0IjoxNzk3MTM4MjU4MzMzLCJpZCI6Im1zZ19hd18…",
  "role": "assistant",
  "state": "completed",
  "isFinal": true,
  "clientMessageId": "00001M9PWKVN9NTFFV0EAJQ68F65Z",
  "originClientMessageId": "…", "originMessageId": "…",
  "originTriggerType": "asst_response",
  "createdAt": "2026-12-13T05:04:18Z", "updatedAt": "…",
  "reactions": { "complete": true, "items": [] },
  "body": { "parts": [ { "messageType": "text", "content": { "text": "…" } } ] }
}
```

要点：

1. **消息是"有状态的文档"**，不是 token 流：`state`（`in_progress` / `completed` / `failed_retriable` / `interrupted` / `expired`）+ `isFinal` 表示"这条还会不会再变"。
2. **`cursor` 挂在消息上**，增量拉取按"消息时间线位置"游标，而不是 run 的 seq。
3. **`clientMessageId` 全局唯一（ULID）+ `isDuplicate` 回执**，与 Rein 的 outbox 幂等同一思路；服务端同时回 `canonicalMessage`（我理解的"规范化后的这条消息"）。
4. `threadId` 与 `originTriggerType` 让"谁触发这个回答"可追溯（这里是 `asst_response`）。

### part 类型全表（静态提取，含 UI 组件对应）

| `messageType` | content 关键字段 | 渲染/交互 |
| --- | --- | --- |
| `text` | `text` | Markdown 气泡；AI 侧满宽、用户侧右对齐 |
| `turn` | `text: string[]`、`toolCallIcon`、`toolCallStatus: in_progress\|completed` | **工具步骤行**："查看今天的日程"+图标，运行中转圈、完成变勾 |
| `task` | `taskId`、`conversationId`、`name`、`status`、`stateVersion`、`isFinalResponse` | 长任务卡（与 `task.*` 实时事件联动） |
| `qa_single_select` | `prompt`、`options`、`submitMode?: immediate`、`response{selectedOptionIds,respondedAt}` | 单选卡；`immediate` 表示点选即提交 |
| `qa_multi_select` | 同上 + `otherText` | 多选卡（运行截图里那张"平时爱听什么类型的歌"） |
| `qa_connector_auth` | `prompt`、连接器展示名、`response{connectorAuthorized}` | 第三方授权卡 |
| `qa_multi_page` | `pages:[{id,prompt,type:'select'\|'time',multiSelect,options[] / fields[]}]`、`response{answers[]}` | **分页问卷**：运行截图 1/3，底部「下一个」+ 左右箭头 |
| `qa_cardflow_single` | `entryCardId`、`cards[]`、`status`、`expiredReason` | 卡片流（一题一屏的引导） |
| `brief_card` | `text`、`url`、`targetType:'link'`、`icon:'brief_morning'`、`metadata.todayBrief{version:'v3',batchId,pushedAt}` | 右栏/对话里的简报入口卡 |
| `today_client_card` | `cardId`、`cardType:'health_sleep'\|'health_workout'`、`schemaVersion`、`dataRevision`、`localDate`、`data{…}` | 健康卡（睡眠分期、HRV、心率对比等） |
| `automation_card` | `ruleId`、`operation`、`name`、`iconName`、`version`、`schedule{displayText}` | 「已为你创建每日简报」→ 自动化卡 |
| 附件 | `type: image\|text\|pdf\|file\|voice`、`storagePath/url`、`voice{durationMs, container:'ogg', codec:'opus', waveform[], transcription{status,transcript,languageCode}}` | 附件预览 / 语音转录 |
| `unsupported` | — | 老客户端兜底：渲染"暂不支持"，不炸 |

另有独立于 parts 的"灵感"卡（`data-slot="chat-idea-recommendation-card"`）：

```
看你网易云用得挺多，我可以每天按你的口味挑一首歌…
🎵 网易云每日荐歌 / 按你的听歌口味，每天推一首
[试一试]  [✦ 查看更多灵感]
```

点「试一试」→ 直接产出一条**用户消息**（实测就是 `网易云每日荐歌 我想试试这个灵感 🎵`），不是你手打的一句话。也就是说：**"灵感"是把 AI 建议转成对话意图的快捷入口**，用户消息可以带结构化"意图标签"。

---

## 4. 发送与流式时序（实测抓包）

```
用户按发送
  ↓
POST https://api.todayai.cn/v1/messages        → 202 Accepted
  body: { clientMessageId: ULID, … }
  resp: { threadId, messageId, clientMessageId, createdAt, isDuplicate, canonicalMessage }
  ↓                                        ← 立即返回，不等生成
GET  /v1/conversations/messages?isMainChat=true&after=<cursor{ v,t,id }>&limit=100
PUT  /v1/conversations/read-position
  ↓
实时通道（契约见下）推送 chat.tool_started.v2 / chat.message_updated.v2 / chat.run_completed.v2
  ↓
消息 state: in_progress → completed, isFinal: true
```

要点：

- **接口是"提交 + 拉取/推送"两段式**，不是 `text/event-stream`。实测一次发送后紧接着 `GET …after=<cursor>`，且两次轮询的响应长度在增长（845 → 1712 B），说明**"增量拉取"是正式路径之一，实时推送是加速路径**。
- 游标是 base64 的 `{"v":1,"t":<微秒>,"id":"<msgId>"}`，服务端稳定可续。
- 客户端对实时流有一套**"快照 + 增量 + 批量修复"**的状态机（编译产物里的埋点名）：
  `canonical.realtime.snapshot_received`、`lifecycle_received`、`batch_repair_queued / failed / rate_limited`、`snapshot_apply_stuck`、`identity_mismatch`、`invalid_event`、`reaction_received`、`presentation_received`、`realtime_committed`。
  即：**断流/跳号 → 申请批量补洞（有限流），快照应用卡住有超时兜底，身份不匹配直接丢**。

### 实时事件表（`evidence/realtime-events.txt`，51 条，节选）

| 域 | 事件 | 用途 |
| --- | --- | --- |
| chat | `message.new`、`chat.message_ready(.v2)`、`chat.message_updated.v2`、`chat.tool_started.v2`、`chat.tool_completed.v2`、`chat.run_completed.v2`、`chat.run_failed.v2` | 消息生命周期与工具过程 |
| chat | `chat.presentation.updated.v1`、`chat.message_reactions_updated.v1`、`chat.browser_activity.v1` | 表现层更新（如卡片状态）、点赞、浏览器代理活动 |
| task | `task.created/started/completed/failed/stopped/updated`、`task.plan.*`、`task.step.*`、`task.run.tool_started/tool_completed/agent_turn_completed/completed/failed`、`task.output.ready`、`task_recommendations.ready.v1` | 长任务：计划 → 步骤 → 产出一致的完整生命周期 |
| 其它 | `automation.*`、`connectors.changed.v1`、`local_agent.event.v1`、`memory.file_changed.v1`、`day_in_progress.events.changed.v1`、`profile.changed.v1`、`rapport.updated.v1`、`pricing.notices.changed.v1`、`phone_call.transcript.v1`、`agent_indicator.status.v1` | 自动化、连接器、本地代理、记忆、日程当日进度、人格/关系、计费、通话转录 |

对比我们：Rein 现在是"`run.delta` 逐条写库 + `after_seq` 分页"。Today 的粒度更粗（**消息级** `message_updated`，而不是 token 级 delta），换来的是**消息可以随时重放/纠错**（服务端持有完整文档，客户端只要"最新的那条消息"）。这是一个明确的架构分岔点。

---

## 5. 客户端交互契约（除了"能聊"，它还多做了一层）

| 能力 | 证据 | 说明 |
| --- | --- | --- |
| 工具审批（三态） | `chat.toolApproval.title=工具权限`、`once=仅此一次`、`always=始终允许`、`reject=不允许`、`expired=已过期` | 工具执行前弹审批，支持"记住"；过期态单独处理 |
| 停止/跟随 | `chat.send-follow-stop`、`chat-send-follow-pending` | 发送钮在生成中变成"停止"；后续消息排队 |
| 语音 | `chat.voiceDictate=语音消息`、`chatHoldSpeak`、`voiceError.{tooShort,tooLong,microphoneDenied,unsupported,noAudio}` | 按住说话；错误态齐备 |
| 语音播报 | header「语音播报」+ `/v1/speech/synthesize`、`/v1/speech/settings` | AI 回复可朗读 |
| 反馈 | 点赞/点踩 → `feedbackReasonTitle`「告诉我们更多」→ 原因 + 详情 + 截图附件 → `ratingThanks` | 点踩走结构化反馈，可带图 |
| 分享 | `chat.share.copyLink`、`generateImage`（带二维码的分享图）、选择消息分享、分享页 `aiDisclaimer` | 分享是产品级功能，不是复制文本 |
| 搜索 | `chat.searchPanel.description=搜索消息、文件、链接、图片` | 会话内搜索是一个独立面板（`/chat-history-search`） |
| 工具/MCP | `/v1/mcp-servers`、`/v1/mcp-servers/probe`、`/v1/devices/local-agents`、`/v1/local_agent.*` | 工具来自 MCP + 本地设备代理，51 个工具（`tool-manifest-identity.json`） |
| 首启引导 | 运行截图：5 张本地连接器卡（Windows 桌面 / 下载 / 文稿 / 本地文件 / 命令行）+「连接」+「继续」，脚注"数据加密、仅用于服务你、可随时断开" | **先谈权限，再进聊天**；权限以"卡片"呈现，不是系统弹窗 |

---

## 6. 它做得好的三件事（值得学）

1. **一种模型喂三种界面**。同一套 `parts` 既渲染对话气泡，也渲染右栏简报/健康/自动化卡；`qa_*` 卡既是引导问卷，也是运行期的追问（1/3 分页那张卡就是运行时出现的）。我们把"问答卡/工具步骤/任务"拆成组件库而不是写死在 AI 页里，收益更大。
2. **流式的"可纠错"设计**。消息级增量 + 快照 + 批量补洞 + 幂等回执，比 token 级 SSE 更能撑住"切设备、断线、重进"。Rein 的 `cause` 里已经有 outbox/ACK/cursor，缺的是**消息文档化**（`state`/`isFinal`/`parts`）和**快照补洞**。
3. **降级路径都在 UI 文案里**。`messageSendFailed`、`composerUnavailable`、`qaCard.saveAnswerFailed` vs `refreshAfterSaveFailed`（"答案已存但卡刷新失败"）、`toolApproval.failed`（"拿不到最新状态"）、`fileTooLarge`、`fileUnreadable`、`renderError`、`voiceError.*` —— 这套"失败也用一句话说清楚"的粒度，比功能本身更值得抄。

## 7. 不该照搬的

1. **消息存服务端全文档 + 轮询**：代价是后端必须持有完整对话文档和 revision，且每次更新整条消息都下发。Rein 现在 `run.delta` 已落库；如果要走它的路，等于把 Run 语义整体换成"消息文档语义"——**先想清楚再改**，不要为了卡牌把协议推倒。
2. **5 个本地连接器 + MCP + 本地代理进程 + TCKB 组件运行时**：这是十几个人的工程。Rein 的 `plugin-h![[today-ai-memory-teardown]]ost` 已有能力授权表，先做**一个**连接器（比如本地文件）验证链路。
3. **AI 日记 / 人格化叙事**：效果来自 prompt 与内容运营，不是工程；而且和"日程时间主轴"的定位不完全重合。
4. **首启就要求 5 项系统权限**：转化率赌博。Rein 更适合"用到才要权限"（首次工具调用时弹审批）。

---

## 8. 落到 Rein_v3 的分期建议

| 期 | 做什么 | 对应 crate / 应用 |
| --- | --- | --- |
| P0 | **消息 parts 模型**：`Message{role,state,isFinal,parts[]}`，`part = text \| turn \| task \| qa_single \| qa_multi \| qa_multi_page`；前端做一张 `messageType → 组件` 注册表 | `crates/protocol`（帧/枚举）、`apps/nsh-shell`（渲染注册表） |
| P1 | **发送时序对齐**：`clientMessageId` 幂等 + `canonicalMessage` 回执 + `isDuplicate`；消息 `state` 驱动 UI（`in_progress` 时显示 typing/步骤） | `crates/server-core`（幂等已有）、`crates/client-core`（outbox 已有） |
| P2 | **快照 + 补洞**：在现有 `after_seq` 增量上补 `snapshot` 与 `batch_repair`（限流 + 超时兜底），并把埋点学它命名 | `crates/client-sync`、`crates/server-sync` |
| P3 | **卡牌 part**：先把 `qa_multi_page`（引导问卷）与 `idea_card`（试一试）做出来——它们能立刻用在 onboarding 和 AI 建议上 | `apps/nsh-shell` 新组件目录 |
| P4 | **工具三态审批**：`仅此一次 / 始终允许 / 拒绝` + 过期 + "拿不到最新状态"兜底 | `crates/agent-core`（审批令牌已有，补交互语义） |
| P5 | **长任务卡**：`task` part + `task.plan/step/*` 事件 | `plugins/focus`、`plugins/timetable` 的第一个受益方 |

**最小可验证一步**：把现在 `EchoModel` 的回显，改成产出 `parts:[{text}, {turn}]` 两条 part 的一条消息，前端按注册表渲染。这一步就能验证"消息文档化 + part 注册表"是否值得全面替换 Run 的 delta 语义。

---

## 9. 没验证到的（别当成结论）

- **实时通道的传输层没抓到**：页面在 hook 安装前就建好了 socket，且该 Electron 构建下 CDP 的 `Network` 域不派发事件；WS 只是从契约与埋点推断存在，**没有实测帧**。
- **没抓到一次真正用工具的回复**（本地连接器未授权），`turn` part 的运行时外观来自样例数据与组件命名，不是截图。
- 右栏「记忆」页、计费/付费墙、`qa_connector_auth` 的授权回跳未展开。
- 点「添加附件」会拉起**原生文件选择框**，在本机被中断，之后未再尝试（避免干扰正在使用的桌面）。
- 文案以运行截图 + 日文/繁中字典为准；简中字典与它们同构，个别措辞可能不同（例如繁中 `chat.more=更多`、`chat.aiGeneratedNotice=內容由 AI 生成`）。

---

## 附：文件索引

- `screens/01-main-two-pane.png` — 两栏主界面（聊天栏 + Today 简报栏）
- `screens/02-sending-typing.png` — 发送后 typing 三点态
- `screens/03-reply-done.png` — 回复完成（左 AI 满宽、右用户气泡）
- `screens/04-ai-profile-diary.png` — AI 人格页：动态 / 定时 / 日记
- `screens/05-chat-panel-520x682.png` — 悬浮小窗（`/chat` 路由）
- `evidence/messages-response.sample.json` — 真实消息文档（含 parts）
- `evidence/requests.sample.json` — 一次发送涉及的全部请求
- `evidence/realtime-events.txt` — 51 条实时事件名
