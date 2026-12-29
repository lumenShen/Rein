# 日程页底层架构设计

> **历史状态提示（2026-12-28 整理）**：正文中的“生产接线未完成 / 未落地”等状态描述是 **2026-12-09** 的快照，后续实现已有变化；当前状态以 [`README.md`](../../README.md)、[`CHANGELOG.md`](../../CHANGELOG.md) 与 [`agenda-item-slots.md`](./agenda-item-slots.md) 为准。本文保留作为架构与 D1–D13 决策记录；首轮交接快照见 [`archive/2026-12-09-agenda-page-handoff.md`](../archive/2026-12-09-agenda-page-handoff.md)。

状态：**设计提案 + 2026-12-09 首轮展示层落地**。本文以 2026-12-09 仓库代码为准；`现有` 表示代码/测试已存在，`原型` 表示 `apps/nsh-shell/prototype/agenda.html` 的可交互演示，`提案` 表示本文新增设计，需排期与评审。展示层已接纯模型与 mock 数据，Host API、写路径与路由深链仍未接。接手交接见 [2026-12-09-agenda-page-handoff.md](../archive/2026-12-09-agenda-page-handoff.md)。

核心结论：

1. 日程只存 **occurrence 投影行**，不负责展开重复规则；展开由来源插件/Rust 领域层在投影阶段完成。
2. 日/周/月/浏览/四象限共用同一套 `OccurrenceVM` 与日期分桶；月历四种显示方式只是同一 `MonthCellVM` 的四种渲染，不是四条数据链路。
3. 四象限、打卡完成数、提醒、地点、子任务等字段 **不在** 现有 `AgendaItem` 中；不能由 `Priority` 或 `status=confirmed` 伪造。
4. `agenda.query` / `agenda.write` 目前只有 Host API 目录与授权表，没有传输层与处理器；S1-S3 必须走 adapter + mock。
5. 当前路由只能表达 `/agenda` 与 `/agenda/items/:id`，日期与视图无法深链；需要扩展路由表。

补充现状：`apps/nsh-shell/src/agenda/model.ts` 已有一版纯模型（日期、周/月、分列、状态归约），`crates/domain/src/schedule.rs` / `task.rs` 已有调度与任务纯函数；纯模型与 mock 数据已接入 `AgendaPage` 的展示层，但 Host API、命令路径和路由深链仍未接。下文区分“纯函数已有”“展示已有”与“生产接线未完成”。

## 0. 落地进展（2026-12-09，2026-12-13 补详情插槽）

> 2026-12-13：详情面板补上位置 / 重复 / 打卡 / 备注 / 附件 / 插件插槽与来源绑定；领域、写路径、读侧与壳同步扩展。归属模型与插件接入清单见 [agenda-item-slots.md](./agenda-item-slots.md)。

已落地：

- `AgendaPage` 支持日 / 周 / 月 / 四象限 / 浏览五种视角；日视图保留时间轴，周视图分桌面 7 列与窄屏纵向议程，月视图为 6×7 格 + 列表 / 时间线 / 进度 / 趋势四种显示方式；浏览是一条以今天为锚点的虚拟列表。
- 宽屏把浏览搬进左二栏：列表用的是 `List` 虚拟列表，打开时顶部是今天，往上是历史、往下是未来；**只给日期轴 + 按需投影**（不预展开历史），滚动条隐藏，时间跳转器 `< 12月13日~19日 > | 今天` 在标题行右边按周前后跳（窄屏仍浮在右下角，40pt 点击区）。工具栏与页内分段因此只有日 / 周 / 月 / 四象限四个视角，窄屏仍是五个入口。
- 窄屏日 / 周 / 月使用横向翻页器：邻页预览、轴向锁、56px / 0.35 速度阈值、翻页后回弹；页面内周期切换承担前后翻页与五种视角。
- 中等桌面宽度（内容列 < 760）把五种视角从工具栏移到页面内，避免 5 个分段挤掉标题；默认 1280 窗口仍在工具栏显示分段。
- `src/agenda/model.ts` 的纯模型由 `apps/nsh-shell/tests/agenda.test.mjs` 覆盖；`tests/agenda-ui.test.tsx` 覆盖窄屏滑动切日 / 周 / 月。

未落地（保持本文的提案与风险判断）：

- Host API adapter、写路径（新建 / 更新 / 删除 / proposed 接受或忽略）、路由深链 `/agenda/{view}/{anchor}`。
- 四象限字段的领域/协议变更、打卡统计的权威来源；当前四象限与 `need/done` 只来自 mock 数据。
- `AgendaItem` 的跨日拆分、时区 / DST 规则与冲突检测仍由领域层负责。

## 1. 范围与不做什么

| 日程页拥有 | 日程页不拥有 |
|---|---|
| occurrence 投影的本地缓存与展示 | 课程、训练、饮食等插件业务实体 |
| 日程投影行（标题/时间/来源/状态/跳转路由） | 学期、教学周、单双周、调课等系列规则 |
| 日/周/月/浏览/四象限的纯视图模型 | 重复规则展开、时区数据库、提醒投递 |
| 本地视图状态（选中、草稿、滚动、月历显示方式） | 打卡事实、训练完成记录、营养摄入 |
| 调度结果的展示（冲突、自由/忙碌） | 冲突检测、自动排程、审批策略 |

依据：规范要求插件拥有业务实体，日程只存展示与调度所需投影（`docs/Rein_v2_重构实施Prompt与技术规范.md:375-386`）；`AgendaItem` 字段本身也只覆盖投影所需信息（`crates/domain/src/agenda.rs:180-202`）。壳的职责边界明确写了“不复制 Rust 领域层已有的时间投影、重复规则和统计公式”（`apps/nsh-shell/README.md:7,15-18`）。

展示层现状：`AgendaPage` 已接 `src/agenda/model.ts`，渲染日 / 周 / 月 / 四象限 / 浏览五种视角；桌面周视图为 7 列时间轴，窄屏为周条 + 纵向议程；月视图为 6×7 格 + 四种显示方式（`apps/nsh-shell/src/pages/agenda/`）。工具栏的分段在默认宽度可用，内容列 <760 时移到页面内。浏览、四象限、打卡统计的数据仍来自 `demo.tsx` 的 mock，未接 Host API；原型里的 `rein.agenda` 也没有对应插件清单，手动新建日程需要明确归属（见 §9 D12）。

## 2. 领域模型与投影边界

### 2.1 现有模型

`AgendaItem` 现有字段：`id/account_id/source_plugin/source_entity_id/series_id/title/start_at_utc/end_at_utc/time_zone/all_day/recurrence/status/priority/action_route/revision`（`crates/domain/src/agenda.rs:180-202`）。状态只有 `Proposed/Confirmed/Cancelled`，时间轴只显示前两者（`:13-27`）；优先级只有 `Low/Normal/High/Urgent` 一维（`:29-36`）。

| 数据 | 权威在 | 日程中的形态 |
|---|---|---|
| 课程/训练/饮食实体 | 来源插件 | 不复制；只保留 `source_entity_id` 与 `action_route` |
| 系列规则、单次例外 | 来源插件 | 不展开；投影为具体 occurrence 行 |
| 标题、起止、全天、时区 | 来源插件 | 投影快照；日程可展示与调度，不改写源实体 |
| `status` | 日程投影状态 | `proposed` 待确认，`confirmed` 已确认，`cancelled` 保留但不显示 |
| `revision` | 服务端 | 本地乐观值为 0，权威事件携带真实值（`crates/client-core/src/agenda.rs:64-67,137,140`） |
| 冲突/自由忙碌 | 调度服务 | `crates/domain/src/schedule.rs` 已有纯函数；UI/Host API 未接；`AgendaItem::validate` 不做语义冲突（`agenda.rs:223`） |
| 四象限/子任务/收藏 | 原型字段或来源插件 | **当前模型没有**；不得写入日程投影冒充已有能力 |
| 地点/附件/打卡/备注/插件字段 | 用户注解 + 来源插件插槽 | 2026-12-13 起已有：`location` / `attachments[]` / `check_in` / `detail`（插槽）；见 [agenda-item-slots.md](./agenda-item-slots.md) |

### 2.2 投影粒度：一条记录 = 一个 occurrence

建议采用 **A：occurrence 行模型**。投影唯一键是 `source_plugin + source_entity_id + occurrence_key`（`crates/domain/src/agenda.rs:4-5,160-166`），SQLite 对 `(account_id, projection_key)` 建了唯一约束（`crates/storage-sqlite/src/lib.rs:77-90`）；区间查询按 `start < to AND end > from` 取交集（`:184-188`），只有 occurrence 行才能自然命中未来实例；`schedule.rs` 的冲突检测也按 `projection_key` 去重（`:150-190`），master 行会把整个系列当成一条。原型也是按 `instanceId = id@ymd` 展开成每天实例（`apps/nsh-shell/prototype/agenda.html:912-927`）。

若采用 **B：系列 master + 客户端展开**，当前查询只返回与区间相交的 master，起始日早于查询区间的未来实例会漏查，而且会把重复展开搬进 TSX，违反壳的边界（`apps/nsh-shell/README.md:7,18`）。B 仅作备选，需要新增“查询系列”仓储能力和纯函数展开器，S1-S3 不采用。occurrence 行建议 `series_id=Some(...)`、`recurrence=None`，由插件持有规则；`validate` 允许这种组合（`crates/domain/src/agenda.rs:240-244`）。

需要特别说明：`apps/nsh-shell/src/agenda/model.ts:249-301` 已经实现了一版 TS 展开（`occursOn/projectDayItems`），并用 `need/done` 模拟完成数。它可继续作为原型/演示模型，但若作为生产层，等于把重复规则和完成事实搬进壳，违反上述边界。建议保留其中的日期、分列、月网格纯函数，把展开与完成事实迁回插件/领域投影；这也是 D1/D2 的核心决策。

### 2.3 投影键与 ID 稳定性

`occurrence_key` 当前是 `series_id@start_ms` 或 `start_ms`（`crates/domain/src/agenda.rs:215-221`）。SQLite 以 `(account_id,id)` 为主键 UPSERT，并同时更新 `projection_key`（`crates/storage-sqlite/src/lib.rs:166-180`），因此：同一 occurrence 改期应复用同一个 `id`，旧键随行更新；若用新 `id` 重投影，必须先显式删除旧 `id`；两个不同 `id` 抢占同一 `projection_key` 会被唯一约束拒绝（`:87-89`；`crates/storage-sqlite/tests/store.rs:247-273`）。这条契约必须写进插件投影接口，当前没有地方强制它（见 D2）。

### 2.4 时区、全天与重复

持久化只用 UTC 毫秒（`crates/domain/src/time.rs:3-6`）。`time_zone` 保存原始 IANA 标识，但当前 `RecurrenceRule::occurrences_utc` 只按 UTC 展开，注释明确说夏令时/跨时区是后续独立任务（`crates/domain/src/agenda.rs:87-91`）。

架构结论：

- 重复展开移到插件/Rust 投影阶段，日程页只接收已展开的 occurrence；TSX 不调用 `occurrences_utc`，也不做时区规则计算。
- 展示时把 `start_at_utc` 转为查看者本地民用日期/时刻；`time_zone` 用于全天语义和跨时区重建，不能当成固定偏移。
- 全天条目的“日期”语义当前没有独立字段；究竟按条目 `time_zone` 的日期还是查看者本地日期落格，必须在 D3 决定。不能默认用 UTC 日期。
- 周起始建议周一：领域 `Weekday` 是 ISO 周一到周日（`crates/domain/src/agenda.rs:38-71`），原型周/月网格也按周一开头（`apps/nsh-shell/prototype/agenda.html:874,1196-1199`）。当前 `demo.tsx` 的周条是“今天前后滚动 7 天”且 DOW 从周日开始（`apps/nsh-shell/src/demo.tsx:342,799-809`），不能作为真实周日历规则。

## 3. 客户端视图模型

### 3.1 分层

纯函数链路：`AgendaItem DTO[] -> normalize -> OccurrenceVM[] + Map<DateKey, OccurrenceVM[]> -> 五种视图 selector -> AgendaPage props / NSH 视图`。纯函数层不 import `nsh`，可被 Node 断言；UI 层只做渲染与回调。现有 `timeline.ts` / `view.ts` / `router.ts` 已经遵循这个约束（`apps/nsh-shell/src/timeline.ts:1-4`；`apps/nsh-shell/src/view.ts:1-3`；`apps/nsh-shell/src/router.ts:1-2`）。`timeline.ts` 只做像素换算，重叠列由调用方传入（`apps/nsh-shell/src/timeline.ts:22-28,47-60`），说明“纯布局”已有先例，但还缺少完整的视图选择器。

### 3.2 公共视图模型（提案）

```ts
type DateKey = string; // YYYY-MM-DD，本地民用日期

interface OccurrenceVM {
  id: string;              // AgendaItem.id，occurrence 生命周期内稳定
  sourceId: string; title: string; dateKey: DateKey;
  startMinute: number; endMinute: number; // 本地墙钟，裁剪到当日，跨日拆段
  continuesBefore: boolean; continuesAfter: boolean; allDay: boolean;
  status: "proposed" | "confirmed";
  priority: "low" | "normal" | "high" | "urgent";
  actionRoute?: string;
  completion?: { done: number; need: number }; // 仅插件明确提供时存在
  projectionKey?: string;  // 仅用于去重/诊断，不用于选中
}
```

输入统一为 `AgendaWindow { accountId, viewerZone, fromUtc, toUtc, items }`。归一化阶段负责：过滤 `cancelled`、按本地日期分桶、跨日拆段、裁剪到可见日、按 `all-day` 优先/开始时间/结束时间/优先级排序。`conflict` 不作为权威字段；Rust `schedule.rs` 已有 `detect_conflicts` 纯函数（`:150-190`），但 UI 尚未接入；接入前只能显示本地 `overlapHint`，不能宣称“冲突已检测”（见 §3.4/D13）。

### 3.3 五种视图的输入输出

| 视图 | 输入 | 输出 | 状态 |
|---|---|---|---|
| `DayView` | 一个 `DateKey`、当日 occurrences、`TimelineRange`、`now` | `allDay[]`、`timed[]`（含 `column/columns`）、`nowMinute?`、上下溢出计数 | 现有日视图只做像素映射，未做分列/裁剪（`AgendaPage.tsx:367-489`） |
| `WeekView` | 7 个 `DateKey`（周一起）、区间 occurrences | 7 个日列、全天行、每日 timed 分列、周统计 | `model.ts:375-406` 已有 `buildWeekModel`；UI 未接 |
| `MonthView` | 月锚点、42 个日期、区间 occurrences、`monthMode` | `MonthCellVM[42]`、周折线数据、月边界标记 | `model.ts:430-545` 已有 `buildMonthModel/Summary`；UI 未接 |
| `BrowseView` | 锚点日期起 10 天、查询/筛选、`list/card` | 按日期分组的 `BrowseDayVM[]` | 原型有两布局（`agenda.html:1344-1378`）；`src` 未实现 |
| `QuadrantView` | 一个日期、当日 occurrences、象限字段 | 四个桶（重要/紧急四象限） | 原型有（`agenda.html:1318-1337`）；领域模型无象限字段，见 D6 |

周/月视图的统计只做“投影计数”（总数、来源数、proposed 数、全天/定时数），不计算打卡完成率。注意 `buildWeekModel`/`buildMonthModel` 目前接收 `AgendaBaseItem[]` 并在内部展开；采用 occurrence 行模型时先把输入签名改为 occurrence 列表。

### 3.4 重叠分列与裁剪

`apps/nsh-shell/src/agenda/model.ts:307-351` 已实现贪心分列：按开始/结束排序，把与当前簇相交的条目归组，再为每条分配第一个空闲列，`cols` 取该簇最大并发列数；原型同算法（`apps/nsh-shell/prototype/agenda.html:941-963`）。输出 `col/cols`，再交给 `layoutTimelineBlock` 换算像素（`apps/nsh-shell/src/timeline.ts:47-60`）。

必须补上原型没有的裁剪：

- `start < range.hourStart*60` 或 `end > range.hourEnd*60` 时，先裁剪到可见区间；当前 `top` 可能为负、`height` 可能溢出（`timeline.ts:47-50`）。
- 跨日 timed 条目按本地日期拆成多段，设置 `continuesBefore/After`；否则 23:00–02:00 的条目在日视图会画出时间轴。
- 最小高度 30px 可能让视觉上重叠但时间上不重叠；分列应按真实时间计算，最小高度只影响绘制，必要时加溢出提示。
- 全部落在可见区间外的条目直接丢弃，不参与列数统计。

### 3.5 月历四种显示方式

`model.ts:7-12` 与原型都定义为 `list / timeline / progress / trend`，可循环切换（`apps/nsh-shell/prototype/agenda.html:807-810,1063-1065`）。四者输入同一份 `MonthCellVM`，只是渲染不同：

| 模式 | 单元格内容 | 依赖 |
|---|---|---|
| `list` | 最多 3 条标题 chip，超出显示“还有 n 项” | 现有投影字段即可（`agenda.html:1283-1303`） |
| `timeline` | 同样最多 3 条，但渲染为单行胶囊、标题截断 | 现有投影字段即可（`agenda.html:341-345`） |
| `progress` | 完成进度条 + `done/total` 计数，不显示 chip | 需要完成数；`AgendaItem` 没有（`agenda.html:1288-1295`） |
| `trend` | 每周一条 7 点折线，单元格让出顶部空间，不显示 chip | 需要明确的每日指标（`agenda.html:1306-1313`） |

现有 `AgendaMonthCell`/`AgendaMonthCellSummary` 已含 `count/done/percent/dots/segments/weeklyCounts` 等字段（`model.ts:409-545`）；建议再补 `proposedCount/sourceCounts`。42 个格子一次算完，切换模式只换渲染函数，不要为每种模式重新扫一遍事项。

原型有两处必须修正后再实现：`trend` 桌面版用“事项数”、移动版 `miniTrend` 用“完成数”，指标不一致（`agenda.html:1277-1280,1306-1313`）；`progress` 把 `done >= need` 当作完成，而领域模型没有这个语义。若插件不提供完成数，`progress/trend` 应禁用并显示“来源未提供完成数据”，不能拿 `confirmed` 充数。

### 3.6 打卡统计

原型的统计面板使用 `habit/need/done` 三个模型字段，计算今日完成次数、完成率和连续天数（`apps/nsh-shell/prototype/agenda.html:839-842,1039-1050`），其中“最长连续 6 次 / 当前连续 2 次”是硬编码（`:1049-1050`）。`model.ts:236-248` 也把 `need/done` 作为纯字段，但同样不是权威完成事实；`projectDayItems` 还把过去日期直接置 `done=need`（`:287`），会把未完成事项显示成已完成。两者都不能作为实现依据。

领域结论：

- 打卡事实不属于日程。健身的实际完成要回写健身领域，日程只接收计划训练投影（`docs/Rein_v2_重构实施Prompt与技术规范.md:855-859`；`plugins/fitness/README.md` 的“计划与实际”边界）。
- `AgendaStatus::Confirmed` 只表示“这条投影已确认”，不是“用户完成了打卡”；不能用于统计。
- 建议由来源插件提供只读 `CheckInSummary { source, from, to, planned, completed, currentStreak, longestStreak, asOf }`，日程页只渲染。当前 Host API 目录没有统计 API（`crates/plugin-host/src/host_api.rs:49-106`），所以 S0-S3 只能显示 `planned` 或空态；S4 前必须决定统计归属（D7）。

### 3.7 四象限

原型给每条事项一个显式 `quadrant`（1=重要且紧急，2=重要不紧急，3=紧急不重要，4=不重要且不紧急），未指定时归入 4（`apps/nsh-shell/prototype/agenda.html:807,1318-1337`）。现有 `AgendaItem` 只有一维 `Priority`（`crates/domain/src/agenda.rs:29-36`），没有“重要/紧急”两轴。

不能用 `Priority` 映射四象限：`Urgent` 只表示优先级高，不能推出“重要”。可选方案：

1. 在投影 DTO 增加 `quadrant: Option<Quadrant>`，由来源插件或用户编辑器提供；领域/协议需要新增字段并走 ADR。
2. 暂时不做 Eisenhower 语义，只做 `PriorityBuckets`（Low/Normal/High/Urgent 四桶），并在 UI 上明确叫“优先级”而不是四象限。
3. 四象限视图延后到 D6 决策后再排期。

## 4. 状态与导航

| 状态 | 归属 | 理由 |
|---|---|---|
| 当前视图 `day/week/month/browse/quadrant` | 路由 | 可深链、可后退 |
| 锚点日期（本地 `DateKey`） | 路由 | 刷新/分享后回到同一天/周/月 |
| 选中事项 `itemId` | 路由 | 详情可深链；现有 `/agenda/items/:itemId` 已定义（`routeTable.ts:79,100-107`） |
| 月历显示方式 `monthMode` | 本地状态，可选持久化 | 纯展示偏好；不需跨设备同步 |
| 浏览搜索词 | 本地状态 | 临时交互状态 |
| 浏览的滚动位置与「这一周」 | 列表本地状态 | 不持久化：打开就回到今天 |
| 编辑草稿、未保存改动 | 本地状态 | 不进路由；关闭前确认 |
| 手势位移、邻页预览、当前分钟 | 本地/派生 | 高频变化，不能进历史 |

`model.ts:578-673` 已有 `AgendaUiState`/`reduceAgenda`，覆盖视图、日期、月历模式、选中项与草稿；但它没有路由，`App.tsx` 仍用 `dayOffset` 和散落的 signal，两套状态需要在 S3 合并。

当前路由的硬限制：`routePathFromUrl` 会丢掉 `?` 与 `#`（`apps/nsh-shell/src/routeTable.ts:49-63`），agenda 只注册了 `/agenda` 与 `/agenda/items/:id`（`:65-94`）；`router` 是内存历史，`push` 遇到相同路径直接返回（`apps/nsh-shell/src/router.ts:59-68,105-106`）。因此不能直接照搬原型的 `#view=month&mode=trend` 深链（`agenda.html:1852-1864`）。

建议的路由形状（提案，需改 `routeTable.ts`）：`/agenda/{day|week|month|browse|quadrant}/{anchor}`，例如 `/agenda/month/2026-12`、`/agenda/week/2026-12-07`；详情继续用 `/agenda/items/:itemId`。用路径段而不是查询串，避免改全局 `routePathFromUrl` 的现有行为；`agenda` 根路径仍回落到今天/当前视图。日期解析失败回落今天，未知 `itemId` 走 `not-found`（现有 `App.tsx:53-58` 已有该分支）。

当前日期切换是本地 `dayOffset`，工具栏前一天/今天/后一天只改本地状态（`apps/nsh-shell/App.tsx:210-215`）；周条点击也只改 `dayOffset`（`App.tsx:294-300`）。这导致刷新/深链丢失日期，必须在 S3 前迁到路由。

窄屏 list/detail：当前 `pane` 是本地壳状态（`App.tsx:36-49`；`app.tsx:232-265`），列表行点击只设置 `selAgenda` 与 `inspectorOpen`，没有 push `/agenda/items/:id`（`App.tsx:235-238`）。建议窄屏下由路由推导 `pane`：`/agenda` 为列表，`/agenda/items/:id` 为详情，返回用 `router.back()`；这与现有 `applyRoute` 打开详情的能力一致（`App.tsx:53-58`）。

## 5. 数据获取与写路径

### 5.1 适配器接口（提案）

```ts
interface AgendaQueryPort {
  queryRange(accountId: string, fromUtc: number, toUtc: number): Promise<AgendaItemDto[]>;
  subscribe?(accountId: string, onChange: () => void): () => void;
}

interface AgendaCommandPort {
  create(draft: AgendaDraft): Promise<{ opId: string; itemId: string }>;
  update?(itemId: string, patch: AgendaPatch, expectedRevision: number): Promise<void>;
  remove?(itemId: string, expectedRevision: number): Promise<void>;
  resolveProposed?(itemId: string, accept: boolean): Promise<void>;
}
```

页面只依赖 view model 与回调（`AgendaPage.tsx:46-63`），adapter 放在 `src/host/` 或独立 `src/agenda/`，页面不得直接 import `demo.tsx`。

### 5.2 当前真实能力

- 查询：SQLite `list_agenda_between` 已实现 `[from,to)` 交集查询（`crates/storage/src/repo.rs:107-113`；`crates/storage-sqlite/src/lib.rs:381-401`）。
- 写入：`AgendaService::create_item` 先 `validate`，再在同一事务里写乐观投影和 outbox（`crates/client-core/src/agenda.rs:120-170`）；ACK 内嵌的权威事件先应用再标记 pending，`Rejected` 回滚乐观投影（`:235-258`；`docs/architecture.md:89-106`）。
- Host API：目录里有 `agenda.query`（3s 超时、128 KiB）与 `agenda.write`（5s 超时、128 KiB）（`crates/plugin-host/src/host_api.rs:49-70,24-27`），但只有静态表和授权检查；`HostApiClient` 只有类型声明与 TODO（`apps/nsh-shell/src/host/client.ts:1-4,17-22`）。网关没有订阅扇出（`docs/architecture.md:223`）。
- 调度/任务：`schedule.rs` 已有冲突、自由忙碌、提醒与自动排程纯函数（`:150-330`），`task.rs` 已能把带截止时间的任务投影成 `AgendaItem`（`:215-250`）；尚无 Host API 查询/命令把这些能力暴露给日程页。

结论：S1-S3 先用 mock adapter；真实只读接入需要宿主把已实现的 `list_agenda_between` 暴露成查询端口。不要假装 `host.call("agenda.query")` 已经可用。

### 5.3 查询策略

- 只查可见窗口：日=1 天、周=7 天、月=42 天、浏览=今天前后各一年的日期轴（只为可见行投影）；不查全量历史。
- 以 128 KiB 作为单次调用负载预算：月视图数据量大时按周分页，或先在宿主侧聚合 `MonthCellVM`；不要把完整 `doc` 塞进视图。
- 过滤 `cancelled` 在视图层做；仓储返回全部状态是合理的（`prune` 由投影/删除事件负责）。
- 重复规则不在 TSX 展开；若查询结果里出现 `recurrence != null` 的 master 行，属于投影契约错误，应在归一化时拒绝或标记，而不是客户端补展开。
- 订阅是可选能力：adapter 没有 `subscribe` 时，在窗口重新聚焦、同步恢复、手动刷新时失效重查；离线状态沿用 `staleLabel` 提示（`AgendaPage.tsx:552-569`）。

### 5.4 写路径与缺口

现有只支持“新建并确认”：`create_item` 固定 `status = Confirmed`、`revision = 0`（`crates/client-core/src/agenda.rs:137,140`），outbox 的 `kind` 复用 `agenda.item_upserted`，同一 `op_id` 固定 payload（`:145-158`）。没有 update/delete/proposed 方法。

S4 需要补齐：

- `update` / `remove`：复用同一 `op_id` 幂等语义，携带 `expected_revision`；服务端目前只做通用的事件种类解析与存储，没有 `AgendaItem` schema 校验（`crates/server-core/src/command.rs:146-160`），客户端必须在发送前 `validate`。
- 单次 occurrence 修改：复用同一投影 `id` 重新 upsert；若时间变化导致 `occurrence_key` 变化，由 SQLite 的 `(account_id,id)` UPSERT 更新键（`crates/storage-sqlite/src/lib.rs:166-180`），插件不得用新 id 留下旧行。
- `proposed` 的创建/接受/忽略：AI 创建默认 `proposed` 是规范要求（`docs/Rein_v2_重构实施Prompt与技术规范.md:379`），当前 `create_item` 不满足；需要显式的 `status` 参数或独立命令。
- 冲突/失败 UI：保留草稿，展示 `pending/failed/stale` 与重试；`Rejected` 必须回滚乐观行（`docs/architecture.md:89-106`）。在 update API 出现前，不要在前端伪造 revision 递增。

### 5.5 Mock 策略

`demo.tsx` 当前把原型数据投影成 `AgendaPageProps`（`apps/nsh-shell/src/demo.tsx:780-844`），并在 `dayItems` 里按 `dayOffset` 过滤、按标题包含“专注”算专注时长（`:466-467,783-785`）。这是演示逻辑，不是领域规则。

Mock adapter 应：

- 返回已经展开好的 occurrence DTO（固定日期窗口），不在页面内做重复展开；
- 使用固定 UTC 毫秒 + 明确时区，避免依赖运行机器的本地日期；
- 覆盖 `proposed/confirmed/cancelled`、全天、跨日、重叠、跨月边界；
- 与真实 adapter 共用同一组 contract tests（区间端点、账号隔离、状态过滤、幂等 upsert）。

## 6. 手势与响应式

现有窄屏判定是 `windowSize().width <= 820`（`apps/nsh-shell/src/app.tsx:110`；`docs/design/shell-ui-spec.md:162`），内容区必须显式减去左栏宽度（`apps/nsh-shell/src/app.tsx:113-117`；UI 规范 `:170`）。NSH 不支持容器查询、CSS grid areas、伪元素和 SVG 组件（UI 规范 `:161-173`），因此原型里的 DOM/CSS/pointer 实现不能直接搬。

可复用的交互参数（来自原型，不是 NSH API）：

- 日/周/月横向翻页：当前页 + 左右邻页预览；轴向锁 10px 且横向大于纵向 1.15 倍；位移限制在页宽 92%；提交阈值为 56px 或速度 0.35；动画 240ms。判定已抽成 `pagerTarget`（`model.ts:550-573`），手势与动画仍来自原型（`agenda.html:1665-1718`；样式 `:399-407`）。
- 日/周/月分段拖拽：6px 起步，按分段宽度换算目标项，松手后切换（`agenda.html:1531-1591`）。
- 周条左右滑动：12px 起步，小于 36px 回弹，否则前后翻一周（`agenda.html:1593-1626`）。
- 月格/周条点击：窄屏下月视图点日期只改选中日，保留月视图；“查看当天”才进入日视图（`agenda.html:1781-1795`）。

生产实现的前提是 M0 验证 NSH 是否提供指针捕获、位移变换和可打断动画；未验证前降级为：

- 工具栏前一天/今天/后一天（现有按钮已存在，`toolbar.ts:76-80`）；
- 键盘左右方向键（原型已有，`agenda.html:1844-1845`，但生产要按平台取舍）；
- 窄屏周/月用点击而不是滑动。

移动端布局：

- 周视图 = 7 日条 + 纵向周议程（原型 `agenda.html:1171-1190`）；
- 月视图 = 6×7 紧凑月格 + 选中日议程（`:1218-1258`）；
- 内容区已有顶部 104 / 底部 96 的 padding 避开 TabBar 与常驻输入（`apps/nsh-shell/src/app.tsx:155-163`），月格高度必须按剩余高度计算，不能假设全屏。

事件块的拖拽创建/改期不在现有原型中，也不在 S0-S3 范围；若产品需要，必须单独设计命中测试、15 分钟吸附、跨日拆分和撤销，不能顺手塞进渲染层。

## 7. 性能与正确性

- **一次归一化，多次复用**：按 `queryRevision` 建 `Map<DateKey, OccurrenceVM[]>`，日/周/月/浏览/四象限都从这里取；不要在每次渲染里重复 `filter` 全量数组（原型 `dayItems` 对每天全量扫描，`agenda.html:920-925`，42 格就是 42 次扫描）。
- **月历 6×7 预计算**：固定 42 格，首格 = 当月 1 日回退到周一；用民用日期构造，不用 `+86400000` 毫秒运算。原型桌面端用毫秒减天数（`agenda.html:1196-1199`），`demo.tsx` 也用 `base.getTime() + offset*86400000`（`apps/nsh-shell/src/demo.tsx:348-352`），跨 DST 会偏移；只能作演示。
- **记忆化**：日视图分列按 `(dateKey, itemsRevision)` 缓存；月格 `MonthCellVM` 按 `(year, month, weekStart, monthMode 不参与)` 缓存；切模式不重算数据。
- **虚拟化**：月历固定 42 格不需要虚拟化；日/周只渲染可见时间范围；浏览用 `List` 虚拟列表（只有日期轴是完整的，卡片只为视口附近的行投影并按日期缓存）；搜索结果按日期分页，不一次渲染全部历史。
- **避免重复投影**：按 `id` 去重，按 `projectionKey` 检测冲突；乐观行与权威事件按同一 `id` 覆盖（`apply_agenda_upsert` 按 `id` UPSERT，`crates/storage-sqlite/src/lib.rs:782-796`）。
- **DST / 月末**：一天可能是 23/25 小时；`startMinute` 按本地墙钟计算，不按 UTC 差值；02:30 在回拨日出现两次时必须定义取第一次还是第二次（D3）。月视图跨月格子、闰年 2 月、12 月到 1 月都要有测试。
- **测试**：纯函数单测覆盖分列、裁剪、跨日、全天、42 格、周一起点、月边界；属性测试覆盖“分列数不超过最大并发数”“42 格日期唯一且递增”；adapter contract 覆盖区间端点、账号隔离、幂等；UI 验收覆盖 820px 上下、滚动不与横向翻页冲突。性能只记录实测 p50/p95 与数据量，不写未测量的“毫秒级”（规范 `docs/Rein_v2_重构实施Prompt与技术规范.md:1172-1186`）。

## 8. 分阶段落地切片

| 切片 | 内容 | 验收条件 | 阻塞 |
|---|---|---|---|
| **S0 纯函数与测试** | 复用 `model.ts` 的日期/分列/月网格函数（不沿用其中的 TS 重复展开），补 Browse/Quadrant selector、跨日裁剪与测试 | Node 测试全绿；纯函数不 import `nsh`；用原型演示数据做 parity fixture | 无 |
| **S1 只读日视图** | 接 adapter 查询、归一化、全天行、时间轴、now line、stale/pending、点击详情路由 | 真实/模拟 occurrence 正确显示；TSX 不出现重复规则/时区换算；DST 日测试通过 | 查询端口（可 mock） |
| **S2 周/月** | 把 `buildWeekModel/buildMonthModel` 的输入改为 occurrence 列表后接线、6×7 月历、`list/timeline` 两模式、月格点日期进日视图 | 42 格跨月正确；周一起点；切换不重复扫描；`progress/trend` 在数据缺失时禁用 | 完成数/统计口径（D5/D7） |
| **S3 手势与窄屏** | 三页横向翻页 + 邻页预览、分段拖拽、周条滑动、窄屏周/月+选中日、list/detail 路由 | NSH 真机/桌面验证通过；否则回退按钮；窄屏无溢出、滚动不冲突；返回栈正确 | NSH 指针/动画能力（D11） |
| **S4 编辑器与写路径** | 新建/更新/删除/proposed 接受忽略、乐观写入、ACK、冲突/重试 | 离线新建可恢复；重复提交幂等；`Rejected` 回滚；revision 冲突不覆盖；无幽灵条目 | `client-core` update/delete、服务端校验（D10） |

S4 的编辑器字段要分两类：日程投影字段（标题、时间、全天、优先级、状态、跳转路由）由日程页编辑；提醒、地点、子任务、收藏、备注、完成次数属于来源插件或新领域字段，日程页只能跳转插件详情或等待 D6/D7 决策，不能先塞进 `AgendaItem`。

## 9. 风险与未决问题

| # | 问题 | 影响 | 建议 |
|---|---|---|---|
| D1 | occurrence 投影的归属与投影窗口：谁来展开、提前展开多久、超出窗口怎么办 | 周/月查询漏项或数据膨胀 | 采用 occurrence 行；插件负责至少当前月 ±1 月；超出窗口通过查询/重投影补齐 |
| D2 | occurrence 的稳定 `id` 契约：改期时复用 id 还是新 id | 旧行残留、唯一键冲突 | 写入插件投影规范；改期复用 id；新 id 必须先删旧行 |
| D3 | 全天/跨时区/DST：全天按哪个时区落格；回拨日重复时刻取哪一次 | 日期错位、重复/丢事件 | 明确“展示时区”和“条目时区”；全天优先用条目时区；DST 规则写入测试 |
| D4 | 周起始：周一还是周日；是否跟随 locale | 周/月网格不一致 | 建议周一，和领域 ISO/原型一致；locale 作为后续设置 |
| D5 | 月历四模式的指标：`trend` 用事项数还是完成数；`progress` 无完成数时是否禁用 | 同一视图不同端数字不一致 | 先只上 `list/timeline`；`progress/trend` 等完成数据与指标定义 |
| D6 | 四象限字段：新增 `quadrant` 还是只做 `PriorityBuckets` | 误把优先级当重要/紧急 | 需要产品决策；新增字段走协议/领域变更与 ADR |
| D7 | 打卡统计归属与连续天数定义（按天/按 occurrence、跨时区、补卡） | 统计错误、与插件数据冲突 | 由插件提供 `CheckInSummary`；日程只读展示；新增 Host API 前不做 |
| D8 | Host API 传输与订阅缺失：`agenda.query/write` 只有目录，网关无扇出 | 页面无法实时更新 | S1-S3 adapter + mock；S4 前补查询端口；订阅失败降级为聚焦重查 |
| D9 | 路由形状与深链：查询串被丢弃，现有表只有 agenda/item | 日期/视图无法分享或刷新恢复 | 采用 `/agenda/{view}/{anchor}` 路径段；扩展 `routeTable.ts` |
| D10 | 写 API 缺口：无 update/delete/proposed，服务端不校验 agenda schema | 编辑器无法落地、坏载荷进事件流 | 先补 `client-core` 命令与测试，再补服务端 schema 校验；UI 不直发原始事件 |
| D11 | NSH 手势/动画能力未验证；原型是 HTML/CSS | 翻页/拖拽可能无法实现 | M0 先验证 pointer/transform；失败则按钮/键盘降级 |
| D12 | 手动新建日程的 `source_plugin`：任务投影已有 `rein.task`（`task.rs:35-40,215-250`），但 `rein.agenda` 只在演示/主题中出现、无清单（`theme.ts:220-238`） | 投影无合法归属、插件禁用策略不明 | 手动条目优先归 `rein.task`；若保留 `rein.agenda`，需补官方清单与四态策略 |
| D13 | 冲突检测：`schedule.rs` 已有纯函数，但 UI/Host API/审计写路径未接，`AgendaItem` 也没有冲突字段 | 只能显示重叠提示，不能宣称“冲突已检测” | v1 只做 `overlapHint`；接入 `detect_conflicts` 后再显示权威冲突 |

以上 D1-D13 中，D1/D2/D3/D6/D7 必须在 S1/S2 前定稿；D9/D10 在 S3/S4 前定稿；D8/D11 依赖 M0；其余可并行推进。
