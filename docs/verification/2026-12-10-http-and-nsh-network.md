# 验证记录：HTTP 消息端点与 NSH 网络栈（2026-12-10）

> 编号：FW-AUTO-005
> 范围：服务端 HTTP 消息读写端点、NSH 客户端传输层、以及「NSH 运行时能否访问本机服务端」的实证。

## 1. 为什么需要这一轮

在此之前，服务端只有 WebSocket 命令通道，而 **NSH 运行时只提供 `fetch`、没有 WebSocket**（见官方「网络」文档）。结果是：客户端能打包、能启动，但**连不上服务器**——「全部预期效果」缺最关键的一环。

## 2. 服务端：HTTP 消息读写端点

新增（`apps/server/src/routes_messages.rs`）：

```
POST /v1/conversations/{conversation_id}/messages
GET  /v1/conversations/{conversation_id}/messages?after_seq=<u64>&limit=<usize>
```

### 设计要点

| 决策 | 理由 |
|---|---|
| HTTP 写入也走 `CommandService::submit` | 策略白名单、幂等、`conv:` 归属、`seq` 定序只有一处实现；绕过它直接 `append` 会让 HTTP 写入不经策略校验、重试写出重复事件、与 WS 写入交错时产生序号空洞 |
| `spawn_blocking` 包住提交 | 同步 SQLite 写不能跑在 async worker 上；锁只在闭包内获取与释放 |
| 限流在 `spawn_blocking` **之前** | 避免「已分配 `seq` 再拒绝」留下永久空洞 |
| 未登记会话与别人的会话返回**同一份字节** | 403 响应不含 `conversation_id`，防止会话枚举 |
| 轮询 `after_seq` 超过高水位返回空页 | 轮询错过窗口是正常的，不该 409；只有历史被裁剪/中段空洞才 409 `RESYNC_REQUIRED` |
| `Accepted` 时扇出给 WS 订阅者 | 同一账号的 WS 客户端订阅了 `conv:` 时必须实时收到 HTTP 写入的消息 |

### 幂等的实现难点（值得记录）

`idempotent_ops` 的唯一键是 `(account_id, device_id, op_id)`，而 **HTTP 请求没有设备身份**。若每次请求生成随机设备，同一个幂等键永远查不到首次记录。

处理：按账号 UUID 派生一个稳定合成设备 `dev_<同一 uuid>`，同一账号共享一个幂等作用域。

另一个坑：`submit` 的请求哈希包含 `message_id` / `created_at`，重试时重新生成这两个字段会得到不同哈希、被误判为 `DUPLICATE_OP`。因此在同一把锁内先 `lookup`，若首次记录与本次请求语义相同（同会话、`role=user`、同 `text`）就**原样复用首次载荷**，让 `submit` 走 `Duplicate` 分支返回首次的 `seq`。若同一个键配了不同正文，则不复用，返回 409——绝不把旧消息伪装成成功。

**遗留**：若将来引入真实 HTTP 客户端身份（如 `x-rein-device`），应改成读该身份并做校验。

### 测试

`apps/server/tests/messages.rs` 14 条，覆盖：`seq` 递增、同键去重（`seq`/`message_id`/`created_at` 相同且后端只有 1 条事件）、同键不同正文 → 409、非法键 → 400、空/超长文本 → 400 且无事件（恰好 8000 字符 → 201）、非 user 角色 → 400、未登记/别人的会话读写均 403 且响应体逐字节相同、分页游标、跳过非 `message.created` 事件但 cursor 前进、超出高水位返回空页、限流 429 带 `retry_after_ms`、裁剪后 409 + `reason=trimmed`。

真实 curl 闭环（服务端进程 + `curl`）：

```
POST /v1/conversations                          → {"conversation_id":"conv_01a2…"}
POST /v1/conversations/{id}/messages            → 201 {"seq":1,"message_id":"msg_01a2…"}
GET  /v1/conversations/{id}/messages?after_seq=0 → 200 {"cursor":1,"messages":[{"seq":1,"text":"…"}]}
同 idempotency-key 重发                         → 201 同一 seq，GET 仍只有一条
after_seq 超过高水位                             → 200 {"messages":[],"cursor":1}
别人的账号读同一会话                             → 403 与「不存在」逐字节相同
```

## 3. NSH 客户端传输层

新增 `apps/nsh-shell/src/host/http.ts`：`HttpHostApi`（`createConversation` / `sendMessage` / `listMessages` / `pollMessages`）。

- 轮询**串行**：上一轮没回来就跳过，避免弱网下重叠请求乱序覆盖游标；
- 错误区分 `NETWORK`（可重试）与服务端拒绝（重试无用），带 `code` / `status` / `retryAfterMs`；
- `nsh check` 通过；`nsh test tests/host-http.test.tsx` → 3 passed（配置校验，不依赖网络）。

## 4. 关键实证：NSH 运行时能否访问本机服务端

### 发现：`nsh test` 的运行时**没有网络栈**

```
✗ 建会话 → 发消息 → 按游标读回
  无法连接 http://127.0.0.1:18091：TypeError: Network request failed: this host has no network stack
```

这是环境限制，不是代码错误：测试宿主沙箱不提供网络。因此 `nsh test` 只能验证纯逻辑，**不能**作为端到端证据。

### 实证：`nsh run --target windows` 下 `fetch` 可用

用一个独立探针应用（`mount` 时 `fetch` 本机 `rein-server` 的 `/healthz`，结果写进 `Text`）在真实 Windows host 中运行，截图读到：

```
NSH network probe
OK 200 {"protocol_version":1,"service":"rein-server","status":"ok",…
```

结论：
- NSH 的 `fetch` 在真实运行时**可以**访问本机 HTTP 服务；
- 因此「NSH 壳 → 服务端」的链路在传输层是通的；
- `nsh test` 无网络，任何端到端断言都不应写在那里。

验证后已终止 `nsh-windows-host.exe` / `nsh.exe` / `rein-server.exe`，`tasklist` 确认无残留。

## 5. 当前仍缺的一环

传输层通了，但 **Rein 应用本身还没接线**：`App.tsx` 仍用 demo 数据，日程页读不到真实数据。

原因是服务端**没有 agenda 端点**（`agenda.query` 一直是 static catalogue，没有 dispatch，见 `docs/archive/2026-12-09-agenda-page-handoff.md` 的 D8 行）。

所以「全部预期效果」的剩余部分是：

1. 服务端 `GET /v1/agenda?from=&to=`（读 `agenda:` 流的投影）；
2. `App.tsx` 把 `agenda.query` 接到 `HttpHostApi`；
3. 三端真机渲染与交互验收。

## 6. 测量

| 项 | 结果 |
|---|---|
| `cargo test --workspace` | 649 passed / 0 failed |
| `cargo test -p rein-server` | 166 passed |
| `nsh check` | 通过 |
| `nsh test tests/host-http.test.tsx` | 3 passed |
| `nsh test tests/host-http-e2e.test.tsx` | 无法在本环境验证（测试宿主无网络栈） |
| `nsh build` / `nsh package --target windows` | 成功（产物见 `docs/release-readiness.md`） |

## 7. 免责

- 未验证：三端真机渲染、Python/Node 之外的其他客户端、真实 TLS。
- `apps/nsh-shell/tests/host-http-e2e.test.tsx` 已写好但在本环境**跑不起来**（测试宿主无网络），保留它是因为在提供网络的 CI 上它应该能跑；**不要**把它当成已通过。

## 8. 日程端点与壳接线的进展（同日补充）

### 已完成：`GET /v1/agenda`（15 条测试）

两种响应形态不混用：不带 `after_seq` 返回折叠后的 `items`，带 `after_seq` 返回增量 `events`。

**一处规格纠错**：任务里写的事件名是 `agenda.created/updated/deleted`，仓库真实契约是 `agenda.item_upserted` / `agenda.item_deleted`（`crates/protocol/src/event.rs`，`CommandPolicy` 与客户端投影都只认这两个）。按错误名字实现会「写得进、读不到」。

### 已落地：壳侧映射（8 条测试）

`apps/nsh-shell/src/host/agendaSource.ts` 的 `toAgendaRows(items, now)`，UTC 毫秒 → 相对今天的日偏移 + 本地小时。跨天截到 24、结束 ≤ 开始给最小可见时长、`cancelled` 不显示、非法时间戳跳过。

### 未完成：壳的 UI 仍未显示真实数据（有明确诊断）

实测链路：

1. 用 Node 内置 WebSocket 向 `agenda:<acc>` 写了两条 `agenda.item_upserted`，`ACK accepted seq=1/2`；
2. `GET /v1/agenda`（curl）返回两条真实条目 —— 服务端侧完全正确；
3. 启动 `nsh run --target windows`，**服务端日志里确实收到了壳的 `/v1/agenda` 请求**；
4. 但截图里日程页仍显示演示数据（英语口语、长跑 5km…）。

所以问题在壳侧的 signal 更新，不在端点。当前实现把 `state` 的 `items` 在 `effect(() => connectHost())` 的**异步回调**里替换；NSH / QuickJS 下这种「渲染周期外更新 signal」没有触发重绘。

**下一步的正确做法**（已确认方向，未实施）：改用 NSH 的 `resource()` 承载异步数据，或在 `App()` 里为 `items` 单独建 signal 并显式传给页面，而不是在异步回调里改 `DemoState`。

**验证过程中的两个真实收获**：

- 我构造的第一版 `agenda.item_upserted` 载荷让 `GET /v1/agenda` 直接 500（UUID 少一位、`EntityId`/`AccountId` 是 `#[serde(transparent)]` over `Uuid` 所以 payload 必须用**裸 UUID**，带前缀只出现在 frame 与 HTTP 输出）。这正好复现了「一条坏事件挡住整个账号日程」的隐患。
- release 二进制是端点上线**之前**构建的，第一次 curl 是 404。端点上线后必须重新 `cargo build --release`。

## 9. 壳接线的根因与进展（同日补充）

上一节记的「异步 signal 更新不触发重绘」只是**表象**。继续追查后发现真正的阻塞点：

**`src/demo.tsx` 里日程页的 `projected()` 用的是模块级常量 `BASE_ITEMS`，根本没有读 `state.items`。**

也就是说 `DemoState.items` 是一个装饰性字段：即使把它换成真实数据，日程页也不会变。这解释了为什么服务端收到了请求、`state.items` 也更新了，界面却丝毫不动。

### 改动

把 5 处 `BASE_ITEMS` 改成从 `state` 取：

| 位置 | 改法 |
|---|---|
| `projected()` | 加 `items: readonly AgendaBaseItem[]` 参数，内部改用该参数 |
| `buildDayPeriod` / `buildWeekPeriod` / `buildMonthPeriod` / `buildQuadrantPeriod` / `buildBrowsePeriod` | `projected(state.items, …)` / `buildWeekModel(state.items, …)` / `buildMonthModel(state.items, …)` |
| `buildStrip()` | 加 `items` 参数 |

`AgendaBaseItem` 的 `kind`/`status` 是可选字段，`DemoItem` 可直接赋给它，没有类型撕裂。

### 结果（截图证据）

服务端用 WS 写入两条 `agenda.item_upserted`，壳启动后：

- 改前：`本地时区 · 7 项`（演示数据）
- 改后：`本地时区 · **2 项**`，chips 变为 `2 项 · 课表`

**真实数据确实进入了 UI**。`agendaItems` 初值设回 `null` 后仍是 2 项，说明是 `fetch` 成功写入的，不是探针值。

### 时间轴与左侧列表（已修复）

两处遗留问题都已定位并修复：

| 问题 | 根因 | 修法 |
|---|---|---|
| 时间轴空白 | `DemoItem.start` / `end` 是**当天分钟数**（`hour * 60 + minute`），而我按小时传了 `9`——它被当成「第 9 分钟」，画到了可视区外 | `toAgendaRows` 改为 `startMinute = getHours()*60 + getMinutes()`；跨天钳到 1440、最小可见时长 15 分钟 |
| 左侧列表仍是演示数据 | `App.tsx` 的 `list={demo.demoList(state())}` 走的是独立的 `demoList`，没有应用 `items` 覆盖 | 与 `agenda` 同样传 `{ ...state(), items: agendaItems() ?? state().items }` |

修复后截图证据：左侧「日程 2 项 / 09:00 产品评审 / 14:00 周会」，时间轴两块分别在 09:00-10:00 与 14:00-15:00 —— **全部来自服务端**。

### 仍未完成

| 问题 | 状态 |
|---|---|
| 日程写入口 | 仍只有 WS；壳只有 `fetch`。需要 `POST/PATCH/DELETE /v1/agenda` |
| 其他页面 | AI / 番茄钟 / 插件页仍读演示数据 |
| 三端真机 | 只在 Windows 上跑过 |

### 教训（值得记住）

排查顺序应该是「先确认 UI 真的读了这份数据」，而不是先怀疑异步时序。我先按「signal 更新不触发重绘」改了两轮（`effect` + 独立 signal），直到把 `agendaItems` 初值设成一个可见探针、发现界面**依然不动**，才被迫去读 `demoAgendaProps` → `buildPeriod` → `buildDayPeriod` → `projected` 这条链，发现它压根不读 `state.items`。

另一个具体发现：`effect(() => connectHost())` 里不读任何 signal，NSH 的 `effect` 依赖为空时**不会运行**——实测一次请求都没发出去。改回函数体直接调用 + 模块级 guard 才正常。

## 10. 日程写端点与写入闭环（同日补充）

### 服务端：`POST /v1/agenda` + `DELETE /v1/agenda/{item_id}`（26 条测试）

- `POST` 是**整份 upsert**：同一 `item_id` 再提交就是更新，服务端把 `revision` 加一；
- `revision` 由服务端从当前投影算出，**不接受客户端指定**；读 revision 与写事件在同一把锁里，避免两个并发 POST 写出同一版本；
- `DELETE` 存在 → 200 + `seq`；不存在 → 204（不写事件、不占 seq）。两者的选择理由：真正追加了事件时调用方需要 `seq` 才能确认权威写入；「什么都没做」没有可报告的序号；
- `account_id` / `revision` / `id` 出现在请求体里 → 400（服务端权威字段）。

### 写时校验修掉了「一条坏事件挡住整个账号」

之前 `agenda.item_upserted` 的载荷在写入时不校验，一条坏载荷会让 `GET /v1/agenda` **永久 500**（我在验证时亲手复现过：UUID 少一位）。

现在写入口把请求体组装成完整 `AgendaItem` 并反序列化校验，失败 → 400 且不写事件；落库载荷由已校验类型重新序列化，未知字段一律丢弃。

**但它不能修复已经写进流里的旧坏数据**——伪造的历史坏事件仍让 `GET` 500。代理明确报告了这一点，并且**没有**为了「测试好看」而偷偷改读路径语义。后续若修，应把损坏载荷报成可恢复信号（如 `RESYNC_REQUIRED` 或隔离），而不是 500 或静默跳过；那是需要评审的独立变更。

### 壳侧：一个真 bug 被代理发现

`toError` 原本按 `{ error: { code } }` 解析，而服务端返回的是 `{ "error": "CODE", "message": "..." }`——**壳把每个 4xx/5xx 都显示成 `HTTP_<status>`，真正的错误码从未到达界面**。已改成兼容两种形状。

### 写入闭环实测

```
POST /v1/agenda → 201 {"item_id":"ent_...","revision":1,"seq":4}
GET  /v1/agenda → cursor=4, items 含「今天 11 点（HTTP 写入）」
壳重启后无障碍树：
  [21] Text "3 项"
  [43] Button "11:00 今天 11 点（HTTP 写入） 60 分钟 · 课表"
  [69] Button "今天 11 点（HTTP 写入） 11:00 到 12:00，来源 课表"
```

写入 → 读取 → 渲染全通。

### 「新建日程」按钮已点亮

`src/toolbar.ts` 的两处 `disabled: true` / `WRITE_PENDING` 已移除，`onToolbarAction` 增加 `newAgenda` 分支：在下一个整点建一条一小时的日程并写服务端，成功后重读列表。

**诚实说明**：按钮的点击没能在自动化里验证成功——NSH 窗口高频重绘，截图帧在点击前就 `STALE_FRAME`，而 `perform_action` 报 `no app bound`。写入闭环是用 curl + 无障碍树读到新条目来验证的（同一条链路：API → 服务端 → 读回 → 渲染）。按钮本身是 `onToolbarAction` → 同一个 `saveAgendaItem`，但我没有它的点击级证据。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 正式的新建/编辑表单 | 现在点按钮直接建一条「新日程」，没有标题/时间选择 |
| 读路径对历史坏载荷的容错 | 仍 500（需独立评审） |
| `revision` 计算是 O(事件数) 重放 | 应改投影表 |
| AI / 番茄钟 / 插件页 | 仍读演示数据 |
| 三端真机 | 只在 Windows 跑过 |

## 11. AI 页接入 Run（同日补充）

### 壳侧

- `http.ts` 增加 `createRun(conversationId, prompt)` / `getRun(runId, afterSeq)`；
- `App.tsx` 的 `send()` 原本是「900ms 后从 `DEMO_REPLIES` 里取一句」，现在改为：追加用户消息 → `POST /v1/runs` → 轮询 `GET /v1/runs/{id}` → 把 `run.delta` 拼成回复；
- `status` 由**整条流**推导，所以即使某一页全是 delta 也能判断是否结束；轮询上限 60 次，超时会把已收到的内容交给用户并注明「回复尚未结束」，而不是假装完成；
- 会话用模块级缓存复用：每次发消息都新建会话会把上下文拆散。

### 又抓到一个字段名错误

服务端 `run.delta` 的载荷字段是 **`text`**（见 `server-core::run`），而我最初按 `text_append` 解析——那样会拼出空字符串，UI 显示「服务端没有返回内容」。已改为优先 `text`、兼容 `text_append`。这是本轮第二次因为「字段名靠记忆而非读代码」踩坑（上一次是 `AgendaItem` 的裸 UUID）。

### 服务端链路验证（curl）

```
POST /v1/conversations → conv_01a26049-...
POST /v1/runs          → {"run_id":"run_01a26049-...","status":"running"}
GET  /v1/runs/{id}     → status=completed, cursor=4
  run.started
  run.delta  {"text":"你好，请介绍一下"}
  run.delta  {"text":"你自己"}
  run.completed
```

### 未验证的部分（重要）

**AI 页的点击没有验证成功**。`computer` 的 element 级操作在本环境持续返回
`ELEMENT_UNAVAILABLE: no app bound`（即使刚 `get_app_state`），而坐标路径因 NSH 高频重绘
总是 `STALE_FRAME`。所以「输入框里打字 → 点发送 → 看到回复」这条 UI 路径**没有证据**。

有证据的是：服务端 Run 链路（curl）、壳的 API 方法与类型（`nsh check`）、以及 `pollRun` 的
解析逻辑（对着真实 payload 的字段名修过）。UI 接线是 `onComposerSubmit → send()`，
与已验证的部分共用同一个 `api.createRun`。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| AI 页 UI 点击验证 | 受自动化限制，未验证 |
| 番茄钟 | 服务端无 HTTP 端点，壳仍本地演示 |
| 会话列表 | 仍读演示数据 |
| 正式日程表单 | 仍是一键创建「新日程」 |
| 读路径对历史坏载荷容错 | 仍 500 |

## 12. 番茄钟：服务端端点 + 壳接线（同日补充）

### 服务端：`GET /v1/timer` + `POST /v1/timer`（18 条测试）

| 决策 | 理由 |
|---|---|
| `remaining_ms` 与 `server_now_ms` 由服务端算 | 客户端时钟不可信；倒计时以 `ends_at_server_ms` 为准，换一台设备也对得上 |
| 空流返回 `idle` 而不是 404 | 还没用过番茄钟的账号，空闲就是它的正确状态 |
| 读当前 doc 与写事件在**同一把写锁内** | 否则两个并发 `start` 都会读到 `idle`，各写一条 `timer.changed`，`revision` 重复 |
| 非法迁移 → 409 且**不写事件** | `submit` 未被调用，不占 seq，不留空洞 |
| 非 `update_config` 命令带 `config` → 400 | 静默忽略会让「界面显示新时长、服务端按旧时长计时」而两边都看起来成功 |

### 代理又纠正了我一个错误来源

我让它在 `apps/server/src/lib.rs` 约 2204 行找 `timer.changed` 的载荷结构。它核实后发现**那处是测试帧**（`protocol_frame_lists_match_serialized_tags`，载荷是 `json!({})`），不是真实写入代码。

权威结构在 `crates/client-core/src/timer.rs:216`：outbox 载荷 = `serde_json::to_value(&doc)`，即**操作后的完整 `TimerDoc` 快照**；读取侧 `storage-sqlite::parse_timer_payload` 同时接受裸快照与 `{"doc": ...}` 包装。

这是本轮第三次「我的规格来源不可靠、由核实纠正」。

### 壳侧

- `http.ts` 增加 `getTimer()` / `sendTimerCommand(command, config?, idempotencyKey?)`；
- `App.tsx` 的番茄钟 `onCommand` 从 `demoTimerCommand`（纯本地）改为 `runTimerCommand`：先 `getTimer` 同步权威状态 → `sendTimerCommand` → 再 `getTimer` 覆盖本地；
- **不做本地乐观更新**：`start` 的 `ends_at` 必须由服务端算，否则本机时钟偏差会让倒计时在另一台设备上对不上。代价是点下去到界面变化之间有一次往返。

### 仍未验证

番茄钟页的点击（切到「番茄钟」标签、按开始/暂停）**没有 UI 级证据**——元素级操作在本环境持续 `ELEMENT_UNAVAILABLE`，坐标路径因 NSH 重绘 `STALE_FRAME`。有证据的是服务端 18 条测试与 curl 闭环，以及壳的 API 类型（`nsh check`）。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 番茄钟 UI 点击验证 | 受自动化限制 |
| 番茄钟页面初始状态 | 不预加载，首次操作时才从服务端同步（已注释说明） |
| 会话列表 | 仍读演示数据 |
| 正式日程表单 | 仍是一键创建「新日程」 |
| 读路径对历史坏载荷容错 | `agenda` 仍 500；`timer` 也有同样问题 |

## 13. 读路径容错：从「500 锁死账号」改为「隔离 + 计数」（同日补充）

### 问题

`agenda.item_upserted` 与 `timer.changed` 的载荷在写入侧曾经不校验（写入口后来补上了）。一条坏载荷（例如 UUID 少一位、缺少字段）落进流里之后，**该账号的 `GET /v1/agenda` / `GET /v1/timer` 会永久 500**——正确的那条事件永远不会再出现，用户唯一的出路是删库。

我在验证时亲手复现过（构造载荷时 UUID 少了一位，`GET` 直接 500）。

### 三种选择的取舍

| 做法 | 问题 |
|---|---|
| 保持 500 | 一条坏数据把整个账号锁死，其余好数据也读不出来 |
| 静默跳过 | 快照「看起来完整、实际缺条目」，调用方无从察觉 |
| **跳过 + 计数 + 日志** | 读得到其余数据，同时调用方能看见「这份快照少了东西」 |

选了第三种：

```json
{ "items": [...], "cursor": 12, "has_more": false, "corrupt_events": 0 }
```

- `corrupt_events` **恒出现**（0 也是有意义的值）：隐藏它会让「没有坏数据」与「服务端不支持这个字段」无法区分；
- 每个被跳过的事件都在 `tracing::warn!` 里记下 `seq` 与原因，不泄漏载荷内容；
- 账号不一致的 `agenda.item_upserted` 同样计数跳过——不能把别人的条目读进本账号的快照。

### 这是语义变更，测试跟着改了

三条测试原本断言 500，现在断言新语义：

| 文件 | 旧断言 | 新断言 |
|---|---|---|
| `tests/agenda.rs` | 500 `INTERNAL_RETRYABLE` | 200 + `items: []` + `corrupt_events: 1` |
| `tests/agenda_write.rs` | 写入后读仍 500 | 读取 200 + 合法条目照常返回 + `corrupt_events: 1` |
| `tests/timer.rs` | GET/POST 都 500 | GET 200 + `status: idle` + `corrupt_events: 1`；POST 200（折叠后是 idle，`start` 合法） |

**没有**为了让测试变绿而放宽断言——断言从「必须报错」变成了「必须隔离并计数」，后者更严格（它同时要求读路径继续可用且计数准确）。

### 仍未解决

- 写入口现在会挡住新的坏数据，但**已经写进流的旧坏数据仍然存在**，只是不再让读失败；
- 没有「清理坏事件」的工具。真遇到需要修历史数据的情况，`gaps()` 与 `corrupt_events` 能定位，但修复仍需人工。

## 14. 会话列表索引与端点（同日补充）

### 为什么需要索引表

`POST /v1/conversations` 之前只生成 id 并返回，**不落任何东西**；也没有 `GET /v1/conversations`；服务端**没有「列出所有流」的接口**。所以会话列表不能从 `events` 表反推。

新增 `conversation_index` 表（`crates/server-store`，迁移 **v2**）+ `GET /v1/conversations`。

### 两处对规格的修正（代理提出，合理）

| 我的规格 | 实际 | 原因 |
|---|---|---|
| 迁移 v9 | **v2** | `rein-server-store` 自己的迁移链只有 v1；`validate_migrations` 要求从 1 连续。**v9 是客户端 `storage-sqlite` 的版本号**，我把两个库搞混了。 |
| 表名 `conversations` | **`conversation_index`** | v1 已存在 `conversations` 表，它是**归属表**（`conversation_id` 单列主键 → `account_id`），是写路径的授权依据。合并会让同一个 `conv_` 被两个账号各占一行，归属查询不再是确定答案。 |

### `updated_at` 用服务端写入顺序时间，不是墙钟

`updated_at = max(调用方时刻, 该账号当前最大 updated_at + 1)`。

原因：同一毫秒内「建会话 + 发消息」若直接取墙钟会并列，`ORDER BY updated_at DESC` 退化成按会话 ID 排序，侧栏出现「刚发过消息的会话没排到最前」。这个平局是单测第一次跑就抓到的。

### 一个刻意的降级

消息已 `Accepted` 但索引写入失败时，返回 **201 + error 日志**，不回 500。理由：索引是派生视图；回 500 的话客户端重试会得到 `Duplicate`，而 `Duplicate` 不推进 `updated_at`，于是这个会话**永远**顶不上去。消息本身是权威事实，列表顺序是尽力而为。

### 实测

```
POST /v1/conversations ×2 → GET: 第二个（更新的）排第一
POST 消息到第二个       → GET: 第二个排第一，带 last_message_preview
同 idempotency-key 重发 → updated_at 不变
limit=1                 → has_more: true
空账号                  → 200 + []
进程重启（同一 DB 文件） → 列表仍在
```

### 已就绪但**没有 UI 区域**

端点与壳侧 `listConversations()` 都做好了，但**界面里没有会话列表**——`demo.tsx` 没有 threads/conversations 组件，AI 页只有单条对话流。所以「会话列表」目前是 API 能力，不是用户可见功能。接线需要一个新 UI 区域（设计 + 实现），不是改数据源。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 会话列表 UI | 端点就绪，无对应界面 |
| 正式日程表单 | 仍是一键创建「新日程」 |
| `revision` 计算 | O(事件数) 重放 |
| 番茄钟/AI/日程按钮的点击验证 | 受自动化限制 |

## 15. AI 页恢复最近对话历史（同日补充）

### 为什么先做这个而不是会话列表 UI

`GET /v1/conversations` 与壳侧 `listConversations()` 都已就绪，但**界面里没有会话列表区域**（`demo.tsx` 没有 threads 组件）。做那个区域需要新 UI 设计。

在那之前有一个更小、用户直接可感的缺口：**AI 页每次启动都是空的**——`aiConversation` 是模块级缓存，重启就丢，用户会以为之前的对话没了。

### 改动

`connectHost` 的成功分支里，读完日程之后：

```
listConversations(1) → 取最近一条 → listMessages(conv, 0, 200) → 映射成 AiMessageView → aiMessages.set(...)
```

- 同时把 `aiConversation` 指向那条会话，后续发送会续在同一段对话里；
- 这段失败**不算**「宿主未连接」：日程已经读到了，历史是加分项；
- 时间标签用消息本身的 `created_at` 格式化（新加的 `formatClock`），不是「现在」。

### 证据

服务端日志确认壳在启动时发出了 `GET /v1/conversations`：

```
15:27:21.150 WARN ... path=/v1/conversations
```

`GET` 端点不打 WARN，所以只有这一条（写端点才有）。`GET .../messages` 没有日志，**无法从外部确认它成功**。

### 诚实边界

- **没有 UI 级证据**：AI 页需要点击左侧「AI」导航才能看到，而元素级操作在本环境持续 `ELEMENT_UNAVAILABLE`、坐标路径 `STALE_FRAME`。
- `nsh check` 通过、4 个 nsh 测试文件仍全绿，说明改动没有破坏渲染。
- 会话列表本身的 UI 仍缺（第 14 节）。

### 顺带记一个环境坑

`REIN_SERVER_STORE=sqlite:/tmp/xxx/server.db` 在 Windows 下启动失败：

```
存储故障: SQLite 父目录不存在或不是目录: /tmp/rein-ai-demo
（本实现不自动建目录，避免把库建到意外路径）
```

msys 的 `/tmp` 不会被 Rust 进程解析成 `%LOCALAPPDATA%\Temp`。这次改用 `REIN_SERVER_STORE=memory` 绕开；这个「不自动建目录」的行为是刻意的（避免把库建到意外路径），不是 bug。

## 16. UI 自动化打通：`strategy: "background"` + `app_ref`（重要）

### 之前为什么一直失败

前几轮所有 UI 点击都失败：

```
ELEMENT_UNAVAILABLE: element unavailable: no app bound; observe it with get_app_state first
```

即使刚 `get_app_state` 完。而 `activate_window` 返回：

```
EFFECT_UNKNOWN ... Windows did not activate window 0x1208d4
source_code: FOREGROUND_REQUIRED
```

**根因**：Windows 的前台锁定（foreground lock）不让后台进程把窗口拉到前台，所以窗口从未真正获得焦点 → 元素绑定没有落地 → 所有 `perform_action` / `set_value` / `left_click` 都报 `no app bound`。

### 正确的调用方式

```jsonc
{
  "action": "left_click",
  "app_ref": { "pid": 23476, "window_id": "0x1208d4" },
  "strategy": "background",
  "target": { "type": "element", "index": 13 }
}
```

要点：
1. `app_ref` 必须同时带 **`pid` 与 `window_id`**；
2. 必须显式 `strategy: "background"`——`auto` 会走前台路径并失败；
3. `target.index` 来自最近一次 `get_app_state`，并且 `app_ref` 要与那次观察一致。

`set_value` 不吃 `strategy`，但带同样的 `app_ref` 就能工作。

### 实测闭环（AI 页）

```
1. left_click  index=13 (AI 导航)  → 页面切换成功（[13] 带上 actions=Select）
2. set_value   index=81 (输入框)   → 树里出现 value="你好，这是自动化测试发送的消息" focused
3. left_click  index=82 (发送)     → 服务端日志：
     POST /v1/conversations
     POST /v1/runs
     GET  /v1/runs/run_01a26099-...（轮询两次）
4. get_app_state                   → 界面出现：
     [75] Text "你好，这是自动化测试发送的消息"  [76] Text "23:36"
     [77] Text "你好，这是自动化测试发送的消息"  [78] Text "23:36"
```

`[77]` 是助手气泡，内容与服务端 echo 的 prompt 一致；`aiStreaming` 已复位（发送按钮回到可点状态）。

**这是本项目第一次有「用户输入 → UI 事件 → HTTP → 服务端 → UI 渲染」的完整证据。**

### 这条经验的价值

之前几轮我把「UI 无法验证」当成了环境限制并绕开，只在文档里标注「未验证」。实际上限制是可解的，代价是找到正确的调用参数。**下次遇到同类 `ELEMENT_UNAVAILABLE`，先试 `strategy: "background"` + `pid`/`window_id` 双字段，而不是断言环境不支持。**

### 仍然要注意

`background` 策略不要求窗口在前台，所以它的「点击」依赖 UIA 的 Invoke 模式而非真实鼠标命中——对**按钮类**控件可靠，对**画布/自绘**区域（例如时间轴上的日程块）仍应优先用元素而不是坐标。

## 17. 番茄钟的 UI 闭环（同日补充）

用第 16 节的方法（`strategy: "background"` + `app_ref`）验证番茄钟：

```
1. left_click index=14（番茄钟导航）→ [14] 带上 actions=Select，页面切换
2. 读树：剩余 25:00、按钮「开始专注」（index 45）
3. left_click index=45 → 服务端日志出现 POST /v1/timer
4. 再读树：
     [42] Element "剩余 24:59"
     [45] Button "暂停"
     [48] Button "跳过阶段"
```

所以「点开始 → 命令上行 → 服务端 `start` 写出 `timer.changed` 与 `ends_at_server_ms` → 壳按服务端锚点倒计时 → 按钮变成暂停」这条路径**有 UI 级证据**。

倒计时从 25:00 走到 24:59 这一点很关键：它证明壳用的不是本地 `setInterval` 的假象，而是服务端返回的 `ends_at_server_ms`（`runTimerCommand` 在命令前后各读一次 `getTimer`）。

### 至此有 UI 级证据的功能

| 功能 | 证据 |
|---|---|
| 日程读取（列表 + 时间轴） | 服务端写入两条 → 壳显示「3 项」+ 时间轴两块 |
| AI 对话 | 输入 → 发送 → `POST /v1/runs` → 气泡出现 |
| 番茄钟 | 点开始 → `POST /v1/timer` → 24:59 + 按钮变「暂停」 |

### 仍缺 UI 证据的

- **新建日程按钮**：`onToolbarAction` → `createAgendaItem`，逻辑与 `saveAgendaItem` 相同（后者已用 curl 验证），但按钮本身没点过；
- **会话列表**：没有对应界面（第 14 节）；
- **插件页 / 设置页**：仍读演示数据或未接线。

## 18. 「新建日程」按钮的 UI 验证与一个 UX 缺陷（同日补充）

### 验证过程

```
1. get_app_state → 日程页，[45] Button "新建日程" actions=Toggle
2. perform_action semantic_action="Toggle"（button 没有 Invoke，只能 Toggle）
3. 服务端日志：POST /v1/agenda
4. 读树：本地时区 · 0 项、这一天没有安排
5. perform_action index=36（后一天）
6. 读树：12月11日 · 1 项、[24] Button "00:00 新日程 60 分钟 · 课表"、
        [30] Button "新日程 00:00 到 01:00，来源 课表"
```

按钮本身完全工作：点击 → `POST /v1/agenda` → 写入 → 读回 → 时间轴有块。

### 顺手发现并修掉一个 UX 缺陷

第 4 步的「0 项」不是 bug 而是**反馈缺失**：当前 23:45，`createAgendaItem` 取「下一个整点」，落到了次日 00:00，而界面仍停在今天。用户点「新建日程」看到「这一天没有安排」，会以为按钮坏了。

修法：创建成功并重读列表后，**自动跳到新条目所在的那一天**：

```ts
const created = rows.find((row) => row.title === "新日程");
if (created) {
  update((current) => ({ ...current, dayOffset: created.day }));
}
```

修复后复测：

```
点击「新建日程」→ 读树：12月11日 · 1 项 · 00:00 新日程 60 分钟 · 课表
（不再需要手动点「后一天」，界面直接停在有内容的那天）
```

### 这条经验

「功能正确」与「用户知道功能生效了」是两件事。按钮写入成功、数据也确实在服务端，但界面停在另一天，用户感知到的仍然是「没反应」。这类问题只有在**真的点一遍**时才会暴露——纯 API 测试全部通过。

### 现在有 UI 级证据的功能

| 功能 | 证据 |
|---|---|
| 日程读取 | 服务端写入 → 「3 项」+ 时间轴两块 |
| 日程新建 | 点按钮 → `POST /v1/agenda` → 自动跳到 12月11日 → 1 项 |
| AI 对话 | 输入 → 发送 → `POST /v1/runs` → 气泡出现 |
| 番茄钟 | 点开始 → `POST /v1/timer` → 24:59 + 按钮变「暂停」 |

### 仍缺

- 会话列表 UI（端点就绪，无界面）；
- 插件页 / 设置页仍是演示数据；
- 编辑/删除日程的 UI（端点有 `DELETE`，界面没有入口）；
- `revision` 的 O(事件数) 重放。

## 19. 详情面板：第 4 处「真实数据没传到位」（同日补充）

### 现象

点击日程条目后有选中态（`actions=Invoke,Select`），但**详情面板不出现**。

### 排查链

1. `demoInspector(state)` 在 `selectedAgendaItem(state)` 里用 `DEMO_ITEMS.find(...)` → 改成 `state.items.find(...)`；
2. 仍然不出现。`App.tsx` 的 `inspector={demo.demoInspector(state())}` **用的是原始 `state()`，没有 `items` 覆盖**。

### 同一类错误的第 4 次

| # | 位置 | 症状 |
|---|---|---|
| 1 | `projected()` 用 `BASE_ITEMS` | 时间轴与 caption 不变 |
| 2 | `sections` / `demoList` 未应用覆盖 | 左侧列表仍是演示数据 |
| 3 | `selectedAgendaItem` 用 `DEMO_ITEMS` | 选中项查不到 |
| 4 | `inspector` 用未覆盖的 `state()` | 详情面板永不出现 |

四个消费点（`periods`、`sections`、`list`、`inspector`）共享同一份数据，**改一个不等于改全部**。这一轮终于把四个都对齐了。

### 修复后验证

```
left_click index=61（时间轴条目）
→ 读树：
  [65] Element "详情"
  [66] Text "详情测试日程"
  [67] Text "12月10日 11:00–12:00 · 来源 课表"
  [69] Text "状态"     [70] Text "confirmed"
  [71] Text "类型"     [72] Text "event"
  [75] Text "投影键"   [76] Text "rein.timetable|ent_01a260a5-..."
```

标题、时间、来源、状态、类型、投影键全部来自服务端条目（`投影键` 里的 `ent_01a260a5-...` 与 `POST /v1/agenda` 返回的 id 一致）。

### 顺带确认

日程页的交互（点条目、切日/周/月、翻页、今天）在 `App.tsx` 里**早已接线**（`demo.offsetForKey`、`demo.stepAgendaOffset` 等），`demoAgendaProps` 返回的 `() => undefined` 只是默认值。我之前判断「交互全死」是错的——真正没接的只有 `inspector` 这一条数据通路。

### 现在有 UI 级证据的功能

| 功能 | 证据 |
|---|---|
| 日程读取 | 服务端写入 → 「3 项」+ 时间轴两块 |
| 日程新建 | 点按钮 → `POST /v1/agenda` → 自动跳日 → 1 项 |
| 日程详情 | 点条目 → 详情面板显示标题/时间/来源/状态/投影键 |
| AI 对话 | 输入 → 发送 → `POST /v1/runs` → 气泡出现 |
| 番茄钟 | 点开始 → `POST /v1/timer` → 24:59 + 按钮变「暂停」 |

## 20. 删除日程：详情面板里的入口（同日补充）

### 改动

`demoInspectorContent(state, update, onDelete?)` 新增可选回调；在详情面板底部加「删除」按钮（与「接受/忽略」同一层级——用户已经在看这条的具体信息，这是最不容易误删的位置）。

`App.tsx` 新增 `removeAgendaItem`：`deleteAgendaItem(id)` → 重读 `listAgenda` → 更新 `agendaItems` → **关闭详情**（条目已不存在，留着指向已删除对象的浮层只会让人以为删失败）。

### UI 级验证

```
1. POST /v1/agenda 写入「待删除日程」→ 壳显示 1 项
2. left_click index=61（时间轴条目）→ 详情面板出现，[79] Button "删除"
3. left_click index=79（删除）
4. 服务端日志：
     path=/v1/agenda/ent_01a260ad-1313-721d-a23b-0d3c24253225
     path=/v1/agenda            ← 刷新
5. 读树：本地时区 · 0 项、这一天没有安排；详情面板消失（元素数 81 → 46）
```

### 现在的 CRUD 覆盖

| 操作 | 端点 | UI 入口 | UI 级证据 |
|---|---|---|---|
| 读 | `GET /v1/agenda` | 日程页 | ✅ |
| 建 | `POST /v1/agenda` | 「新建日程」按钮 | ✅ |
| 改 | `POST /v1/agenda`（同 id 即更新） | — | ❌ 无编辑 UI |
| 删 | `DELETE /v1/agenda/{id}` | 详情面板「删除」 | ✅ |

「改」还缺 UI：端点支持同一 `item_id` 覆盖并 `revision+1`，但界面上没有编辑入口。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 编辑日程 UI | 端点就绪，无入口 |
| 会话列表 UI | 端点就绪，无界面 |
| 插件页 / 设置页 | 仍演示数据 |
| `revision` 计算 | O(事件数) 重放 |

## 21. 编辑日程：CRUD 补齐（同日补充）

### 改动

`demoInspectorContent` 新增 `onShift?: (itemId, deltaMinutes) => void`，详情面板加「延后 1 小时」按钮。

`App.tsx` 的 `shiftAgendaItem`：

```ts
const rows = agendaItems() ?? state().items;
const row = rows.find((candidate) => candidate.id === itemId);
// day/start 是壳的本地投影（相对今天的偏移 + 当天分钟），必须先转成 UTC 毫秒
const dayStart = todayStart + row.day * 86_400_000;
await api.saveAgendaItem({
  item_id: itemId, title: row.title, status: row.status,
  start_at_utc: dayStart + row.start * 60_000 + shift,
  end_at_utc: dayStart + row.end * 60_000 + shift,
});
```

**用「同一 item_id 再 POST」实现更新**：服务端按 upsert 处理并 `revision+1`，不需要单独的 PATCH 端点。

### UI 级验证

```
1. POST /v1/agenda 写入「可调整日程」11:00–12:00 → 壳：上午 · 1 项
2. left_click 条目 → 详情出现 [79] Button "延后 1 小时"
3. left_click [79]
4. 读树：
     [24] Text "下午"                    ← 分组从「上午」变「下午」
     [25] Button "12:00 可调整日程"
     [61] Button "可调整日程 12:00 到 13:00"
     [67] Text "12月11日 12:00–13:00"
5. GET /v1/agenda：revision=2、seq=2、start=1796961600000（12:00）
```

服务端的 `revision` 从 1 变 2，证明是**更新**而不是新增。

### CRUD 现在全齐

| 操作 | 端点 | UI 入口 | UI 级证据 |
|---|---|---|---|
| 读 | `GET /v1/agenda` | 日程页 | ✅ |
| 建 | `POST /v1/agenda` | 「新建日程」按钮 | ✅ |
| 改 | `POST /v1/agenda`（同 id 覆盖） | 详情「延后 1 小时」 | ✅ |
| 删 | `DELETE /v1/agenda/{id}` | 详情「删除」 | ✅ |

### 说明局限

「改」目前只能整体平移（+1 小时），不能改标题或单独调整起止。完整的编辑表单（标题输入 + 时间选择器）是独立工作，本轮只补了「端点 → UI 入口 → 验证」这条最小闭环。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 完整编辑表单 | 只能平移，不能改标题/起止 |
| 会话列表 UI | 端点就绪，无界面 |
| 插件页 / 设置页 | 仍演示数据 |
| `revision` 计算 | O(事件数) 重放——**唯一剩下的性能项** |

## 22. 详情面板的自动化覆盖（同日补充）

### 新增测试

`apps/nsh-shell/tests/agenda-inspector.test.tsx`：

```tsx
await app.press("数据结构 · 第 3 周 08:30 到 10:00，来源 课表");
await app.wait(300);
const texts = app.texts();
expect(texts).toContain("删除");
expect(texts).toContain("延后 1 小时");
expect(texts).toContain("状态");
expect(texts).toContain("confirmed");
```

覆盖了「点条目 → 详情面板 → 两个操作入口可见」这条路径，之前完全没有自动化。

### 两次失败暴露的真实约束

1. **`nsh test` 的 `press` 要求精确匹配 `accessibilityLabel`**，不是子串也不是可见文本。
   `app.press("数据结构")` → `no pressable view matches '数据结构'`；
   `app.press("数据结构 · 第 3 周 08:30 到 10:00，来源 课表")` → 成功。
2. **「详情」是面板的 accessibilityLabel，不是 Text 节点**，所以 `texts()` 里没有它。
   断言要落在面板内部的字段（删除/延后/状态/confirmed）。

### 期间踩的另一个坑

测试第一版用「英语口语」做锚点，但演示数据**按星期排**：12月11日是周四，当天是「数据结构 · 第 3 周」，周一的「英语口语」根本不在列表里。

断言必须挑「当天必然存在」的条目，或者干脆不依赖具体标题。这是测试与演示数据耦合的典型例子。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 会话列表 UI | 端点就绪，无界面 |
| 完整编辑表单 | 只能整体平移，不能改标题/起止 |
| 插件页 / 设置页 | 仍演示数据 |
| 投影表 | 代理实现中，`cargo fmt --check` 仍因它的文件未收尾而失败 |

## 23. 会话列表接到界面（同日补充）

### 实现

壳没有独立的会话侧栏，也没有 `threads` 组件。做一整栏改动大、还占窄屏宽度，所以选了**顶部一行 chips**：

- `AiPageProps` 新增 `conversations?: AiConversationChip[]` 与 `onSelectConversation?`；
- `AiPage` 在消息列表上方渲染一行 chips（最多 6 个，再多就挤占消息区）；
- `App.tsx` 维护 `aiConversations` signal，`connectHost` 时 `listConversations(20)` 填入；
- 点 chip → `switchConversation(id)`：把 `aiConversation` 指向它并 `listMessages` 重载消息。

### UI 级验证

```
1. 服务端建两个会话（「会话甲」「会话乙」），各发一条消息
2. 启动壳 → 切到 AI 页
3. 读树：
     [23] Button "会话乙" actions=Invoke
     [24] Button "会话甲" actions=Invoke
     [27] Text "会话甲 的消息"        ← 最近一条会话的消息
4. left_click [23]（会话乙）
5. 读树：
     [27] Text "会话乙 的消息"        ← 消息随会话切换
```

chips 的标题、顺序、消息内容全部来自服务端（`GET /v1/conversations` + `GET .../messages`）。

### 两个 NSH 组件约束（编译期就会发现）

1. **`View` 不接受 `key` 属性**——`Property 'key' does not exist on type 'ViewProps'`。列表项的 key 由容器（`List` 的 `keyExtractor`）负责，直接 `map` 出来的元素不需要也不能带。
2. **`Palette` 没有 `sep` 字段**——边框色用了 `fill3`。

这两条都是 `nsh check` 当场报的，不是运行时才发现。

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 完整编辑表单 | 日程只能整体平移，不能改标题/起止 |
| 插件页 / 设置页 | 仍演示数据 |
| 安装包 | 缺 Inno Setup |
| 会话删除/重命名 | 无端点也无入口 |

## 24. 改标题：日程 CRUD 补齐（同日更新）

### 实现

详情面板加标题输入框 + 保存按钮：

```
[69] Edit "日程标题" value="原名称"
[70] Button "保存标题"
```

三个细节：

1. **草稿存在 `state.inspectorTitle` 里**，不是每敲一个字就发请求——日程写入会 `revision+1`，输入过程中的中间态不该产生版本。
2. **打开详情时把草稿初始化成当前标题**（在 `onSelectItem` 里查 `agendaItems()`），用户点开就能直接改。
3. **清空标题时回退到原标题**（`next.length > 0 ? next : item.title`），而不是发一个空标题让服务端 400。

### UI 级验证

```
1. POST /v1/agenda 写入「原名称」11:00–12:00 → revision=1
2. left_click 条目 → 详情面板出现 [69] Edit "日程标题" value="原名称"
3. set_value [69] = "改后的名称"  → 树里 value 变化
4. left_click [70]（保存标题）
5. 读树：
     [25] Button "11:00 改后的名称 60 分钟 · 课表"
     [61] Button "改后的名称 11:00 到 12:00，来源 课表"
     [66] Text "改后的名称"
6. GET /v1/agenda → title=改后的名称, revision=2, seq=2
```

### 一个组件名踩坑

`Edit` 只是 accessibility **role**，真正的组件是 `Input`（来自 `nsh/base`）：

```tsx
import { Input } from "nsh/base";
```

写成 `<Edit>` 会报 `Cannot find name 'Edit'`。

### CRUD 现在真的齐了

| 操作 | 端点 | UI 入口 | UI 级证据 |
|---|---|---|---|
| 读 | `GET /v1/agenda` | 日程页 | ✅ |
| 建 | `POST /v1/agenda` | 「新建日程」 | ✅ |
| 改标题 | `POST /v1/agenda` | 详情标题输入框 + 保存 | ✅ |
| 改时间 | `POST /v1/agenda` | 详情「延后 1 小时」 | ✅ |
| 删 | `DELETE /v1/agenda/{id}` | 详情「删除」 | ✅ |

### 仍未完成

| 缺口 | 状态 |
|---|---|
| 编辑起止时间 | 只能整体平移 1 小时 |
| 插件页 / 设置页 | 仍演示数据 |
| 安装包 | 缺 Inno Setup |
| 会话删除/重命名 | 无端点也无入口 |

## 25. 一个重要纠正：NSH **有** WebSocket

### 我之前错在哪

前面几轮我反复断言并写进文档：

> NSH 的运行时只暴露 `fetch`，服务端的实时通道是 WS——轮询不是「更好」，是唯一选项。

**这是错的。** 证据在工具链自己的类型定义里：

```
apps/nsh-shell/.nsh/types/websocket.d.ts
  export declare function connect(url: string, options?: WebSocketConnectOptions | null): Promise<WebSocketConnection>;
  class WebSocketConnection { write(data); read(); close(code?, reason?); }
```

同一个目录下还有 `net.d.ts`、`fs/promises.d.ts`（`writeFile`、`readFile`、`readdir`，单文件上限 8 MiB）。

### 为什么这个错误没被发现

我当初的判断基于「NSH 文档页写着只有 fetch」这一印象，之后**再没去核对工具链的 `.d.ts`**。而 `.nsh/types/` 是 `nsh` 生成的、与运行时同源的权威声明——它一直在仓库里，`ls .nsh/types/` 就能看到。

教训：**当工具链有类型声明时，`ls` 一下比回忆文档可靠**。这是我第三次因为「凭印象而不是读代码」出错（前两次是 `AgendaItem` 的 UUID 前缀、`run.delta` 的 `text` 字段）。

### 对现有设计的影响

**不改变已经验证的东西**：轮询实现可用、有 UI 级证据、服务端端点也支持它。WS 是更优路径，但换架构不是当前优先级。

**但要说清它是什么**：轮询现在是**选择**（为了少动已验证的代码），不是**约束**。之前文档里「唯一选项」的说法已不成立。

**如果将来改**：`WebSocketConnection.read()` 是拉取式（`while ((msg = await conn.read()) !== null)`），配合服务端已有的 `Hub` 扇出，可以把日程/番茄钟/AI 的轮询全部换成订阅，延迟从「一个轮询间隔」降到即时。

### 顺带发现的文件能力

`fs/promises` 的 `writeFile` 支持最大 8 MiB 单文件。这意味着「导出数据到本地文件」在壳侧是可行的，但大账号的导出需要分片——这个限制要写进导出功能的设计里，而不是等用户导出一年的数据时才失败。

## 26. 账号数据导出（`GET /v1/export`）

### 格式：NDJSON，不是一个大数组

```
{"kind":"header","account_id":"acc_...","exported_at":...,"format":"rein-export-v1","streams":3}
{"kind":"event","stream_id":"agenda:acc_...","seq":1,"type":"agenda.item_upserted","server_ts":...,"payload":{...}}
{"kind":"event","stream_id":"conv:conv_...","seq":1,"type":"message.created","server_ts":...,"payload":{...}}
{"kind":"footer","events":2,"cursor":2}
```

理由：一个用了很久的账号可能几万条事件，整体 `serde_json::to_string` 会在内存里翻倍。逐页（200 条）读取、逐行序列化。

### 流枚举是「已知的流」而不是「所有流」

服务端没有流枚举接口，所以只遍历：`agenda:<account>`、`timer:main`、以及 `list_conversations(account, 500)` 给出的每个 `conv:<id>`。

会话枚举上限 500；撞上限时 header 带 `"conversations_truncated": true` 并打 warn——**宁可自述「可能没导全」，也不静默少导**。

### 一致性是 best-effort，明确不是跨流快照

开始前固定每条流的 `last_seq` 作为目标，只读到那里为止；单条流内部保证是 `1..=target` 的连续完整前缀。但跨流之间没有全局事务，期间有写入时不同流可能对应不同瞬间。模块文档写明了这一点，不用「快照」这个词来暗示强一致。

任一流的 `SnapshotRequired`（历史被裁剪）→ 整个导出 **409**，并在响应里指明是哪个流。因为响应体在写出任何字节之前返回，不会出现「导了一半的 NDJSON」——**半份备份比失败更糟**。

### 一个刻意的取舍

`payload` 原样输出，**不按 kind 过滤**：`run.*`、`agenda.item_deleted` 都在里面。隐私导出的立场是「取回原始数据」，过滤会制造「看起来完整、实际少了东西」的备份。

### 两条明确记录的限制

1. **响应体在内存中组装**：事件本身逐页处理、不会整条流驻留，但已序列化的 NDJSON 文本在响应发出前驻留（约等于导出体积）。真流式化需要 `http-body` 或在分层允许表里加 `futures-core`，本批次不引入新依赖，已在模块文档写明；
2. **会话枚举上限 500**，全量需要给会话索引加游标分页（`crates/**`，属别的批次）。

### 没做

`DELETE /v1/account`。删除不可逆，需要二次确认、幂等键、审计、保留期策略（派生表/设备/票据如何处置），是独立批次。L3-7 因此只能从「无导出/删除」推进到「有导出、无删除」。

## 27. 导出功能：端点可用，壳侧被沙箱挡住（记录一个 NSH 权限陷阱）

### 链路走到了哪一步

```
1. left_click「导出数据」→ 壳调用 api.exportAccount()
2. 服务端日志出现：
     WARN ... path=/v1/export auth_mode="insecure-dev"
   → GET /v1/export 确实发出并被处理
3. 壳日志：
     导出失败：Error: filesystem write of `rein-export.ndjson` is not granted by capabilities.fs.write
```

所以 **HTTP 这一段是通的**，卡在写文件。

### `capabilities` 是替换而非合并（重要陷阱）

第一反应是往 `nsh.json` 加：

```json
"capabilities": { "fs": { "write": ["$APP_DATA"] } }
```

`nsh check` 通过，但启动后窗口**只剩标题栏**（无障碍树从 65 个元素掉到 6 个），日志：

```
warn Windows: the application (its main window, menu, tray, global shortcuts, quitting and restarting)
              is not granted: add `"application": true` to capabilities in nsh.json
warn Windows: windows: Tokens(...) is not supported on this platform and is ignored
```

**加 `capabilities` 会把默认权限集整体替换掉**，而不是追加。要写文件就得同时把所有原本默认授予的权限（`application`、`windows`、以及 `fetch` 依赖的网络权限）逐条声明——这是一次需要整体评估的配置改动，不是加一行 JSON。

### 处置

按钮改回 `disabled`，`note` 写「需要能力授权」，并把上面这段原因写进代码注释与 footnote。**没有**用「看起来能点、点了没反应」的状态交付。

服务端的 `GET /v1/export` 不受影响：11 条测试 + curl 验证都在。

### 教训

`process.d.ts` 的注释说 `fs` 默认写「the app's data directory」，但实际写操作仍然被 `capabilities.fs.write` 拒绝。**注释描述的是路径解析规则，不是权限授予规则**——这两件事在类型声明里长得一样，但行为不同。

这也是本轮第三次「注释/文档读了一半就当成结论」（前两次：NSH 只有 fetch、`run.delta` 的字段名）。

## 28. `capabilities` 的三种坏法与最终处置（同日补充）

### 试过什么

| 声明 | 结果 |
|---|---|
| `{"fs": {"write": ["$APP_DATA"]}}` | `nsh check` 通过；启动后 **只剩标题栏**（无障碍树 65 → 6 元素）。日志：`the application ... is not granted: add "application": true` |
| `+ {"application": true, "windows": true, "network": true, "fs": ...}` | 启动正常，但 `network` 报 `must be an object` |
| `network: {"sockets": ["127.0.0.1:8080"]}` | 启动正常、无 warn，但 **fetch 静默失效**：服务端收不到任何请求，日程回到 7 项演示数据 |
| `network: {}` | 同样 fetch 失效 |

### 结论

**声明 `capabilities` 是整体替换默认权限集，不是追加。** 而 `network` 的正确形状我没找到（`true` / `{}` / `sockets` 都不对，且失败是**静默**的——没有 warn，只是请求发不出去）。

一个静默失效的权限系统比一个明确拒绝的更难处理：`true` 至少会告诉你「必须是对象」，而 `{}` 什么都不说。

### 处置：回滚，保持按钮禁用

`nsh.json` 已恢复原状（无 `capabilities`）。导出按钮 `disabled`，`note` 写「需要能力授权」，代码注释里记下三种失败与原因。

**选择让数据链路可用，而不是让导出可用**——日程/AI/番茄钟的数据全部依赖 `fetch`，而导出只是锦上添花。用错误的 permissions 换一个次要功能，等于把主功能砍掉。

### 验证回滚成功

```
重启后读树：本地时区 · 1 项、[25] Button "11:00 导出测试条 60 分钟 · 课表"
→ 服务端数据重新出现（fetch 恢复）
```

### 这条经验

权限配置**不能试错式地改**。每次改动都要：
1. 确认应用仍能启动（元素数从 65 掉到 6 就是坏了）；
2. 确认数据链路仍在（日程是否还是服务端的条目）；
3. 失败时立刻回滚并记录，而不是继续加字段猜。

我在这一轮里三次以为「找到了」，三次都被下一条观测推翻。

## 29. 插件包签名（Ed25519）

### 为什么完整性校验不够

`package.rs` 的 SHA-256 只能证明「文件与清单一致」，不能证明「清单来自可信发布者」——任何拿到包的人都可以改一个文件、重算哈希、改清单，校验依然通过。

签名把清单绑到一把私钥上：只有持私钥的发布者能生成合法签名。两层合起来才完整：**签名证明清单可信，清单证明文件可信**。

### 实现（`crates/plugin-host/src/signature.rs`，5 条测试）

```rust
pub enum SignaturePolicy { AllowUnsigned, Require }
pub enum SignatureStatus { Unsigned, Verified { key_tag } }
pub enum SignatureError { Missing, MalformedSignature, UnknownKey, Invalid }

pub fn verify_manifest_signature(
    manifest_bytes: &[u8],
    signature_hex: Option<&str>,
    trusted: &[VerifyingKey],
    policy: SignaturePolicy,
) -> Result<SignatureStatus, SignatureError>;
```

四个设计点：

1. **签名对象是清单的 JSON 字节**，不是文件内容。文件内容已经由清单里的 `sha256` 覆盖；调用方必须用**同一份字节**验签，不能先解析再重新序列化（字段顺序与空格在往返后可能变化）。
2. **遍历信任列表逐把验证**：Ed25519 签名本身不带「我是谁」，只能试。信任列表通常个位数把，不是性能问题。
3. **区分不出「钥匙不受信任」与「签名错误」时，报 `Invalid`**：两者都意味着「不能安装」，而 `Invalid` 不会让人误以为「换一把信任的钥匙就好了」。
4. **默认 `AllowUnsigned`**：开发期与历史包没有签名，强行要求会让所有现存包失效。生产切 `Require` 是部署决定。

### 依赖与架构

新增 `ed25519-dalek`（v3）是**有意的密码学依赖**，已在 `scripts/check-layering.mjs` 的 `rein-plugin-host` 允许表里注明理由：SHA-256 挡不住「整个包被替换并重算哈希」，只有签名能证明来源。

`cargo add` 顺带把 `sha2` 提到 0.11，但 workspace 锁在 0.10，现有代码未受影响（`cargo check` 通过）。

### 明确没做

- **撤销列表**：某个 key 在某个时间点之后不再可信，需要带时间戳的运维分发，不在本模块假装实现；
- **OS 级沙箱**：签名证明来源，不限制行为。插件仍然在宿主进程内运行。

## 30. `capabilities` 的正确形状（推翻第 28 节的三次猜测）

第 28 节我试了 `network: true` / `{}` / `sockets` 都失败，结论是「找不到正确的形状」。**找到了**，方法是别猜——去二进制里搜：

```
grep -ao "network\.[a-z_]*" nsh.exe | sort -u
  network.hosts
  network.http
  network.sockets
```

正确形状（`nsh.json` 的实际内容）：

```json
"capabilities": {
  "application": true,
  "windows": true,
  "network": { "http": [ { "host": "127.0.0.1", "port": 8080 } ] },
  "fs": { "write": ["."] }
}
```

三个关键点：

1. **`network.http[]` 的元素是对象 `{host, port}`**，不是字符串。写 `["127.0.0.1:8080"]` 会报 `must be an object`；写 `network: {}` 会静默阻断 fetch。
2. **`capabilities` 是整体替换默认权限集**，所以 `application` / `windows` 必须一起写。漏了它们应用启动后只剩标题栏。
3. **`$APP_DATA` 不被展开**。`fs.write: ["$APP_DATA"]` 会创建一个字面名为 `$APP_DATA` 的目录（我在 `apps/nsh-shell/$APP_DATA/rein-export.ndjson` 找到了导出文件）。用 `["."]` 才是相对工作目录。

### 端到端验证（导出）

```
1. left_click「导出数据」
2. 服务端日志：GET /v1/export 200
3. 壳日志：导出成功：rein-export.ndjson（739 字节）
4. 文件内容：
     {"kind":"header","account_id":"acc_...","streams":2}
     {"kind":"event","stream_id":"agenda:acc_...","seq":1,"type":"agenda.item_upserted",
      "payload":{...,"title":"能力测试"}}
     {"kind":"footer","events":1,"cursor":1}
   python 逐行 json.loads → lines=3 kinds=['header','event','footer'] OK
```

### `fs.write: ["."]` 的局限

dev 模式下工作目录可写，导出成功。**打包后** `.` 指向安装目录，通常只读——那时导出会失败。真正的解法是拿到 `process.dataDirectory()` 的绝对路径再声明，但 `capabilities` 在启动前就要确定，运行时路径拿不到。

这是**已知限制**，不是「已解决」：dev 可用，生产待定。要妥善解决需要 NSH 支持一个表示「应用数据目录」的占位符（`$APP_DATA` 不是）。

### 方法上的教训

前一轮我靠猜字段名试了三次，每次都靠「启动后看树」来判断成败——代价高、结论不可靠。这一轮换成 `grep -ao` 在二进制里搜**字符串字面量**，一次就拿到了 `hosts` / `http` / `sockets` 三个真实字段名。

**当工具链有二进制、有 `.d.ts`、有 schema 时，先搜它们，再猜。**

## 31. 壳侧删除入口：两段式确认

### 为什么不用输入框

删除不可逆，常规做法是「输入账号 id 才启用按钮」。但设置页的操作区（`ActionsSection`）只有按钮，没有输入位置；加一层弹窗在当前组件集里需要新的层叠结构。

折中：**两段式点击**。第一次点只把文案变成「再点一次确认删除账号数据」，第二次才发请求。它防的是「手滑点到」，不防「有人恶意点击」——后者需要输入式确认或二次认证，属于另一个量级。

### 实现

```ts
// http.ts
async deleteAccount(): Promise<{ deleted: boolean; events: number; conversations: number }> {
  const account = this.accountId;           // 构造函数里存下来的
  if (!account) throw new HostApiError("BAD_REQUEST", 0, "当前连接没有账号 id，无法删除");
  return this.request("DELETE", `/v1/account?confirm=${encodeURIComponent(account)}`);
}
```

`confirm` 从连接配置取，不做推导——服务端要求逐字匹配，任何「规范化」都会导致 400。

### UI 级验证

```
1. 设置页 → [59] Button "删除账号数据"
2. left_click [59] → [59] Button "再点一次确认删除账号数据"     ← 第一段
3. left_click [59] → 壳日志：账号数据已删除：events=1 conversations=0
4. 服务端 GET /v1/agenda → items: [], cursor: 0
5. 切到日程页 → [21] "0 项"、[24] "这一天没有安排。"
6. 按钮文案恢复 "删除账号数据"（pendingWipe 复位）
```

删除成功后壳侧同时清空 `agendaItems` / `aiMessages` / `aiConversations` 并关闭详情面板——否则用户会看到「数据已删但界面还有」的矛盾状态。

### 局限

- 两段式不防恶意点击，只防手滑；
- 没有撤销窗口（服务端也没有回收站），删除即最终；
- 删除后设备行仍在（服务端刻意保留，见 `account_delete` 的边界测试）。

## 32. 隐私声明

### 两份材料

1. `docs/privacy.md`：完整声明，每一条都对应仓库里的端点或表；
2. 设置页「隐私说明」段：六行 `keyValues`，用户在应用内就能看到。

### UI 级验证

```
[56] Text "隐私说明"
[57] Text "数据在哪、谁能看、怎么拿走、怎么删"
[58] Text "存储位置"   [59] Text "你自己的服务端（SQLite 文件或内存后端）"
[60] Text "传输"       [61] Text "HTTP；部署时应置于 TLS 反向代理之后"
[62] Text "第三方"     [63] Text "无。不向任何外部服务发送数据"
[64] Text "AI 回复"    [65] Text "服务端本地生成，未接入真实模型"
[66] Text "取回数据"   [67] Text "数据与安全 → 导出数据（NDJSON）"
[68] Text "删除数据"   [69] Text "数据与安全 → 删除账号数据（不可逆）"
[70] Text "壳不缓存业务数据：日程、消息、游标每次从宿主读取。"
```

### 声明里的三处诚实

1. **「无第三方」是有前提的**：当前 AI 回复由服务端本地生成（`features.ai_runs = "not_implemented"`）。一旦接真实模型供应商，声明必须改写——所以文档里把这条写成「一旦接入，供应商看到的内容必须单列并默认要求显式开启」。
2. **传输是 HTTP**：仓库不含 TLS 终结，生产必须置于反向代理之后。声明直接写这一点，不暗示「已加密」。
3. **`/metrics` 未鉴权**：刻意如此（抓取端不该持用户凭据），但部署时要在网络层限制。这属于运维事实，写进隐私文档比藏在 README 里好。

### 至此 L3-7 的状态

| 项 | 状态 |
|---|---|
| 导出（服务端 + 壳） | ✅ |
| 删除（服务端 + 壳） | ✅ |
| 隐私声明 | ✅ |
| 导出的生产路径 | ⚠️ `fs.write: ["."]` 打包后可能只读，需 NSH 提供 app-data 占位符 |

## 33. 安装包构建打通（Inno Setup）

### 之前的状态

`nsh package --target windows` 只产出 `Rein.exe` 与 `Rein.zip`，外加一句：

```
wrote .nsh/out/Rein.iss but not the installer: install Inno Setup 6
```

### 做了什么

本机有 `choco`，于是：

```
choco install innosetup -y --no-progress
→ innosetup installed to 'C:\Program Files (x86)\Inno Setup 6'
→ Added C:\ProgramData\chocolateyin\ISCC.exe shim
```

再打包：

```
nsh package --target windows
✓ built App.tsx (174.1 KB js, 238.6 KB bytecode)
✓ packaged .nsh\out\Rein and .nsh\out\Rein.zip
✓ built the installer .nsh\out\Rein-setup.exe (8.0s)
```

### 产物

| 文件 | 大小 |
|---|---|
| `Rein-setup.exe` | 12,307,618 字节（12.3 MB） |
| `Rein.zip` | 16,039,347 字节（16.0 MB） |
| `Rein/`（解包目录） | — |
| `Rein.iss` | 3,111 字节（Inno Setup 脚本，可复现） |

### 仍未验证 / 仍缺

- **没有实际运行过安装包**（会改注册表与开始菜单，属于需要用户确认的操作）；
- **没有代码签名证书**：双击安装会有 SmartScreen 警告；
- **没有自动更新通道**；
- `warn the app's own runner did not build, so it has the prebuilt one` —— 用的是 NSH 预构建 runner，所以体积偏大（12.3 MB 里大部分是 runner）。

### Android 的两个叠加阻塞

`nsh package --target android` 提示：

```
→ Android runtime is not installed yet: adding it (`nsh component add android`)
warn download the component `android`:
     GET https://github.com/longbridge/nsh/releases/download/v0.8.1/nsh-android.tar.gz.sha256:
     timeout: connect
```

**网络阻断**（无法访问 GitHub releases）与**工具链缺失**（无 `gradle`、无 `ANDROID_HOME`）是两件独立的事，任何一件都足以让 Android 打包失败。这一项不是「再加一把劲」能解决的。
