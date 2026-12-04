//! UTC 时间轴。
//!
//! 约定（见规范 2.4）：
//! - 持久化与协议只使用 UTC 毫秒时间戳，避免本地时间与夏令时歧义。
//! - 重复日程同时保存原始 IANA 时区；时区展开在 Sprint 1 引入 tz 数据库后实现，
//!   当前 `RecurrenceRule` 只能按 UTC 展开。

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::error::DomainError;

/// Unix 纪元以来的毫秒数（UTC）。由调用方显式传入，保证领域逻辑可复现。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Timestamp(i64);

const MILLIS_PER_DAY: i64 = 86_400_000;

impl Timestamp {
    pub const UNIX_EPOCH: Self = Self(0);

    #[must_use]
    pub const fn from_millis(millis: i64) -> Self {
        Self(millis)
    }

    #[must_use]
    pub const fn from_secs(secs: i64) -> Self {
        Self(secs.saturating_mul(1000))
    }

    #[must_use]
    pub const fn as_millis(self) -> i64 {
        self.0
    }

    /// 当前系统时间。仅限进程边界使用；领域函数一律显式接收 `Timestamp`。
    #[must_use]
    pub fn system_now() -> Self {
        let millis = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
        Self(millis)
    }

    pub fn checked_add_millis(self, delta: i64) -> Result<Self, DomainError> {
        self.0
            .checked_add(delta)
            .map(Self)
            .ok_or(DomainError::Overflow("timestamp"))
    }

    /// UTC 天序号（自 1970-01-01 起）。
    #[must_use]
    pub const fn utc_day(self) -> i64 {
        self.0.div_euclid(MILLIS_PER_DAY)
    }

    /// 当日 UTC 内的毫秒偏移，用于重复展开时保留“每天同一时刻”。
    #[must_use]
    pub const fn millis_of_day(self) -> i64 {
        self.0.rem_euclid(MILLIS_PER_DAY)
    }

    #[must_use]
    pub const fn from_utc_day(day: i64) -> Self {
        Self(day.saturating_mul(MILLIS_PER_DAY))
    }

    #[must_use]
    pub fn is_same_utc_day(self, other: Self) -> bool {
        self.utc_day() == other.utc_day()
    }
}

impl fmt::Display for Timestamp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

/// 受校验的 IANA 时区标识（例如 `Asia/Shanghai`、`UTC`）。
///
/// 这里只做结构校验；实际 tz 解析属于基础设施，不得进入领域类型判断。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct TimeZoneId(String);

impl TimeZoneId {
    /// 允许 `UTC` 或 `Area/Location` 形式，长度不超过 64，禁止控制字符。
    pub fn parse(raw: impl Into<String>) -> Result<Self, DomainError> {
        let raw = raw.into();
        let valid_len = !raw.is_empty() && raw.len() <= 64;
        let valid_chars = raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'));
        let has_content = raw != "UTC" || raw.len() == 3;
        if valid_len && valid_chars && has_content {
            Ok(Self(raw))
        } else {
            Err(DomainError::InvalidTimeZone(raw))
        }
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for TimeZoneId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_day_and_offset_are_stable() {
        let ts = Timestamp::from_millis(1_767_603_600_000); // 2026-01-05T09:00:00Z
        assert_eq!(ts.millis_of_day(), 9 * 3_600_000);
        assert_eq!(ts.utc_day(), 20_458);
        assert_eq!(Timestamp::from_utc_day(20_458).utc_day(), 20_458);
        assert!(ts.is_same_utc_day(Timestamp::from_millis(1_767_603_601_000)));
    }

    #[test]
    fn timestamp_add_detects_overflow() {
        assert!(
            Timestamp::from_millis(i64::MAX)
                .checked_add_millis(1)
                .is_err()
        );
    }

    #[test]
    fn time_zone_validation() {
        assert!(TimeZoneId::parse("Asia/Shanghai").is_ok());
        assert!(TimeZoneId::parse("UTC").is_ok());
        assert!(TimeZoneId::parse("").is_err());
        assert!(TimeZoneId::parse("Asia Shanghai").is_err());
        assert!(TimeZoneId::parse("../etc/passwd").is_err());
    }
}
