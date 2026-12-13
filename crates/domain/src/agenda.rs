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

/// 位置上限（字符数）。够写「三教 304 · 靠窗第二排」，又不至于让详情面板被一行地址占满。
pub const MAX_LOCATION_CHARS: usize = 200;
/// 单条日程最多附件数。附件是元数据，不做分页列表：超过这个数量应该交给来源插件。
pub const MAX_ATTACHMENTS: usize = 20;
/// 插件详情字段上限。
pub const MAX_DETAIL_FIELDS: usize = 24;
/// 插件详情深链上限。
pub const MAX_DETAIL_LINKS: usize = 8;
/// 打卡计数的上限（同时用于 `count` 与 `need`）。
pub const MAX_CHECKIN_COUNT: u32 = 999;

/// 日程附件（只存元数据）。
///
/// 文件本身由来源插件或用户的文件库持有，日程只保存「怎么找到它」。`uri` 可以是
/// `https://`、`file://` 或插件路由，壳原样交给系统打开：解析前缀会让未知协议变成
/// 打不开的附件，而不解析时最坏也只是系统说「没有对应的应用」。
///
/// 为什么不内联内容：`agenda_items.doc` 是整条投影的 JSON，把图片塞进来会让一个
/// 时间轴查询把所有附件一起读出来。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgendaAttachment {
    /// 附件标识，在**同一条日程内**唯一。插件用自己的实体 ID 即可。
    pub id: String,
    /// 展示名（文件名或标题），不能为空。
    pub name: String,
    /// MIME 类型；未知时省略，而不是编一个 `application/octet-stream`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    /// 字节数；来源不知道时省略。用于详情面板显示 `1.2 MB`，不参与校验。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    /// 打开地址：`https://` / `file://` / 插件路由。
    pub uri: String,
}

/// 打卡状态：投影上的**用户事实**。
///
/// `None` 与 `count = 0` 含义不同：前者是「这条日程不能打卡」（例如会议），
/// 后者是「可以打卡，但还没有打过」。用 `count = 0` 冒充「不支持」会让每一条日程
/// 都长出一个永远停在那里的打卡按钮。
///
/// 归属：用户自定义日程由壳自己维护；插件投影默认是 `shared` 模式，打卡仍归用户
/// （`need` 可以来自插件，`count` 是用户行为）。插件想完全接管时把 `sync_mode`
/// 设成 `plugin`，届时壳不再写这两个字段。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgendaCheckIn {
    /// 已打卡次数。
    pub count: u32,
    /// 目标次数（≥1），例如「每周 3 次」的 3。
    pub need: u32,
    /// 最近一次打卡时刻（UTC 毫秒）；从未打过时省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_completed_at: Option<Timestamp>,
}

impl AgendaCheckIn {
    /// 是否已经达成目标。
    #[must_use]
    pub const fn is_done(self) -> bool {
        self.count >= self.need
    }
}

/// 来源插件塞进详情面板的一个只读字段（**插槽**）。
///
/// 壳不解释 `key`，只按顺序画 `label: value`。插件想展示教室、教师、学期周次、
/// 签到码、成绩占比……都往这里写，不需要改协议、也不需要改壳。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgendaDetailField {
    /// 稳定键，供插件在更新时定位同一条字段（插件自己的命名空间）。
    pub key: String,
    /// 显示名。
    pub label: String,
    /// 已翻译好的值。壳不做单位换算或格式化——插件知道自己的数据长什么样。
    pub value: String,
    /// 语气：`normal` / `accent` / `warn` / `danger`。未知值按普通处理。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<String>,
}

/// 来源插件提供的深链（「在课表里打开」「查看签到记录」……）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgendaDetailLink {
    /// 按钮文案。
    pub label: String,
    /// 插件路由，与 `action_route` 同一格式。
    pub route: String,
}

/// 来源插件填写的详情插槽。
///
/// 这是「双向绑定」里插件**输出**的那一半：壳把条目投影渲染出来，插件在这里补充
/// 壳不认识的业务字段。另一半（壳 → 插件）是写路径上的 `source_plugin` +
/// `source_entity_id` + `series_id`：壳改完投影后，插件下一次投影用同一组键覆盖回来，
/// 从而不会产生第二条条目（见 `docs/design/agenda-item-slots.md`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgendaDetail {
    /// 一句话摘要，显示在标题下方（例如「第 7–8 周 · 周三 14:30–16:05」）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<AgendaDetailField>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<AgendaDetailLink>,
}

/// 谁拥有这条投影的字段。
///
/// 三种模式对应三种编辑能力，缺省按来源推断（见 [`AgendaItem::effective_sync_mode`]）：
///
/// - [`AgendaSyncMode::Local`]：壳自己写的日程，全部字段可改；
/// - [`AgendaSyncMode::Shared`]：标题 / 时间 / 重复归来源插件，备注、打卡、附件归用户。
///   壳可以改用户字段，改业务字段时必须走「写回来源」，否则下一次投影会覆盖掉；
/// - [`AgendaSyncMode::Plugin`]：整条归插件，壳只读，只提供「在插件里编辑」。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgendaSyncMode {
    Local,
    Shared,
    Plugin,
}

/// 壳自己写入的条目所属插件。
///
/// 这几个来源没有真实插件进程，`source_entity_id` 由写入口按 `item_id` 派生，
/// 所以它们的缺省同步模式是 [`AgendaSyncMode::Local`]：
/// - `rein.manual` / `rein.app`：HTTP 写端点创建的用户日程；
/// - `rein.agenda`：壳内日程页自己投影的条目（演示与本地习惯）。
pub const LOCAL_SOURCE_PLUGINS: [&str; 3] = ["rein.manual", "rein.app", "rein.agenda"];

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
    /// 自定义位置（教室、房间、线上会议链接的展示名）。
    ///
    /// 与 `action_route` 分开：路由是「点了跳哪」，位置是「人怎么过去」。原先 v2 的
    /// 课程只有教室，导入时被迫拼进标题（`程序设计基础 · 17204新`），于是标题既不能
    /// 搜索也不能排序；有了这个字段，标题回到标题、教室回到教室。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    /// 附件元数据（按数组顺序展示）。
    ///
    /// `Vec` 而不是 `Option<Vec>`：空数组与「没有附件」在展示上是一件事，多一层
    /// `Option` 只会让写路径的 PATCH 合并多一个「空数组是不是清空」的分支。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AgendaAttachment>,
    /// 打卡状态；`None` = 这条日程不支持打卡。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_in: Option<AgendaCheckIn>,
    /// 来源插件填写的详情插槽（壳不解释内容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<AgendaDetail>,
    /// 字段归属；缺省按来源推断（见 [`AgendaItem::effective_sync_mode`]）。
    ///
    /// 用 `Option` 而不是带缺省的枚举：存量投影里没有这个字段，如果 serde 缺省成
    /// `shared`，所有 `rein.manual` 的历史条目都会突然变成「只读」。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sync_mode: Option<AgendaSyncMode>,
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

    /// 实际生效的字段归属。
    ///
    /// 缺省值按来源推断而不是写死在 serde 缺省里，见 [`AgendaItem::sync_mode`]。
    #[must_use]
    pub fn effective_sync_mode(&self) -> AgendaSyncMode {
        self.sync_mode.unwrap_or_else(|| {
            if LOCAL_SOURCE_PLUGINS.contains(&self.source_plugin.as_str()) {
                AgendaSyncMode::Local
            } else {
                // 插件投影：业务字段归插件，备注/打卡/附件归用户。
                AgendaSyncMode::Shared
            }
        })
    }

    /// 业务字段（标题 / 时间 / 重复）能否在壳里直接改。
    ///
    /// `shared` 模式下业务字段归插件：壳改了也会被下一次投影覆盖，所以界面必须
    /// 显示「去来源插件修改」，而不是让用户白改一次。
    #[must_use]
    pub fn business_fields_writable(&self) -> bool {
        self.effective_sync_mode() == AgendaSyncMode::Local
    }

    /// 用户字段（备注 / 打卡 / 附件 / 位置）能否在壳里改。
    ///
    /// `plugin` 模式连这些也不归壳：那是插件自己的日程，壳只能看。
    #[must_use]
    pub fn annotations_writable(&self) -> bool {
        matches!(
            self.effective_sync_mode(),
            AgendaSyncMode::Local | AgendaSyncMode::Shared
        )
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
        if let Some(location) = &self.location
            && location.chars().count() > MAX_LOCATION_CHARS
        {
            return Err(DomainError::InvalidAgendaExtras("location 过长"));
        }
        self.validate_attachments()?;
        self.validate_check_in()?;
        self.validate_detail()?;
        Ok(())
    }

    fn validate_attachments(&self) -> Result<(), DomainError> {
        if self.attachments.len() > MAX_ATTACHMENTS {
            return Err(DomainError::InvalidAgendaExtras("attachments 数量超过上限"));
        }
        let mut seen: Vec<&str> = Vec::with_capacity(self.attachments.len());
        for attachment in &self.attachments {
            if attachment.id.trim().is_empty() || attachment.id.len() > 64 {
                return Err(DomainError::InvalidAgendaExtras(
                    "attachment.id 不能为空且不超过 64 字节",
                ));
            }
            // 同一条日程里 id 重复会让「删掉第二个附件」删掉第一个：列表按下标渲染，
            // 而写回是按 id 的，两个 id 相同的项无法区分。
            if seen.contains(&attachment.id.as_str()) {
                return Err(DomainError::InvalidAgendaExtras(
                    "attachment.id 在同一条日程内不能重复",
                ));
            }
            seen.push(&attachment.id);
            let name = attachment.name.trim();
            if name.is_empty() || name.chars().count() > 120 {
                return Err(DomainError::InvalidAgendaExtras(
                    "attachment.name 不能为空且不超过 120 字符",
                ));
            }
            if attachment.uri.trim().is_empty() || attachment.uri.len() > 2048 {
                return Err(DomainError::InvalidAgendaExtras(
                    "attachment.uri 不能为空且不超过 2048 字节",
                ));
            }
            if let Some(mime) = &attachment.mime
                && (mime.trim().is_empty() || mime.len() > 120)
            {
                return Err(DomainError::InvalidAgendaExtras(
                    "attachment.mime 不能为空且不超过 120 字节",
                ));
            }
        }
        Ok(())
    }

    fn validate_check_in(&self) -> Result<(), DomainError> {
        let Some(check_in) = self.check_in else {
            return Ok(());
        };
        // `need = 0` 会让「达成目标」永远成立（`count >= 0`），打卡卡片一打开就是
        // 已完成状态。它不是一个合法的目标，直接拒绝而不是悄悄抬到 1。
        if check_in.need == 0 || check_in.need > MAX_CHECKIN_COUNT {
            return Err(DomainError::InvalidAgendaExtras(
                "check_in.need 必须在 1..=999",
            ));
        }
        if check_in.count > MAX_CHECKIN_COUNT {
            return Err(DomainError::InvalidAgendaExtras(
                "check_in.count 不能超过 999",
            ));
        }
        Ok(())
    }

    fn validate_detail(&self) -> Result<(), DomainError> {
        let Some(detail) = &self.detail else {
            return Ok(());
        };
        if detail.fields.len() > MAX_DETAIL_FIELDS {
            return Err(DomainError::InvalidAgendaExtras(
                "detail.fields 数量超过上限",
            ));
        }
        for field in &detail.fields {
            if field.key.trim().is_empty() || field.key.len() > 96 {
                return Err(DomainError::InvalidAgendaExtras(
                    "detail.fields[].key 不能为空且不超过 96 字节",
                ));
            }
            if field.label.chars().count() > 40 {
                return Err(DomainError::InvalidAgendaExtras(
                    "detail.fields[].label 不超过 40 字符",
                ));
            }
            if field.value.chars().count() > 500 {
                return Err(DomainError::InvalidAgendaExtras(
                    "detail.fields[].value 不超过 500 字符",
                ));
            }
        }
        if detail.links.len() > MAX_DETAIL_LINKS {
            return Err(DomainError::InvalidAgendaExtras(
                "detail.links 数量超过上限",
            ));
        }
        for link in &detail.links {
            if link.label.trim().is_empty() || link.label.chars().count() > 40 {
                return Err(DomainError::InvalidAgendaExtras(
                    "detail.links[].label 不能为空且不超过 40 字符",
                ));
            }
            if link.route.trim().is_empty() || link.route.len() > 512 {
                return Err(DomainError::InvalidAgendaExtras(
                    "detail.links[].route 不能为空且不超过 512 字节",
                ));
            }
        }
        if let Some(summary) = &detail.summary
            && summary.chars().count() > 200
        {
            return Err(DomainError::InvalidAgendaExtras(
                "detail.summary 不超过 200 字符",
            ));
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
            location: Some("三教 304".to_owned()),
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            sync_mode: None,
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

    #[test]
    fn detail_slots_round_trip_and_stay_absent_when_empty() {
        let a = item();
        let json = serde_json::to_string(&a).unwrap();
        // 没有插槽内容的条目不该多出四个 null/空数组键：老事件的载荷形状保持不变。
        for key in [
            "\"detail\"",
            "\"attachments\"",
            "\"check_in\"",
            "\"sync_mode\"",
        ] {
            assert!(!json.contains(key), "{key} 不该出现在 {json}");
        }

        let mut with_slots = item();
        with_slots.location = Some("三教 304".to_owned());
        with_slots.attachments = vec![AgendaAttachment {
            id: "a1".to_owned(),
            name: "讲义.pdf".to_owned(),
            mime: Some("application/pdf".to_owned()),
            size_bytes: Some(2048),
            uri: "https://example.com/handout.pdf".to_owned(),
        }];
        with_slots.check_in = Some(AgendaCheckIn {
            count: 2,
            need: 3,
            last_completed_at: Some(Timestamp::from_millis(1_767_546_000_000)),
        });
        with_slots.detail = Some(AgendaDetail {
            summary: Some("第 7–8 周".to_owned()),
            fields: vec![AgendaDetailField {
                key: "teacher".to_owned(),
                label: "教师".to_owned(),
                value: "王老师".to_owned(),
                tone: None,
            }],
            links: vec![AgendaDetailLink {
                label: "在课表里打开".to_owned(),
                route: "/timetable/course/42".to_owned(),
            }],
        });
        with_slots.sync_mode = Some(AgendaSyncMode::Shared);
        with_slots.validate().unwrap();

        let json = serde_json::to_string(&with_slots).unwrap();
        let back: AgendaItem = serde_json::from_str(&json).unwrap();
        assert_eq!(back, with_slots);
    }

    #[test]
    fn validate_rejects_out_of_range_extras() {
        let mut empty_attachment_name = item();
        empty_attachment_name.attachments = vec![AgendaAttachment {
            id: "a1".to_owned(),
            name: "   ".to_owned(),
            mime: None,
            size_bytes: None,
            uri: "https://example.com/x".to_owned(),
        }];
        assert!(matches!(
            empty_attachment_name.validate(),
            Err(DomainError::InvalidAgendaExtras(_))
        ));

        let mut duplicate_attachment = item();
        duplicate_attachment.attachments = vec![
            AgendaAttachment {
                id: "same".to_owned(),
                name: "一".to_owned(),
                mime: None,
                size_bytes: None,
                uri: "https://example.com/1".to_owned(),
            },
            AgendaAttachment {
                id: "same".to_owned(),
                name: "二".to_owned(),
                mime: None,
                size_bytes: None,
                uri: "https://example.com/2".to_owned(),
            },
        ];
        assert!(duplicate_attachment.validate().is_err());

        let mut zero_need = item();
        zero_need.check_in = Some(AgendaCheckIn {
            count: 0,
            need: 0,
            last_completed_at: None,
        });
        // `need = 0` 会让「达成目标」永远成立，必须拒绝而不是悄悄抬到 1。
        assert!(zero_need.validate().is_err());

        let mut too_many_fields = item();
        too_many_fields.detail = Some(AgendaDetail {
            summary: None,
            fields: (0..=MAX_DETAIL_FIELDS)
                .map(|index| AgendaDetailField {
                    key: format!("k{index}"),
                    label: "字段".to_owned(),
                    value: "值".to_owned(),
                    tone: None,
                })
                .collect(),
            links: Vec::new(),
        });
        assert!(too_many_fields.validate().is_err());
    }

    #[test]
    fn sync_mode_is_derived_from_source_when_absent() {
        let mut manual = item();
        manual.source_plugin = PluginId::parse("rein.manual").unwrap();
        manual.sync_mode = None;
        assert_eq!(manual.effective_sync_mode(), AgendaSyncMode::Local);
        assert!(manual.business_fields_writable());
        assert!(manual.annotations_writable());

        // v2 迁入 / 课表投影：业务字段归插件，备注与打卡仍可在壳里改。
        let mut course = item();
        course.source_plugin = PluginId::parse("v2.campus").unwrap();
        course.sync_mode = None;
        assert_eq!(course.effective_sync_mode(), AgendaSyncMode::Shared);
        assert!(!course.business_fields_writable());
        assert!(course.annotations_writable());

        // 插件显式声明只读：连备注都不给壳改。
        let mut owned = item();
        owned.sync_mode = Some(AgendaSyncMode::Plugin);
        assert!(!owned.business_fields_writable());
        assert!(!owned.annotations_writable());
    }

    #[test]
    fn check_in_done_compares_count_with_need() {
        assert!(
            !AgendaCheckIn {
                count: 2,
                need: 3,
                last_completed_at: None
            }
            .is_done()
        );
        assert!(
            AgendaCheckIn {
                count: 3,
                need: 3,
                last_completed_at: None
            }
            .is_done()
        );
    }
}
