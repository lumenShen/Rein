//! 自动暂停状态机。
//!
//! 状态：
//!
//! - `Idle`：尚未 [`AutoPauseController::on_user_start`]，`update` 永远返回 `None`；
//! - `Running`：armed，可自动暂停；
//! - `AutoPaused`：自动暂停后，连续运动约 3 秒自动恢复；
//! - `UserPaused`：用户手动暂停，**绝不会**被传感器自动恢复，
//!   只能通过 [`AutoPauseController::on_user_resume`] 或 `on_user_start` 恢复。
//!
//! 判定运动：`(motion_moving && motion_confidence >= 0.5) || gps_speed_mps >= 0.8`。
//! 因此 GPS 仍以较高速度移动时，即使 IMU 暂时静止也不会误暂停。
//! 进入自动暂停需要持续静止 5 秒，自动恢复需要持续运动 3 秒（均带迟滞：
//! 中途状态翻转会清零计时）。

use serde::{Deserialize, Serialize};

/// 自动暂停动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoPauseAction {
    /// 无动作。
    #[default]
    None,
    /// 刚刚进入自动暂停。
    Pause,
    /// 刚刚自动恢复。
    Resume,
}

/// 触发自动暂停所需持续静止时间（毫秒）。
pub const AUTO_PAUSE_STILL_MS: i64 = 5000;
/// 自动恢复所需持续运动时间（毫秒）。
pub const AUTO_RESUME_MOVING_MS: i64 = 3000;
/// 认为“IMU 运动”所需的最低运动置信度。
pub const MOTION_MOVING_CONFIDENCE: f32 = 0.5;
/// 认为“GPS 仍在移动”的速度阈值（米/秒）。
pub const GPS_MOVING_SPEED_MPS: f32 = 0.8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Idle,
    Running,
    AutoPaused,
    UserPaused,
}

/// 自动暂停控制器。
#[derive(Debug, Clone)]
pub struct AutoPauseController {
    state: State,
    still_since_ms: Option<i64>,
    moving_since_ms: Option<i64>,
}

impl Default for AutoPauseController {
    fn default() -> Self {
        Self::new()
    }
}

impl AutoPauseController {
    /// 创建控制器（未 armed，初始状态 `Idle`）。
    #[must_use]
    pub fn new() -> Self {
        Self {
            state: State::Idle,
            still_since_ms: None,
            moving_since_ms: None,
        }
    }

    /// 用户开始跑步：arm 控制器，进入 `Running`。
    pub fn on_user_start(&mut self) {
        self.state = State::Running;
        self.still_since_ms = None;
        self.moving_since_ms = None;
    }

    /// 用户手动暂停：进入 `UserPaused`，传感器无法自动恢复。
    pub fn on_user_pause(&mut self) {
        self.state = State::UserPaused;
        self.still_since_ms = None;
        self.moving_since_ms = None;
    }

    /// 用户手动恢复：回到 `Running` 并清空计时。
    pub fn on_user_resume(&mut self) {
        self.state = State::Running;
        self.still_since_ms = None;
        self.moving_since_ms = None;
    }

    /// 是否已 armed（Running 或 AutoPaused）。
    #[must_use]
    pub fn is_armed(&self) -> bool {
        matches!(self.state, State::Running | State::AutoPaused)
    }

    /// 是否处于自动暂停。
    #[must_use]
    pub fn is_auto_paused(&self) -> bool {
        self.state == State::AutoPaused
    }

    /// 是否处于用户手动暂停。
    #[must_use]
    pub fn is_user_paused(&self) -> bool {
        self.state == State::UserPaused
    }

    /// 反馈一帧传感器状态，返回需要执行的动作。
    ///
    /// - `motion_moving` / `motion_confidence`：来自 IMU 的运动状态与置信度；
    /// - `gps_speed_mps`：最近 GPS 速度（无 GPS 时传 0）；
    /// - `now_ms`：单调毫秒时间戳。
    pub fn update(
        &mut self,
        motion_moving: bool,
        motion_confidence: f32,
        gps_speed_mps: f32,
        now_ms: i64,
    ) -> AutoPauseAction {
        if matches!(self.state, State::Idle | State::UserPaused) {
            return AutoPauseAction::None;
        }

        let imu_moving = motion_moving
            && motion_confidence.is_finite()
            && motion_confidence >= MOTION_MOVING_CONFIDENCE;
        let gps_moving = gps_speed_mps.is_finite() && gps_speed_mps >= GPS_MOVING_SPEED_MPS;
        let moving = imu_moving || gps_moving;

        match self.state {
            State::Idle | State::UserPaused => AutoPauseAction::None,
            State::Running => {
                if moving {
                    self.still_since_ms = None;
                    AutoPauseAction::None
                } else {
                    match self.still_since_ms {
                        None => {
                            self.still_since_ms = Some(now_ms);
                            AutoPauseAction::None
                        }
                        Some(since) if now_ms - since >= AUTO_PAUSE_STILL_MS => {
                            self.state = State::AutoPaused;
                            self.still_since_ms = None;
                            self.moving_since_ms = None;
                            AutoPauseAction::Pause
                        }
                        Some(_) => AutoPauseAction::None,
                    }
                }
            }
            State::AutoPaused => {
                if moving {
                    match self.moving_since_ms {
                        None => {
                            self.moving_since_ms = Some(now_ms);
                            AutoPauseAction::None
                        }
                        Some(since) if now_ms - since >= AUTO_RESUME_MOVING_MS => {
                            self.state = State::Running;
                            self.moving_since_ms = None;
                            self.still_since_ms = None;
                            AutoPauseAction::Resume
                        }
                        Some(_) => AutoPauseAction::None,
                    }
                } else {
                    self.moving_since_ms = None;
                    AutoPauseAction::None
                }
            }
        }
    }
}
