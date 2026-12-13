//! 番茄钟状态文档。
//!
//! 同步的是“时间锚点 + 语义命令”，不是每一帧剩余时间（见规范 4.6）。
//! 服务端根据收到命令时的服务器时间重新计算 `ends_at_server_ms`；客户端只用本地
//! 单调时钟做显示，不把网络 tick 当作权威。

use serde::{Deserialize, Serialize};

use crate::error::DomainError;
use crate::focus::FocusRound;
use crate::ids::{DeviceId, StreamId};
use crate::time::Timestamp;

const MIN_PHASE_MS: i64 = 1_000;
const MAX_PHASE_MS: i64 = 4 * 60 * 60 * 1_000;

/// 番茄钟阶段配置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimerConfig {
    pub focus_ms: i64,
    pub short_break_ms: i64,
    pub long_break_ms: i64,
    pub cycles_before_long_break: u16,
}

impl Default for TimerConfig {
    fn default() -> Self {
        Self {
            focus_ms: 25 * 60 * 1_000,
            short_break_ms: 5 * 60 * 1_000,
            long_break_ms: 15 * 60 * 1_000,
            cycles_before_long_break: 4,
        }
    }
}

impl TimerConfig {
    pub fn validate(&self) -> Result<(), DomainError> {
        for (name, value) in [
            ("focus_ms", self.focus_ms),
            ("short_break_ms", self.short_break_ms),
            ("long_break_ms", self.long_break_ms),
        ] {
            if !(MIN_PHASE_MS..=MAX_PHASE_MS).contains(&value) {
                return Err(DomainError::InvalidTimerConfig(match name {
                    "focus_ms" => "focus_ms 必须在 1s..=4h",
                    "short_break_ms" => "short_break_ms 必须在 1s..=4h",
                    _ => "long_break_ms 必须在 1s..=4h",
                }));
            }
        }
        if !(1..=12).contains(&self.cycles_before_long_break) {
            return Err(DomainError::InvalidTimerConfig(
                "cycles_before_long_break 必须在 1..=12",
            ));
        }
        Ok(())
    }

    /// 某个计时阶段的时长。
    ///
    /// `CountUp` 不倒数，因此对它的返回值**没有意义**（恒为 0），调用方必须先判模式。
    /// 这样定义而不是返回 `Option`：其余三个阶段与它们的所有调用点都按「一定有长度」写，
    /// 改成 `Option` 只会让十来个调用点各加一个不可能命中的分支。
    #[must_use]
    pub const fn duration_of(&self, mode: TimerMode) -> i64 {
        match mode {
            TimerMode::Focus => self.focus_ms,
            TimerMode::ShortBreak => self.short_break_ms,
            TimerMode::LongBreak => self.long_break_ms,
            TimerMode::CountUp => 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimerMode {
    Focus,
    ShortBreak,
    LongBreak,
    /// 正计时：读数往上累加，不自动进入休息，由用户主动结束（与 v2 同名模式对应）。
    CountUp,
}

impl TimerMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Focus => "focus",
            Self::ShortBreak => "short_break",
            Self::LongBreak => "long_break",
            Self::CountUp => "count_up",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimerStatus {
    Idle,
    Running,
    Paused,
}

impl TimerStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Running => "running",
            Self::Paused => "paused",
        }
    }
}

/// 一份正在执行的计划：颗列表 + 当前走到第几颗。
///
/// 与 [`crate::focus::FocusPlan`] 的区别：那份是**排程结果**（带起止时刻、来源、关联条目），
/// 这份是**执行游标**（只有「每颗多长、之后休多久」与走到哪里）。把整份 `FocusPlan`
/// 塞进同步文档会把时间锚点复制一份，而锚点只能有一套（`ends_at_server_ms`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimerPlanState {
    pub rounds: Vec<FocusRound>,
    /// 当前第几颗（0 起）。
    pub index: u16,
}

impl TimerPlanState {
    /// 当前这一颗。
    #[must_use]
    pub fn current(&self) -> Option<FocusRound> {
        self.rounds.get(usize::from(self.index)).copied()
    }

    /// 还没走完的颗数（含当前这一颗）。
    #[must_use]
    pub fn remaining(&self) -> usize {
        self.rounds.len().saturating_sub(usize::from(self.index))
    }
}

/// 计划的颗数上限（与 `crate::focus::MAX_PLAN_ROUNDS` 同源）。
const MAX_PLAN_ROUNDS: usize = 24;

/// 校验客户端送上来的计划颗列表。
///
/// 计划是客户端算完传回来的，服务端不能假设它守规矩：一份 `focus_ms: 0` 的计划会让计时
/// 立刻结束，并写出一条「专注 1 分钟」的假记录。
fn validate_plan(rounds: &[FocusRound]) -> Result<(), DomainError> {
    if rounds.is_empty() {
        return Err(DomainError::InvalidTimerConfig("计划至少要有一颗"));
    }
    if rounds.len() > MAX_PLAN_ROUNDS {
        return Err(DomainError::InvalidTimerConfig(
            "计划颗数必须在 1..=24 之间",
        ));
    }
    for round in rounds {
        if !(MIN_PHASE_MS..=MAX_PHASE_MS).contains(&round.focus_ms) {
            return Err(DomainError::InvalidTimerConfig(
                "计划里每颗的 focus_ms 必须在 1s..=4h",
            ));
        }
        if let Some(brk) = round.break_after_ms
            && !(MIN_PHASE_MS..=MAX_PHASE_MS).contains(&brk)
        {
            return Err(DomainError::InvalidTimerConfig(
                "计划里的休息时长必须在 1s..=4h",
            ));
        }
    }
    Ok(())
}

/// 语义命令。命令本身幂等可由 `expected_revision` 与 `op_id` 保障。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimerCommand {
    Start,
    Pause,
    Resume,
    Reset,
    Skip,
    UpdateConfig(TimerConfig),
    /// 进入正计时（不倒数，由用户主动结束）。
    StartCountUp,
    /// 按一份排好的计划起跑（颗列表由 `GET /v1/timer/plan` 算出后带回来）。
    StartPlan(Vec<FocusRound>),
}

impl TimerCommand {
    #[must_use]
    pub const fn name(&self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Pause => "pause",
            Self::Resume => "resume",
            Self::Reset => "reset",
            Self::Skip => "skip",
            Self::UpdateConfig(_) => "update_config",
            Self::StartCountUp => "start_count_up",
            Self::StartPlan(_) => "start_plan",
        }
    }
}

/// 番茄钟状态文档。`revision` 单调递增，客户端据此判断是否需要重取快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimerDoc {
    pub doc_id: StreamId,
    pub revision: u64,
    pub status: TimerStatus,
    pub mode: TimerMode,
    pub config: TimerConfig,
    /// 已完成的专注次数（循环进度）。Start / Reset 归零；每完成一次 Focus 加一；
    /// 从休息 Skip 回 Focus 时保持不变，用于决定下一次休息是短休还是长休。
    pub cycle_index: u16,
    pub started_at_server_ms: Option<Timestamp>,
    pub ends_at_server_ms: Option<Timestamp>,
    pub remaining_ms_on_pause: Option<i64>,
    /// 正计时的暂停冻结值（已累计毫秒）。与 `remaining_ms_on_pause` 分开放：一个是「还剩」、
    /// 一个是「已经过了」，混用会让两种模式的语义互相污染。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elapsed_ms_on_pause: Option<i64>,
    /// 正在执行的计划；`None` = 普通单阶段循环（与只有单阶段的旧文档行为一致）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<TimerPlanState>,
    pub updated_by: DeviceId,
}

impl TimerDoc {
    #[must_use]
    pub fn new(account_owner: DeviceId) -> Self {
        Self {
            doc_id: StreamId::timer(),
            revision: 0,
            status: TimerStatus::Idle,
            mode: TimerMode::Focus,
            config: TimerConfig::default(),
            cycle_index: 0,
            started_at_server_ms: None,
            ends_at_server_ms: None,
            remaining_ms_on_pause: None,
            elapsed_ms_on_pause: None,
            plan: None,
            updated_by: account_owner,
        }
    }

    /// 剩余毫秒估算：运行中按锚点计算，暂停时返回冻结值，空闲返回 `None`。
    /// 正计时恒为 `None`：它没有「剩余」这个概念，报 0 会被读成「马上结束」。
    #[must_use]
    pub fn remaining_ms(&self, now: Timestamp) -> Option<i64> {
        if self.mode == TimerMode::CountUp {
            return None;
        }
        match self.status {
            TimerStatus::Idle => None,
            TimerStatus::Paused => self.remaining_ms_on_pause,
            TimerStatus::Running => self
                .ends_at_server_ms
                .map(|ends| (ends.as_millis() - now.as_millis()).max(0)),
        }
    }

    /// 正计时已累计毫秒；非正计时恒为 `None`。
    #[must_use]
    pub fn elapsed_ms(&self, now: Timestamp) -> Option<i64> {
        if self.mode != TimerMode::CountUp {
            return None;
        }
        match self.status {
            TimerStatus::Idle => None,
            TimerStatus::Paused => self.elapsed_ms_on_pause,
            TimerStatus::Running => self
                .started_at_server_ms
                .map(|start| (now.as_millis() - start.as_millis()).max(0)),
        }
    }

    /// 应用一条语义命令。成功时 `revision` 自增；非法迁移不改变文档。
    pub fn apply(
        &mut self,
        command: &TimerCommand,
        now: Timestamp,
        actor: DeviceId,
    ) -> Result<(), DomainError> {
        match command {
            TimerCommand::Start => {
                // 开始新一轮番茄钟：循环进度归零，之前排的计划作废。
                self.plan = None;
                self.enter(TimerMode::Focus, 0, self.config.focus_ms, now)?;
            }
            TimerCommand::StartCountUp => {
                self.plan = None;
                self.enter_count_up(now);
            }
            TimerCommand::StartPlan(rounds) => {
                validate_plan(rounds)?;
                // `validate_plan` 已经拒绝空计划，这里的 `ok_or` 只是给类型一个出口。
                let first = rounds
                    .first()
                    .copied()
                    .ok_or(DomainError::InvalidTimerConfig("计划至少要有一颗"))?;
                self.plan = Some(TimerPlanState {
                    rounds: rounds.clone(),
                    index: 0,
                });
                self.enter(TimerMode::Focus, 0, first.focus_ms, now)?;
            }
            TimerCommand::Pause => {
                if self.status != TimerStatus::Running {
                    return Err(self.invalid_transition(command));
                }
                if self.mode == TimerMode::CountUp {
                    let elapsed = self.elapsed_ms(now).unwrap_or(0);
                    self.status = TimerStatus::Paused;
                    self.ends_at_server_ms = None;
                    self.elapsed_ms_on_pause = Some(elapsed);
                } else {
                    let remaining = self.remaining_ms(now).unwrap_or(0);
                    self.status = TimerStatus::Paused;
                    self.ends_at_server_ms = None;
                    self.remaining_ms_on_pause = Some(remaining);
                }
            }
            TimerCommand::Resume => {
                if self.status != TimerStatus::Paused {
                    return Err(self.invalid_transition(command));
                }
                if self.mode == TimerMode::CountUp {
                    // 续跑：把起点前移已累计的毫秒，读数因此连续（不需要第二累加器）。
                    let elapsed = self.elapsed_ms_on_pause.unwrap_or(0);
                    self.status = TimerStatus::Running;
                    self.elapsed_ms_on_pause = None;
                    self.started_at_server_ms = Some(Timestamp::from_millis(
                        now.as_millis().saturating_sub(elapsed),
                    ));
                    self.ends_at_server_ms = None;
                } else {
                    let remaining = self.remaining_ms_on_pause.unwrap_or(0);
                    let ends = now.checked_add_millis(remaining)?;
                    self.status = TimerStatus::Running;
                    self.ends_at_server_ms = Some(ends);
                    self.remaining_ms_on_pause = None;
                }
            }
            TimerCommand::Reset => {
                self.status = TimerStatus::Idle;
                self.mode = TimerMode::Focus;
                // 重置后循环进度归零，下一次长休息从第 1 个循环重新计数。
                self.cycle_index = 0;
                self.plan = None;
                self.started_at_server_ms = None;
                self.ends_at_server_ms = None;
                self.remaining_ms_on_pause = None;
                self.elapsed_ms_on_pause = None;
            }
            TimerCommand::Skip => self.skip(now)?,
            TimerCommand::UpdateConfig(config) => {
                config.validate()?;
                // 运行中修改配置只在下一阶段生效，避免当前进度被悄悄重置。
                self.config = *config;
            }
        }
        self.updated_by = actor;
        self.revision = self.revision.saturating_add(1);
        Ok(())
    }

    /// `Skip`：结束当前阶段、进入下一阶段。
    ///
    /// 四条分支，优先级固定：
    /// 1. 空闲 → 「开始专注」（与旧行为一致）；
    /// 2. 正计时 → **结束正计时**回空闲（v2 的正计时不自动进休息，由用户收尾）；
    /// 3. 有计划 → 按颗推进（见 `skip_plan`）；
    /// 4. 无计划 → 原来的单阶段循环。
    fn skip(&mut self, now: Timestamp) -> Result<(), DomainError> {
        if self.status == TimerStatus::Idle {
            self.enter(TimerMode::Focus, 0, self.config.focus_ms, now)?;
            return Ok(());
        }
        if self.mode == TimerMode::CountUp {
            self.finish_round(self.cycle_index);
            return Ok(());
        }
        if self.plan.is_some() {
            return self.skip_plan(now);
        }
        let (next_mode, next_cycle) = self.next_phase();
        self.enter(
            next_mode,
            next_cycle,
            self.config.duration_of(next_mode),
            now,
        )
    }

    /// 计划内推进一颗。
    ///
    /// - 专注结束：这一颗声明了休息 → 进休息（`long_break` 决定长短）；没声明 → 计划完成；
    /// - 休息结束：进下一颗，用**下一颗自己的** `focus_ms`（末颗可能被缩短）；越界 → 计划完成；
    /// - 计划完成：回空闲，并把循环进度记到最后一颗上。
    ///
    /// 「跳过休息」也走这里：它只跳过这一段休息，**不会**把剩下的计划一起丢掉。
    fn skip_plan(&mut self, now: Timestamp) -> Result<(), DomainError> {
        let Some(plan) = self.plan.clone() else {
            return Ok(());
        };
        match self.mode {
            TimerMode::Focus => {
                let completed_cycles = self.cycle_index.saturating_add(1);
                let Some(round) = plan.current() else {
                    self.finish_round(completed_cycles);
                    return Ok(());
                };
                match round.break_after_ms {
                    Some(break_ms) => {
                        let mode = if round.long_break {
                            TimerMode::LongBreak
                        } else {
                            TimerMode::ShortBreak
                        };
                        self.enter(mode, completed_cycles, break_ms, now)
                    }
                    None => {
                        self.finish_round(completed_cycles);
                        Ok(())
                    }
                }
            }
            TimerMode::ShortBreak | TimerMode::LongBreak => {
                let next_index = plan.index.saturating_add(1);
                match plan.rounds.get(usize::from(next_index)).copied() {
                    Some(round) => {
                        if let Some(current) = self.plan.as_mut() {
                            current.index = next_index;
                        }
                        self.enter(TimerMode::Focus, self.cycle_index, round.focus_ms, now)
                    }
                    None => {
                        self.finish_round(self.cycle_index);
                        Ok(())
                    }
                }
            }
            // 上面已排除 CountUp；这里给出结果而不是 panic：坏状态不该让进程挂掉。
            TimerMode::CountUp => {
                self.finish_round(self.cycle_index);
                Ok(())
            }
        }
    }

    /// 计算 Skip 之后应进入的阶段与循环计数。
    ///
    /// - 完成一次 Focus：`cycle_index` 先加一，再按**新计数**选择休息类型，
    ///   `new_cycle % cycles_before_long_break == 0` 进入长休息，否则短休息；
    /// - 从休息回到 Focus：`cycle_index` 保持不变，否则每轮休息都会把计数清零；
    /// - 计数饱和后不再增长，但仍按当前值参与取模判断。
    fn next_phase(&self) -> (TimerMode, u16) {
        match self.mode {
            TimerMode::Focus => {
                let completed_cycles = self.cycle_index.saturating_add(1);
                let cycles_before_long_break = self.config.cycles_before_long_break.max(1);
                let mode = if completed_cycles % cycles_before_long_break == 0 {
                    TimerMode::LongBreak
                } else {
                    TimerMode::ShortBreak
                };
                (mode, completed_cycles)
            }
            TimerMode::ShortBreak | TimerMode::LongBreak => (TimerMode::Focus, self.cycle_index),
            // 正计时不走这条路径（`skip` 里单独收尾）；给一个不影响结果的值。
            TimerMode::CountUp => (TimerMode::Focus, self.cycle_index),
        }
    }

    /// 进入一个**有长度**的阶段。
    ///
    /// 时长显式传入而不是从 `config` 取：计划执行时末颗用的是计划里的时长，
    /// 若在这里回读 `config.focus_ms`，用户保存的偏好就会被计划悄悄改写。
    fn enter(
        &mut self,
        mode: TimerMode,
        cycle_index: u16,
        duration_ms: i64,
        now: Timestamp,
    ) -> Result<(), DomainError> {
        let ends = now.checked_add_millis(duration_ms)?;
        self.status = TimerStatus::Running;
        self.mode = mode;
        self.cycle_index = cycle_index;
        self.started_at_server_ms = Some(now);
        self.ends_at_server_ms = Some(ends);
        self.remaining_ms_on_pause = None;
        self.elapsed_ms_on_pause = None;
        Ok(())
    }

    /// 进入正计时：没有终点锚点，只有起点。
    fn enter_count_up(&mut self, now: Timestamp) {
        self.status = TimerStatus::Running;
        self.mode = TimerMode::CountUp;
        self.cycle_index = 0;
        self.started_at_server_ms = Some(now);
        self.ends_at_server_ms = None;
        self.remaining_ms_on_pause = None;
        self.elapsed_ms_on_pause = None;
    }

    /// 收尾：回空闲、清计划、把循环进度记到 `cycle_index` 上。
    fn finish_round(&mut self, cycle_index: u16) {
        self.status = TimerStatus::Idle;
        self.mode = TimerMode::Focus;
        self.cycle_index = cycle_index;
        self.plan = None;
        self.started_at_server_ms = None;
        self.ends_at_server_ms = None;
        self.remaining_ms_on_pause = None;
        self.elapsed_ms_on_pause = None;
    }

    fn invalid_transition(&self, command: &TimerCommand) -> DomainError {
        DomainError::InvalidTimerTransition {
            from: self.status.as_str(),
            command: command.name(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> TimerDoc {
        TimerDoc::new(DeviceId::new())
    }

    /// 造一颗计划里的番茄（分钟 → 毫秒）。
    fn round(focus_min: i64, break_min: Option<i64>, long: bool) -> FocusRound {
        FocusRound {
            focus_ms: focus_min * 60_000,
            break_after_ms: break_min.map(|min| min * 60_000),
            long_break: long,
        }
    }

    #[test]
    fn start_pause_resume_keeps_anchor_semantics() {
        let actor = DeviceId::new();
        let t0 = Timestamp::from_millis(1_000_000);
        let mut d = doc();

        d.apply(&TimerCommand::Start, t0, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Running);
        assert_eq!(d.revision, 1);
        assert_eq!(
            d.ends_at_server_ms.unwrap().as_millis(),
            1_000_000 + 1_500_000
        );
        assert_eq!(d.remaining_ms(t0).unwrap(), 1_500_000);

        let t1 = Timestamp::from_millis(1_000_000 + 600_000);
        d.apply(&TimerCommand::Pause, t1, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Paused);
        assert_eq!(d.remaining_ms(t1).unwrap(), 900_000);

        let t2 = Timestamp::from_millis(1_000_000 + 3_600_000);
        d.apply(&TimerCommand::Resume, t2, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Running);
        assert_eq!(d.remaining_ms(t2).unwrap(), 900_000);
        assert_eq!(d.revision, 3);
    }

    #[test]
    fn pause_requires_running_state() {
        let actor = DeviceId::new();
        let now = Timestamp::from_millis(0);
        let mut d = doc();
        assert!(d.apply(&TimerCommand::Pause, now, actor).is_err());
        assert!(d.apply(&TimerCommand::Resume, now, actor).is_err());
        assert_eq!(d.revision, 0, "非法迁移不得递增 revision");
    }

    #[test]
    fn skip_advances_cycle_index_and_reaches_long_break() {
        let actor = DeviceId::new();
        let now = Timestamp::from_millis(1_000_000);
        let mut d = doc();
        d.apply(
            &TimerCommand::UpdateConfig(TimerConfig {
                cycles_before_long_break: 2,
                ..TimerConfig::default()
            }),
            now,
            actor,
        )
        .unwrap();
        d.apply(&TimerCommand::Start, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.cycle_index, 0);

        // 第 1 次完成专注：计数加一，尚未达到长休息条件 → 短休息。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::ShortBreak);
        assert_eq!(d.cycle_index, 1);

        // 从短休息回到专注：计数保持不变。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.cycle_index, 1);

        // 第 2 次完成专注：2 % 2 == 0 → 长休息。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::LongBreak);
        assert_eq!(d.cycle_index, 2);

        // 长休息结束回到专注，计数保持；第 3 次完成专注进入短休息。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.cycle_index, 2);
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::ShortBreak);
        assert_eq!(d.cycle_index, 3);

        // Start 开始新一轮，循环进度归零。
        d.apply(&TimerCommand::Start, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.cycle_index, 0);

        // Reset 同样归零并回到空闲。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.cycle_index, 1);
        d.apply(&TimerCommand::Reset, now, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Idle);
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.cycle_index, 0);
    }

    #[test]
    fn reset_and_update_config() {
        let actor = DeviceId::new();
        let now = Timestamp::from_millis(5_000);
        let mut d = doc();
        d.apply(&TimerCommand::Start, now, actor).unwrap();
        d.apply(&TimerCommand::Reset, now, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Idle);
        assert_eq!(d.remaining_ms(now), None);

        let cfg = TimerConfig {
            focus_ms: 50 * 60 * 1_000,
            ..TimerConfig::default()
        };
        d.apply(&TimerCommand::UpdateConfig(cfg), now, actor)
            .unwrap();
        assert_eq!(d.config.focus_ms, cfg.focus_ms);
        assert!(
            d.apply(
                &TimerCommand::UpdateConfig(TimerConfig {
                    focus_ms: 10,
                    ..TimerConfig::default()
                }),
                now,
                actor
            )
            .is_err()
        );
    }

    #[test]
    fn json_matches_protocol_shape() {
        let d = doc();
        let json = serde_json::to_value(&d).unwrap();
        assert_eq!(json["doc_id"], "timer:main");
        assert_eq!(json["status"], "idle");
        assert_eq!(json["config"]["cycles_before_long_break"], 4);
        assert!(json["ends_at_server_ms"].is_null());
    }

    #[test]
    fn count_up_counts_elapsed_without_an_end_anchor() {
        let actor = DeviceId::new();
        let t0 = Timestamp::from_millis(10_000);
        let mut d = doc();
        d.apply(&TimerCommand::StartCountUp, t0, actor).unwrap();
        assert_eq!(d.mode, TimerMode::CountUp);
        assert_eq!(d.status, TimerStatus::Running);
        assert_eq!(d.ends_at_server_ms, None, "正计时没有终点锚点");
        assert_eq!(d.remaining_ms(t0), None, "正计时没有「还剩」");
        assert_eq!(d.elapsed_ms(t0), Some(0));

        let t1 = Timestamp::from_millis(10_000 + 90_000);
        assert_eq!(d.elapsed_ms(t1), Some(90_000));

        // 暂停冻结累计；续跑后从冻结值继续，读数不跳。
        d.apply(&TimerCommand::Pause, t1, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Paused);
        assert_eq!(d.elapsed_ms(t1), Some(90_000));

        let t2 = Timestamp::from_millis(10_000 + 600_000);
        d.apply(&TimerCommand::Resume, t2, actor).unwrap();
        assert_eq!(d.elapsed_ms(t2), Some(90_000), "暂停期间不该累加");
        let t3 = Timestamp::from_millis(10_000 + 600_000 + 30_000);
        assert_eq!(d.elapsed_ms(t3), Some(120_000));

        // 结束正计时：回空闲，且**不**进入休息（v2 的正计时不进休息）。
        d.apply(&TimerCommand::Skip, t3, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Idle);
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.elapsed_ms(t3), None);
    }

    #[test]
    fn plan_runs_round_by_round_with_its_own_durations() {
        let actor = DeviceId::new();
        let now = Timestamp::from_millis(0);
        let mut d = doc();
        // 两颗：25 分钟 + 5 分钟短休，然后 12 分钟的末颗（末颗不排收尾休息）。
        d.apply(
            &TimerCommand::StartPlan(vec![round(25, Some(5), false), round(12, None, false)]),
            now,
            actor,
        )
        .unwrap();
        assert_eq!(d.status, TimerStatus::Running);
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.config.focus_ms, 25 * 60_000, "配置不变");
        assert_eq!(
            d.ends_at_server_ms.unwrap().as_millis(),
            25 * 60_000,
            "第一颗用计划里的时长"
        );
        assert_eq!(d.plan.as_ref().unwrap().index, 0);

        // 第一颗结束 → 进这一颗声明的短休。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::ShortBreak);
        assert_eq!(d.cycle_index, 1);
        assert_eq!(d.ends_at_server_ms.unwrap().as_millis(), 5 * 60_000);
        assert_eq!(d.plan.as_ref().unwrap().index, 0);

        // 休息结束 → 进第二颗，时长取**这一颗自己**的 12 分钟（配置仍是 25）。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.plan.as_ref().unwrap().index, 1);
        assert_eq!(d.ends_at_server_ms.unwrap().as_millis(), 12 * 60_000);

        // 末颗没有声明休息 → 计划完成，回空闲。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.status, TimerStatus::Idle);
        assert_eq!(d.cycle_index, 2);
        assert!(d.plan.is_none(), "计划完成后必须清空");
    }

    #[test]
    fn plan_can_end_on_a_long_break_and_rest_skips_stay_in_plan() {
        let actor = DeviceId::new();
        let now = Timestamp::from_millis(0);
        let mut d = doc();
        d.apply(
            &TimerCommand::StartPlan(vec![round(25, Some(15), true), round(25, None, false)]),
            now,
            actor,
        )
        .unwrap();
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::LongBreak);
        assert_eq!(d.ends_at_server_ms.unwrap().as_millis(), 15 * 60_000);
        // 休息里再 Skip（跳过休息）同样按计划进下一颗，而不是把整份计划丢掉。
        d.apply(&TimerCommand::Skip, now, actor).unwrap();
        assert_eq!(d.mode, TimerMode::Focus);
        assert_eq!(d.plan.as_ref().unwrap().index, 1);
    }

    #[test]
    fn start_replaces_a_running_plan() {
        let actor = DeviceId::new();
        let now = Timestamp::from_millis(0);
        let mut d = doc();
        d.apply(
            &TimerCommand::StartPlan(vec![round(25, None, false)]),
            now,
            actor,
        )
        .unwrap();
        assert!(d.plan.is_some());
        d.apply(&TimerCommand::Start, now, actor).unwrap();
        assert!(d.plan.is_none(), "重新开始一轮 = 放弃旧计划");
        assert_eq!(d.mode, TimerMode::Focus);
    }

    #[test]
    fn plan_validation_rejects_bad_rounds() {
        let actor = DeviceId::new();
        let now = Timestamp::from_millis(0);
        let mut d = doc();
        assert!(
            d.apply(&TimerCommand::StartPlan(Vec::new()), now, actor)
                .is_err(),
            "空计划必须拒绝"
        );
        assert!(
            d.apply(
                &TimerCommand::StartPlan(vec![FocusRound {
                    focus_ms: 0,
                    break_after_ms: None,
                    long_break: false,
                }]),
                now,
                actor
            )
            .is_err(),
            "0 毫秒的颗必须拒绝"
        );
        let too_many: Vec<FocusRound> = (0..25).map(|_| round(25, None, false)).collect();
        assert!(
            d.apply(&TimerCommand::StartPlan(too_many), now, actor)
                .is_err(),
            "超过 24 颗必须拒绝"
        );
        assert_eq!(d.revision, 0, "被拒绝的计划不得递增 revision");
        assert!(d.plan.is_none(), "被拒绝的计划不得落进文档");
    }

    #[test]
    fn new_fields_stay_out_of_json_until_used() {
        // 旧客户端的解析路径与形状都不变：没有计划、不是正计时时，新字段不出现。
        let json = serde_json::to_value(doc()).unwrap();
        assert!(json.get("plan").is_none());
        assert!(json.get("elapsed_ms_on_pause").is_none());

        let actor = DeviceId::new();
        let now = Timestamp::from_millis(0);
        let mut d = doc();
        d.apply(
            &TimerCommand::StartPlan(vec![round(25, None, false)]),
            now,
            actor,
        )
        .unwrap();
        let json = serde_json::to_value(&d).unwrap();
        assert_eq!(json["plan"]["index"], 0);
        assert_eq!(json["plan"]["rounds"][0]["focus_ms"], 25 * 60_000);
    }
}
