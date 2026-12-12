//! 日程主轴：统一时间投影。
//!
//! 日程只保存调度与展示所需的投影，详细业务实体仍归来源插件所有（见规范 3.3）。
//! 投影的唯一键是 `source_plugin + source_entity_id + occurrence_key`，因此同一实体
//! 被重复投影时必须幂等覆盖，而不是产生多条记录。

use serde::{Deserialize, Serialize};

use crate::error::DomainError;
use crate::ids::{AccountId, EntityId, PluginId};
use crate::time::{TimeZoneId, Timestamp};
use crate::workout::WorkoutDetail;

/// 日程投影状态。AI 创建的条目默认 `Proposed`，需用户或策略确认。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgendaStatus {
    /// AI 或插件建议、等待用户确认。
    Proposed,
    /// 正常排期。
    Confirmed,
    /// 进行中。
    ///
    /// v2 的待办三态是 `todo` / `doing` / `done`。原先 `doing` 抹平成 `Confirmed`，
    /// 于是「正在做」与「还没开始」在 v3 里完全无法区分——这比 `done` 压成
    /// `Cancelled` 更难发现（至少「取消」还看得出来不对）。
    InProgress,
    /// 已完成。
    ///
    /// 与 `Cancelled` 分开的原因：v2 的待办有 `todo` / `doing` / `done` 三态，
    /// 迁到 v3 时 `done` 被压成 `Cancelled`——用户看到自己做完的事显示为「已取消」，
    /// 语义完全错了（见 `docs/v2-migration-analysis.md` §2.4）。
    /// 「完成了」与「不做了」对用户是相反的两件事，不能共用一个状态。
    Completed,
    /// 取消（不做了）。
    Cancelled,
}

impl AgendaStatus {
    #[must_use]
    pub const fn is_visible_on_timeline(self) -> bool {
        // 已完成仍然可见：它是那天真实发生过的事，藏起来就看不到自己做了什么。
        matches!(
            self,
            Self::Proposed | Self::Confirmed | Self::InProgress | Self::Completed
        )
    }

    /// 是否已经「了结」（完成或取消）。
    ///
    /// 用于「还需要处理吗」这类判断。不要用它决定是否在时间轴上显示——
    /// 那是 `is_visible_on_timeline` 的职责，两者会继续分叉。
    #[must_use]
    pub const fn is_settled(self) -> bool {
        matches!(self, Self::Completed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Low,
    Normal,
    High,
    Urgent,
}

/// ISO-8601 星期（周一 = 1 … 周日 = 7）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct Weekday(u8);

impl Weekday {
    pub const MONDAY: Self = Self(1);
    pub const TUESDAY: Self = Self(2);
    pub const WEDNESDAY: Self = Self(3);
    pub const THURSDAY: Self = Self(4);
    pub const FRIDAY: Self = Self(5);
    pub const SATURDAY: Self = Self(6);
    pub const SUNDAY: Self = Self(7);

    pub fn from_iso(value: u8) -> Result<Self, DomainError> {
        if (1..=7).contains(&value) {
            Ok(Self(value))
        } else {
            Err(DomainError::InvalidRecurrence("weekday 必须在 1..=7"))
        }
    }

    #[must_use]
    pub const fn iso(self) -> u8 {
        self.0
    }

    /// 1970-01-01 是星期四（ISO 4）。
    #[must_use]
    pub fn from_utc_day(day: i64) -> Self {
        let index = (day + 3).rem_euclid(7);
        Self(u8::try_from(index + 1).unwrap_or(1))
    }
}

impl From<Weekday> for u8 {
    fn from(value: Weekday) -> Self {
        value.0
    }
}

impl TryFrom<u8> for Weekday {
    type Error = DomainError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        Self::from_iso(value)
    }
}

/// 每周重复规则。
///
/// 当前按 UTC 展开（`Timestamp` 是 UTC 毫秒）。夏令时、跨时区与“修改单次实例”
/// 需要时区数据库与例外表，属于 Sprint 1 的独立任务；条目上保留 `time_zone`
/// 原始值，供 tz 展开器复用，禁止用固定偏移假装处理夏令时。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecurrenceRule {
    /// 每 `interval_weeks` 周重复一次，必须 ≥ 1。
    pub interval_weeks: u16,
    /// 命中的星期，已排序去重，不能为空。
    pub weekdays: Vec<Weekday>,
    /// 可选的截止时间（含）。到点后不再展开。
    pub until: Option<Timestamp>,
}

impl RecurrenceRule {
    pub fn new(
        interval_weeks: u16,
        weekdays: impl IntoIterator<Item = Weekday>,
        until: Option<Timestamp>,
    ) -> Result<Self, DomainError> {
        if interval_weeks == 0 {
            return Err(DomainError::InvalidRecurrence("interval_weeks 必须 ≥ 1"));
        }
        let mut days: Vec<Weekday> = weekdays.into_iter().collect();
        days.sort_unstable();
        days.dedup();
        if days.is_empty() {
            return Err(DomainError::InvalidRecurrence("weekdays 不能为空"));
        }
        Ok(Self {
            interval_weeks,
            weekdays: days,
            until,
        })
    }

    /// 从系列起点展开前 `limit` 个 UTC 时刻（含起点当天命中的时刻）。
    ///
    /// 只做纯计算：不读取系统时钟、不访问时区数据库。
    #[must_use]
    pub fn occurrences_utc(&self, series_start: Timestamp, limit: usize) -> Vec<Timestamp> {
        let mut out = Vec::new();
        if limit == 0 || self.interval_weeks == 0 || self.weekdays.is_empty() {
            return out;
        }
        let start_day = series_start.utc_day();
        let time_of_day = series_start.millis_of_day();
        let until_day = self.until.map_or(i64::MAX, |t| t.utc_day());
        let interval = i64::from(self.interval_weeks);

        let mut day = start_day;
        while out.len() < limit && day <= until_day {
            let week_index = (day - start_day).div_euclid(7);
            let weekday = Weekday::from_utc_day(day);
            if week_index % interval == 0 && self.weekdays.contains(&weekday) {
                let candidate =
                    Timestamp::from_millis(day.saturating_mul(86_400_000) + time_of_day);
                let after_start = candidate >= series_start;
                let before_until = self.until.is_none_or(|until| candidate <= until);
                if after_start && before_until {
                    out.push(candidate);
                }
            }
            day = day.saturating_add(1);
            if day == i64::MAX {
                break;
            }
        }
        out
    }
}

/// 投影唯一键：同一来源实体的同一 occurrence 只允许一条投影。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct ProjectionKey {
    pub plugin: PluginId,
    pub source_entity_id: String,
    pub occurrence_key: String,
}

impl std::fmt::Display for ProjectionKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{}|{}|{}",
            self.plugin.as_str(),
            self.source_entity_id,
            self.occurrence_key
        )
    }
}

/// 日程统一时间投影。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgendaItem {
    pub id: EntityId,
    pub account_id: AccountId,
    pub source_plugin: PluginId,
    pub source_entity_id: String,
    /// 重复系列标识；单次条目通常为 `None`。
    pub series_id: Option<String>,
    pub title: String,
    pub start_at_utc: Timestamp,
    pub end_at_utc: Timestamp,
    /// 原始 IANA 时区，重复规则展开时必须保留。
    pub time_zone: Option<TimeZoneId>,
    pub all_day: bool,
    pub recurrence: Option<RecurrenceRule>,
    pub status: AgendaStatus,
    pub priority: Priority,
    /// 点击投影后跳回的插件路由，例如 `/timetable/course/42`。
    pub action_route: Option<String>,
    /// 备注正文。
    ///
    /// v2 的待办有 `notes` 字段，迁过来时原先只能丢弃——`AgendaItem` 没有正文位置。
    /// 备注是用户亲手写的内容，丢掉几百条比丢掉几个状态更痛，所以补了这个字段。
    ///
    /// 放在 `Option<String>` 而不是独立表：备注与条目是一对一、不需要单独查询，
    /// 独立表只会多一次 join 与一套级联删除逻辑。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// 关联的另一条日程（可选）。
    ///
    /// v2 的 `pomodoro_sessions.todo_id` 指向「这次专注是在做哪个待办」。迁到 v3 时
    /// 这个关联原先只能丢掉——`AgendaItem` 之间没有引用关系。补上之后，
    /// 专注块能指回它服务的那条待办（见 `docs/v2-migration-analysis.md` §2.4 第 5 条）。
    ///
    /// 用**单向**引用而不是双向：反向关系由查询时按 `related_item_id` 反查，
    /// 两边都存会在删除时产生「谁先删」的问题。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub related_item_id: Option<EntityId>,
    /// 训练明细：仅当这条日程代表一次训练时存在。
    ///
    /// v2 的运动数据是「动作 × 组」两层结构，标题只能放下摘要（`推日 · 9 个动作 29 组
    /// 9597.5kg`）。用户点开最近一次「推日」时，需要看到当时练了哪些动作、每组多重多少次，
    /// 才能照着再练一遍——所以明细放在结构化字段里，而不是解析标题或写进 `note`
    /// （`note` 是用户手写的正文，见 [`crate::workout`]）。
    ///
    /// 没有组明细时是 `None` 而不是空数组：两者在界面上含义不同（「这次训练没记录组」
    /// 与「这条日程不是训练」）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workout: Option<WorkoutDetail>,
    /// 服务端权威 revision；客户端乐观数据不得伪造递增值。
    pub revision: u64,
}

impl AgendaItem {
    /// 投影唯一键。重复条目用系列 ID + occurrence 起点区分单次实例。
    #[must_use]
    pub fn projection_key(&self) -> ProjectionKey {
        ProjectionKey {
            plugin: self.source_plugin.clone(),
            source_entity_id: self.source_entity_id.clone(),
            occurrence_key: self.occurrence_key(),
        }
    }

    #[must_use]
    pub fn occurrence_key(&self) -> String {
        match &self.series_id {
            Some(series) => format!("{}@{}", series, self.start_at_utc.as_millis()),
            None => self.start_at_utc.as_millis().to_string(),
        }
    }

    /// 结构校验。语义冲突（与他人日程重叠）不属于领域校验，由调度服务判断。
    pub fn validate(&self) -> Result<(), DomainError> {
        if self.title.trim().is_empty() {
            return Err(DomainError::EmptyTitle);
        }
        if self.end_at_utc <= self.start_at_utc {
            return Err(DomainError::InvalidTimeRange {
                start: self.start_at_utc.as_millis(),
                end: self.end_at_utc.as_millis(),
            });
        }
        if self.source_entity_id.trim().is_empty() || self.source_entity_id.len() > 200 {
            return Err(DomainError::InvalidId {
                kind: "source_entity",
                value: self.source_entity_id.chars().take(48).collect(),
            });
        }
        if self.recurrence.is_some() && self.series_id.is_none() {
            return Err(DomainError::InvalidRecurrence(
                "重复条目必须提供 series_id，避免单次实例被当成独立系列",
            ));
        }
        if let Some(route) = &self.action_route
            && route.len() > 512
        {
            return Err(DomainError::InvalidRecurrence("action_route 过长"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(days: &[Weekday], interval: u16, until: Option<Timestamp>) -> RecurrenceRule {
        RecurrenceRule::new(interval, days.iter().copied(), until).unwrap()
    }

    #[test]
    fn weekly_occurrences_respect_weekdays_and_until() {
        // 2026-01-05T09:00Z 是星期一。
        let start = Timestamp::from_millis(1_767_603_600_000);
        let until = Timestamp::from_millis(1_767_603_600_000 + 20 * 86_400_000);
        let r = rule(&[Weekday::MONDAY, Weekday::WEDNESDAY], 1, Some(until));
        let got = r.occurrences_utc(start, 10);
        assert_eq!(got.len(), 6);
        assert_eq!(got[0], start);
        assert_eq!(got[1].utc_day() - start.utc_day(), 2);
        assert_eq!(got[2].utc_day() - start.utc_day(), 7);
        assert!(got.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn interval_weeks_skip_weeks() {
        let start = Timestamp::from_millis(1_767_546_000_000);
        let r = rule(&[Weekday::MONDAY], 2, None);
        let got = r.occurrences_utc(start, 3);
        assert_eq!(got.len(), 3);
        assert_eq!(got[1].utc_day() - got[0].utc_day(), 14);
        assert_eq!(got[2].utc_day() - got[1].utc_day(), 14);
    }

    #[test]
    fn weekday_mapping_is_iso() {
        // 1970-01-01 星期四
        assert_eq!(Weekday::from_utc_day(0), Weekday::THURSDAY);
        assert_eq!(Weekday::from_utc_day(4), Weekday::MONDAY);
        assert!(Weekday::from_iso(0).is_err());
        assert!(Weekday::from_iso(8).is_err());
    }

    #[test]
    fn recurrence_requires_weekdays_and_positive_interval() {
        assert!(RecurrenceRule::new(1, [], None).is_err());
        assert!(RecurrenceRule::new(0, [Weekday::MONDAY], None).is_err());
        assert!(RecurrenceRule::new(1, [], None).is_err());
    }

    fn item() -> AgendaItem {
        AgendaItem {
            id: EntityId::new(),
            account_id: AccountId::new(),
            source_plugin: PluginId::parse("rein.timetable").unwrap(),
            source_entity_id: "course-42".to_owned(),
            series_id: Some("series-7".to_owned()),
            title: "数据结构".to_owned(),
            start_at_utc: Timestamp::from_millis(1_767_546_000_000),
            end_at_utc: Timestamp::from_millis(1_767_549_600_000),
            time_zone: Some(TimeZoneId::parse("Asia/Shanghai").unwrap()),
            all_day: false,
            recurrence: Some(RecurrenceRule::new(1, [Weekday::MONDAY], None).unwrap()),
            status: AgendaStatus::Confirmed,
            priority: Priority::Normal,
            action_route: Some("/timetable/course/42".to_owned()),
            note: None,
            related_item_id: None,
            workout: None,
            revision: 3,
        }
    }

    #[test]
    fn projection_key_is_stable_for_same_occurrence() {
        let a = item();
        let mut b = a.clone();
        b.id = EntityId::new();
        b.revision = 9;
        assert_eq!(a.projection_key(), b.projection_key());
    }

    #[test]
    fn validate_rejects_bad_ranges_and_missing_series() {
        let ok = item();
        assert!(ok.validate().is_ok());

        let mut bad = item();
        bad.end_at_utc = bad.start_at_utc;
        assert!(matches!(
            bad.validate(),
            Err(DomainError::InvalidTimeRange { .. })
        ));

        let mut no_series = item();
        no_series.series_id = None;
        assert!(no_series.validate().is_err());

        let mut empty_title = item();
        empty_title.title = "   ".to_owned();
        assert!(matches!(
            empty_title.validate(),
            Err(DomainError::EmptyTitle)
        ));
    }

    #[test]
    fn json_round_trip_keeps_utc_millis() {
        let a = item();
        let json = serde_json::to_string(&a).unwrap();
        assert!(json.contains("1767546000000"));
        let back: AgendaItem = serde_json::from_str(&json).unwrap();
        assert_eq!(back, a);
    }

    #[test]
    fn workout_is_absent_from_json_when_none() {
        let a = item();
        let json = serde_json::to_string(&a).unwrap();
        // `skip_serializing_if`：不是训练的条目不该多出一个 `"workout":null` 键，
        // 否则每个历史事件的载荷都会变大，读侧也无法用「有没有键」区分版本。
        assert!(!json.contains("\"workout\""), "{json}");

        // 反过来：老事件（v3 的读取端可能读到还没有这个字段的载荷）必须能解析成 None。
        let mut object: serde_json::Value = serde_json::from_str(&json).unwrap();
        object.as_object_mut().unwrap().remove("workout");
        let old: AgendaItem = serde_json::from_value(object).unwrap();
        assert!(old.workout.is_none());
    }
}
