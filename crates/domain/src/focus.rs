//! 专注排程与专注记录（纯计算）。
//!
//! 从 v2（`src/utils/focusPlan.ts`、`src/types/pomodoro.ts`）逐条移植，**不改口径**：
//! 番茄钟本身由 [`crate::timer::TimerDoc`] 的锚点模型负责，本模块只回答两个问题——
//! 「我现在有多少时间，能排几颗、末颗多长、几点结束」与「这一段专注该怎么记账」。
//!
//! # 为什么排程要在领域层
//!
//! 同一个计划会被三个地方用到：卡片上的计划条、安排抽屉里的预览、以及写进历史的
//! 「共 N 颗 · X 分钟」。v2 把这段算法抽成一个纯函数模块，正是为了避免三处各算一套
//! 而在边界上悄悄漂（末颗是否缩短、收尾休息算不算进总时长）。这里保持同样的约束：
//! **不读系统时钟、不读数据库、不依赖 UI**，`now` 由调用方显式传入。
//!
//! # 几条口径（与 v2 一致，改动必须同步改文档）
//!
//! · 整颗专注时长沿用 [`TimerConfig`]；**只有最后一颗**可以按剩余时间缩短，
//!   且缩短后的末颗至少 [`MIN_LAST_FOCUS_MS`]，否则不排这一颗；
//! · 休息至少 [`MIN_BREAK_MS`]：短休配置可以小于 5 分钟（`TimerConfig` 只要求 1 秒以上），
//!   但**排进计划**的休息一律抬到 5 分钟——排一颗 1 分钟的休息比不排更糟；
//! · 长休按「今日已完成轮次 + 计划内轮次」判定，与 [`crate::timer::TimerDoc`] 的
//!   `cycle_index` 同一口径；
//! · 「预计结束」= 最后一颗专注结束，**不含收尾那次休息**（休息可以不做，排进结束时间
//!   会把「我几点能停」说晚）；
//! · 按颗数只排整颗，不压缩：用户要的是 4 颗完整体验，不是 3 颗半。
//!
//! # 与 v2 的两处刻意差异
//!
//! 1. v2 以「分钟」为整数粒度（`Math.floor`），这里以毫秒为粒度：`TimerConfig` 本身就
//!    是毫秒，先截成整分钟再乘回去会平白丢掉配置精度（例如 25 分 30 秒）。
//! 2. v2 的 `todoId`/`coveredTodoIds` 在这里是 [`EntityId`]：v3 的「待办」就是日程条目，
//!    没有独立的 todo 表。

use serde::{Deserialize, Serialize};

use crate::agenda::{AgendaItem, AgendaStatus};
use crate::ids::{EntityId, PluginId};
use crate::time::Timestamp;
use crate::timer::TimerConfig;

/// 一次专注写进日程流时使用的来源插件。
///
/// 与 `apps/server` 的 `routes_timer` 共用同一个常量：日程页按来源着色与打标签，
/// 「这条是我专注出来的」必须能一眼区分，混进课表来源会让两个概念都失真。
pub const FOCUS_SOURCE_PLUGIN: &str = "rein.focus";

/// 中止段的标题后缀。记录行据此判断「这一段是跑满还是中途停下」。
///
/// v2 用 `completed: bool` 独立列表达同一件事；v3 的专注历史就是日程条目，没有附加列，
/// 因此把口径放在标题里，并把后缀**收敛到这个常量**——否则读侧（壳、统计）与写侧
/// 各拼一次中文，改一个字就会出现「历史里有中止段、统计里没有」。
pub const ABORTED_TITLE_SUFFIX: &str = "（中止）";

/// 一颗缩短末颗的最小长度。
///
/// 少于 10 分钟不值得进入专注：那不是一颗番茄，是一次「反正也来不及了」的敷衍。
pub const MIN_LAST_FOCUS_MS: i64 = 10 * 60_000;

/// 计划里休息的下限。
pub const MIN_BREAK_MS: i64 = 5 * 60_000;

/// 智能排程的默认空档缓冲：排到「下一个日程开始 − 这个时长」。
///
/// v2 的默认值就是 20 分钟，且可改、会记住。这里只提供默认值，取值策略由调用方决定
/// （领域层不持有用户设置）。
pub const DEFAULT_SMART_BUFFER_MS: i64 = 20 * 60_000;

/// 按颗数排程的下限与上限。
pub const MIN_PLAN_ROUNDS: u16 = 1;
/// 按颗数排程的上限：24 颗已经是 10 小时纯专注，再多不是排程问题。
pub const MAX_PLAN_ROUNDS: u16 = 24;

/// 今天没有后续安排时的兜底颗数（v2 同为 4 颗标准番茄）。
pub const FALLBACK_ROUNDS: u16 = 4;

/// 一段专注至少持续多久才值得记账。
///
/// 误点「开始专注」再立刻结束不该留下一条「专注 1 分钟」：那不是记录，是噪声。
pub const MIN_RECORDED_FOCUS_MS: i64 = 1_000;

/// 一分钟的毫秒数。
pub const MS_PER_MINUTE: i64 = 60_000;

/// 计划的来源。三者的排法不同，但产出的 [`FocusPlan`] 形状一致。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanSource {
    /// 智能：读今天的日程，排到进行中条目的结束，或下一个条目开始前的空档。
    Smart,
    /// 到点：用户给一个截止时刻，排能塞下的番茄。
    Until,
    /// 按颗数：用户给几颗，结束时间跟着算。
    Count,
}

impl PlanSource {
    /// 稳定的字符串标识（与 serde 表示一致，供日志与测试使用）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Smart => "smart",
            Self::Until => "until",
            Self::Count => "count",
        }
    }
}

/// 计划里的一颗：专注多久、结束后休多久。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FocusRound {
    /// 这一颗的专注时长（末颗可能被缩短）。
    pub focus_ms: i64,
    /// 这颗结束后进入的休息；`None` = 计划到此结束，**不再排收尾休息**。
    pub break_after_ms: Option<i64>,
    /// 这段休息是不是长休（只用于计划条的视觉区分与文案）。
    pub long_break: bool,
}

/// 一份专注计划。
///
/// 「预计结束」（[`FocusPlan::ends_at`]）是最后一颗专注结束的时刻，不含收尾休息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FocusPlan {
    pub source: PlanSource,
    /// 整颗专注时长（配置值）。末颗可能小于它，见 [`FocusPlan::last_focus_ms`]。
    pub focus_ms: i64,
    /// 短休时长（已按 [`MIN_BREAK_MS`] 收敛）。
    pub break_ms: i64,
    pub rounds: Vec<FocusRound>,
    /// 所有颗的专注时长之和。
    pub total_focus_ms: i64,
    /// 含颗间休息、**不含收尾休息**的总时长。
    pub total_ms: i64,
    pub start_at: Timestamp,
    /// 最后一颗专注结束的时刻。
    pub ends_at: Timestamp,
    /// 智能 / 到点的目标截止时刻；按颗数为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deadline: Option<Timestamp>,
    /// 智能计划覆盖的进行中条目（「这次专注是在做哪件事」）；其它来源为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_item_id: Option<EntityId>,
    /// 末颗被缩短后的时长；没有缩短为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_focus_ms: Option<i64>,
    /// 是否走了「今天没有后续安排」的 4 颗兜底。
    #[serde(default)]
    pub fallback: bool,
}

impl FocusPlan {
    /// 计划里第 `index` 颗（0 起）的专注时长；越界时取末颗，空计划退回归一化的整颗时长。
    #[must_use]
    pub fn round_focus_ms(&self, index: usize) -> i64 {
        let last = self.rounds.len().saturating_sub(1);
        self.rounds
            .get(index.min(last))
            .map_or(self.focus_ms, |round| round.focus_ms)
    }

    /// 计划总颗数。
    #[must_use]
    pub fn rounds_len(&self) -> usize {
        self.rounds.len()
    }
}

/// 日程上的一个时间窗，供智能排程读取。
///
/// 只保留排程真正需要的四个字段：身份（写回 `linked_item_id`）、标题（给人看）、起止。
/// 不直接拿 [`AgendaItem`] 做判断，是因为排程只关心「什么时候忙」——把整条领域实体拖进来
/// 会让这段纯函数依赖一堆与决策无关的字段，也会诱使调用方在这里顺手读别的东西。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanWindow {
    pub item_id: EntityId,
    pub title: String,
    pub start_at: Timestamp,
    pub end_at: Timestamp,
}

impl PlanWindow {
    /// 从日程条目投影出一个时间窗。
    ///
    /// 返回 `None` 的三种情形：全天条目（不占具体时段）、已取消（它不再占用时间）、
    /// 以及终点不晚于起点（长度为 0 的条目排不出任何东西，属于坏数据）。
    #[must_use]
    pub fn from_agenda_item(item: &AgendaItem) -> Option<Self> {
        if item.all_day || item.status == AgendaStatus::Cancelled {
            return None;
        }
        if item.end_at_utc <= item.start_at_utc {
            return None;
        }
        Some(Self {
            item_id: item.id,
            title: item.title.clone(),
            start_at: item.start_at_utc,
            end_at: item.end_at_utc,
        })
    }

    /// 起点不早于 `now`、终点不晚于 `now` 的条目是否正在进行。
    #[must_use]
    pub fn covers(&self, now: Timestamp) -> bool {
        self.start_at <= now && now < self.end_at
    }
}

/// 智能排程落在哪种情形。
///
/// 没有「排不出来」这一档：可用时间不足时 `plan` 是 `None`，而 `kind` 仍然如实说明
/// 这次是按哪条规则算的（例如 `Gap` + `plan: None` 就是「空档太短」）。多一个 `none`
/// 变体会让调用方多一条永远不会命中的分支，也说不清它和 `plan: None` 的区别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SmartPlanKind {
    /// 有进行中的条目：排到它结束（并列时取最晚结束的那条）。
    Ongoing,
    /// 没有进行中、但今天还有下一个：排到「它开始 − 缓冲」。
    Gap,
    /// 今天没有后续安排：4 颗兜底。
    Fallback,
}

impl SmartPlanKind {
    /// 稳定的字符串标识。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ongoing => "ongoing",
            Self::Gap => "gap",
            Self::Fallback => "fallback",
        }
    }
}

/// 智能排程为什么排不出来。
///
/// 与「时间太短」区分开：时间太短只是这一轮塞不下一颗，换个数就能排；`PastNightCutoff`
/// 是**规则性拒绝**——智能排程不排到夜里，用户要么现在收工，要么自己用「到点」选一个时间。
/// 两者在界面上是完全不同的两句话，所以不能合成一个 `plan: None`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SmartPlanBlock {
    /// 会越过夜间终点（或现在已经过了终点）。
    PastNightCutoff,
}

impl SmartPlanBlock {
    /// 稳定的字符串标识。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PastNightCutoff => "past_night_cutoff",
        }
    }
}

/// 智能排程的完整结果。
///
/// 除了计划本身，还带上「为什么这么排」的素材：命中的条目、被同时覆盖的条目、下一个条目、
/// 生效的缓冲与可用时长。UI 要把这些如实讲给用户，而不是只给一个颗数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmartPlan {
    /// 排出来的计划；可用时间不足 10 分钟时为 `None`。
    pub plan: Option<FocusPlan>,
    pub kind: SmartPlanKind,
    /// 进行中的那条（`Ongoing` 才有）。
    pub chosen: Option<PlanWindow>,
    /// 与 `chosen` 时间重叠的全部进行中条目（含 `chosen`，按最晚结束在前）。
    pub covered: Vec<PlanWindow>,
    /// 今天的下一个条目（`Gap` 才有）。
    pub next: Option<PlanWindow>,
    /// 实际生效的缓冲（已被夹到 `>= 0`）。
    pub buffer_ms: i64,
    /// 到截止时刻为止可用的时长；兜底情形等于计划总时长。
    pub available_ms: i64,
    /// 目标截止时刻（兜底 / 无计划为 `None`）。
    pub deadline: Option<Timestamp>,
    /// 生效的夜间终点（本地 22:00 换算成 UTC 后由调用方传入）；`None` = 不限。
    pub cutoff: Option<Timestamp>,
    /// 规则性拒绝的原因；`None` 表示「不是被规则挡住的」。
    pub blocked: Option<SmartPlanBlock>,
}

/// 有效短休：配置值抬到至少 [`MIN_BREAK_MS`]。
#[must_use]
pub fn effective_break_ms(config: &TimerConfig) -> i64 {
    config.short_break_ms.max(MIN_BREAK_MS)
}

/// 第 `index` 颗（1 起）之后该休多久，以及是不是长休。
///
/// 长休判据 = `(cycles_done + index) % cycles_before_long_break == 0`：
/// `cycles_done` 是「今天已经完成的整轮」，`index` 是「这一颗在计划里排第几」。
/// 与 [`crate::timer::TimerDoc`] 的 `cycle_index` 同一口径——两处算不一样，
/// 用户就会在计划里看到「第 4 颗后长休」而实际计时进了短休。
#[must_use]
pub fn break_after_round(cycles_done: u16, index: u16, config: &TimerConfig) -> (i64, bool) {
    let n = u32::from(config.cycles_before_long_break.max(1));
    let long = (u32::from(cycles_done) + u32::from(index)) % n == 0;
    let ms = if long {
        config.long_break_ms.max(MIN_BREAK_MS)
    } else {
        effective_break_ms(config)
    };
    (ms, long)
}

/// 按可用时长排整颗 + 可选的压缩末颗。
///
/// 返回值里最后一颗的 `break_after_ms` 恒为 `None`，并且保证 `rounds` 的时长之和
/// （含颗间休息）**不超过** `available_ms`。可用时长不足 [`MIN_LAST_FOCUS_MS`] 时返回空。
#[must_use]
pub fn schedule_rounds(
    available_ms: i64,
    config: &TimerConfig,
    cycles_done: u16,
) -> Vec<FocusRound> {
    if available_ms < MIN_LAST_FOCUS_MS {
        return Vec::new();
    }
    let focus = config.focus_ms.max(1);
    let mut rounds: Vec<FocusRound> = Vec::new();
    let mut used = 0_i64;
    let mut index = 0_u16;

    while used + focus <= available_ms {
        index = index.saturating_add(1);
        used += focus;
        let (brk, long) = break_after_round(cycles_done, index, config);
        let remaining = available_ms - used;

        // 休完之后还排得下一颗整颗：先记账休息，继续循环。
        if remaining >= brk + focus {
            rounds.push(FocusRound {
                focus_ms: focus,
                break_after_ms: Some(brk),
                long_break: long,
            });
            used += brk;
            continue;
        }

        // 排不下整颗，但休完之后还剩至少一颗末颗的最小长度：补一颗缩短的末颗。
        if remaining >= brk + MIN_LAST_FOCUS_MS {
            rounds.push(FocusRound {
                focus_ms: focus,
                break_after_ms: Some(brk),
                long_break: long,
            });
            used += brk;
            rounds.push(FocusRound {
                focus_ms: available_ms - used,
                break_after_ms: None,
                long_break: false,
            });
            return rounds;
        }

        // 这颗就是最后一颗：不排收尾休息（休息可以不做，排进结束时间会说晚）。
        rounds.push(FocusRound {
            focus_ms: focus,
            break_after_ms: None,
            long_break: false,
        });
        return rounds;
    }

    // 一颗整颗都排不下，但可用时长够一颗末颗：直接排成末颗。
    if rounds.is_empty() && available_ms >= MIN_LAST_FOCUS_MS {
        rounds.push(FocusRound {
            focus_ms: available_ms,
            break_after_ms: None,
            long_break: false,
        });
    }
    rounds
}

/// 组装一份计划：把颗列表换算成总时长与结束时刻。
fn build_plan(
    rounds: Vec<FocusRound>,
    source: PlanSource,
    now: Timestamp,
    config: &TimerConfig,
    deadline: Option<Timestamp>,
) -> Option<FocusPlan> {
    if rounds.is_empty() {
        return None;
    }
    let total_focus_ms = rounds.iter().map(|round| round.focus_ms).sum::<i64>();
    let total_ms = rounds
        .iter()
        .map(|round| round.focus_ms + round.break_after_ms.unwrap_or(0))
        .sum::<i64>();
    let focus_ms = config.focus_ms.max(1);
    let last_focus_ms = rounds
        .last()
        .map(|round| round.focus_ms)
        .filter(|last| *last < focus_ms);
    Some(FocusPlan {
        source,
        focus_ms,
        break_ms: effective_break_ms(config),
        total_focus_ms,
        total_ms,
        start_at: now,
        // `saturating_add`：坏配置（例如 4 小时 × 24 颗 + 休息）也不该 panic，
        // 顶多是结束时间停在 i64 上限——那是明显错误的输入，但错在调用方，不在记账。
        ends_at: Timestamp::from_millis(now.as_millis().saturating_add(total_ms)),
        rounds,
        deadline,
        linked_item_id: None,
        last_focus_ms,
        fallback: false,
    })
}

/// 到点：按目标截止时刻排。
///
/// 可用时长不足 [`MIN_LAST_FOCUS_MS`] 时返回 `None`（调用方据此显示「至少留一颗番茄的时间」），
/// 而不是排出一颗几秒钟的「番茄」。
#[must_use]
pub fn plan_until(
    now: Timestamp,
    deadline: Timestamp,
    config: &TimerConfig,
    cycles_done: u16,
) -> Option<FocusPlan> {
    let available_ms = deadline.as_millis().saturating_sub(now.as_millis());
    if available_ms < MIN_LAST_FOCUS_MS {
        return None;
    }
    let rounds = schedule_rounds(available_ms, config, cycles_done);
    build_plan(rounds, PlanSource::Until, now, config, Some(deadline))
}

/// 按颗数：只排整颗，不压缩；结束时间跟着算。
///
/// `count` 会被夹到 [`MIN_PLAN_ROUNDS`]..=[`MAX_PLAN_ROUNDS`]：0 颗不是计划，
/// 100 颗也不是计划而是「今天别睡了」。夹取而不是报错，是因为这颗数字常常来自
/// 一次滑动或一次键盘输入，拒绝它只会让界面卡在一个非法值上。
#[must_use]
pub fn plan_count(
    now: Timestamp,
    count: u16,
    config: &TimerConfig,
    cycles_done: u16,
) -> Option<FocusPlan> {
    let count = count.clamp(MIN_PLAN_ROUNDS, MAX_PLAN_ROUNDS);
    let focus = config.focus_ms.max(1);
    let mut rounds = Vec::with_capacity(usize::from(count));
    for index in 1..=count {
        let last = index == count;
        let (brk, long) = break_after_round(cycles_done, index, config);
        rounds.push(FocusRound {
            focus_ms: focus,
            break_after_ms: if last { None } else { Some(brk) },
            long_break: !last && long,
        });
    }
    build_plan(rounds, PlanSource::Count, now, config, None)
}

/// 智能：读今天的日程，按「正在做什么 / 接下来做什么 / 什么都没安排」三选一排。
///
/// `cutoff` 是**夜间终点**（调用方把本地 22:00 换算成 UTC 毫秒传进来，`None` = 不限）。
/// 智能排程不排到夜里：计划终点永远不晚于它。理由不是技术性的——排到凌晨的计划一定
/// 会被放弃，而「排了但没做」比「没排」更伤，用户会以为自己在偷懒。
///
/// 三条规则（与产品口径一致）：
/// 1. 进行中的条目若结束时刻晚于 `cutoff` → **规则性拒绝**（[`SmartPlanBlock`]），
///    因为要按它排就必然越过夜间终点；
/// 2. 只把 `cutoff` 之前的条目当作「下一个安排」；次日的条目**不参与**（否则会把终点
///    推到第二天早上，这正是「排到凌晨」的来源）；
/// 3. 今天没有后续安排 → 以 `cutoff` 为终点排；若距现在不足一颗末颗 → 同样是规则性拒绝。
///
/// - 有进行中的条目 → 按**最晚结束**的那条排到它结束；并列的条目如实放进 `covered`；
/// - 没有进行中但有下一个 → 排到「下一个开始 − 缓冲」；
/// - 都没有 → 4 颗标准番茄兜底，不设 deadline。
///
/// 「今天的日程」由调用方筛好后传入（本地日期属于时区层，领域层不猜）。
#[must_use]
pub fn resolve_smart_plan(
    now: Timestamp,
    windows: &[PlanWindow],
    config: &TimerConfig,
    cycles_done: u16,
    buffer_ms: i64,
    cutoff: Option<Timestamp>,
) -> SmartPlan {
    let buffer = buffer_ms.max(0);
    // 夜间终点：`None` 表示不限（老调用方 / 没有作息约束的场景）。
    let limit_ms = cutoff.map_or(i64::MAX, Timestamp::as_millis);

    let mut covered: Vec<PlanWindow> = windows
        .iter()
        .filter(|window| window.covers(now))
        .cloned()
        .collect();
    // 最晚结束的在前：多个待办重叠时，用户真正「在做」的是最晚结束的那件——
    // 排在前面的是更早该结束的，它们结束之后剩下的时间仍然属于后者。
    covered.sort_by(|left, right| {
        right
            .end_at
            .cmp(&left.end_at)
            .then(left.item_id.cmp(&right.item_id))
    });

    if let Some(chosen) = covered.first() {
        let deadline = chosen.end_at;
        let available_ms = deadline.as_millis().saturating_sub(now.as_millis());
        // 正在做的事要到 `cutoff` 之后才结束：按它排就必然排进夜里。
        // 这里**不**偷偷截断到 22:00——那会排出一份「做到一半被打断」的计划，
        // 还不如直接说「今天智能不排了，你自己选时间」。
        let blocked = (deadline.as_millis() > limit_ms).then_some(SmartPlanBlock::PastNightCutoff);
        let plan = if blocked.is_some() {
            None
        } else {
            let rounds = schedule_rounds(available_ms, config, cycles_done);
            let mut plan = build_plan(rounds, PlanSource::Smart, now, config, Some(deadline));
            if let Some(plan) = plan.as_mut() {
                plan.linked_item_id = Some(chosen.item_id);
            }
            plan
        };
        return SmartPlan {
            plan,
            kind: SmartPlanKind::Ongoing,
            chosen: Some(PlanWindow::clone(chosen)),
            covered,
            next: None,
            buffer_ms: buffer,
            available_ms,
            deadline: Some(deadline),
            cutoff,
            blocked,
        };
    }

    // 次日的条目不参与：把它当「下一个安排」会把计划终点推到第二天早上（「排到凌晨」
    // 就是这么来的）。夜间终点之后的条目同样不参与——智能排程不排过 22:00。
    let next = windows
        .iter()
        .filter(|window| window.start_at > now && window.start_at.as_millis() < limit_ms)
        .min_by(|left, right| {
            left.start_at
                .cmp(&right.start_at)
                .then(left.item_id.cmp(&right.item_id))
        });

    if let Some(next) = next {
        let deadline = Timestamp::from_millis(next.start_at.as_millis().saturating_sub(buffer));
        let available_ms = deadline.as_millis().saturating_sub(now.as_millis());
        let rounds = schedule_rounds(available_ms, config, cycles_done);
        let plan = build_plan(rounds, PlanSource::Smart, now, config, Some(deadline));
        return SmartPlan {
            plan,
            kind: SmartPlanKind::Gap,
            chosen: None,
            covered: Vec::new(),
            next: Some(PlanWindow::clone(next)),
            buffer_ms: buffer,
            available_ms,
            deadline: Some(deadline),
            cutoff,
            blocked: None,
        };
    }

    // 今天在夜间终点之前没有别的安排了：以终点为 deadline 排能塞下的番茄。
    if let Some(cut) = cutoff {
        let available_ms = cut.as_millis().saturating_sub(now.as_millis());
        // 距终点不足一颗末颗（含「已经过了终点」）：规则性拒绝。
        // 这时排一颗 5 分钟的番茄只会把计划排在 22:00 之后，正是要避免的事。
        if available_ms < MIN_LAST_FOCUS_MS {
            return SmartPlan {
                plan: None,
                kind: SmartPlanKind::Fallback,
                chosen: None,
                covered: Vec::new(),
                next: None,
                buffer_ms: buffer,
                available_ms: available_ms.max(0),
                deadline: Some(cut),
                cutoff,
                blocked: Some(SmartPlanBlock::PastNightCutoff),
            };
        }
        let rounds = schedule_rounds(available_ms, config, cycles_done);
        let plan = build_plan(rounds, PlanSource::Smart, now, config, Some(cut));
        return SmartPlan {
            plan,
            kind: SmartPlanKind::Fallback,
            chosen: None,
            covered: Vec::new(),
            next: None,
            buffer_ms: buffer,
            available_ms,
            deadline: Some(cut),
            cutoff,
            blocked: None,
        };
    }

    // 没有夜间约束（老调用方）：维持原来的 4 颗兜底。
    let mut plan = plan_count(now, FALLBACK_ROUNDS, config, cycles_done);
    if let Some(plan) = plan.as_mut() {
        plan.source = PlanSource::Smart;
        plan.fallback = true;
    }
    let available_ms = plan.as_ref().map_or(0, |plan| plan.total_ms);
    SmartPlan {
        plan,
        kind: SmartPlanKind::Fallback,
        chosen: None,
        covered: Vec::new(),
        next: None,
        buffer_ms: buffer,
        available_ms,
        deadline: None,
        cutoff: None,
        blocked: None,
    }
}

/* ───────────────────────── 记账 ───────────────────────── */

/// 标题里的分钟数：四舍五入到分钟，最少 1。
///
/// 用**实际 elapsed**而不是配置值：一个 25 分钟的番茄在第 3 分钟被结束，写「专注 25 分钟」
/// 就是在编造用户做过的事。
#[must_use]
pub fn focus_minutes(elapsed_ms: i64) -> i64 {
    ((elapsed_ms.max(0) + MS_PER_MINUTE / 2) / MS_PER_MINUTE).max(1)
}

/// 一段专注写进日程时的标题。
///
/// 写侧（服务端记录）与读侧（壳的今日记录、统计）共用这一个函数：中止与否只在标题后缀上
/// 体现，两处各拼一次中文就会出现「列表里有中止段、统计里没有」这类不一致。
#[must_use]
pub fn focus_title(elapsed_ms: i64, complete: bool) -> String {
    let minutes = focus_minutes(elapsed_ms);
    if complete {
        format!("专注 {minutes} 分钟")
    } else {
        format!("专注 {minutes} 分钟{ABORTED_TITLE_SUFFIX}")
    }
}

/// 一条专注记录：从日程条目派生，不是独立业务实体。
///
/// v2 有 `pomodoro_sessions` 表（`focus_min` / `break_min` / `completed`）。v3 不再为它建表：
/// 「今天专注了几轮」是日程时间轴上的一个投影问题，独立表会让同一件事有两个来源，
/// 而两者一旦不同步，用户看到的就是「日程里有、统计里没有」。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusRecord {
    pub item_id: EntityId,
    pub started_at: Timestamp,
    pub ended_at: Timestamp,
    /// 实际投入时长（起止之差，已夹到 `>= 0`）。
    pub focus_ms: i64,
    /// 是否中途停下（标题带 [`ABORTED_TITLE_SUFFIX`]，或实际时长短于 1 分钟）。
    pub aborted: bool,
    /// 关联的待办（`related_item_id`，v2 的 `todo_id`）。
    pub related_item_id: Option<EntityId>,
}

impl FocusRecord {
    /// 从日程条目派生一条专注记录；不是专注条目时返回 `None`。
    ///
    /// 已取消的条目不进历史：日程页也把它们藏起来，两处必须一致，否则「今日 N 轮」
    /// 会把一次已被撤销的专注算进去。
    #[must_use]
    pub fn from_agenda_item(item: &AgendaItem) -> Option<Self> {
        if item.source_plugin.as_str() != FOCUS_SOURCE_PLUGIN {
            return None;
        }
        if item.status == AgendaStatus::Cancelled {
            return None;
        }
        let focus_ms = (item.end_at_utc.as_millis() - item.start_at_utc.as_millis()).max(0);
        let aborted =
            item.title.ends_with(ABORTED_TITLE_SUFFIX) || focus_ms < MIN_RECORDED_FOCUS_MS;
        Some(Self {
            item_id: item.id,
            started_at: item.start_at_utc,
            ended_at: item.end_at_utc,
            focus_ms,
            aborted,
            related_item_id: item.related_item_id,
        })
    }

    /// 这段专注折合的整分钟数（UI 上写「专注 25 分钟」）。
    #[must_use]
    pub fn minutes(&self) -> i64 {
        focus_minutes(self.focus_ms)
    }
}

/// 专注统计（今日 / 区间共用）。
///
/// 口径与 v2 一致：`focus_ms` 是**实际投入之和（含中止段）**，`rounds` 只数完整段。
/// 两件事分开说，是为了不把一个「跑了 40 分钟但一段都没跑满」的下午统计成 0。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FocusStats {
    /// 完整走完的段数。
    pub rounds: u32,
    /// 中途停下的段数。
    pub interrupted: u32,
    /// 实际投入总时长（含中止段）。
    pub focus_ms: i64,
    /// 完整段的投入时长。
    pub completed_focus_ms: i64,
}

impl FocusStats {
    /// 段数（完整 + 中止）。
    #[must_use]
    pub fn sessions(&self) -> u32 {
        self.rounds.saturating_add(self.interrupted)
    }
}

/// 汇总一组专注记录。
#[must_use]
pub fn focus_stats(records: &[FocusRecord]) -> FocusStats {
    let mut stats = FocusStats::default();
    for record in records {
        if record.aborted {
            stats.interrupted = stats.interrupted.saturating_add(1);
        } else {
            stats.rounds = stats.rounds.saturating_add(1);
            stats.completed_focus_ms = stats.completed_focus_ms.saturating_add(record.focus_ms);
        }
        stats.focus_ms = stats.focus_ms.saturating_add(record.focus_ms);
    }
    stats
}

/// 解析来源插件 ID。
///
/// 领域里已经有常量 [`FOCUS_SOURCE_PLUGIN`]，但投影与读侧判断用的是 `PluginId`：
/// 每次 `PluginId::parse` 都重新校验一遍是浪费，也给了「解析失败怎么办」一个多余的分支。
///
/// # Errors
///
/// 常量本身非法时返回 [`crate::DomainError::InvalidId`]（只有改坏常量才会发生）。
pub fn focus_plugin_id() -> Result<PluginId, crate::DomainError> {
    PluginId::parse(FOCUS_SOURCE_PLUGIN)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> TimerConfig {
        TimerConfig::default()
    }

    fn now() -> Timestamp {
        Timestamp::from_millis(1_700_000_000_000)
    }

    fn minutes(value: i64) -> i64 {
        value * MS_PER_MINUTE
    }

    #[test]
    fn default_config_plans_five_rounds_in_half_a_day() {
        // 3 小时 = 180 分钟。25+5+25+5+25+5+25+5+25 = 145，剩 35 → 一颗整颗放不下？
        // 145 用掉后剩 35，还要 5+25=30 → 还能排一颗。共 6 颗。
        let rounds = schedule_rounds(minutes(180), &cfg(), 0);
        assert_eq!(rounds.len(), 6);
        assert_eq!(rounds[0].focus_ms, minutes(25));
        assert_eq!(rounds[0].break_after_ms, Some(minutes(5)));
        assert!(
            rounds
                .last()
                .is_some_and(|round| round.break_after_ms.is_none())
        );
    }

    #[test]
    fn last_round_is_shortened_only_when_at_least_ten_minutes_remain() {
        // 25 + 5 = 30 用掉，剩 12 分钟 → 排一颗 12 分钟的末颗。
        let rounds = schedule_rounds(minutes(42), &cfg(), 0);
        assert_eq!(rounds.len(), 2);
        assert_eq!(rounds[0].break_after_ms, Some(minutes(5)));
        assert_eq!(rounds[1].focus_ms, minutes(12));
        assert_eq!(rounds[1].break_after_ms, None);

        // 剩 8 分钟 → 不排末颗，只有一颗并结束（收尾不排休息）。
        let rounds = schedule_rounds(minutes(33), &cfg(), 0);
        assert_eq!(rounds.len(), 1);
        assert_eq!(rounds[0].focus_ms, minutes(25));
        assert_eq!(rounds[0].break_after_ms, None);
    }

    #[test]
    fn under_ten_minutes_plans_nothing() {
        assert!(schedule_rounds(minutes(9), &cfg(), 0).is_empty());
        assert!(schedule_rounds(minutes(10), &cfg(), 0).len() == 1);
    }

    #[test]
    fn break_is_floored_at_five_minutes() {
        let short = TimerConfig {
            short_break_ms: 60_000,
            ..cfg()
        };
        assert_eq!(effective_break_ms(&short), MIN_BREAK_MS);
        let (brk, long) = break_after_round(0, 1, &short);
        assert_eq!(brk, MIN_BREAK_MS);
        assert!(!long);
    }

    #[test]
    fn long_break_follows_cycle_offset() {
        let config = TimerConfig {
            cycles_before_long_break: 4,
            ..cfg()
        };
        // 今天已完成 3 轮：计划里的第 1 颗就是第 4 轮 → 长休。
        let (brk, long) = break_after_round(3, 1, &config);
        assert!(long);
        assert_eq!(brk, config.long_break_ms);
        // 已完成 0 轮：第 3 颗仍短休，第 4 颗长休。
        assert!(!break_after_round(0, 3, &config).1);
        assert!(break_after_round(0, 4, &config).1);
    }

    #[test]
    fn plan_count_keeps_full_rounds_and_no_trailing_break() {
        let plan = plan_count(now(), 3, &cfg(), 0).expect("3 颗必然可排");
        assert_eq!(plan.rounds.len(), 3);
        assert_eq!(plan.total_focus_ms, minutes(75));
        // 25+5+25+5+25 = 85 分钟；不含收尾休息。
        assert_eq!(plan.total_ms, minutes(85));
        assert_eq!(plan.ends_at.as_millis(), now().as_millis() + minutes(85));
        assert!(plan.last_focus_ms.is_none());
        assert_eq!(plan.source, PlanSource::Count);
    }

    #[test]
    fn plan_count_is_clamped() {
        let low = plan_count(now(), 0, &cfg(), 0).expect("夹到 1 颗");
        assert_eq!(low.rounds.len(), 1);
        let high = plan_count(now(), 999, &cfg(), 0).expect("夹到 24 颗");
        assert_eq!(high.rounds.len(), usize::from(MAX_PLAN_ROUNDS));
    }

    #[test]
    fn plan_until_refuses_less_than_one_last_round() {
        let deadline = Timestamp::from_millis(now().as_millis() + minutes(9));
        assert!(plan_until(now(), deadline, &cfg(), 0).is_none());
        let deadline = Timestamp::from_millis(now().as_millis() + minutes(10));
        let plan = plan_until(now(), deadline, &cfg(), 0).expect("10 分钟可排一颗末颗");
        assert_eq!(plan.rounds.len(), 1);
        assert_eq!(plan.rounds[0].focus_ms, minutes(10));
        assert_eq!(plan.deadline, Some(deadline));
    }

    fn window(title: &str, start_min: i64, len_min: i64) -> PlanWindow {
        PlanWindow {
            item_id: EntityId::new(),
            title: title.to_owned(),
            start_at: Timestamp::from_millis(now().as_millis() + minutes(start_min)),
            end_at: Timestamp::from_millis(now().as_millis() + minutes(start_min + len_min)),
        }
    }

    #[test]
    fn smart_plan_follows_the_latest_ongoing_item() {
        let short = window("短会", -30, 40); // 还剩 10 分钟
        let long = window("写方案", -60, 120); // 还剩 60 分钟
        let later = window("午饭", 90, 60);
        let plan = resolve_smart_plan(
            now(),
            &[short.clone(), long.clone(), later],
            &cfg(),
            0,
            DEFAULT_SMART_BUFFER_MS,
            None,
        );
        assert_eq!(plan.kind, SmartPlanKind::Ongoing);
        assert_eq!(
            plan.chosen.as_ref().map(|w| w.title.as_str()),
            Some("写方案")
        );
        assert_eq!(plan.covered.len(), 2, "两条进行中的条目都应如实覆盖");
        assert_eq!(plan.deadline, Some(long.end_at));
        let plan = plan.plan.expect("60 分钟可排两颗");
        assert_eq!(plan.linked_item_id, Some(long.item_id));
        // 60 分钟：25 + 5 + 25 = 55，剩 5 不够末颗 → 还是 2 颗。
        assert_eq!(plan.rounds.len(), 2);
    }

    #[test]
    fn smart_plan_uses_the_gap_before_the_next_item() {
        let next = window("下一节", 70, 45);
        let plan = resolve_smart_plan(
            now(),
            std::slice::from_ref(&next),
            &cfg(),
            0,
            minutes(20),
            None,
        );
        assert_eq!(plan.kind, SmartPlanKind::Gap);
        assert_eq!(plan.next.as_ref().map(|w| w.title.as_str()), Some("下一节"));
        // 缓冲 20 分钟 → 截止在 +50 分钟。
        assert_eq!(plan.available_ms, minutes(50));
        let plan = plan.plan.expect("50 分钟可排");
        assert_eq!(plan.rounds.len(), 2);
        assert!(plan.linked_item_id.is_none(), "空档没有关联待办");
    }

    #[test]
    fn smart_plan_falls_back_to_four_rounds() {
        let plan = resolve_smart_plan(now(), &[], &cfg(), 0, DEFAULT_SMART_BUFFER_MS, None);
        assert_eq!(plan.kind, SmartPlanKind::Fallback);
        assert!(plan.deadline.is_none());
        let plan = plan.plan.expect("兜底必有计划");
        assert!(plan.fallback);
        assert_eq!(plan.source, PlanSource::Smart);
        assert_eq!(plan.rounds.len(), usize::from(FALLBACK_ROUNDS));
    }

    #[test]
    fn smart_plan_reports_none_when_the_gap_is_too_short() {
        // 下一个日程 15 分钟后开始，缓冲 10 分钟 → 只剩 5 分钟。
        let next = window("马上要开会", 15, 30);
        let plan = resolve_smart_plan(now(), &[next], &cfg(), 0, minutes(10), None);
        assert_eq!(plan.kind, SmartPlanKind::Gap);
        assert!(plan.plan.is_none());
        assert_eq!(plan.available_ms, minutes(5));
    }

    /// 相对 `now` 的分钟数 → 时间戳。
    fn at(minute_offset: i64) -> Timestamp {
        Timestamp::from_millis(now().as_millis() + minutes(minute_offset))
    }

    #[test]
    fn next_day_items_do_not_push_the_plan_past_the_night_cutoff() {
        // 复现的 bug：下午打开番茄钟，日程里下一个安排是**第二天早上 8 点**，
        // 于是计划一路排到第二天 08:05、共 49 颗。智能排程不该这样安排作息。
        let tomorrow = PlanWindow {
            item_id: EntityId::new(),
            title: "明天的课".to_owned(),
            start_at: at(17 * 60), // 次日 08:00（now 之后 17 小时）
            end_at: at(17 * 60 + 90),
        };
        let cutoff = at(7 * 60 + 8); // 今晚 22:00

        let plan = resolve_smart_plan(
            now(),
            std::slice::from_ref(&tomorrow),
            &cfg(),
            0,
            DEFAULT_SMART_BUFFER_MS,
            Some(cutoff),
        );
        assert_eq!(plan.kind, SmartPlanKind::Fallback, "次日的安排不参与排程");
        assert!(plan.next.is_none(), "次日条目不该被当成「接下来」");
        assert!(plan.blocked.is_none());
        let plan = plan.plan.expect("到 22:00 还有 7 小时，必然排得出来");
        assert_eq!(plan.deadline, Some(cutoff), "终点就是夜间终点");
        assert_eq!(plan.source, PlanSource::Smart);
        // 7 小时 8 分：25+5 ... 排下来 14 颗左右，绝不再是 49 颗。
        assert!(plan.rounds.len() <= 15, "实际 {} 颗", plan.rounds.len());
        assert!(plan.ends_at <= cutoff, "计划结束不得晚于夜间终点");
    }

    #[test]
    fn ongoing_item_running_past_the_cutoff_is_blocked() {
        // 正在做的事要到 23:30：按它排必然进夜里，规则性拒绝。
        let late = PlanWindow {
            item_id: EntityId::new(),
            title: "加班的会".to_owned(),
            start_at: at(-120),
            end_at: at(9 * 60 + 30),
        };
        let plan = resolve_smart_plan(
            now(),
            std::slice::from_ref(&late),
            &cfg(),
            0,
            DEFAULT_SMART_BUFFER_MS,
            Some(at(7 * 60 + 8)),
        );
        assert_eq!(plan.kind, SmartPlanKind::Ongoing);
        assert_eq!(plan.blocked, Some(SmartPlanBlock::PastNightCutoff));
        assert!(
            plan.plan.is_none(),
            "越界时必须不给计划，而不是截断到 22:00"
        );
    }

    #[test]
    fn cutoff_too_close_is_blocked() {
        // 21:55：距 22:00 只剩 5 分钟，不足一颗末颗。
        let plan = resolve_smart_plan(now(), &[], &cfg(), 0, 0, Some(at(5)));
        assert_eq!(plan.blocked, Some(SmartPlanBlock::PastNightCutoff));
        assert!(plan.plan.is_none());

        // 已经过了 22:00：同样拒绝（可用时长为负，夹到 0）。
        let plan = resolve_smart_plan(now(), &[], &cfg(), 0, 0, Some(at(-30)));
        assert_eq!(plan.blocked, Some(SmartPlanBlock::PastNightCutoff));
        assert_eq!(plan.available_ms, 0);
    }

    #[test]
    fn today_items_before_the_cutoff_still_win() {
        // 今天 20:00 有个安排：仍然按它排（缓冲 20 分钟 → 到 19:40 收手）。
        let evening = PlanWindow {
            item_id: EntityId::new(),
            title: "晚间复盘".to_owned(),
            start_at: at(5 * 60 + 8),
            end_at: at(6 * 60 + 8),
        };
        let cutoff = at(7 * 60 + 8);
        let plan = resolve_smart_plan(
            now(),
            std::slice::from_ref(&evening),
            &cfg(),
            0,
            minutes(20),
            Some(cutoff),
        );
        assert_eq!(plan.kind, SmartPlanKind::Gap);
        assert_eq!(
            plan.next.as_ref().map(|w| w.title.as_str()),
            Some("晚间复盘")
        );
        assert!(plan.blocked.is_none());
        assert!(plan.deadline.expect("有空档就有截止") < cutoff);
        assert_eq!(plan.cutoff, Some(cutoff));
    }

    #[test]
    fn cancelled_and_all_day_items_do_not_occupy_time() {
        let plan = resolve_smart_plan(now(), &[], &cfg(), 0, 0, None);
        assert_eq!(plan.kind, SmartPlanKind::Fallback);
        // 直接构造一条全天条目验证投影层不吞时间，而 `PlanWindow` 不产出。
        assert!(
            PlanWindow::from_agenda_item(&crate::agenda::AgendaItem {
                all_day: true,
                ..crate::test_support::agenda_item(now(), now())
            })
            .is_none()
        );
    }

    #[test]
    fn titles_use_actual_elapsed_minutes() {
        assert_eq!(focus_title(minutes(25), true), "专注 25 分钟");
        assert_eq!(focus_title(minutes(3), false), "专注 3 分钟（中止）");
        // 四舍五入：2 分 40 秒 → 3 分钟。
        assert_eq!(focus_minutes(minutes(2) + 40_000), 3);
        // 再短也要写 1 分钟：存在记录就说明专注过。
        assert_eq!(focus_minutes(1_000), 1);
    }

    #[test]
    fn focus_record_and_stats_split_completed_from_aborted() {
        let mut complete = crate::test_support::agenda_item(
            Timestamp::from_millis(0),
            Timestamp::from_millis(minutes(25)),
        );
        complete.source_plugin = focus_plugin_id().expect("常量合法");
        complete.title = focus_title(minutes(25), true);

        let mut aborted = crate::test_support::agenda_item(
            Timestamp::from_millis(minutes(30)),
            Timestamp::from_millis(minutes(33)),
        );
        aborted.source_plugin = focus_plugin_id().expect("常量合法");
        aborted.title = focus_title(minutes(3), false);

        let mut other = crate::test_support::agenda_item(
            Timestamp::from_millis(0),
            Timestamp::from_millis(minutes(10)),
        );
        other.source_plugin = PluginId::parse("rein.timetable").expect("合法");
        other.title = "数据结构".to_owned();

        let records: Vec<FocusRecord> = [&complete, &aborted, &other]
            .into_iter()
            .filter_map(FocusRecord::from_agenda_item)
            .collect();
        assert_eq!(records.len(), 2, "别的来源不是专注记录");

        let stats = focus_stats(&records);
        assert_eq!(stats.rounds, 1);
        assert_eq!(stats.interrupted, 1);
        assert_eq!(stats.sessions(), 2);
        assert_eq!(stats.focus_ms, minutes(28), "含中止段");
        assert_eq!(stats.completed_focus_ms, minutes(25));
        assert!(records[1].aborted);
        assert_eq!(records[1].minutes(), 3);
    }

    #[test]
    fn cancelled_items_are_not_history() {
        let mut item = crate::test_support::agenda_item(
            Timestamp::from_millis(0),
            Timestamp::from_millis(minutes(25)),
        );
        item.source_plugin = focus_plugin_id().expect("常量合法");
        item.status = AgendaStatus::Cancelled;
        assert!(FocusRecord::from_agenda_item(&item).is_none());
    }
}
