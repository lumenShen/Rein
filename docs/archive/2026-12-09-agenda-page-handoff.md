# 日程页交接说明（Handoff）

> **已归档（2026-12-28 整理）**：2026-12-09 的交接快照，正文中的“生产接线未完成 / 工作区未提交 git”等状态已过时。当前实现与进度以 [`README.md`](../../README.md)、[`CHANGELOG.md`](../../CHANGELOG.md) 为准；相关设计见 [`agenda-item-slots.md`](../design/agenda-item-slots.md) 与 [`agenda-page-architecture.md`](../design/agenda-page-architecture.md)。

日期：2026-12-09  
状态：**展示层已落地，生产接线未完成，工作区未提交 git**。  
复核更新：2026-12-09（Rust 侧接线后）。本文件第 6 节的 P0 现状与 D8 已在下方标注修正；其余内容未改动。  
读者：接手 Host API、路由、写路径、领域字段或平台手势的同学。

配套文档：

- [agenda-page-architecture.md](../design/agenda-page-architecture.md)：架构提案、边界、D1–D13 未决项。
- [shell-ui-spec.md](../design/shell-ui-spec.md)：壳的视觉与度量基线。
- [apps/nsh-shell/README.md](../../apps/nsh-shell/README.md)：NSH 壳的构建、运行与已验证项。

---

## 1. TL;DR

已完成：

- 日程页五种视角：日 / 周 / 月 / 四象限 / 浏览。
- 桌面周视图：7 列时间轴 + 全天行。
- 窄屏周视图：7 日条 + 纵向周议程。
- 月视图：固定 6×7 格 + 列表 / 时间线 / 进度 / 趋势四种显示方式。
- 窄屏日 / 周 / 月横向翻页：邻页预览、轴向锁、距离/速度阈值、翻页回弹。
- 浏览视图：列表 / 卡片，卡片为横向滚动流。
- 纯模型与测试：日期键、周/月模型、重叠分列、翻页判定、纯 reducer。
- 响应式工具栏：默认宽度显示 5 个视角分段；内容列 <760 时移到页面内；壳宽 ≤820 进入窄屏。

未完成（详见 §6）：

- `agenda.query` / `agenda.write` 的 Host API 传输层与 adapter。
- 新建 / 编辑 / 删除 / proposed 接受忽略；`新建日程` 按钮当前禁用，tooltip 为「写路径待接入」。
- 路由深链 `/agenda/{view}/{anchor}`；刷新会丢失日期与视角。
- 四象限、`need/done` 完成数的领域/协议字段；当前仅 mock。
- 跨日拆分、时区 / DST、权威冲突检测；仍应由领域层负责。
- 真实 Windows 指针拖拽手势的人工验收（NSH headless `app.drag` 已通过，见 §5）。

先跑一遍：

```bash
cd apps/nsh-shell
nsh check
nsh build App.tsx
nsh test tests/agenda-ui.test.tsx
nsh run App.tsx
```

---

## 2. 交付物清单

### 2.1 新增

| 路径 | 用途 | 状态 |
|---|---|---|
| `apps/nsh-shell/src/agenda/model.ts` | 日期键、范围翻页、occurrence 投影、重叠分列、周/月模型、翻页判定、纯 reducer | 已有单测 |
| `apps/nsh-shell/src/pages/agenda/types.ts` | 日程页视图模型（`AgendaPeriod` 联合、`AgendaItemView`、月格/周/浏览/四象限） | 已接入 |
| `apps/nsh-shell/src/pages/agenda/shared.tsx` | 日程子视图共用样式与小组件 | 已接入 |
| `apps/nsh-shell/src/pages/agenda/WeekView.tsx` | 桌面 7 列周视图 + 窄屏周条/周议程 | 已接入 |
| `apps/nsh-shell/src/pages/agenda/MonthView.tsx` | 6×7 月格 + 四种显示方式 + 选中日议程 | 已接入 |
| `apps/nsh-shell/src/pages/agenda/BrowseView.tsx` | 浏览：虚拟列表（今天在顶部）+ 右下角时间跳转器 | 已接入 |
| `apps/nsh-shell/src/pages/agenda/QuadrantView.tsx` | 四象限分桶展示 | 已接入（mock 数据） |
| `apps/nsh-shell/src/pages/agenda/Pager.tsx` | 窄屏日/周/月横向翻页器 | 已接入 |
| `apps/nsh-shell/src/pages/agenda/PeriodSwitch.tsx` | 窄屏/紧凑桌面周期切换 | 已接入 |
| `apps/nsh-shell/src/pages/agenda/ItemSheet.tsx` | 日程详情 / 编辑 / 新建面板（窄屏底部 Sheet、桌面右侧面板） | 已接入 |
| `apps/nsh-shell/tests/agenda.test.mjs` | 纯模型单测 26 项 | 通过 |
| `apps/nsh-shell/tests/agenda-ui.test.tsx` | 窄屏滑动切日/周/月 | 通过 |
| `apps/nsh-shell/tests/agenda-sheet.test.tsx` | 详情面板：看 → 改 → 存、取消、删除确认、空白处新建、月历空态新建 | 通过 |
| `apps/nsh-shell/prototype/agenda.html` | 可交互原型（独立 HTML，未接 Host API） | 参考 |
| `docs/design/agenda-page-handoff.md` | 本文件 | 新增 |

说明：`apps/nsh-shell/src/routeTable.ts`、`src/router.ts`、`tests/router.test.mjs` 在本次工作前已存在，不是本轮新增；本轮只使用/依赖它们。

### 2.2 修改

| 路径 | 改动 |
|---|---|
| `apps/nsh-shell/App.tsx` | 接入 `agendaView` / `agendaMonthMode` / `selAgendaDate`；前后翻页、视角切换、日/月回调；`agendaCompact` 计算；宽屏左二栏渲染 `BrowsePane`，窄屏浏览走 `fill` 内容区 |
| `apps/nsh-shell/src/app.tsx` | 日程内容列偏窄时隐藏同步胶囊，给 5 个视角分段让位 |
| `apps/nsh-shell/src/demo.tsx` | 扩展演示数据（全天、重复课程、象限、need/done）；`demoAgendaProps` 构建五种 period；`agendaPeriodTitle` 等日期标题 |
| `apps/nsh-shell/src/toolbar.ts` | 日程 4 个视角分段（浏览常驻左二栏）；`prevPeriod` / `nextPeriod`；紧凑工具栏；新建按钮 tooltip |
| `apps/nsh-shell/src/pages/AgendaPage.tsx` | 五视角编排；日视图时间轴 + 全天行；窄屏周期切换与翻页器 |
| `apps/nsh-shell/README.md` | 更新日程能力、目录与测试命令 |
| `docs/design/agenda-page-architecture.md` | 增加「落地进展」「未落地」与现状修正 |

工作区状态：以上改动**均未提交 git**；`git status` 中还有本次范围之外的预存改动（`Cargo.toml` / `Cargo.lock` / 部分 `crates/**` / `scripts/check-layering.mjs` 等），接手时不要误认为都属于日程页。

---

## 3. 当前功能与交互

### 3.1 桌面

- 工具栏：`< 今天 >`、当前周期标题、日 / 周 / 月 / 四象限 / 浏览分段、搜索、新建日程。
- 日：周条只在窄屏出现；桌面直接显示页面标题、统计胶囊、全天行、时间轴。
- 周：7 列时间轴，全天行按日分列；事件块最多两行标题；点击日头进入日视图。
- 月：6×7 月格；顶部四模式切换；点击月格进入日视图。
- 四象限：2×2 卡片；每项显示来源点、标题、时间；点击打开详情面板。
- 浏览：锚点起 10 天；列表 / 卡片切换；「打开」或卡片底部进入日视图。
- 内容列 <760 时：工具栏只留标题和新建，周期切换移到页面内（复用 `PeriodSwitch`）。

### 3.2 窄屏（壳宽 ≤820）

- 顶部：返回、日期标题、新建。
- 周期切换行：上一段 / 下一段 / 日 / 周 / 月 / 四象限 / 浏览 / 今天。
- 日：周条、统计胶囊、全天胶囊、时间轴。
- 周：周条 + 纵向周议程；点周条某天进入日视图。
- 月：紧凑 6×7 格；点格只选中日期，下方显示选中日议程；「查看当天」进入日视图；选中日为空时给「在这天新建」。
- 日 / 周 / 月内容区横向翻页：
  - 轴向锁：横向位移 >10px 且 >纵向 1.15 倍。
  - 提交阈值：距离 >56px 或速度 >0.35；否则回弹。
  - 翻页：220ms 滑出，200ms 回弹接回新页。
- 四象限 / 浏览不走翻页器；浏览卡片为横向 `Scroll`。

### 3.3 月历四模式

| 模式 | 格子内容 | 数据来源 |
|---|---|---|
| 列表 | 最多 3 条标题 chip + 「还有 n 项」；窄屏为 3 个来源点 | mock |
| 时间线 | 最多 4 条来源色横条 | mock |
| 进度 | 完成/总数 + 进度条 | mock `need/done` |
| 趋势 | 所属周 7 天完成数的 Canvas 折线 | mock `need/done` |

生产实现前需确认完成数来源；没有完成事实时，`progress` / `trend` 应禁用或显示空态，不能用 `status=confirmed` 冒充。

### 3.4 数据语义（重要）

- 当前 `demo.tsx` **在壳内展开重复规则**（`dows` / `daily` / `workday` / `day`），并通过 `need/done` 模拟完成数。这只用于演示/原型 parity。
- 生产边界：重复展开、完成事实、冲突检测属于来源插件 / Rust 领域层；壳只接收已展开的 occurrence 投影。
- `quadrant` 也是 mock 字段，`AgendaItem` 领域模型没有两轴；不能用一维 `Priority` 映射。
- 日程页只拥有展示与调度投影；课程、健身、营养等业务实体不属于日程。

---

## 4. 架构与数据流

```text
AgendaItem DTO / mock
        │
        ▼
demo.tsx（演示 adapter）
  projectDayItems / buildWeekModel / buildMonthModel / layoutOverlaps
        │
        ▼
AgendaPeriodSet { prev, current, next }
        │
        ▼
AgendaPage
  ├─ DayView（时间轴 + 全天行）
  ├─ WeekView / MonthView / BrowseView / QuadrantView
  └─ AgendaPager（仅窄屏日/周/月）
        │
        ▼
回调：onSelectItem / onSelectDay / onOpenDay / onStep / onViewChange / ...
        │
        ▼
App.tsx → DemoState
```

### 4.1 页面入口

`src/pages/AgendaPage.tsx`：

```ts
export interface AgendaPageProps {
  view: AgendaScale;                 // day | week | month | quadrant | browse
  periods: AgendaPeriodSet;          // prev / current / next
  monthMode: AgendaMonthMode;        // list | timeline | progress | trend
  browse: AgendaBrowsePeriod;        // 以今天为中心的日序列（虚拟列表）
  browseQuery?: string;              // 浏览列的搜索词
  selectedDateKey: string;           // 浏览里高亮的那一天
  browseBottomInset?: number;        // 时间跳转器让开底部浮层
  narrow?: boolean;
  compact?: boolean;                 // 桌面内容列 <760：页内周期切换
  staleLabel?: string;
  footnote?: string;
  onSelectItem: (id: string, dateKey: string) => void;
  onSelectDay: (dateKey: string) => void;
  onOpenDay: (dateKey: string) => void;
  onStep: (direction: -1 | 1) => void;
  onViewChange: (view: AgendaScale) => void;
  onMonthModeChange: (mode: AgendaMonthMode) => void;
  onToday: () => void;
}
```

`onSelectItem` 必须带 `dateKey`：同一基础事项在周/月里会出现多次，仅用 `id` 无法定位到选中的 occurrence 日期。`DemoState.selAgendaDate` 保存这个日期，详情面板用它显示正确日期。

`onCreateAt(dateKey, startMinute)` 是「在哪一刻新建」：日视图点时间轴空白处（对齐到半小时）、月历空态按钮都走它；不传就不响应这些点击。

### 4.1.1 详情面板（`pages/agenda/ItemSheet.tsx`）

一条日程的看 / 改 / 删全在这一个面板里，窄屏与桌面共用同一份内容：

| 模式 | 窄屏 | 桌面 | 内容 |
|---|---|---|---|
| `view` | 底部 Sheet，半屏（可上拉到全高） | 右侧 400pt 面板 | 标题、日期时间、状态/冲突/优先级胶囊、备注；「更多信息」展开只读字段 |
| `edit` / `create` | 底部 Sheet，直接铺满 | 右侧同一面板 | 标题、日期步进、全天开关、起止时间、优先级分段、备注 |

- 操作区走 `Sheet` 的 `footer`：贴在看得到的那部分面板底部，任何档位都在，长备注不会把它顶出屏幕。
- 「保存 / 删除」失败时草稿保留，错误文案显示在操作区上方；「取消」回到查看模式（新建时直接关闭），不发请求。
- 草稿由宿主持有（`AgendaSheetDraft`，放在 `App.tsx` 的 signal 里）：页面组件不存业务状态，只画与上抛。
- 删除走 `AlertDialog` 二次确认（窄屏 `actionSheet`，桌面 `alert`）；AI 建议条目在界面上写作「忽略」，同一个删除动作两处说法一致。

### 4.2 周期视图模型

`src/pages/agenda/types.ts`：

```ts
type AgendaPeriod =
  | AgendaDayPeriod
  | AgendaWeekPeriod
  | AgendaMonthPeriod
  | AgendaBrowsePeriod
  | AgendaQuadrantPeriod;

interface AgendaItemView {
  id: string; occurrenceId: string; dateKey: string;
  title: string; startMinute: number; endMinute: number;
  startLabel: string; endLabel: string;
  sourceId: string; sourceLabel: string;
  kind: "event" | "occurrence" | "reminder";
  status?: "confirmed" | "proposed";
  conflict?: boolean; allDay?: boolean;
  done?: number; need?: number;
  quadrant?: 1 | 2 | 3 | 4;
  column?: number; columns?: number;
  selected?: boolean;
}
```

`column/columns` 由重叠分列算法给出；页面只按它算百分比，不重新分列。

### 4.3 纯模型

`src/agenda/model.ts` 导出：

- 日期：`formatDateKey` / `parseDateKey` / `addDays` / `startOfWeek` / `daysInMonth` / `monthGridDates` / `offsetOfDate`
- 范围：`periodRange` / `stepScope` / `scopeTitle`
- 投影：`occursOn` / `occurrenceId` / `projectDayItems`
- 分列：`layoutOverlaps`
- 周/月：`buildWeekModel` / `buildMonthModel` / `buildMonthCellSummary`
- 翻页：`pagerTarget`
- 状态：`initialAgendaState` / `reduceAgenda`

生产接入时，**保留日期、分列、月网格与翻页判定**；把重复展开与 `need/done` 从壳里迁回插件/领域投影。

### 4.4 当前状态字段

`DemoState` 中与日程相关的字段：

```ts
dayOffset: number;                  // 相对今天的天偏移
agendaView: AgendaScale;            // 当前视角
agendaMonthMode: AgendaMonthMode;   // 月历显示方式
selAgenda: string | null;           // 基础事项 id
selAgendaDate: string | null;       // 选中 occurrence 的日期键
```

生产接入后建议把 `dayOffset` 换成 `agendaDateKey`，并交给路由；当前仍用相对偏移，刷新/深链会丢失。

---

## 5. 运行与验收

### 5.1 命令

```bash
cd apps/nsh-shell

nsh check
nsh build App.tsx
nsh test tests/agenda-ui.test.tsx
nsh run App.tsx
```

纯模型与路由：

```bash
cd <repo-root>
node --test apps/nsh-shell/tests/agenda.test.mjs apps/nsh-shell/tests/router.test.mjs
```

本环境当前结果：

- `nsh check`：通过（无输出）。
- `nsh build App.tsx`：通过（约 276 KB js / 1008 KB bytecode）。
- `nsh test tests/agenda-ui.test.tsx`：1 项通过，约 3.4s。
- `node --test ...`：30 项通过（26 项日程模型 + 4 项路由）。独立复核：2026-12-09 由接手方重跑，同样是 30 passed / 0 failed。
- 注意：`node --test apps/nsh-shell/tests/`（传目录）会失败，因为会尝试加载 `.tsx`；必须逐文件列出。

NSH 工具链未入库；本机使用的是 **0.8.1（98b97b1）**，安装在 `%LOCALAPPDATA%\nsh`，`bin` 已加入用户 PATH。原记录写的 0.8.0（9a8afff）已被 0.8.1 取代，`nsh check` / `build` / `test` 均在 0.8.1 上复核通过。仓库内 `.tmp-verify/` 下的路径只是临时验证产物，**不要提交**。

接手方复核：2026-12-10 已安装 NSH **0.8.1** 到 `%LOCALAPPDATA%\nsh`（加入用户 PATH），三项全部**独立复核通过**：

- `nsh check` → 退出 0，无输出；
- `nsh build App.tsx` → `276.1 KB js, 1008.0 KB bytecode, 64 ms`（与本记录逐字节一致）；
- `nsh test tests/agenda-ui.test.tsx` → `1 test: 1 passed, 0 failed (3.4s)`；
- `node --test` → 30 passed。

### 5.2 手工验收路径

1. 默认 1280×820：日/周/月/四象限/浏览逐一切换；周视图点日头进日视图；月格点击进日视图。
2. 月视图切四种模式：列表 / 时间线 / 进度 / 趋势。
3. 浏览视图切列表 / 卡片；卡片横向滚动。
4. 窗口缩到 ≤820：确认周期切换、周条、月格选中日议程、浏览卡片。
5. 窄屏日 / 周 / 月横向滑动（真实指针或 `nsh test` 的 `app.drag("id:agenda-pager", ...)`）。
6. 点击事项：详情浮层显示正确日期（`selAgendaDate`）。

说明：本环境的合成 Windows 鼠标事件到不了 NSH 窗口，所以真实指针拖拽未人工验收；NSH headless 测试的 `app.drag` 已覆盖翻页逻辑。Windows 窗口的视角切换用 UI Automation 验证。

---

## 6. 待接入（按优先级）

### P0：生产查询 adapter

现状：

- `src/host/client.ts` 只有 `HostApiClient` 类型形状与 TODO，没有传输实现。
- Host API 目录有 `agenda.query` / `agenda.write`，但这只是 `crates/plugin-host/src/host_api.rs` 的**静态目录声明**（名称 + capability + 超时 + 负载上限），没有 dispatch 到 `AgendaService`。
- ~~网关没有订阅扇出~~ **已过期（2026-12-09）**：`apps/server` 现在有 `fanout`、分页补发、`resync_required`、有界队列背压。缺的只是「壳 → Rust」的传输与 adapter，不再是网关能力缺失。
- Rust 侧 `list_agenda_between` 已有 `[from,to)` 区间查询；`AgendaService::create_item` 已有创建并确认 + outbox。

要做的：

1. 在 `src/host/` 或 `src/agenda/` 加 `AgendaQueryPort`：
   ```ts
   interface AgendaQueryPort {
     queryRange(accountId: string, fromUtc: number, toUtc: number): Promise<AgendaItemDto[]>;
     subscribe?(accountId: string, onChange: () => void): () => void;
   }
   ```
2. 把 `AgendaItemDto` 归一化为 `AgendaItemView`：过滤 `cancelled`、按查看者本地日期分桶、跨日拆段、裁剪到可见日、计算 `column/columns`。
3. 用 adapter 替换 `App.tsx` 里的 `demo.demoAgendaProps(...)`；`demoAgendaProps` 保留给原型/测试。
4. 查询窗口：日 1 天、周 7 天、月 42 天、浏览 10 天，前后各加 1 天缓冲；不要查全量历史。
5. 验收：真实 occurrence 正确落格；TSX 不出现重复规则/时区换算；切换视角不重复扫描全量数组。

### P1：路由深链

现状：

- `routeTable.ts` 只有 `/agenda` 与 `/agenda/items/:itemId`。
- `routePathFromUrl` 会丢弃 `?` 与 `#`。
- 日期/视角在本地 `dayOffset` / `agendaView`，刷新丢失。

建议：

- 扩展为 `/agenda/{day|week|month|browse|quadrant}/{anchor}`，例如 `/agenda/month/2026-12`、`/agenda/week/2026-12-07`。
- 详情继续用 `/agenda/items/:itemId`。
- `applyRoute` 解析 view/anchor，失败回落今天/当前视角。
- 窄屏由路由推导 `pane`：`/agenda` 列表，`/agenda/items/:id` 详情，返回用 `router.back()`。

### P2：写路径与编辑器

现状：

- `create_item` 固定 `status=Confirmed`、`revision=0`。
- 没有 update / delete / proposed 接受或忽略。
- `新建日程` 按钮禁用，tooltip「写路径待接入」。

要做的：

1. `client-core` 增加 `update` / `remove` / `resolveProposed`，复用 `op_id` 幂等语义，携带 `expected_revision`。
2. 服务端补 `AgendaItem` schema 校验；当前只做通用事件种类解析。
3. 前端编辑器字段分两类：
   - 日程投影字段：标题、时间、全天、优先级、状态、跳转路由。
   - 来源插件字段：提醒、地点、子任务、收藏、备注、完成次数；只能跳转插件详情或等领域决策。
4. 保留草稿、`pending/failed/stale` 提示、`Rejected` 回滚；不要在前端伪造 revision 递增。

### P3：领域字段与统计

- 四象限：需要 `quadrant: Option<Quadrant>` 投影字段；或者暂时只做 `PriorityBuckets` 并明确叫「优先级」。
- 打卡：由来源插件提供只读 `CheckInSummary`（planned / completed / currentStreak / longestStreak / asOf）；日程只渲染。
- 提醒 / 地点 / 子任务 / 收藏 / 备注：当前 `AgendaItem` 没有；不要塞进日程投影。
- 冲突：`AgendaItem` 没有冲突字段；Rust `schedule.rs` 虽有 `detect_conflicts` 纯函数但未接入。v1 只能显示 `overlapHint`，不能宣称“冲突已检测”。

### P4：手势与平台

- `AgendaPager` 使用 `PanResponder` + `AnimatedValue`；阈值常量在 `Pager.tsx`：
  - 轴向锁 10px / 1.15 倍
  - 提交 56px 或 0.35 速度
  - 220ms 滑出 / 200ms 回弹
- 若目标平台不支持指针捕获或可打断动画，回退到工具栏前后键/页面内周期切换。
- 需要真实 Windows/Android 指针验收；本环境合成鼠标事件不可用，headless 已通过。

---

## 7. 未决决策（摘自架构文档）

| 编号 | 决策 | 影响 |
|---|---|---|
| D1 | occurrence 投影归属与窗口：谁展开、提前多久 | 周/月查询漏项或数据膨胀 |
| D2 | occurrence 稳定 id：改期复用 id 还是新 id | 旧行残留、唯一键冲突 |
| D3 | 全天落格时区、DST 回拨重复时刻 | 日期错位、重复/丢事件 |
| D4 | 周起始：周一还是周日 | 周/月网格一致性 |
| D5 | 月历四模式指标：trend 用事项数还是完成数；无完成数是否禁用 | 两端数字不一致 |
| D6 | 四象限字段 vs PriorityBuckets | 误把优先级当重要/紧急 |
| D7 | 打卡统计归属与连续天数定义 | 统计错误 |
| D8 | Host API 传输/订阅缺失（**订阅侧已于 2026-12-09 实现**：扇出 + 补发 + resync；仍缺壳侧传输与 adapter） | 页面无法实时更新 |
| D9 | 路由形状与深链 | 刷新/分享丢失日期与视角 |
| D10 | 写 API 缺口 | 编辑器无法落地 |
| D11 | NSH 手势/动画能力 | 翻页/拖拽可能需要降级 |
| D12 | 手动新建的 `source_plugin` 归属 | 投影无合法归属 |
| D13 | 冲突检测权威来源 | 只能显示重叠提示 |

D1/D2/D3/D6/D7 必须在生产查询与周/月视图前定稿；D9/D10 在路由与写路径前定稿；D8/D11 依赖平台验证。

---

## 8. 已知限制与坑

1. **`demo.tsx` 在壳内展开重复规则**：生产接入必须替换为插件/领域投影；不要把 `projectDayItems` 当成生产重复引擎。
2. **`need/done`、`quadrant` 是 mock**：月历进度/趋势、四象限目前只证明 UI，不证明数据能力。
3. **未接路由**：刷新、分享、返回栈都会回到默认今天/日视图；`onOpenDay` 只改本地状态。
4. **新建按钮禁用**：没有写路径前不要启用；否则会产生幽灵条目或只存在内存。
5. **窄屏月格点选越界日期**：点 11/30 会切换锚点到 11 月（月视图跟着变），这是当前行为，不是 bug；如果产品要求“保留当前月只选中越界日”，需要额外状态。
6. **中等桌面宽度**：内容列 <760 时工具栏主动收起 5 个分段/搜索，视角切换在页面内；这是为标题让位的设计，不是丢失功能。
7. **同步胶囊**：日程桌面内容列 <900 时隐藏同步胶囊，给标题/分段让位；其他页面不受影响。
8. **真实指针未验收**：合成鼠标事件到不了 NSH；headless `app.drag` 已验证手势逻辑，真实平台需要人工/设备测试。
9. **月历趋势 Canvas**：42 个格子各一条 Canvas 折线；数据量固定 42 格，暂不需要虚拟化。
10. **测试依赖本地 NSH 工具链**：工具链未锁定/未入库；接手时先确认 `nsh -V` 与 README 的版本说明。

---

## 9. 接手 checklist

- [ ] 用 `nsh check` / `nsh build App.tsx` / `nsh test tests/agenda-ui.test.tsx` 复现基线。
- [ ] 确认工作区里哪些改动属于日程页，哪些是预存改动；不要回滚无关文件。
- [ ] 先做 P0 adapter（只读），再接 P1 路由。
- [ ] 用真实 occurrence 数据跑日/周/月/浏览/四象限，核对日期落格与重叠分列。
- [ ] 决定 D1/D2/D3/D5/D6/D7，再决定月历进度/趋势与四象限是否上线。
- [ ] 写路径从 `client-core` 命令开始，先做新建 + 乐观写入 + ACK/回滚，再做 update/delete/proposed。
- [ ] 编辑器字段按「日程投影 vs 来源插件」分栏，不要把插件字段塞进 `AgendaItem`。
- [ ] 真机/真实指针验收窄屏翻页、滚动冲突、返回栈。
- [ ] 落地后更新 README、架构文档的「落地进展」与本 handoff 的状态。

---

## 10. 工作区状态

本轮只改了 `apps/nsh-shell` 与文档，未提交 git：

```text
 M apps/nsh-shell/App.tsx
 M apps/nsh-shell/README.md
 M apps/nsh-shell/src/app.tsx
 M apps/nsh-shell/src/demo.tsx
 M apps/nsh-shell/src/pages/AgendaPage.tsx
 M apps/nsh-shell/src/toolbar.ts
?? apps/nsh-shell/prototype/agenda.html
?? apps/nsh-shell/src/agenda/
?? apps/nsh-shell/src/pages/agenda/
?? apps/nsh-shell/tests/
?? docs/design/agenda-page-architecture.md
?? docs/design/agenda-page-handoff.md
```

`routeTable.ts` / `router.ts` / `router.test.mjs` 在本轮之前已存在；`Cargo.toml`、`Cargo.lock`、`crates/**`、`scripts/check-layering.mjs` 等预存改动不属于本轮交付。
