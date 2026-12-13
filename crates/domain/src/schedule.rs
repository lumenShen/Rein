//! 调度服务：冲突检测、自由/忙碌、提醒与可解释的自动排程。
//!
//! 这一层只处理 **UTC 毫秒轴上已展开的投影**（[`AgendaItem`]），因此是纯函数集合：
//! 不读系统时钟、不访问时区数据库、不改写输入。时区展开（“每天本地 09:00 提醒”）
//! 属于 tz 层：它把本地规则展开成 UTC 毫秒后再调用本层，本层从不做本地时间换算，
//! 否则夏令时与跨时区会悄悄产生错误结果。
//!
//! 自动排程只产出**建议**（[`AutoScheduleSuggestion`]）：可解释、可撤销、不改输入。
//! 应用建议是应用服务与审计层的职责（见规范 3.3“任何自动排程都可以撤销”）。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::agenda::{AgendaItem, AgendaStatus, Priority, ProjectionKey};
use crate::error::DomainError;
use crate::ids::EntityId;
use crate::time::Timestamp;

/// 自动排程的最小排程粒度。`slot_ms` 小于它时按它处理，避免把条目塞进无法对齐的碎缝。
const MIN_SLOT_MS: i64 = 60_000;

/// 半开时间区间 `[start, end)`。
///
/// 用半开区间是因为相邻不算冲突：09:00–10:00 与 10:00–11:00 连续排布是正常日程，
/// 若用闭区间就会把每一对首尾相接的条目都判成冲突。
///
/// 字段公开是为了让调用方可直接模式匹配与裁剪，但**构造必须走 [`TimeInterval::new`]**
/// （或反序列化后调用 [`TimeInterval::validate`]），否则 `end > start` 不变量无法保证。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimeInterval {
    pub start: Timestamp,
    pub end: Timestamp,
}

impl TimeInterval {
    pub fn new(start: Timestamp, end: Timestamp) -> Result<Self, DomainError> {
        let interval = Self { start, end };
        interval.validate()?;
        Ok(interval)
    }

    /// 校验 `end > start`。零长度区间没有语义（既不是“占用 0 时间”，也无法在时间轴上
    /// 表达），因此和反向区间一样被拒绝。
    pub fn validate(&self) -> Result<(), DomainError> {
        if self.end <= self.start {
            return Err(DomainError::InvalidInterval {
                reason: "区间要求 end > start（半开区间 [start, end)）",
            });
        }
        Ok(())
    }

    /// 区间长度（毫秒）。用饱和减法，极端值不会 panic。
    #[must_use]
    pub fn duration_ms(&self) -> i64 {
        self.end.as_millis().saturating_sub(self.start.as_millis())
    }

    /// 半开区间相交判定：`a.start < b.end && b.start < a.end`。
    #[must_use]
    pub fn overlaps(&self, other: &Self) -> bool {
        self.start < other.end && other.start < self.end
    }

    /// 交集；不相交或只相接时返回 `None`。
    #[must_use]
    pub fn intersect(&self, other: &Self) -> Option<Self> {
        let start = self.start.max(other.start);
        let end = self.end.min(other.end);
        (start < end).then_some(Self { start, end })
    }
}

/// 一处时间重叠。`left` 是开始更早的一方，`right` 是开始更晚的一方。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conflict {
    pub left: EntityId,
    pub right: EntityId,
    pub overlap: TimeInterval,
}

/// 窗口内的忙碌块与互补的空闲块，均由窗口裁剪并合并后得到。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FreeBusy {
    pub window: TimeInterval,
    /// 已合并的忙碌块，按开始时间升序；首尾相接的块会被合并成一段。
    pub busy: Vec<TimeInterval>,
    /// 与 `busy` 互补的空闲块，按开始时间升序。
    pub free: Vec<TimeInterval>,
}

/// 提醒计划：某个条目应在哪些时刻触发提醒。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReminderPlan {
    pub item: EntityId,
    /// 触发时刻，按提前量降序（越早触发的越靠前）。
    pub fire_at: Vec<Timestamp>,
}

/// 自动排程建议里的移动原因。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveReason {
    /// 与 `other` 重叠，把本条目挪开以消除冲突。
    ResolveOverlap(EntityId),
    /// 填充空档。
    ///
    /// 当前策略只在冲突时移动条目，因此生产路径暂时不会产出该原因；它保留给后续
    /// “把待办塞进碎片时间”的填充策略，调用方需要能区分“挪走”与“填进来”。
    FillFreeSlot,
}

/// 一次建议中的移动。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleMove {
    pub item: EntityId,
    pub from: TimeInterval,
    pub to: TimeInterval,
    pub reason: MoveReason,
}

/// 可解释的自动排程建议。
///
/// `reversible` 恒为 `true`：本函数不改写输入，应用建议是另一个可审计的写操作，
/// 撤销只需按 `from` 移回。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoScheduleSuggestion {
    pub window: TimeInterval,
    pub moves: Vec<ScheduleMove>,
    /// 移动之后仍然存在的重叠（重新检测得到，而不是凭猜测）。
    pub unresolved: Vec<Conflict>,
    /// 一句中文说明：移动了什么、为什么、还剩多少问题。
    pub rationale: String,
    pub reversible: bool,
}

/// 检测时间轴上所有重叠。
///
/// 规则与理由：
/// - 忽略 `AgendaStatus::Cancelled`（不可见状态本来就不该占位）；
/// - **忽略全天事件**：`all_day` 没有精确的起止时刻，把它当成 24 小时忙碌会让当天所有
///   条目都变成冲突。全天事件需要单独的“全天提示”通道，而不是时间轴重叠检测；
/// - **相邻不算冲突**：半开区间 `[start, end)` 下 `a.end <= b.start` 即无重叠；
/// - **同一 `projection_key` 只算一条**：投影幂等键相同意味着那是同一业务实体的重复
///   投影，重复投影与自己重叠不是冲突；保留开始最早的一条作为代表，保证输出确定。
///
/// 输出按 `(left, right)` 排序（实体 ID 有序），同样的输入永远得到同样的顺序。
#[must_use]
pub fn detect_conflicts(items: &[AgendaItem]) -> Vec<Conflict> {
    let mut candidates: Vec<&AgendaItem> = items
        .iter()
        .filter(|item| {
            item.status.is_visible_on_timeline()
                && !item.all_day
                && item.end_at_utc > item.start_at_utc
        })
        .collect();
    candidates.sort_by_key(|item| (item.start_at_utc, item.end_at_utc, item.id));

    let mut seen: BTreeSet<ProjectionKey> = BTreeSet::new();
    candidates.retain(|item| seen.insert(projection_key_of(item)));

    let mut conflicts = Vec::new();
    for (index, left) in candidates.iter().enumerate() {
        for right in candidates.iter().skip(index + 1) {
            // 已按开始时间排序：后续条目只会更晚开始，一旦不相交就可以跳出。
            if right.start_at_utc >= left.end_at_utc {
                break;
            }
            let Some(overlap) = TimeInterval {
                start: left.start_at_utc,
                end: left.end_at_utc,
            }
            .intersect(&TimeInterval {
                start: right.start_at_utc,
                end: right.end_at_utc,
            }) else {
                continue;
            };
            conflicts.push(Conflict {
                left: left.id,
                right: right.id,
                overlap,
            });
        }
    }
    conflicts.sort_by_key(|conflict| (conflict.left, conflict.right));
    conflicts
}

impl FreeBusy {
    /// 计算窗口内的忙碌与空闲。
    ///
    /// 只统计“可见且非全天”的条目（与冲突检测保持一致，否则两套视图会互相矛盾），
    /// 先裁剪到窗口再合并重叠，最后取窗口内互补区间作为空闲。
    #[must_use]
    pub fn compute(items: &[AgendaItem], window: TimeInterval) -> Self {
        let clipped = items
            .iter()
            .filter(|item| item.status.is_visible_on_timeline() && !item.all_day)
            .filter_map(|item| {
                TimeInterval {
                    start: item.start_at_utc,
                    end: item.end_at_utc,
                }
                .intersect(&window)
            });
        let busy = merge_intervals(clipped.collect());
        let free = free_slots(window, &busy);
        Self { window, busy, free }
    }
}

impl ReminderPlan {
    /// 生成提醒时刻：`fire_at = start_at_utc - lead`，`lead` 为毫秒提前量。
    ///
    /// - 负提前量没有意义（“提前 -5 分钟”= 迟到通知），直接丢弃；
    /// - 去重后按提前量**降序**排列，于是 `fire_at` 天然升序，便于客户端按顺序调度；
    /// - 早于 `i64` 下界的时刻（`start - lead` 溢出）丢弃；
    /// - 只对可见状态生成：取消的条目不该再响铃。
    ///
    /// 这是纯计算，**不读系统时钟**；时区展开（“本地 09:00 提醒”）由 tz 层在调用前
    /// 完成，本层只认同 UTC 毫秒。
    #[must_use]
    pub fn plan(item: &AgendaItem, lead_times: &[i64]) -> Self {
        let mut fire_at = Vec::new();
        if item.status.is_visible_on_timeline() {
            let mut leads: Vec<i64> = lead_times
                .iter()
                .copied()
                .filter(|lead| *lead >= 0)
                .collect();
            leads.sort_unstable_by(|a, b| b.cmp(a));
            leads.dedup();
            let start_millis = item.start_at_utc.as_millis();
            for lead in leads {
                if let Some(millis) = start_millis.checked_sub(lead) {
                    fire_at.push(Timestamp::from_millis(millis));
                }
            }
        }
        Self {
            item: item.id,
            fire_at,
        }
    }
}

/// 生成可解释的自动排程建议。
///
/// 只有“可移动”条目参与：
/// - 状态为 `Proposed`（AI/插件创建、尚未确认），或优先级不高于 `Normal`；
/// - 非全天、非重复系列（重复系列移动一次会改掉整个系列的锚点，必须由用户显式操作）；
/// - 可见且区间非空。
///
/// 对每处冲突，优先移动**开始更晚**的一方：它是后插入的，挪动它对既有计划破坏最小。
/// 目标位置取窗口内第一个足以容纳该条目的空档（长度同时满足条目时长与 `slot_ms`
/// 粒度）。已经移动过的条目不会被再次移动，避免来回搬；冲突是否真的解决，最后用
/// 移动后的投影状态**重新检测**，因此 `unresolved` 是事实而不是推断。
///
/// 函数不修改 `items`（建议可撤销、可复算），同样的输入必然产出同样的输出。
#[must_use]
pub fn suggest_auto_schedule(
    items: &[AgendaItem],
    window: TimeInterval,
    slot_ms: i64,
) -> AutoScheduleSuggestion {
    let granularity = slot_ms.max(MIN_SLOT_MS);
    let movable: BTreeSet<EntityId> = items
        .iter()
        .filter(|item| is_movable(item))
        .map(|item| item.id)
        .collect();
    let by_id: BTreeMap<EntityId, &AgendaItem> = items.iter().map(|item| (item.id, item)).collect();

    let initial = detect_conflicts(items);
    // 保守的占用集合：条目的原位置在建议里仍然算被占用，不把“搬走腾出的空档”
    // 立刻再分配出去，否则多个建议会互相踩踏。
    let mut occupied = FreeBusy::compute(items, window).busy;
    let mut moved: BTreeSet<EntityId> = BTreeSet::new();
    let mut moves: Vec<ScheduleMove> = Vec::new();

    for conflict in &initial {
        let (Some(left), Some(right)) = (by_id.get(&conflict.left), by_id.get(&conflict.right))
        else {
            continue;
        };
        for candidate in [*right, *left] {
            if !movable.contains(&candidate.id) || moved.contains(&candidate.id) {
                continue;
            }
            let Some(from) = interval_of(candidate) else {
                continue;
            };
            let required = from.duration_ms().max(granularity);
            let Some(target) = first_fit(&occupied, window, required, from.duration_ms()) else {
                continue;
            };
            moves.push(ScheduleMove {
                item: candidate.id,
                from,
                to: target,
                reason: MoveReason::ResolveOverlap(conflict.other_side(candidate.id)),
            });
            occupied = merge_intervals(occupied.into_iter().chain([target]).collect());
            moved.insert(candidate.id);
            break;
        }
    }

    // 在“应用建议后”的投影状态上重新检测，`unresolved` 才是可信的。
    let mut projected: Vec<AgendaItem> = items.to_vec();
    for movement in &moves {
        if let Some(item) = projected.iter_mut().find(|item| item.id == movement.item) {
            item.start_at_utc = movement.to.start;
            item.end_at_utc = movement.to.end;
        }
    }
    let unresolved = detect_conflicts(&projected);

    let rationale = describe(&moves, &unresolved);
    AutoScheduleSuggestion {
        window,
        moves,
        unresolved,
        rationale,
        reversible: true,
    }
}

impl Conflict {
    /// 冲突的另一方。`id` 必须是一方，否则返回自身（调用方只在双方中查找，不依赖该兜底）。
    fn other_side(&self, id: EntityId) -> EntityId {
        if id == self.left {
            self.right
        } else {
            self.left
        }
    }
}

/// 可移动判定。见 [`suggest_auto_schedule`] 的说明。
fn is_movable(item: &AgendaItem) -> bool {
    item.status.is_visible_on_timeline()
        && !item.all_day
        && item.recurrence.is_none()
        && (item.status == AgendaStatus::Proposed || item.priority <= Priority::Normal)
        && item.end_at_utc > item.start_at_utc
}

fn interval_of(item: &AgendaItem) -> Option<TimeInterval> {
    TimeInterval::new(item.start_at_utc, item.end_at_utc).ok()
}

fn projection_key_of(item: &AgendaItem) -> ProjectionKey {
    item.projection_key()
}

/// 合并重叠或首尾相接的区间，输出按开始时间升序。
///
/// 首尾相接也合并：09:00–10:00 之后紧接 10:00–11:00，对“忙碌”而言是一段连续占用。
fn merge_intervals(mut intervals: Vec<TimeInterval>) -> Vec<TimeInterval> {
    intervals.sort_by_key(|interval| (interval.start, interval.end));
    let mut merged: Vec<TimeInterval> = Vec::with_capacity(intervals.len());
    for interval in intervals {
        if let Some(last) = merged.last_mut()
            && interval.start <= last.end
        {
            last.end = last.end.max(interval.end);
            continue;
        }
        merged.push(interval);
    }
    merged
}

/// 窗口内被 `busy` 占用之后的空闲块。`busy` 会先被裁剪与合并。
fn free_slots(window: TimeInterval, busy: &[TimeInterval]) -> Vec<TimeInterval> {
    let clipped: Vec<TimeInterval> = busy
        .iter()
        .filter_map(|interval| interval.intersect(&window))
        .collect();
    let merged = merge_intervals(clipped);
    let mut free = Vec::new();
    let mut cursor = window.start;
    for interval in &merged {
        if interval.start > cursor {
            free.push(TimeInterval {
                start: cursor,
                end: interval.start,
            });
        }
        cursor = cursor.max(interval.end);
    }
    if cursor < window.end {
        free.push(TimeInterval {
            start: cursor,
            end: window.end,
        });
    }
    free
}

/// 第一个长度 ≥ `required` 的空档，返回从空档起点开始、长度恰好等于 `item_ms` 的区间。
fn first_fit(
    occupied: &[TimeInterval],
    window: TimeInterval,
    required_ms: i64,
    item_ms: i64,
) -> Option<TimeInterval> {
    let gap = free_slots(window, occupied)
        .into_iter()
        .find(|gap| gap.duration_ms() >= required_ms)?;
    let end_millis = gap.start.as_millis().checked_add(item_ms)?;
    TimeInterval::new(gap.start, Timestamp::from_millis(end_millis)).ok()
}

/// 一句话说明。数字与时间点都来自计算结果，不写死文案里的数据。
fn describe(moves: &[ScheduleMove], unresolved: &[Conflict]) -> String {
    match (moves.is_empty(), unresolved.is_empty()) {
        (true, true) => "窗口内未发现冲突，排程保持不变".to_owned(),
        (true, false) => format!(
            "没有可安全移动的条目，{} 处冲突需要人工处理",
            unresolved.len()
        ),
        (false, _) => {
            let first = &moves[0];
            format!(
                "移动 {} 个可移动条目，首个落点为 UTC {}–{}，{} 处冲突仍待处理",
                moves.len(),
                utc_clock(first.to.start),
                utc_clock(first.to.end),
                unresolved.len()
            )
        }
    }
}

/// UTC 时分（`HH:MM`）。只做展示用；本层从不把 UTC 当作本地时间，
/// 因此文案里显式带上 `UTC` 前缀，避免用户误读。
fn utc_clock(ts: Timestamp) -> String {
    let minutes = ts.millis_of_day() / 60_000;
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::{AccountId, PluginId};

    /// 基准日 2026-01-05T00:00:00Z（UTC 午夜对齐，于是 `at(minutes)` 的分钟数
    /// 就是 UTC 时钟读数，断言里的时间点与放射出的文案可以直接对照）。
    const DAY: i64 = 20_458 * 86_400_000;

    fn at(minutes: i64) -> Timestamp {
        Timestamp::from_millis(DAY + minutes * 60_000)
    }

    fn iv(start_minutes: i64, end_minutes: i64) -> TimeInterval {
        TimeInterval::new(at(start_minutes), at(end_minutes)).unwrap()
    }

    fn agenda(id: EntityId, start_minutes: i64, end_minutes: i64) -> AgendaItem {
        AgendaItem {
            id,
            account_id: AccountId::new(),
            source_plugin: PluginId::parse("rein.test").unwrap(),
            source_entity_id: format!("entity-{id}"),
            series_id: None,
            title: "条目".to_owned(),
            start_at_utc: at(start_minutes),
            end_at_utc: at(end_minutes),
            time_zone: None,
            all_day: false,
            recurrence: None,
            status: AgendaStatus::Confirmed,
            priority: Priority::Normal,
            action_route: None,
            note: None,
            related_item_id: None,
            workout: None,
            location: None,
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            sync_mode: None,
            revision: 1,
        }
    }

    #[test]
    fn interval_requires_positive_length() {
        assert!(TimeInterval::new(at(0), at(60)).is_ok());
        assert!(matches!(
            TimeInterval::new(at(60), at(60)),
            Err(DomainError::InvalidInterval { .. })
        ));
        assert!(matches!(
            TimeInterval::new(at(60), at(0)),
            Err(DomainError::InvalidInterval { .. })
        ));
        assert_eq!(iv(0, 60).duration_ms(), 60 * 60_000);
    }

    #[test]
    fn adjacent_intervals_do_not_conflict() {
        let a = agenda(EntityId::new(), 9 * 60, 10 * 60);
        let b = agenda(EntityId::new(), 10 * 60, 11 * 60);
        assert!(detect_conflicts(&[a.clone(), b.clone()]).is_empty());
        // 反序传入也一样：检测内部会排序。
        assert!(detect_conflicts(&[b, a]).is_empty());
    }

    #[test]
    fn overlap_boundaries_are_exact() {
        let a = agenda(EntityId::new(), 9 * 60, 10 * 60);
        let b = agenda(EntityId::new(), 9 * 60 + 30, 10 * 60 + 30);
        let conflicts = detect_conflicts(&[a.clone(), b.clone()]);
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].left, a.id);
        assert_eq!(conflicts[0].right, b.id);
        assert_eq!(conflicts[0].overlap, iv(9 * 60 + 30, 10 * 60));

        // 完全包含也只算一处重叠，交叠区是较小方。
        let c = agenda(EntityId::new(), 9 * 60 + 10, 9 * 60 + 20);
        let nested = detect_conflicts(&[a, c.clone()]);
        assert_eq!(nested.len(), 1);
        assert_eq!(nested[0].overlap, iv(9 * 60 + 10, 9 * 60 + 20));
    }

    #[test]
    fn duplicate_projections_are_deduplicated() {
        let a = agenda(EntityId::new(), 9 * 60, 10 * 60);
        let mut duplicate = a.clone();
        duplicate.id = EntityId::new();
        duplicate.revision = 7;
        assert_eq!(
            a.projection_key(),
            duplicate.projection_key(),
            "前置条件：同源同起点即同投影键"
        );
        assert!(detect_conflicts(&[a, duplicate]).is_empty());
    }

    #[test]
    fn cancelled_and_all_day_items_are_ignored() {
        let base = agenda(EntityId::new(), 9 * 60, 10 * 60);

        let mut cancelled = agenda(EntityId::new(), 9 * 60 + 10, 9 * 60 + 20);
        cancelled.status = AgendaStatus::Cancelled;
        assert!(detect_conflicts(&[base.clone(), cancelled.clone()]).is_empty());

        let mut all_day = agenda(EntityId::new(), 0, 24 * 60);
        all_day.all_day = true;
        assert!(detect_conflicts(&[base, all_day.clone()]).is_empty());

        let empty = FreeBusy::compute(&[all_day], iv(0, 24 * 60));
        assert!(empty.busy.is_empty());
        assert_eq!(empty.free, vec![iv(0, 24 * 60)]);
    }

    #[test]
    fn free_busy_clips_and_merges() {
        let window = iv(9 * 60, 13 * 60);
        let items = vec![
            agenda(EntityId::new(), 8 * 60, 9 * 60 + 10), // 裁剪到 09:00
            agenda(EntityId::new(), 9 * 60 + 10, 10 * 60), // 与上一段首尾相接 → 合并
            agenda(EntityId::new(), 10 * 60, 11 * 60 + 30), // 继续相接 → 合并
            agenda(EntityId::new(), 12 * 60, 14 * 60),    // 裁剪到 13:00
            agenda(EntityId::new(), 7 * 60, 8 * 60),      // 完全在窗口外
        ];
        let free_busy = FreeBusy::compute(&items, window);
        assert_eq!(
            free_busy.busy,
            vec![iv(9 * 60, 11 * 60 + 30), iv(12 * 60, 13 * 60)]
        );
        assert_eq!(free_busy.free, vec![iv(11 * 60 + 30, 12 * 60)]);
        assert_eq!(free_busy.window, window);
    }

    #[test]
    fn free_busy_without_items_is_fully_free() {
        let window = iv(9 * 60, 18 * 60);
        let free_busy = FreeBusy::compute(&[], window);
        assert!(free_busy.busy.is_empty());
        assert_eq!(free_busy.free, vec![window]);
    }

    #[test]
    fn reminders_dedupe_descend_and_drop_negatives() {
        let item = agenda(EntityId::new(), 10 * 60, 11 * 60);
        let plan = ReminderPlan::plan(&item, &[0, 15 * 60_000, 15 * 60_000, 5 * 60_000, -1]);
        assert_eq!(plan.item, item.id);
        assert_eq!(
            plan.fire_at,
            vec![
                at(9 * 60 + 45),
                at(9 * 60 + 55),
                at(10 * 60), // lead=0：准点
            ]
        );
        // 降序提前量 ⇒ 升序触发时刻，便于客户端顺序调度。
        assert!(plan.fire_at.windows(2).all(|pair| pair[0] < pair[1]));
    }

    #[test]
    fn reminders_skip_invisible_items_and_overflow() {
        let mut cancelled = agenda(EntityId::new(), 10 * 60, 11 * 60);
        cancelled.status = AgendaStatus::Cancelled;
        assert!(
            ReminderPlan::plan(&cancelled, &[600_000])
                .fire_at
                .is_empty()
        );

        let mut early = agenda(EntityId::new(), 10 * 60, 11 * 60);
        early.start_at_utc = Timestamp::from_millis(i64::MIN + 1_000);
        let plan = ReminderPlan::plan(&early, &[5_000, 0]);
        assert_eq!(
            plan.fire_at,
            vec![Timestamp::from_millis(i64::MIN + 1_000)],
            "溢出下界的提醒点应被丢弃"
        );
    }

    #[test]
    fn auto_schedule_moves_low_priority_out_of_urgent_block() {
        let window = iv(9 * 60, 18 * 60);
        let mut urgent = agenda(EntityId::new(), 10 * 60, 11 * 60);
        urgent.priority = Priority::Urgent;
        let mut movable = agenda(EntityId::new(), 10 * 60 + 30, 11 * 60 + 30);
        movable.priority = Priority::Low;
        let items = vec![urgent.clone(), movable.clone()];

        let suggestion = suggest_auto_schedule(&items, window, 30 * 60_000);
        assert_eq!(suggestion.moves.len(), 1);
        let movement = &suggestion.moves[0];
        assert_eq!(movement.item, movable.id);
        assert_eq!(movement.from, iv(10 * 60 + 30, 11 * 60 + 30));
        assert_eq!(movement.to, iv(9 * 60, 10 * 60));
        assert_eq!(movement.reason, MoveReason::ResolveOverlap(urgent.id));
        assert!(suggestion.unresolved.is_empty());
        assert!(suggestion.reversible);
        assert_eq!(suggestion.window, window);
    }

    #[test]
    fn auto_schedule_does_not_mutate_input_and_is_deterministic() {
        let window = iv(9 * 60, 18 * 60);
        let mut urgent = agenda(EntityId::new(), 10 * 60, 11 * 60);
        urgent.priority = Priority::Urgent;
        let mut low = agenda(EntityId::new(), 10 * 60 + 30, 11 * 60 + 30);
        low.priority = Priority::Low;
        let items = vec![urgent, low];
        let before = items.clone();

        let first = suggest_auto_schedule(&items, window, 15 * 60_000);
        let second = suggest_auto_schedule(&items, window, 15 * 60_000);
        assert_eq!(first, second, "同样输入必须产出同样建议");
        assert_eq!(items, before, "建议不得修改输入切片");
    }

    #[test]
    fn auto_schedule_reports_unresolved_when_nothing_is_movable() {
        let window = iv(9 * 60, 18 * 60);
        let mut high = agenda(EntityId::new(), 10 * 60, 11 * 60);
        high.priority = Priority::High;
        let mut urgent = agenda(EntityId::new(), 10 * 60 + 30, 11 * 60 + 30);
        urgent.priority = Priority::Urgent;
        let items = vec![high, urgent];

        let suggestion = suggest_auto_schedule(&items, window, 30 * 60_000);
        assert!(suggestion.moves.is_empty());
        assert_eq!(suggestion.unresolved.len(), 1);
        assert_eq!(suggestion.unresolved[0].overlap, iv(10 * 60 + 30, 11 * 60));
        assert!(suggestion.rationale.contains("人工处理"));
    }

    #[test]
    fn auto_schedule_unresolved_is_impossible_when_no_free_slot_fits() {
        // 窗口恰好等于忙碌区间：没有空档可放，可移动条目也只能留在原地。
        let window = iv(10 * 60, 11 * 60 + 30);
        let mut urgent = agenda(EntityId::new(), 10 * 60, 11 * 60);
        urgent.priority = Priority::Urgent;
        let mut low = agenda(EntityId::new(), 10 * 60 + 30, 11 * 60 + 30);
        low.priority = Priority::Low;

        let suggestion = suggest_auto_schedule(&[urgent, low], window, 30 * 60_000);
        assert!(suggestion.moves.is_empty());
        assert_eq!(suggestion.unresolved.len(), 1, "无空档时冲突仍未解决");
        assert!(suggestion.rationale.contains("人工处理"));
    }

    #[test]
    fn auto_schedule_rationale_is_never_empty_and_is_readable() {
        let window = iv(9 * 60, 18 * 60);
        let clean = vec![agenda(EntityId::new(), 9 * 60, 10 * 60)];
        let quiet = suggest_auto_schedule(&clean, window, 30 * 60_000);
        assert!(quiet.moves.is_empty());
        assert!(quiet.unresolved.is_empty());
        assert!(quiet.rationale.contains("未发现冲突"));
        assert!(quiet.reversible);

        let mut low = agenda(EntityId::new(), 9 * 60, 10 * 60);
        low.priority = Priority::Low;
        let mut urgent = agenda(EntityId::new(), 9 * 60 + 30, 10 * 60 + 30);
        urgent.priority = Priority::Urgent;
        let busy = suggest_auto_schedule(&[low, urgent], window, 30 * 60_000);
        assert_eq!(busy.moves.len(), 1);
        assert!(busy.rationale.contains("UTC 10:30"), "文案需带 UTC 时间点");
        assert!(busy.rationale.chars().count() > 10);
    }

    #[test]
    fn auto_schedule_ignores_series_and_all_day_items() {
        let window = iv(9 * 60, 18 * 60);
        let mut series = agenda(EntityId::new(), 9 * 60, 10 * 60);
        series.priority = Priority::Low;
        series.series_id = Some("series-1".to_owned());
        series.recurrence = Some(
            crate::agenda::RecurrenceRule::new(1, [crate::agenda::Weekday::MONDAY], None).unwrap(),
        );
        let mut all_day = agenda(EntityId::new(), 0, 24 * 60);
        all_day.all_day = true;
        all_day.priority = Priority::Low;
        let mut urgent = agenda(EntityId::new(), 9 * 60 + 30, 10 * 60 + 30);
        urgent.priority = Priority::Urgent;

        let items = vec![series, all_day, urgent];
        let suggestion = suggest_auto_schedule(&items, window, 30 * 60_000);
        assert!(suggestion.moves.is_empty(), "系列与全天条目不可移动");
        // 全天条目不参与重叠检测，重复系列与高优先级条目都不可移动，
        // 因此这处冲突只能如实上报，不能被“静默解决”。
        assert_eq!(suggestion.unresolved.len(), 1);
    }
}
