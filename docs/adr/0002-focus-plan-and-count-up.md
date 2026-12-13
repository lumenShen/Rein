# ADR 0002 · 番茄钟文档扩展：正计时、计划执行与累计暂停

- 状态：已接受（2026-12-13）
- 关联：`crates/domain/src/timer.rs`、`crates/domain/src/focus.rs`、`apps/server/src/routes_timer/*`
- 取代：无。扩展 ADR 0001 的分层，不改依赖方向。

## 背景

v2 的专注系统有三样能力在 v3 的 `TimerDoc` 里没有落点：

1. **正计时**（count-up）：读数往上累加，每满一个专注周期记一颗番茄，不自动进入休息；
2. **计划驱动执行**：一份计划（N 颗、末颗可缩短）应当逐颗执行，末颗用计划里的时长而不是
   `config.focus_ms`；
3. **最长暂停看门狗**：「一段专注里累计暂停超过 N 分钟就自动结束本段」。

三者的共同点：都需要在**同步文档**里多存一点状态。这正是本 ADR 要定的事——加什么、怎么加、
老数据怎么办。

## 决定

### 1. `TimerMode` 增加 `CountUp`

```rust
pub enum TimerMode { Focus, ShortBreak, LongBreak, CountUp }
```

- 正计时**没有** `ends_at_server_ms`：它不倒数，锚点只有 `started_at_server_ms`。
- `remaining_ms(now)` 对 `CountUp` 返回 `None`——「还剩多少」对正计时没有意义，返回 0 会被
  读成「马上结束」。
- 新增 `elapsed_ms(now)`：运行中是 `now - started_at`，暂停时是冻结值，其它模式 `None`。
- 进入/暂停/续跑各有一条 `CountUp` 分支：暂停把已累计写进 `elapsed_ms_on_pause`，
  续跑把 `started_at` 前移 `elapsed` 毫秒（读数因此连续，不需要第二个累加器）。
- `Skip`（结束正计时）→ 回 `Idle` + `mode: Focus`，由服务端按实际 elapsed 记一段历史。

### 2. `TimerDoc` 增加 `plan`

```rust
pub struct TimerPlanState {
    pub rounds: Vec<FocusRound>,   // 每颗的专注时长与结束后的休息
    pub index: u16,                // 当前第几颗（0 起）
}
pub plan: Option<TimerPlanState>
```

- 计划只描述**这一轮怎么排**，不改 `config`：末颗缩短写在这一颗的 `focus_ms` 上，
  而不是偷偷改用户保存的偏好。
- `Skip` 在计划内按颗推进：专注结束 → 进这一颗声明的休息（`long_break` 决定长短）；
  休息结束 → 进下一颗，用下一颗自己的 `focus_ms`；最后一颗走完 → 回 `Idle` 并清空计划。
- 计划为空（`None`）时行为与今天完全一致（单阶段循环）——这是向后兼容的关键。

### 3. `TimerDoc` 增加 `elapsed_ms_on_pause`

正计时的暂停冻结值。与 `remaining_ms_on_pause` 分开放：一个是「还剩」，一个是「已经过了」，
混用一个字段会让两种模式的语义互相污染，而两者都在同一条同步流上。

### 4. 新增两条命令

```rust
pub enum TimerCommand {
    // ...既有六条...
    StartCountUp,
    StartPlan(Vec<FocusRound>),
}
```

- `StartCountUp`：进入正计时。
- `StartPlan(rounds)`：按客户端算好的计划起跑。计划**由服务端算**（`GET /v1/timer/plan`），
  客户端只把算出来的颗列表带回来执行——这样「看到的计划」与「跑的计划」是同一份。
  校验：非空、颗数 ≤ 24、每颗 `focus_ms` 在 1s..=4h、`break_after_ms` 若存在同样在范围内。

### 5. 兼容性

- 新字段一律 `#[serde(default, skip_serializing_if = "Option::is_none")]`：旧快照解析后
  `plan` / `elapsed_ms_on_pause` 为 `None`，行为与今天一致。
- 新 `TimerMode` 变体是**读取侧的加法**：老客户端读到 `count_up` 会把它当未知枚举值——
  JSON 里是一个陌生字符串。协议没有版本协商到字段级，因此这属于**需要升级客户端**的变更，
  故本 ADR 与 `docs/protocol` 同步记录，并在发布说明里标注。

## 后果

- 正面：正计时、计划执行、暂停看门狗三件事一次接通；「看到的计划」与「执行中的计划」
  不再可能分叉。
- 负面：`TimerDoc` 变复杂了（三个可选字段 + 一个新模式）。缓解：所有新字段都是
  `Option`，且 `plan: None` 时走的就是旧路径，回归由既有 5 个 `timer` 单测 + 7 个
  `timer_history` 端到端用例兜住。
- 未决：累计暂停看门狗**不进**文档（「暂停开始时刻」是运行期临时状态，进同步流会让两台
  设备的暂停计时互相打架）。它由壳按本机时刻计时并在超时后发 `skip`，见
  `docs/design/focus-port.md` §2.7。
