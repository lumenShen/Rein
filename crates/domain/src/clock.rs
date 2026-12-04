//! 时钟抽象。
//!
//! 领域与应用服务不直接调用系统时间，便于测试与时间偏移校准。

use crate::time::Timestamp;

/// 时间源。生产实现为 [`SystemClock`]，测试使用 [`FixedClock`]。
pub trait Clock: Send + Sync {
    fn now(&self) -> Timestamp;
}

/// 系统时钟（UTC）。
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Timestamp {
        Timestamp::system_now()
    }
}

/// 固定时钟，仅用于测试与重放。
#[derive(Debug, Clone, Copy)]
pub struct FixedClock {
    now: Timestamp,
}

impl FixedClock {
    #[must_use]
    pub const fn new(now: Timestamp) -> Self {
        Self { now }
    }

    pub fn advance_millis(&mut self, delta: i64) {
        self.now = Timestamp::from_millis(self.now.as_millis().saturating_add(delta));
    }
}

impl Clock for FixedClock {
    fn now(&self) -> Timestamp {
        self.now
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_clock_advances_without_wall_clock() {
        let mut clock = FixedClock::new(Timestamp::from_millis(1_000));
        assert_eq!(clock.now().as_millis(), 1_000);
        clock.advance_millis(250);
        assert_eq!(clock.now().as_millis(), 1_250);
    }
}
