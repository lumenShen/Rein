# 旧版专注/番茄钟 → v3 落地说明

本文记录 v2 的专注系统（`C:\Users\Administrator\Documents\Rein`，`src/stores/pomodoro.ts`
1194 行 + `src/utils/focusPlan.ts` 303 行 + `components/pomodoro/*`）如何映射到 v3，
以及**哪些部分刻意没有搬**。

v3 不是 v2 的重写，而是换了骨架：v2 的计时状态机跑在壳里、历史存自己的表；v3 的权威状态
在服务端事件流、历史是日程投影。所以逐行搬运会同时破坏两边的正确性——下面是按「能力」而非
「文件」做的对应。

## 1. 能力对照

| v2 能力 | v3 落点 | 状态 |
|---|---|---|
| 番茄钟相位（专注 / 短休 / 长休）+ 长休周期 | `crates/domain/src/timer.rs` 的 `TimerDoc` + `TimerCommand` | 已有（移植前就存在） |
| 服务端权威锚点、多设备一致 | `ends_at_server_ms` + `GET /v1/timer`（服务端算剩余时间） | 已有 |
| 乐观写入 + outbox | `crates/client-core/src/timer.rs` 的 `TimerService` | 已有（壳尚未走这条路，只走 HTTP） |
| **安排专注：智能 / 到点 / 按颗数** | `crates/domain/src/focus.rs` + `GET /v1/timer/plan` | **本次落地** |
| **末颗可缩短（≥10 分钟才补）** | `schedule_rounds` | **本次落地** |
| **休息 ≥5 分钟、长休按已完成轮次偏移** | `effective_break_ms` / `break_after_round` | **本次落地** |
| **智能排程读日程（进行中 → 到它结束；否则到下一个之前 − 缓冲；否则 4 颗兜底）** | `resolve_smart_plan` | **本次落地** |
| **专注记账三态（完成 / 中断 / 放弃）** | `focus_title` + `FocusRecord` + `focus_stats`（派生自 `rein.focus` 日程条目） | **本次落地**（放弃 = 不写，天然没有记录） |
| 专注历史写进日程 | `apps/server/src/routes_timer/focus.rs` | 已有（本次把标题/门槛收敛到领域层） |
| 计划条 UI（颗数 / 末颗 / 预计结束 / 比例条） | `apps/nsh-shell/src/pages/TimerPage.tsx` + `demo/plan.ts` | **本次落地** |
| 安排抽屉（四模式切换 + 滚轮 + 甘特预览） | 未做 | 见 §3 |
| 正计时（每满一周期记一颗，不进休息） | 未做 | 见 §3 |
| 最长暂停看门狗（累计暂停超时自动结束） | 未做 | 见 §3 |
| 沉浸层三级 + 🔒 强制模式（离开前台即结束） | 未做 | 见 §3 |
| 全应用浮条 / 系统浮窗卡面 | 未做（v3 没有浮窗宿主） | 见 §3 |
| 阶段结束系统通知 + 提示音 | 未做（v3 无通知桥） | 见 §3 |
| AI 工具（补记 / 区间查询） | 未做（v3 的 AI 工具执行未实现） | 见 §3 |
| 对外网关 `pomodoro.list/save/status/start/pause/stop` | 未做（v3 用 HTTP 端点代替） | 见 §3 |

## 2. 关键设计决定

### 2.1 排程放领域层，不放壳

v2 在壳里算计划：读壳缓存的今日待办 + 本机时钟。v3 的两个输入都不在壳里——日程是服务端
事件流折叠出来的，当前时刻只有服务端可信。壳自己算一份，必然出现「计划条写 5 颗、真跑
只有 4 颗」，而且每加一个客户端都要再抄一份算法。

因此：规则 = `rein_domain::focus`（纯函数，`now` 显式传入）；端点 = `GET /v1/timer/plan`
（把日程与配置喂进去）；壳只做「毫秒 → 一句话」。

### 2.2 计划是**预览**，不是文档

计划**不进**同步文档、不落库、不写事件。它回答的是「如果现在开始，会是这么排」。

把计划做成同步文档会引入第二份「当前计划是什么」的状态：它一旦与计时状态不同步（另一台设备
改了配置、日程被改期），用户就会对着一个早已失效的计划按开始。

代价：计划目前**不驱动执行**——`POST /v1/timer` 仍按单一阶段循环，末颗缩短与颗间自动续跑
没有生效。这一步需要 `TimerDoc` 增加计划字段（协议变更 + 迁移窗口），因此单独留待后续。

### 2.3 专注历史 = 日程条目，没有 `pomodoro_sessions` 表

v2 有独立的会话表（`focus_min` / `break_min` / `completed`）。v3 不建这张表：

- 「今天专注了几轮」是时间轴上的投影问题，独立表会让同一件事有两个来源；
- 两者一旦不同步，用户看到的就是「日程里有、统计里没有」——而这正是 v2 结束专注时
  「写库失败但相位推进」那个坑的另一面。

三态口径的落点：

| 行为 | 结果 |
|---|---|
| 自然走满 | 一条 `确认` 条目，标题 `专注 25 分钟` |
| 主动结束（≥1 秒） | 一条条目，标题 `专注 3 分钟（中止）` |
| 放弃（`reset`） | **不写**——用户要求作废，不是「记录了 0 分钟」 |

标题与判定收敛在 `rein_domain::focus::focus_title` / `ABORTED_TITLE_SUFFIX`：写侧
（`routes_timer`）与读侧（壳的今日记录、统计）用同一个常量，否则改一个字就会出现
「列表里有中止段、统计里没有」。

### 2.4 与 v2 的两处刻意差异

1. **粒度是毫秒不是分钟**：`TimerConfig` 本身就是毫秒，v2 的 `Math.floor(minutes)` 会平白
   丢掉配置精度（例如 25 分 30 秒）。
2. **`todoId` → `EntityId`**：v3 的「待办」就是日程条目，没有独立 todo 表。

## 3. 没有搬的部分，以及为什么

| 能力 | 为什么暂缓 | 需要的先行条件 |
|---|---|---|
| 正计时（count-up） | 它改变同步文档的语义：`ends_at_server_ms` 为空、`remaining_ms` 不再有意义 | 协议变更 + ADR（`TimerMode` 新增变体，老客户端需兼容窗口） |
| 最长暂停看门狗 | 需要「累计暂停」这个新状态，同样落在 `TimerDoc` 上 | 同上 |
| 计划驱动执行（末颗缩短、颗间自动续跑） | 需要把计划放进 `TimerDoc` 并让服务端在阶段切换时按计划续期 | 同上 |
| 沉浸层 / 🔒 强制模式 | 依赖「离开前台」这类宿主事件；v3 的 Windows 适配层只有纯 Rust 模型，未调用 Win32 | 平台适配层落地 + 权限模型（强制结束是破坏性动作，要用户显式授权） |
| 浮条 / 系统浮窗 | v3 没有第二 webview / 悬浮窗宿主 | NSH 多窗口能力 + 平台适配 |
| 系统通知 + 提示音 | v3 无通知桥；`plugin-host` 的 `notification.request` 只有目录条目，没有实现 | Host API 实现 + 权限 |
| AI 工具（补记 / 查询） | v3 的 AI 只有 Run 状态机与 `EchoModel`，**没有工具执行** | 工具执行闭环 |
| 对外 `pomodoro.*` 网关 | v3 用 HTTP 端点替代（`GET/POST /v1/timer`、`GET /v1/timer/plan`）；对外网关属于后续阶段 | 对外 API 阶段 |

## 4. 落地清单（代码位置）

```text
crates/domain/src/focus.rs              排程三模式 + 记账口径 + 统计（纯函数，16 个单测）
crates/domain/src/test_support.rs       测试用 AgendaItem 构造器（仅 cfg(test)）
apps/server/src/routes_timer/plan.rs    GET /v1/timer/plan
apps/server/src/routes_timer/focus.rs   标题/分钟数/门槛委托给领域层（行为不变）
apps/server/src/routes_agenda.rs        current_items()：投影优先、否则折叠的共用读取
apps/server/tests/timer_plan.rs         10 个端到端用例（含「只读」「已取消不占时间」「长休偏移」）
apps/nsh-shell/src/host/http.ts         TimerPlanDto + getTimerPlan()
apps/nsh-shell/src/demo/plan.ts         计划 → 视图模型（纯函数）
apps/nsh-shell/src/pages/TimerPage.tsx  计划条 + 摘要 + 在做/接下来
apps/nsh-shell/tests/timer-plan.test.tsx 6 个用例（含「没读到就不编数字」）
plugins/focus/                          清单与插件说明
```

## 5. 验证

```bash
cargo test --workspace          # 全部通过
cargo clippy --workspace --all-targets -- -D warnings
node scripts/check-layering.mjs # 16 crates
cd apps/nsh-shell && nsh test   # 壳用例（timer-plan / timer-focus-log 全绿）
```

`apps/server/tests/timer_plan.rs` 里断言的是**性质**而不是毫秒精确值：`now` 在两次取样之间
会差几毫秒，贴着阈值写断言会让用例变成在测时钟精度。计划条的宽度比例在
`apps/nsh-shell/tests/timer-plan.test.tsx` 用百分比锁定（25/42 → 60%）。

## 6. 下一步（按依赖排序）

1. **协议变更 ADR**：`TimerMode` 加 `count_up`、`TimerDoc` 加 `plan`（末颗时长与颗序）与
   `paused_accum_ms`。三项共用一次协议升级窗口。
2. 计划驱动执行：阶段切换时按计划续期，末颗用计划时长而不是 `config.focus_ms`。
3. 安排抽屉 UI（四模式）：`FocusPlanSheet` 的 NSH 版本，参数完全走 `GET /v1/timer/plan`，
   壳不再持有任何排程逻辑。
4. 沉浸层：先做视觉三级（无破坏性行为），🔒 强制模式单独走权限模型。
5. 通知：接 `plugin-host` 的 `notification.request`，没有实现之前**不假装**发过通知
   （v2 的 `FocusNotice.delivered` 就是为这件事设的）。
