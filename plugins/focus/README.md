# 专注插件（rein.focus）

状态：**领域规则、HTTP 端点、计时页（含安排抽屉 / 沉浸层 / 浮条）已实现并有测试；
Host API 未实现**。

与 `fitness` / `timetable` 那几份纯骨架清单不同，本插件已经有一条能跑的链路：

| 层 | 当前状态 | 说明 |
|---|---|---|
| Manifest | 已有 | `manifest.json`（尚未被真实 `rein-plugin-host` 解析） |
| Domain Module | **已实现** | `crates/domain/src/focus.rs`：排程（智能 / 到点 / 按颗数）与记账口径，纯函数、无时钟读取 |
| Timer Doc | **已实现** | `crates/domain/src/timer.rs` 的锚点文档（含正计时 `CountUp` 与计划执行 `plan`）+ `crates/client-core/src/timer.rs` 的乐观写入 |
| 历史记录 | **已实现** | 结束一个专注段时由 `POST /v1/timer` 向日程流追加 `rein.focus` 条目 |
| HTTP 端点 | **已实现** | `GET /v1/timer`、`POST /v1/timer`（含 `start_count_up` / `start_plan`）、`GET /v1/timer/plan`（含夜间终点 `cutoff_ms`） |
| UI Module | **已实现（无 Host API 归属）** | `TimerPage`（环形读数 + 轮次点 + 计划条 + 今日账 + 今日记录）、`FocusPlanSheet`（智能 / 到点 / 按颗数 / 正计时，含专注/休息时长直调、提前收手记忆、常驻底栏）、`FocusImmersive`（两级 + 🔒 开关）、`FocusFloatBar`。手机端点「番茄钟」直接进计时页 |
| 阶段通知 | **已实现** | `src/notify.ts`：真系统通知（平台能力）+ 发不出去时的界面提示条；跑满自动收尾后发出 |
| Host API | 未实现 | 插件还不通过 `HostApiClient` 访问数据，读写都走壳自己的 HTTP 端点 |
| Native Adapter | 不需要 / 未实现 | 专注没有平台专属桥接需求 |

## 职责边界

**本插件拥有**

- 专注排程：给定「现在有多少时间」，算出几颗、末颗多长、预计几点结束。
- 专注阶段机：专注 / 短休 / 长休、长休周期（`cycles_before_long_break`）。
- 专注记账口径：一段专注的实际投入、是否中止、写进历史时的标题。

**本插件不拥有**

- 日程的权威数据：专注历史**就是**日程条目（`source_plugin = "rein.focus"`），
  本插件不另建表、不维护第二份「今天专注了几轮」。
- 账号、设备、同步序号、outbox 与本地数据库表；这些属于 `client-core` 与存储层。
- 其他插件的业务数据；跨插件协作只能走日程投影或 Host API。

**向日程输出**

- 只输出专注块：起止是**该段**的真实起止，标题取实际 elapsed（跑满「专注 25 分钟」，
  中途停下「专注 3 分钟（中止）」）。
- 幂等键 `source_entity_id = focus:timer:main:<started_at_ms>`：同一段永远得到同一个键，
  重复提交不会产生第二条记录。
- 短于 `MIN_RECORDED_FOCUS_MS`（1 秒）的段不记录：误点不是历史。

## 与 v2 番茄钟的对应关系

v2 的专注系统在 `src/stores/pomodoro.ts`（1194 行的状态机）与 `src/utils/focusPlan.ts`
（排程纯函数）。v3 不逐行搬运那份状态机，改动集中在三点：

| v2 | v3 | 为什么 |
|---|---|---|
| 本地 `setInterval` 走秒 + 每个相位冻结 `phaseTotalSec` | 服务端锚点 `ends_at_server_ms` + 客户端单调显示 | 多设备下「还剩多久」必须只有一个权威答案 |
| `pomodoro_sessions` 表（`focus_min` / `break_min` / `completed`） | `rein.focus` 日程条目 | 独立表会让「今天专注了几轮」有两个来源，不同步时用户看到「日程里有、统计里没有」 |
| `completedRounds` 存 localStorage | 文档的 `cycle_index` | 长休周期要跨设备一致，本地存储做不到 |
| `focusPlan.ts` 在壳里跑 | `crates/domain/src/focus.rs` + `GET /v1/timer/plan` | 输入（日程、当前时刻）都在服务端，壳算一遍必然与服务端不一致 |

**仍未搬运的部分**（见 `docs/design/focus-port.md` §6）：系统通知与提示音（`plugin-host` 无
实现）、系统浮窗卡面（v3 无浮窗宿主）、AI 工具（v3 无工具执行）、对外 `pomodoro.*` 网关
（用 HTTP 端点代替）。

暂停看门狗已实现，但**在壳侧**（`demo/timer.ts` 的 `MAX_PAUSE_MS` + `App.tsx` 的每秒检查）：
累计暂停量不进同步文档，否则两台设备的暂停计时会互相打架。

## 清单摘要

- `id`: `rein.focus`
- `host_api`: 1
- `entry`: `ui/App.tsx`（待 NSH 签名包格式锁定）
- `platforms`: web / windows / android
- `capabilities`: `agenda.project`、`agenda.read`、`focus.read`、`focus.write`
- `routes`: `/timer`
- `sync_streams`: `timer`（`timer:main`）
- `migration_version`: 1

## 待验证

- [ ] `rein-plugin-host` 对清单字段与 capability 名称的最终 schema。
- [x] 计划驱动执行：`start_plan` 把颗列表写进 `TimerDoc.plan`，`skip` 按颗推进，末颗用计划时长。
- [x] 正计时：`TimerMode::CountUp` + `start_count_up`，收尾记一条完整记录。
- [x] 暂停看门狗：壳侧计时，累计 9 分钟自动结束本段，并在提示里提前说明。
- [ ] 读数/计划的一致性由 `liveTimerTick` 与 `DemoTimerState.plan` 保证（已有用例）。
- [ ] 断网时的本地优先：客户端 `TimerService` 已有乐观写入与 outbox，但壳只走 HTTP。
