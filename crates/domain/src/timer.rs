//! 番茄钟状态文档。
//!
//! 同步的是“时间锚点 + 语义命令”，不是每一帧剩余时间（见规范 4.6）。
//! 服务端根据收到命令时的服务器时间重新计算 `ends_at_server_ms`；客户端只用本地
//! 单调时钟做显示，不把网络 tick 当作权威。

use serde::{Deserialize, Serialize};

use crate::error::DomainError;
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

    #[must_use]
    pub const fn duration_of(&self, mode: TimerMode) -> i64 {
        match mode {
            TimerMode::Focus => self.focus_ms,
            TimerMode::ShortBreak => self.short_break_ms,
            TimerMode::LongBreak => self.long_break_ms,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimerMode {
    Focus,
    ShortBreak,
    LongBreak,
}

impl TimerMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Focus => "focus",
            Self::ShortBreak => "short_break",
            Self::LongBreak => "long_break",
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
            updated_by: account_owner,
        }
    }

    /// 剩余毫秒估算：运行中按锚点计算，暂停时返回冻结值，空闲返回 `None`。
    #[must_use]
    pub fn remaining_ms(&self, now: Timestamp) -> Option<i64> {
        match self.status {
            TimerStatus::Idle => None,
            TimerStatus::Paused => self.remaining_ms_on_pause,
            TimerStatus::Running => self
                .ends_at_server_ms
                .map(|ends| (ends.as_millis() - now.as_millis()).max(0)),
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
                // 开始新一轮番茄钟：循环进度归零。
                self.enter(TimerMode::Focus, 0, now)?;
            }
            TimerCommand::Pause => {
                if self.status != TimerStatus::Running {
                    return Err(self.invalid_transition(command));
                }
                let remaining = self.remaining_ms(now).unwrap_or(0);
                self.status = TimerStatus::Paused;
                self.ends_at_server_ms = None;
                self.remaining_ms_on_pause = Some(remaining);
            }
            TimerCommand::Resume => {
                if self.status != TimerStatus::Paused {
                    return Err(self.invalid_transition(command));
                }
                let remaining = self.remaining_ms_on_pause.unwrap_or(0);
                let ends = now.checked_add_millis(remaining)?;
                self.status = TimerStatus::Running;
                self.ends_at_server_ms = Some(ends);
                self.remaining_ms_on_pause = None;
            }
            TimerCommand::Reset => {
                self.status = TimerStatus::Idle;
                self.mode = TimerMode::Focus;
                // 重置后循环进度归零，下一次长休息从第 1 个循环重新计数。
                self.cycle_index = 0;
                self.started_at_server_ms = None;
                self.ends_at_server_ms = None;
                self.remaining_ms_on_pause = None;
            }
            TimerCommand::Skip => {
                if self.status == TimerStatus::Idle {
                    self.enter(TimerMode::Focus, 0, now)?;
                } else {
                    let (next_mode, next_cycle) = self.next_phase();
                    self.enter(next_mode, next_cycle, now)?;
                }
            }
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
        }
    }

    fn enter(
        &mut self,
        mode: TimerMode,
        cycle_index: u16,
        now: Timestamp,
    ) -> Result<(), DomainError> {
        let duration = self.config.duration_of(mode);
        let ends = now.checked_add_millis(duration)?;
        self.status = TimerStatus::Running;
        self.mode = mode;
        self.cycle_index = cycle_index;
        self.started_at_server_ms = Some(now);
        self.ends_at_server_ms = Some(ends);
        self.remaining_ms_on_pause = None;
        Ok(())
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
}
