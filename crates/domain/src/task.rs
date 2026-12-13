//! 任务实体与其日程投影。
//!
//! 任务是用户视角的“要做的事”，它自己**不占时间轴**：只有带截止时间、且未被取消的
//! 任务才投影成 [`AgendaItem`]。这条边界来自规范 3.3——“日程只存展示和调度所需的
//! 投影”，因此任务系统可以独立演进（清单、看板、项目归类、来源插件同步），而调度
//! 服务只消费投影，不需要理解任务的全部业务语义。
//!
//! 另一条边界是**不读系统时钟**：`transition` / `is_overdue` 都要求调用方显式传入
//! `now`，这样单测与回放（审计日志重放）都能得到完全相同的结果。

use serde::{Deserialize, Serialize};

use crate::agenda::{AgendaItem, AgendaStatus, Priority, ProjectionKey};
use crate::error::DomainError;
use crate::ids::{AccountId, EntityId, PluginId};
use crate::time::Timestamp;

/// 任务标题的最大字符数（按 `char` 计，不是字节，避免中文被字节长度误伤）。
pub const MAX_TITLE_CHARS: usize = 200;

/// 预估耗时下限：1 分钟。更短的时间片在日程上无法稳定排布，也说明这个“任务”应该
/// 拆得更细或改成清单项。
pub const MIN_ESTIMATE_MS: i64 = 60_000;

/// 预估耗时上限：8 小时。超过一个工作日的“任务”无法作为单个可排程单元，应当拆成
/// 多个子任务，否则自动排程永远找不到足够长的空档。
pub const MAX_ESTIMATE_MS: i64 = 8 * 3_600_000;

/// 没有预估耗时时，投影默认占用 30 分钟。
///
/// 投影必须保持 `end_at_utc > start_at_utc`（见 `AgendaItem::validate`），所以不能
/// 生成零长度条目；30 分钟是“一个可被移动的最小会议块”，也是用户心智里最小的工作单元。
pub const DEFAULT_ESTIMATE_MS: i64 = 30 * 60_000;

/// 任务投影使用的来源插件标识。
///
/// `PluginId::parse` 要求反向域名形状：至少两段、每段 1..=32 字节、只允许小写字母、
/// 数字与 `-`。点号正是分段分隔符，因此 `rein.task` 完全合法，不需要退化成下划线
/// 写法（`rein_task` 会因为缺少分隔点而被判为非法）。
pub const TASK_PLUGIN_ID: &str = "rein.task";

/// 任务状态。
///
/// `Done` 与 `Cancelled` 都是终态：已结束的事情不能再“复活”，否则审计与同步会看到
/// 一个来回摆动的状态文档。要重新开始请新建任务，保留历史。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Todo,
    InProgress,
    Done,
    Cancelled,
}

impl TaskStatus {
    /// 稳定字符串表示，用于审计日志与 `DomainError::InvalidTransition`。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::InProgress => "in_progress",
            Self::Done => "done",
            Self::Cancelled => "cancelled",
        }
    }

    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Cancelled)
    }

    /// 状态机：`Todo <-> InProgress`，两者都能进入终态，终态不可回退。
    ///
    /// 同状态迁移（`Todo -> Todo`）也视为非法：重复应用同一命令说明上游没有做去重，
    /// 静默接受会掩盖 bug 并让 `revision` 无意义地自增。
    #[must_use]
    pub const fn can_transition_to(self, next: Self) -> bool {
        match (self, next) {
            (Self::Todo, Self::InProgress | Self::Done | Self::Cancelled) => true,
            (Self::InProgress, Self::Todo | Self::Done | Self::Cancelled) => true,
            // 终态不可回退；同状态迁移也不接受（见上）。
            _ => false,
        }
    }
}

/// 任务实体。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Task {
    pub id: EntityId,
    pub account_id: AccountId,
    pub title: String,
    pub notes: Option<String>,
    pub status: TaskStatus,
    pub priority: Priority,
    pub due_at: Option<Timestamp>,
    pub estimated_ms: Option<i64>,
    pub project: Option<String>,
    /// 来源插件；与 `source_entity_id` 成对出现，用于幂等回写与删除联动。
    pub source_plugin: Option<PluginId>,
    pub source_entity_id: Option<String>,
    /// 服务端权威 revision；客户端不得伪造递增值。
    pub revision: u64,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

impl Task {
    /// 结构校验。语义问题（是否需要提醒、是否与他人日程冲突）不属于本函数。
    pub fn validate(&self) -> Result<(), DomainError> {
        let title_chars = self.title.trim().chars().count();
        if title_chars == 0 {
            return Err(DomainError::EmptyTitle);
        }
        if title_chars > MAX_TITLE_CHARS {
            return Err(DomainError::InvalidId {
                kind: "task_title",
                value: format!("标题最多 {MAX_TITLE_CHARS} 个字符，实际 {title_chars}"),
            });
        }
        if let Some(estimate) = self.estimated_ms
            && !(MIN_ESTIMATE_MS..=MAX_ESTIMATE_MS).contains(&estimate)
        {
            return Err(DomainError::InvalidInterval {
                reason: "estimated_ms 必须在 60_000..=28_800_000 毫秒",
            });
        }
        // 投影区间必须可算：截止时间减去预估值（或默认值）既不能溢出 i64，
        // 也必须保持正长度。提前在这里失败，比在投影时返回一个坏 `AgendaItem` 更好。
        let _ = self.projection_bounds()?;
        if self.updated_at < self.created_at {
            return Err(DomainError::InvalidInterval {
                reason: "updated_at 不能早于 created_at",
            });
        }
        match (&self.source_plugin, &self.source_entity_id) {
            (None, None) => {}
            (Some(_), Some(entity_id)) => {
                let trimmed = entity_id.trim();
                if trimmed.is_empty() || trimmed.chars().count() > MAX_TITLE_CHARS {
                    return Err(DomainError::InvalidId {
                        kind: "task_source_entity",
                        value: entity_id.chars().take(48).collect(),
                    });
                }
            }
            // 只有一半的来源信息会让幂等回写失效：不知道该更新谁，也不知道是谁创建的。
            _ => {
                return Err(DomainError::InvalidId {
                    kind: "task_source",
                    value: "source_plugin 与 source_entity_id 必须同时存在或同时为空".to_owned(),
                });
            }
        }
        Ok(())
    }

    /// 应用一次状态迁移。合法时更新状态、`updated_at` 与 `revision`。
    ///
    /// `now` 早于 `created_at` 会被拒绝：那意味着调用方时钟错乱或重放了旧命令，
    /// 静默写入会让 `updated_at >= created_at` 这个不变量被破坏。
    pub fn transition(&mut self, next: TaskStatus, now: Timestamp) -> Result<(), DomainError> {
        if !self.status.can_transition_to(next) {
            return Err(DomainError::InvalidTransition {
                from: self.status.as_str().to_owned(),
                to: next.as_str().to_owned(),
            });
        }
        if now < self.created_at {
            return Err(DomainError::InvalidInterval {
                reason: "状态迁移时间不能早于 created_at",
            });
        }
        self.status = next;
        self.updated_at = now;
        self.revision = self.revision.saturating_add(1);
        Ok(())
    }

    /// 是否已经过期。终态任务不再算过期：已完成的任务迟做不算违约，取消的更不算。
    #[must_use]
    pub fn is_overdue(&self, now: Timestamp) -> bool {
        if self.status.is_terminal() {
            return false;
        }
        self.due_at.is_some_and(|due| now > due)
    }

    /// 投影时间窗 `[start, end)`，`end` 恒为截止时间。
    ///
    /// 没有截止时间的任务返回 `Ok(None)`：日程只存“可展示、可调度”的东西，
    /// 一个没有时间点的任务放进时间轴只会制造噪音。
    fn projection_bounds(&self) -> Result<Option<(Timestamp, Timestamp)>, DomainError> {
        let Some(due_at) = self.due_at else {
            return Ok(None);
        };
        let span = self.estimated_ms.unwrap_or(DEFAULT_ESTIMATE_MS);
        // 用 `checked_sub` 而不是 `checked_add_millis(-span)`：`estimated_ms` 可能是
        // `i64::MIN`（未经 validate 的输入），取负会溢出 panic。
        let start_millis = due_at
            .as_millis()
            .checked_sub(span)
            .ok_or(DomainError::Overflow("task_due_at"))?;
        Ok(Some((Timestamp::from_millis(start_millis), due_at)))
    }

    /// 生成日程投影。
    ///
    /// - `Cancelled` 返回 `Ok(None)`：取消的任务不该占据时间轴，也不该参与冲突检测；
    /// - 无截止时间返回 `Ok(None)`；
    /// - 其余情况生成 `Confirmed` 投影，`start = due_at - 预估耗时`，`end = due_at`。
    ///
    /// 投影是**纯函数**：同一任务在同一时刻永远产出同一条投影，`revision` 直接沿用
    /// 任务的 revision，调用方据此判断是否需要覆盖。
    pub fn to_agenda_projection(&self) -> Result<Option<AgendaItem>, DomainError> {
        if self.status == TaskStatus::Cancelled {
            return Ok(None);
        }
        let Some((start_at_utc, end_at_utc)) = self.projection_bounds()? else {
            return Ok(None);
        };
        let source_plugin = match &self.source_plugin {
            Some(plugin) => plugin.clone(),
            None => PluginId::parse(TASK_PLUGIN_ID)?,
        };
        let item = AgendaItem {
            id: self.id,
            account_id: self.account_id,
            source_plugin,
            // 投影键必须指向本任务本身：`Task::projection_key` 反过来也依赖这条规则。
            //
            // 但“指向同一个实体”并不等于“键不变”：投影键的最后一段是
            // `occurrence_key`，它包含 `start_at_utc`。任务改期（改 `due_at` 或
            // `estimated_ms`）会换出一个全新的键，重复投影**不会**命中同一个键，
            // 旧行必须由存储层按 `tasks.last_projection_key` 显式删除。
            source_entity_id: self.id.to_string(),
            series_id: None,
            title: self.title.clone(),
            start_at_utc,
            end_at_utc,
            time_zone: None,
            all_day: false,
            recurrence: None,
            status: AgendaStatus::Confirmed,
            priority: self.priority,
            action_route: Some(format!("/task/{}", self.id)),
            // 任务目前没有正文；留 None 而不是空串，让「没有备注」与「备注为空」保持同一含义。
            note: None,
            related_item_id: None,
            // 任务不是训练记录：没有组级明细可放，留 `None` 而不是空数组。
            workout: None,
            // 任务没有位置、附件、打卡与插件详情插槽；这些字段留给真正需要的来源。
            location: None,
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            // 业务字段归任务插件：壳改了会被下一次投影覆盖（缺省即 `shared`）。
            sync_mode: None,
            revision: self.revision,
        };
        // 投影是跨层数据：一旦这里算出非法条目，下游（存储、同步、渲染）都会带着
        // 坏数据跑，所以宁可在这里失败。
        item.validate()?;
        Ok(Some(item))
    }

    /// 任务投影的唯一键；不可投影时返回 `Ok(None)`。
    ///
    /// # 改期会换键，不能靠幂等覆盖
    ///
    /// 投影键是 `source_plugin + source_entity_id + occurrence_key`，而
    /// [`AgendaItem::occurrence_key`] 含 `start_at_utc`。对任务投影来说
    /// `start_at_utc = due_at - estimated_ms`，于是**改期（改 `due_at` 或
    /// `estimated_ms`）会生成一个全新的键**。
    ///
    /// 这与 [`crate::agenda`] 模块文档里“同一实体重复投影必须幂等覆盖”的说法只对
    /// “同一 occurrence 重复写入”成立。如果存储层把任务投影当成幂等覆盖：
    /// - 新键对应的行会被写入，但旧键对应的旧行因为键不同而不会被
    ///   `ON CONFLICT (account_id, id)` 命中删除，时间轴上会同时出现两条本该是
    ///   同一件事的条目；
    /// - 冲突检测与自动排程会把旧时段当成仍然被占用，用户看到“改期失败”。
    ///
    /// 因此存储层必须把上一次写入的键记在 `tasks.last_projection_key`，每次写投影前
    /// 先按旧键删除旧行，再写新行（见 `TaskRepository::upsert_task_with_projection`）；
    /// 取消或无截止时间时同样按旧键删除，不能只把任务状态改掉就收工。
    pub fn projection_key(&self) -> Result<Option<ProjectionKey>, DomainError> {
        Ok(self
            .to_agenda_projection()?
            .map(|item| item.projection_key()))
    }

    /// “同源投影”定位键：`(来源插件, 任务 id)`，**不含** `occurrence_key`。
    ///
    /// 与 [`Task::projection_key`] 的分工：
    /// - `projection_key` 唯一确定**一次 occurrence**，改期就换值，用于“这一条投影
    ///   该不该覆盖”；
    /// - `projection_owner_key` 唯一确定**一条任务的投影来源**，改期不变，用于
    ///   “这个来源历史上写出过哪些行、哪些属于遗留的孤儿投影”。
    ///
    /// 存储层在 `last_projection_key` 为空（旧版本导入、投影行被别的路径写坏）时用
    /// 它兜底清理，否则那些行既不会被新键覆盖，也没有旧键可查，会永远留在时间轴上。
    ///
    /// 实体段固定取任务自己的 `id`：[`Task::to_agenda_projection`] 永远把
    /// `AgendaItem::source_entity_id` 设成 `id.to_string()`（一条任务只投影成一个实体）。
    /// `Task::source_entity_id` 是**来源插件侧**的实体标识，属于回写身份，不参与投影键。
    pub fn projection_owner_key(&self) -> Result<(PluginId, String), DomainError> {
        let plugin = match &self.source_plugin {
            Some(plugin) => plugin.clone(),
            // 无来源插件时投影回退到内置的 `rein.task`，与 `to_agenda_projection` 一致。
            None => PluginId::parse(TASK_PLUGIN_ID)?,
        };
        Ok((plugin, self.id.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task() -> Task {
        Task {
            id: EntityId::new(),
            account_id: AccountId::new(),
            title: "写周报".to_owned(),
            notes: None,
            status: TaskStatus::Todo,
            priority: Priority::Normal,
            due_at: Some(Timestamp::from_millis(1_767_603_600_000)),
            estimated_ms: Some(45 * 60_000),
            project: Some("工作".to_owned()),
            source_plugin: None,
            source_entity_id: None,
            revision: 1,
            created_at: Timestamp::from_millis(1_767_600_000_000),
            updated_at: Timestamp::from_millis(1_767_600_000_000),
        }
    }

    #[test]
    fn validate_accepts_well_formed_task() {
        assert!(task().validate().is_ok());
    }

    #[test]
    fn validate_rejects_empty_and_overlong_titles() {
        let mut empty = task();
        empty.title = "   ".to_owned();
        assert!(matches!(empty.validate(), Err(DomainError::EmptyTitle)));

        let mut at_limit = task();
        at_limit.title = "任".repeat(MAX_TITLE_CHARS);
        assert!(at_limit.validate().is_ok(), "恰好上限应允许");

        let mut over = task();
        over.title = "任".repeat(MAX_TITLE_CHARS + 1);
        assert!(matches!(
            over.validate(),
            Err(DomainError::InvalidId {
                kind: "task_title",
                ..
            })
        ));
    }

    #[test]
    fn validate_rejects_estimate_outside_bounds() {
        for bad in [MIN_ESTIMATE_MS - 1, MAX_ESTIMATE_MS + 1] {
            let mut t = task();
            t.estimated_ms = Some(bad);
            assert!(
                matches!(t.validate(), Err(DomainError::InvalidInterval { .. })),
                "estimated_ms={bad} 应被拒绝"
            );
        }
        let mut ok = task();
        ok.estimated_ms = Some(MAX_ESTIMATE_MS);
        assert!(ok.validate().is_ok());
        ok.estimated_ms = Some(MIN_ESTIMATE_MS);
        assert!(ok.validate().is_ok());
    }

    #[test]
    fn validate_rejects_reversed_timestamps() {
        let mut t = task();
        t.updated_at = Timestamp::from_millis(t.created_at.as_millis() - 1);
        assert!(matches!(
            t.validate(),
            Err(DomainError::InvalidInterval { .. })
        ));
    }

    #[test]
    fn validate_requires_complete_source_pair() {
        let mut only_entity = task();
        only_entity.source_entity_id = Some("course-42".to_owned());
        assert!(matches!(
            only_entity.validate(),
            Err(DomainError::InvalidId {
                kind: "task_source",
                ..
            })
        ));

        let mut only_plugin = task();
        only_plugin.source_plugin = Some(PluginId::parse("rein.timetable").unwrap());
        assert!(matches!(
            only_plugin.validate(),
            Err(DomainError::InvalidId {
                kind: "task_source",
                ..
            })
        ));

        let mut pair = task();
        pair.source_plugin = Some(PluginId::parse("rein.timetable").unwrap());
        pair.source_entity_id = Some("course-42".to_owned());
        assert!(pair.validate().is_ok());

        let mut blank_entity = task();
        blank_entity.source_plugin = Some(PluginId::parse("rein.timetable").unwrap());
        blank_entity.source_entity_id = Some(" ".to_owned());
        assert!(matches!(
            blank_entity.validate(),
            Err(DomainError::InvalidId {
                kind: "task_source_entity",
                ..
            })
        ));
    }

    #[test]
    fn validate_detects_due_at_underflow() {
        let mut t = task();
        t.due_at = Some(Timestamp::from_millis(i64::MIN + 1_000));
        t.estimated_ms = Some(MAX_ESTIMATE_MS);
        assert!(matches!(t.validate(), Err(DomainError::Overflow(_))));
    }

    #[test]
    fn transitions_follow_the_state_machine() {
        assert!(TaskStatus::Todo.can_transition_to(TaskStatus::InProgress));
        assert!(TaskStatus::Todo.can_transition_to(TaskStatus::Done));
        assert!(TaskStatus::Todo.can_transition_to(TaskStatus::Cancelled));
        assert!(TaskStatus::InProgress.can_transition_to(TaskStatus::Todo));
        assert!(TaskStatus::InProgress.can_transition_to(TaskStatus::Done));
        assert!(!TaskStatus::Todo.can_transition_to(TaskStatus::Todo));
        assert!(!TaskStatus::InProgress.can_transition_to(TaskStatus::InProgress));
        assert!(TaskStatus::Done.is_terminal());
        assert!(TaskStatus::Cancelled.is_terminal());
        assert!(!TaskStatus::Todo.is_terminal());
        assert!(!TaskStatus::InProgress.is_terminal());
    }

    #[test]
    fn transition_updates_status_time_and_revision() {
        let mut t = task();
        let now = Timestamp::from_millis(t.created_at.as_millis() + 60_000);
        t.transition(TaskStatus::InProgress, now).unwrap();
        assert_eq!(t.status, TaskStatus::InProgress);
        assert_eq!(t.updated_at, now);
        assert_eq!(t.revision, 2);
        assert!(t.validate().is_ok());

        t.transition(TaskStatus::Done, now).unwrap();
        assert_eq!(t.revision, 3);
        assert!(t.validate().is_ok());
    }

    #[test]
    fn terminal_states_reject_every_transition() {
        for terminal in [TaskStatus::Done, TaskStatus::Cancelled] {
            for next in [
                TaskStatus::Todo,
                TaskStatus::InProgress,
                TaskStatus::Done,
                TaskStatus::Cancelled,
            ] {
                let mut t = task();
                t.status = terminal;
                let now = Timestamp::from_millis(t.created_at.as_millis() + 1);
                let err = t.transition(next, now).unwrap_err();
                assert_eq!(
                    err,
                    DomainError::InvalidTransition {
                        from: terminal.as_str().to_owned(),
                        to: next.as_str().to_owned(),
                    }
                );
                assert_eq!(t.status, terminal, "非法迁移不得改变状态");
                assert_eq!(t.revision, 1, "非法迁移不得自增 revision");
            }
        }
    }

    #[test]
    fn transition_rejects_time_before_creation() {
        let mut t = task();
        let before = Timestamp::from_millis(t.created_at.as_millis() - 1);
        assert!(matches!(
            t.transition(TaskStatus::InProgress, before),
            Err(DomainError::InvalidInterval { .. })
        ));
        assert_eq!(t.status, TaskStatus::Todo);
    }

    #[test]
    fn projection_uses_due_at_and_estimate() {
        let t = task();
        let item = t.to_agenda_projection().unwrap().expect("应生成投影");
        assert_eq!(item.id, t.id);
        assert_eq!(item.account_id, t.account_id);
        assert_eq!(item.source_plugin.as_str(), TASK_PLUGIN_ID);
        assert_eq!(item.source_entity_id, t.id.to_string());
        assert_eq!(item.series_id, None);
        assert_eq!(item.title, t.title);
        assert_eq!(item.end_at_utc, t.due_at.unwrap());
        assert_eq!(
            item.start_at_utc,
            t.due_at.unwrap().checked_add_millis(-45 * 60_000).unwrap()
        );
        assert!(!item.all_day);
        assert_eq!(item.status, AgendaStatus::Confirmed);
        assert_eq!(item.priority, t.priority);
        assert_eq!(item.action_route, Some(format!("/task/{}", t.id)));
        assert_eq!(item.revision, t.revision);
        item.validate().expect("投影必须通过 AgendaItem 校验");
    }

    #[test]
    fn projection_falls_back_to_default_estimate() {
        let mut t = task();
        t.estimated_ms = None;
        let item = t.to_agenda_projection().unwrap().unwrap();
        assert_eq!(
            item.end_at_utc.as_millis() - item.start_at_utc.as_millis(),
            DEFAULT_ESTIMATE_MS
        );
        item.validate().unwrap();
    }

    #[test]
    fn cancelled_and_undated_tasks_do_not_project() {
        let mut cancelled = task();
        cancelled
            .transition(TaskStatus::Cancelled, cancelled.created_at)
            .unwrap();
        assert_eq!(cancelled.to_agenda_projection().unwrap(), None);
        assert_eq!(cancelled.projection_key().unwrap(), None);

        let mut undated = task();
        undated.due_at = None;
        assert_eq!(undated.to_agenda_projection().unwrap(), None);
        assert_eq!(undated.projection_key().unwrap(), None);
    }

    #[test]
    fn projection_key_matches_generated_projection() {
        let t = task();
        let item = t.to_agenda_projection().unwrap().unwrap();
        assert_eq!(t.projection_key().unwrap(), Some(item.projection_key()));
    }

    #[test]
    fn owner_key_survives_reschedule_while_projection_key_changes() {
        let mut t = task();
        let owner = t.projection_owner_key().unwrap();
        assert_eq!(owner.0.as_str(), TASK_PLUGIN_ID);
        assert_eq!(owner.1, t.id.to_string());

        let before = t.projection_key().unwrap();
        // 只改期：occurrence 段变化 → 投影键换新，但来源键不变。
        t.due_at = Some(Timestamp::from_millis(
            t.due_at.unwrap().as_millis() + 3_600_000,
        ));
        let after = t.projection_key().unwrap();
        assert_ne!(before, after, "改期必须换键");
        assert_eq!(t.projection_owner_key().unwrap(), owner);

        // 有来源插件时投影与来源键都跟随来源插件，实体段仍是任务 id。
        t.source_plugin = Some(PluginId::parse("rein.timetable").unwrap());
        t.source_entity_id = Some("course-42".to_owned());
        let sourced = t.projection_owner_key().unwrap();
        assert_eq!(sourced.0.as_str(), "rein.timetable");
        assert_eq!(sourced.1, t.id.to_string());
        assert_eq!(
            t.projection_key().unwrap().unwrap().plugin.as_str(),
            "rein.timetable"
        );
    }

    #[test]
    fn overdue_ignores_terminal_tasks() {
        let t = task();
        let due = t.due_at.unwrap();
        assert!(!t.is_overdue(due), "恰好到点不算过期");
        assert!(t.is_overdue(Timestamp::from_millis(due.as_millis() + 1)));

        let mut done = task();
        done.status = TaskStatus::Done;
        assert!(!done.is_overdue(Timestamp::from_millis(due.as_millis() + 86_400_000)));

        let mut undated = task();
        undated.due_at = None;
        assert!(!undated.is_overdue(Timestamp::from_millis(i64::MAX)));
    }
}
