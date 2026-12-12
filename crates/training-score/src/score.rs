//! 练够分（`trainingScore.ts` 的逐条移植）。
//!
//! 回答一句话：**这个肌群，练够了吗？**（100 分 = 运动充分）
//!
//! ```text
//! 练够分 = 频率分 × 频率权重 + 强度分 × 强度权重 + 体感分 × 体感权重（封顶 100，四舍五入）
//! 强度分 = 组数分 × 40% + 次数分 × 30% + 重量分 × 30%
//! 增肌权重 = 30% / 50% / 20%；减脂权重 = 35% / 35% / 30%
//! ```
//!
//! 与规范的两处「按软件实况」适配（都与 v2 相同）：
//!
//! 1. **组数 / 次数按肌群激活档位折算**（主攻 1 / 辅助 0.5 / 稳定 0.25），
//!    而不是「一次训练只针对一个肌群」。
//! 2. **频率只在激活 ≥2（辅助及以上）时才计一次**。稳定肌群不该被算作
//!    「今天专门练过它」。
//!
//! 评估粒度是 10 个肌群（[`crate::muscles::SCORE_GROUPS`]）。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::aerobic::{AerobicGroupLoad, aerobic_sets_by_group};
use crate::date::add_days;
use crate::feeling::{
    FEELING_DEFAULT, FeelingSample, FeelingSource, feeling_of_post, feeling_of_readiness,
    feeling_score,
};
use crate::muscles::{
    HeatLevel, Level, MuscleKey, SCORE_GROUPS, ScoreGroupKey, activation_weight, heat_level_of,
    resolve_activation, score_band_of, score_group_of,
};
use crate::record::{ExerciseRecord, StrengthSetRecord, WorkoutRecord};
use crate::util::{fmt_num, js_round, round1, to_u32_round};

/// 统计窗口：最近 7 天滚动（规范第 1.4 节）。
pub const SCORE_WEEK_DAYS: i64 = 7;
/// 「过去 4 周」基线窗口（重量分对比用，规范第 5.3 节）。
pub const SCORE_BASE_DAYS: i64 = 28;

/// 用户目标（v2 `Goal`）。`keep` 按增肌处理 —— 训练充分度的口径本就一致。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Goal {
    Bulk,
    Cut,
    Keep,
}

/// 规范里只有增肌 / 减脂两套表。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScoreGoal {
    Bulk,
    Cut,
}

/// 目标 → 计分口径：`cut` 之外一律按增肌。
#[must_use]
pub fn score_goal_of(goal: Option<Goal>) -> ScoreGoal {
    match goal {
        Some(Goal::Cut) => ScoreGoal::Cut,
        _ => ScoreGoal::Bulk,
    }
}

/// 三维权重。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Weights {
    pub frequency: f64,
    pub intensity: f64,
    pub feeling: f64,
}

/// 目标权重（规范第 3.1 节）。
pub const SCORE_WEIGHTS: [(ScoreGoal, Weights); 2] = [
    (
        ScoreGoal::Bulk,
        Weights {
            frequency: 0.3,
            intensity: 0.5,
            feeling: 0.2,
        },
    ),
    (
        ScoreGoal::Cut,
        Weights {
            frequency: 0.35,
            intensity: 0.35,
            feeling: 0.3,
        },
    ),
];

/// 目标 → 权重。
#[must_use]
pub fn score_weights(goal: ScoreGoal) -> Weights {
    match goal {
        ScoreGoal::Bulk => SCORE_WEIGHTS[0].1,
        ScoreGoal::Cut => SCORE_WEIGHTS[1].1,
    }
}

/// 强度分内部权重（规范第 5 节）：组数 40% / 次数 30% / 重量 30%。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct IntensitySub {
    pub sets: f64,
    pub reps: f64,
    pub weight: f64,
}

/// 强度分的三项子权重。
pub const INTENSITY_SUB: IntensitySub = IntensitySub {
    sets: 0.4,
    reps: 0.3,
    weight: 0.3,
};

/// 频率分（规范第 4 节）：0→-, 1..4 逐档, ≥5 取尾档。
pub const FREQ_SCORES: [(ScoreGoal, [f64; 5]); 2] = [
    (ScoreGoal::Bulk, [0.0, 55.0, 100.0, 100.0, 85.0]),
    (ScoreGoal::Cut, [0.0, 60.0, 90.0, 100.0, 100.0]),
];
/// 频率 ≥5 次的尾档分。
pub const FREQ_TAIL: [(ScoreGoal, f64); 2] = [(ScoreGoal::Bulk, 70.0), (ScoreGoal::Cut, 85.0)];

/// 频率分：0 次 0 分；1..4 查表；≥5 取尾档。
#[must_use]
pub fn freq_score_of(goal: ScoreGoal, count: usize) -> f64 {
    if count == 0 {
        return 0.0;
    }
    if count >= 5 {
        return match goal {
            ScoreGoal::Bulk => FREQ_TAIL[0].1,
            ScoreGoal::Cut => FREQ_TAIL[1].1,
        };
    }
    match goal {
        ScoreGoal::Bulk => FREQ_SCORES[0].1[count],
        ScoreGoal::Cut => FREQ_SCORES[1].1[count],
    }
}

/// 组数分（规范第 5.1 节）。
///
/// 原表的区间是**闭区间**，且折算后的组数常带小数（辅助动作记 0.5 组），
/// 所以这里记的是每个档位的**上界**并用 `<=` 判：
///
/// ```text
/// 增肌 [1,4]→30 [5,9]→60 [10,14]→85 [15,20]→100 [21,24]→85 >24→60
/// 减脂 [1,3]→30 [4,7]→60 [8,12]→85 [13,18]→100 [19,22]→85 >22→60
/// ```
///
/// 上界必须写成 4/9/14/20/24 配 `<=`。曾在末尾三个档位上用 `<` + 上界 5/10/15…，
/// 那是把 **20 组（规范应得 100）判成了 85** —— 满分区间的上界恰好就是最常落在的那一格。
pub const SETS_STEPS: [(ScoreGoal, &[(f64, f64)]); 2] = [
    (
        ScoreGoal::Bulk,
        &[
            (4.0, 30.0),
            (9.0, 60.0),
            (14.0, 85.0),
            (20.0, 100.0),
            (24.0, 85.0),
        ],
    ),
    (
        ScoreGoal::Cut,
        &[
            (3.0, 30.0),
            (7.0, 60.0),
            (12.0, 85.0),
            (18.0, 100.0),
            (22.0, 85.0),
        ],
    ),
];

/// 组数分的「满分区间」（建议话术判方向用）。
pub const SETS_SWEET: [(ScoreGoal, [f64; 2]); 2] = [
    (ScoreGoal::Bulk, [15.0, 20.0]),
    (ScoreGoal::Cut, [13.0, 18.0]),
];
/// 次数分的「满分区间」。
pub const REPS_SWEET: [(ScoreGoal, [f64; 2]); 2] = [
    (ScoreGoal::Bulk, [6.0, 12.0]),
    (ScoreGoal::Cut, [13.0, 20.0]),
];

/// 目标 → 组数满分区间。
#[must_use]
pub fn sets_sweet(goal: ScoreGoal) -> [f64; 2] {
    match goal {
        ScoreGoal::Bulk => SETS_SWEET[0].1,
        ScoreGoal::Cut => SETS_SWEET[1].1,
    }
}

/// 目标 → 次数满分区间。
#[must_use]
pub fn reps_sweet(goal: ScoreGoal) -> [f64; 2] {
    match goal {
        ScoreGoal::Bulk => REPS_SWEET[0].1,
        ScoreGoal::Cut => REPS_SWEET[1].1,
    }
}

/// 组数分。`sets <= 0` → 0；否则按闭区间上界逐档 `<=`。
#[must_use]
pub fn sets_score_of(goal: ScoreGoal, sets: f64) -> f64 {
    if sets <= 0.0 {
        return 0.0;
    }
    let steps = match goal {
        ScoreGoal::Bulk => SETS_STEPS[0].1,
        ScoreGoal::Cut => SETS_STEPS[1].1,
    };
    for (max, score) in steps {
        if sets <= *max {
            return *score;
        }
    }
    60.0
}

/// 次数分（规范第 5.2 节）：增肌 ≤5→50, ≤12→100, ≤20→85, ≤30→60, >30→40；
/// 减脂 ≤5→40, ≤12→80, ≤20→100, ≤30→85, >30→60。
#[must_use]
pub fn reps_score_of(goal: ScoreGoal, avg_reps: f64) -> f64 {
    let (a, b, c, d, e) = match goal {
        ScoreGoal::Bulk => (50.0, 100.0, 85.0, 60.0, 40.0),
        ScoreGoal::Cut => (40.0, 80.0, 100.0, 85.0, 60.0),
    };
    if avg_reps <= 5.0 {
        a
    } else if avg_reps <= 12.0 {
        b
    } else if avg_reps <= 20.0 {
        c
    } else if avg_reps <= 30.0 {
        d
    } else {
        e
    }
}

/// 自重 / 无重量记录时的重量分。
pub const WEIGHT_BODYWEIGHT: f64 = 50.0;
/// 有重量但无 4 周基线时的重量分。
pub const WEIGHT_NO_BASELINE: f64 = 70.0;

/// 重量分（规范第 5.3 节）：等级型（本应用只能识别「自重」）/ 数字型两分支。
///
/// 比值三档：≥1.05 → 100；≥0.95 → 80；≥0.85 → 60；否则 40。
#[must_use]
pub fn weight_score_of(avg_weight: Option<f64>, base_avg: Option<f64>) -> f64 {
    let Some(avg_weight) = avg_weight else {
        return WEIGHT_BODYWEIGHT;
    };
    if avg_weight <= 0.0 {
        return WEIGHT_BODYWEIGHT;
    }
    let Some(base_avg) = base_avg else {
        return WEIGHT_NO_BASELINE;
    };
    if base_avg <= 0.0 {
        return WEIGHT_NO_BASELINE;
    }
    let ratio = avg_weight / base_avg;
    if ratio >= 1.05 {
        100.0
    } else if ratio >= 0.95 {
        80.0
    } else if ratio >= 0.85 {
        60.0
    } else {
        40.0
    }
}

/// 置信度（规范第 7 节）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Confidence {
    High,
    Mid,
    Low,
}

/// 置信度展示文案。
pub const CONFIDENCE_LABELS: [(Confidence, &str); 3] = [
    (Confidence::High, "高"),
    (Confidence::Mid, "中"),
    (Confidence::Low, "低"),
];

/// 最低分项（建议依据）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WeakKey {
    Frequency,
    Sets,
    Reps,
    Weight,
    Feeling,
}

/// 最低分项展示文案。
pub const WEAK_LABELS: [(WeakKey, &str); 5] = [
    (WeakKey::Frequency, "频率"),
    (WeakKey::Sets, "组数"),
    (WeakKey::Reps, "次数"),
    (WeakKey::Weight, "重量"),
    (WeakKey::Feeling, "体感"),
];

/// 一个计分维度的键。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DimensionKey {
    Frequency,
    Intensity,
    Feeling,
}

/// 强度分内部子项的键。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SubScoreKey {
    Sets,
    Reps,
    Weight,
}

/// 一个计分维度：原始分 + 权重 + 加权贡献。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Dimension {
    pub key: DimensionKey,
    pub label: String,
    /// 原始维度分 0..100
    pub score: u32,
    /// 目标下的权重 0..1
    pub weight: f64,
    /// 加权贡献 = score × weight
    pub contribution: f64,
    /// 一句话依据
    pub note: String,
}

/// 强度分内部的三个子项。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubScore {
    pub key: SubScoreKey,
    pub label: String,
    pub score: u32,
    pub weight: f64,
    pub contribution: f64,
    pub note: String,
}

/// 体感样本的来源构成。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct FeelingSources {
    pub post: usize,
    pub pre: usize,
}

/// 一个评估组的完整评分。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GroupScore {
    pub group: ScoreGroupKey,
    pub label: String,
    /// 练够分 0..100
    pub score: u32,
    /// 规范六段档名
    pub band: String,
    pub band_hint: String,
    /// 热力档位（0..4）
    pub level: HeatLevel,
    /// 本周训练次数（力量日期 ∪ 有氧日期；同日合并为 1 次；力量侧激活 ≥2 才计）
    pub freq_count: usize,
    /// 本周加权正式组数（力量侧，激活折算）
    pub sets: f64,
    /// 本周有氧折算的等效组数（已按激活折算、每肌群每周封顶 6）
    pub aero_sets: f64,
    /// 组数分的实际输入：`max(力量组, min(力量组 + 有氧等效组, 满分区下沿))`
    pub sets_for_score: f64,
    /// 有氧等效组的主要来源显示名（如「跑步」）；无有氧来源为 ''
    pub aero_label: String,
    /// 基线窗（本周之前的 4 周）里「真练到」（激活 ≥2）的组数
    pub base_sets: u32,
    /// 组数分的满分区间
    pub sets_target: [f64; 2],
    /// 本周平均每组次数；`None` = 本周没有可用的次数数据
    pub avg_reps: Option<f64>,
    /// 本周平均单组重量 kg；`None` = 自重 / 无重量记录
    pub avg_weight: Option<f64>,
    /// 过去 4 周同组平均单组重量；`None` = 无基线
    pub base_weight: Option<f64>,
    pub frequency: Dimension,
    pub intensity: Dimension,
    pub sets_score: SubScore,
    pub reps_score: SubScore,
    pub weight_score: SubScore,
    pub feeling: Dimension,
    /// 本周有体感的会话数
    pub feeling_samples: usize,
    pub feeling_sources: FeelingSources,
    /// 体感缺失（规范：默认 60 分并降置信度）
    pub feeling_missing: bool,
    pub confidence: Confidence,
    /// 最低分项
    pub weakest: WeakKey,
    /// 建议（规范第 10 节）
    pub advice: Vec<String>,
    /// 本周该组没有任何刺激
    pub idle: bool,
}

/// 一次练够分计算的完整结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrainingScoreResult {
    pub goal: ScoreGoal,
    pub weights: Weights,
    pub groups: Vec<GroupScore>,
    /// 有记录的组平均分（0..100）；无记录为 0
    pub average: u32,
    pub trained_count: usize,
    pub total_count: usize,
    /// 卡片一句话结论
    pub summary: String,
    /// 完全没有训练记录（整卡隐藏用）
    pub empty: bool,
}

/// 供卡片/抽屉直接渲染的一行（键用组名，避免细肌群重复 39 行）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GroupRow {
    pub key: ScoreGroupKey,
    pub label: String,
    pub score: u32,
    pub level: HeatLevel,
    pub band: String,
    pub note: String,
    pub idle: bool,
}

/// 兼容层开关。v2 的 `compatActive('0.0.1')` 控制「老记录用训练前自评折算体感」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompatLayers {
    /// 是否启用 0.0.1：`postFeeling` 缺失时回退用 `readiness` 折算体感。
    pub readiness_as_feeling: bool,
}

impl Default for CompatLayers {
    fn default() -> Self {
        Self {
            readiness_as_feeling: true,
        }
    }
}

/// 练够分输入。
#[derive(Debug, Clone, Copy)]
pub struct TrainingScoreInput<'a> {
    /// 近 N 天逐组记录（含热身组与 readiness）
    pub sets: &'a [StrengthSetRecord],
    /// 动作库（肌群表兜底）
    pub library: &'a [ExerciseRecord],
    /// 本地今天（`YYYY-MM-DD`）
    pub today: &'a str,
    /// 用户当前目标
    pub goal: Option<Goal>,
    /// 同窗口的运动记录（有氧等效组的原料）；缺省 `&[]` = 完全退回力量口径
    pub workouts: &'a [WorkoutRecord],
    /// 兼容层开关
    pub compat: CompatLayers,
}

impl<'a> TrainingScoreInput<'a> {
    /// 只给必填项：`workouts = &[]`，兼容层默认开启。
    #[must_use]
    pub fn new(
        sets: &'a [StrengthSetRecord],
        library: &'a [ExerciseRecord],
        today: &'a str,
        goal: Option<Goal>,
    ) -> Self {
        Self {
            sets,
            library,
            today,
            goal,
            workouts: &[],
            compat: CompatLayers::default(),
        }
    }
}

#[derive(Debug, Default)]
struct ExerciseAccumulator {
    sets: f64,
    raw_sets: u32,
    numeric_raw_sets: u32,
    reps_sum: f64,
    reps_w: f64,
    weight_sum: f64,
    weight_w: f64,
    days: BTreeSet<String>,
    session_feel: BTreeMap<i64, Option<FeelingSample>>,
    aero: Option<AerobicGroupLoad>,
}

#[derive(Debug, Default)]
struct BaseAccumulator {
    sum: f64,
    n: f64,
    sets: u32,
}

/// 一次会话的体感样本 → 三档 + 来源。
fn feeling_sample_of(rec: &StrengthSetRecord, compat: CompatLayers) -> Option<FeelingSample> {
    if let Some(feeling) = feeling_of_post(rec.post_feeling) {
        return Some(FeelingSample {
            feeling,
            source: FeelingSource::Post,
        });
    }
    if !compat.readiness_as_feeling {
        return None;
    }
    feeling_of_readiness(rec.readiness).map(|feeling| FeelingSample {
        feeling,
        source: FeelingSource::Pre,
    })
}

/// 动作 → 肌群激活表。
///
/// v2 这里走 `libraryMuscles()`（可执行文件里的动作库兜底）；该模块没有随参考副本
/// 提供，因此按 `trainingAdvice.musclesOfExercise` 的兜底等价实现：动作库表非空就用它，
/// 否则按动作名 `resolve_activation`。
fn muscles_of(ex: Option<&ExerciseRecord>, name: &str) -> BTreeMap<MuscleKey, Level> {
    if let Some(ex) = ex {
        if !ex.muscles.is_empty() {
            return ex.muscles.clone();
        }
    }
    resolve_activation(name).unwrap_or_default()
}

/// 主入口：算 10 个肌群的练够分。
#[must_use]
pub fn compute_training_score(input: &TrainingScoreInput<'_>) -> TrainingScoreResult {
    let goal = score_goal_of(input.goal);
    let weights = score_weights(goal);
    let lib_by_id: BTreeMap<&str, &ExerciseRecord> =
        input.library.iter().map(|e| (e.id.as_str(), e)).collect();

    // 窗口：本周 = [today-6, today]；基线 = 本周之前的 28 天。
    let week_start = add_days(input.today, -(SCORE_WEEK_DAYS - 1));
    let base_start = add_days(&week_start, -SCORE_BASE_DAYS);

    let mut week: BTreeMap<ScoreGroupKey, ExerciseAccumulator> = SCORE_GROUPS
        .iter()
        .map(|g| (g.key, ExerciseAccumulator::default()))
        .collect();
    let mut base: BTreeMap<ScoreGroupKey, BaseAccumulator> = SCORE_GROUPS
        .iter()
        .map(|g| (g.key, BaseAccumulator::default()))
        .collect();

    for set in input.sets {
        if set.warmup {
            continue;
        }
        if set.weight_kg.is_none() && set.reps.is_none() && set.sec.is_none() {
            continue;
        }
        let exercise = set
            .exercise_id
            .as_deref()
            .and_then(|id| lib_by_id.get(id).copied());
        let muscles = muscles_of(exercise, &set.exercise_name);
        if muscles.is_empty() {
            continue;
        }

        // 同一组里，一个评估组只按**最高**激活档计一次
        // （胸上束 2 + 胸下束 3 → 胸按主攻算）。
        let mut by_group: BTreeMap<ScoreGroupKey, Level> = BTreeMap::new();
        for (muscle, level) in &muscles {
            let group = score_group_of(*muscle);
            match by_group.get(&group) {
                Some(current) if level <= current => {}
                _ => {
                    by_group.insert(group, *level);
                }
            }
        }

        let in_week = set.date.as_str() >= week_start.as_str();
        let in_base =
            set.date.as_str() >= base_start.as_str() && set.date.as_str() < week_start.as_str();
        if !in_week && !in_base {
            continue;
        }

        for (group, level) in by_group {
            let weight = activation_weight(level);
            if in_week {
                if let Some(acc) = week.get_mut(&group) {
                    acc.sets += weight;
                    acc.raw_sets += 1;
                    if let Some(weight_kg) = set.weight_kg.filter(|v| *v > 0.0) {
                        acc.weight_sum += weight * weight_kg;
                        acc.weight_w += weight;
                        acc.numeric_raw_sets += 1;
                    }
                    if let Some(reps) = set.reps.filter(|v| *v > 0.0) {
                        acc.reps_sum += weight * reps;
                        acc.reps_w += weight;
                    }
                    // 频率与体感只看「真练到」的会话（辅助及以上）。
                    if level >= Level::Assist {
                        acc.days.insert(set.date.clone());
                        acc.session_feel
                            .insert(set.workout_id, feeling_sample_of(set, input.compat));
                    }
                }
            } else if in_base {
                if let Some(acc) = base.get_mut(&group) {
                    // 断练判据只认「真练到」（辅助及以上，与频率同口径）。
                    if level >= Level::Assist {
                        acc.sets += 1;
                    }
                    if let Some(weight_kg) = set.weight_kg.filter(|v| *v > 0.0) {
                        // 基线重量与本周 avgWeight 走同一套加权口径（都按激活档折算）。
                        acc.sum += weight * weight_kg;
                        acc.n += weight;
                    }
                }
            }
        }
    }

    // 有氧等效组：只收本周记录；逐组记录已覆盖的课按 workoutId 跳过
    // （力量课 / HIIT 课落库时既有运动记录又有逐组记录，不跳过就会被记两遍）；
    // 去重按 id 不按 type —— 手动补录的「力量训练」没有逐组记录，正是该走有氧折算的那一类。
    let covered_by_sets: BTreeSet<i64> = input.sets.iter().map(|s| s.workout_id).collect();
    let week_workouts = input
        .workouts
        .iter()
        .filter(|w| w.date.as_str() >= week_start.as_str() && !covered_by_sets.contains(&w.id));
    for (group, load) in aerobic_sets_by_group(week_workouts) {
        if let Some(acc) = week.get_mut(&group) {
            acc.aero = Some(load);
        }
    }

    let groups: Vec<GroupScore> = SCORE_GROUPS
        .iter()
        .map(|g| score_group(g.key, g.label, goal, weights, &week[&g.key], &base[&g.key]))
        .collect();

    let trained: Vec<&GroupScore> = groups.iter().filter(|g| !g.idle).collect();
    let average = if trained.is_empty() {
        0
    } else {
        let sum: f64 = trained.iter().map(|g| f64::from(g.score)).sum();
        to_u32_round(sum / trained.len() as f64)
    };

    let summary = summarize(&groups, &trained, average);
    TrainingScoreResult {
        goal,
        weights,
        trained_count: trained.len(),
        total_count: groups.len(),
        summary,
        empty: trained.is_empty(),
        groups,
        average,
    }
}

/// 本周完全没刺激的组：分数与全部维度都是 0（不做任何「中性默认」的补偿）。
fn idle_group(
    key: ScoreGroupKey,
    label: &str,
    goal: ScoreGoal,
    weights: Weights,
    base_sets: u32,
) -> GroupScore {
    let dim = |key: DimensionKey, label: &str, note: &str| Dimension {
        key,
        label: label.to_string(),
        score: 0,
        weight: match key {
            DimensionKey::Frequency => weights.frequency,
            DimensionKey::Intensity => weights.intensity,
            DimensionKey::Feeling => weights.feeling,
        },
        contribution: 0.0,
        note: note.to_string(),
    };
    let sub = |key: SubScoreKey, label: &str, note: &str| SubScore {
        key,
        label: label.to_string(),
        score: 0,
        weight: match key {
            SubScoreKey::Sets => INTENSITY_SUB.sets,
            SubScoreKey::Reps => INTENSITY_SUB.reps,
            SubScoreKey::Weight => INTENSITY_SUB.weight,
        },
        contribution: 0.0,
        note: note.to_string(),
    };
    GroupScore {
        group: key,
        label: label.to_string(),
        score: 0,
        band: "明显不足".to_string(),
        band_hint: "本周没有任何刺激".to_string(),
        level: 0,
        freq_count: 0,
        sets: 0.0,
        aero_sets: 0.0,
        sets_for_score: 0.0,
        aero_label: String::new(),
        base_sets,
        sets_target: sets_sweet(goal),
        avg_reps: None,
        avg_weight: None,
        base_weight: None,
        frequency: dim(DimensionKey::Frequency, "频率", "本周 0 次"),
        intensity: dim(DimensionKey::Intensity, "强度", "本周没有训练记录"),
        sets_score: sub(SubScoreKey::Sets, "组数", "0 组"),
        reps_score: sub(SubScoreKey::Reps, "次数", "无数据"),
        weight_score: sub(SubScoreKey::Weight, "重量", "无数据"),
        feeling: dim(DimensionKey::Feeling, "体感", "无训练记录"),
        feeling_samples: 0,
        feeling_sources: FeelingSources::default(),
        feeling_missing: true,
        confidence: Confidence::Low,
        weakest: WeakKey::Frequency,
        advice: build_advice(WeakKey::Frequency, goal, 0.0, None, 0.0, true),
        idle: true,
    }
}

/// 单组评分：按规范逐项算，再把三项加权成强度分，最后合成练够分。
fn score_group(
    key: ScoreGroupKey,
    label: &str,
    goal: ScoreGoal,
    weights: Weights,
    acc: &ExerciseAccumulator,
    base: &BaseAccumulator,
) -> GroupScore {
    // 组数分输入 = max(力量组, min(力量组 + 有氧等效组, 满分区下沿))：有氧只往上补，且补到
    // 满分区下沿为止。这一刀必须夹 —— 否则力量 19 组 + 有氧 6 组会被算成 25 组，
    // 落进「>24 组偏多」的降档建议；有氧是补量，不该反过来触发堆量降档。
    let aero_sets_total = acc.aero.as_ref().map_or(0.0, |aero| aero.sets);
    let sweet = sets_sweet(goal);
    let sets_for_score = acc.sets.max((acc.sets + aero_sets_total).min(sweet[0]));
    let idle = sets_for_score <= 0.0;
    let sets = round1(acc.sets);
    let aero_sets = round1(aero_sets_total);
    let aero_label = acc
        .aero
        .as_ref()
        .map_or_else(String::new, |aero| aero.label.clone());
    let mut freq_days: BTreeSet<&str> = acc.days.iter().map(String::as_str).collect();
    if let Some(aero) = &acc.aero {
        freq_days.extend(aero.days.iter().map(String::as_str));
    }
    let freq_count = freq_days.len();

    // 未练：不给任何「中性默认值」留幻觉空间 —— 分数就是 0，档位就是未练。
    if idle {
        return idle_group(key, label, goal, weights, base.sets);
    }

    let avg_reps = if acc.reps_w > 0.0 {
        Some(round1(acc.reps_sum / acc.reps_w))
    } else {
        None
    };
    let avg_weight = if acc.weight_w > 0.0 {
        Some(round1(acc.weight_sum / acc.weight_w))
    } else {
        None
    };
    let base_weight = if base.n > 0.0 {
        Some(round1(base.sum / base.n))
    } else {
        None
    };

    let freq_score = freq_score_of(goal, freq_count);
    let sets_score = sets_score_of(goal, sets_for_score);
    // 没有次数数据（如纯计时动作）时给中性分，不因缺字段判「次数低」。
    let reps_score = avg_reps.map_or(FEELING_DEFAULT, |reps| reps_score_of(goal, reps));
    let weight_score = weight_score_of(avg_weight, base_weight);

    let intensity_raw = sets_score * INTENSITY_SUB.sets
        + reps_score * INTENSITY_SUB.reps
        + weight_score * INTENSITY_SUB.weight;

    let samples: Vec<&FeelingSample> = acc
        .session_feel
        .values()
        .filter_map(Option::as_ref)
        .collect();
    let feeling_missing = samples.is_empty();
    let feeling_raw = if feeling_missing {
        FEELING_DEFAULT
    } else {
        let sum: f64 = samples.iter().map(|s| feeling_score(s.feeling)).sum();
        sum / samples.len() as f64
    };
    let poor_feeling = !feeling_missing && feeling_raw < 60.0;
    let feeling_sources = FeelingSources {
        post: samples
            .iter()
            .filter(|s| s.source == FeelingSource::Post)
            .count(),
        pre: samples
            .iter()
            .filter(|s| s.source == FeelingSource::Pre)
            .count(),
    };

    let total = js_round(
        freq_score * weights.frequency
            + intensity_raw * weights.intensity
            + feeling_raw * weights.feeling,
    )
    .min(100.0);
    let score = to_u32_round(total);

    // 置信度（规范第 7 节）：空表或体感全缺 = 低；三项都齐 = 高。
    let weight_complete =
        acc.raw_sets == 0 || acc.numeric_raw_sets == 0 || acc.numeric_raw_sets == acc.raw_sets;
    let confidence = if freq_count == 0 || feeling_missing {
        Confidence::Low
    } else if freq_count >= 2 && samples.len() >= 2 && weight_complete {
        Confidence::High
    } else {
        Confidence::Mid
    };

    let weak_items = [
        (WeakKey::Frequency, weights.frequency * (100.0 - freq_score)),
        (
            WeakKey::Sets,
            weights.intensity * INTENSITY_SUB.sets * (100.0 - sets_score),
        ),
        (
            WeakKey::Reps,
            weights.intensity * INTENSITY_SUB.reps * (100.0 - reps_score),
        ),
        (
            WeakKey::Weight,
            weights.intensity * INTENSITY_SUB.weight * (100.0 - weight_score),
        ),
        // 体感只在「差」时参与竞争 —— 一般(60) 是规范给的默认值，不该喧宾夺主。
        (
            WeakKey::Feeling,
            if poor_feeling {
                weights.feeling * (100.0 - feeling_raw)
            } else {
                0.0
            },
        ),
    ];
    let weakest = pick_weakest(&weak_items, feeling_missing);

    let band = score_band_of(total);

    let frequency = Dimension {
        key: DimensionKey::Frequency,
        label: "频率".to_string(),
        score: to_u32_round(freq_score),
        weight: weights.frequency,
        contribution: round1(freq_score * weights.frequency),
        note: format!("本周 {freq_count} 次（同日合并计 1 次）"),
    };
    // 组数在文案里的写法：含有氧来源时点明出处，别让「6 组」看起来是举出来的。
    let aero_note = if aero_sets > 0.0 && !aero_label.is_empty() {
        format!("（含{aero_label}等效 {} 组）", fmt_num(aero_sets))
    } else {
        String::new()
    };
    let avg_reps_text = avg_reps.map_or_else(|| "—".to_string(), fmt_num);
    let intensity = Dimension {
        key: DimensionKey::Intensity,
        label: "强度".to_string(),
        score: to_u32_round(intensity_raw),
        weight: weights.intensity,
        contribution: round1(intensity_raw * weights.intensity),
        note: format!(
            "{} 组{aero_note} · 每组约 {avg_reps_text} 次 · {}",
            fmt_num(round1(sets_for_score)),
            weight_note(avg_weight, base_weight)
        ),
    };
    let feeling = Dimension {
        key: DimensionKey::Feeling,
        label: "体感".to_string(),
        score: to_u32_round(feeling_raw),
        weight: weights.feeling,
        contribution: round1(feeling_raw * weights.feeling),
        note: if feeling_missing {
            format!(
                "{} · 按规范默认 60 分计",
                if freq_count > 0 {
                    format!("{freq_count} 次训练均未自评")
                } else {
                    "无训练记录".to_string()
                }
            )
        } else if feeling_sources.pre > 0 {
            format!(
                "本周 {} 次体感，其中 {} 次为旧记录按训练前自评折算",
                samples.len(),
                feeling_sources.pre
            )
        } else {
            format!("本周 {} 次训练后自评的平均分", samples.len())
        },
    };

    let sets_target = sets_sweet(goal);
    let reps_target = reps_sweet(goal);
    let sets_sub = SubScore {
        key: SubScoreKey::Sets,
        label: "组数".to_string(),
        score: to_u32_round(sets_score),
        weight: INTENSITY_SUB.sets,
        contribution: round1(sets_score * INTENSITY_SUB.sets + f64::EPSILON),
        note: format!(
            "{} 组{aero_note} · 满分区间 {}–{} 组",
            fmt_num(round1(sets_for_score)),
            fmt_num(sets_target[0]),
            fmt_num(sets_target[1])
        ),
    };
    let reps_sub = SubScore {
        key: SubScoreKey::Reps,
        label: "次数".to_string(),
        score: to_u32_round(reps_score),
        weight: INTENSITY_SUB.reps,
        contribution: round1(reps_score * INTENSITY_SUB.reps + f64::EPSILON),
        note: avg_reps.map_or_else(
            || "本周无次数数据 · 按中性计".to_string(),
            |reps| {
                format!(
                    "每组约 {} 次 · 满分区间 {}–{} 次",
                    fmt_num(reps),
                    fmt_num(reps_target[0]),
                    fmt_num(reps_target[1])
                )
            },
        ),
    };
    let weight_sub = SubScore {
        key: SubScoreKey::Weight,
        label: "重量".to_string(),
        score: to_u32_round(weight_score),
        weight: INTENSITY_SUB.weight,
        contribution: round1(weight_score * INTENSITY_SUB.weight + f64::EPSILON),
        note: weight_note(avg_weight, base_weight),
    };

    GroupScore {
        group: key,
        label: label.to_string(),
        score,
        band: band.label.to_string(),
        band_hint: band.hint.to_string(),
        level: heat_level_of(total, sets_for_score),
        freq_count,
        sets,
        aero_sets,
        sets_for_score: round1(sets_for_score),
        aero_label,
        base_sets: base.sets,
        sets_target,
        avg_reps,
        avg_weight,
        base_weight,
        frequency,
        intensity,
        sets_score: sets_sub,
        reps_score: reps_sub,
        weight_score: weight_sub,
        feeling,
        feeling_samples: samples.len(),
        feeling_sources,
        feeling_missing,
        confidence,
        weakest,
        advice: build_advice(weakest, goal, round1(sets_for_score), avg_reps, total, idle),
        idle,
    }
}

fn weight_note(avg_weight: Option<f64>, base_weight: Option<f64>) -> String {
    match avg_weight {
        None => "自重 / 无重量记录".to_string(),
        Some(avg) => match base_weight {
            None => format!("平均 {}kg · 无 4 周基线", fmt_num(avg)),
            Some(base) => {
                let pct = js_round((avg / base) * 100.0);
                format!("平均 {}kg · 为 4 周基线的 {}%", fmt_num(avg), fmt_num(pct))
            }
        },
    }
}

/// 取加权损失最大的分项；体感缺失时不让体感项占位（默认 60 是中性值，不是短板）。
#[must_use]
pub fn pick_weakest(items: &[(WeakKey, f64)], feeling_missing: bool) -> WeakKey {
    let mut best = WeakKey::Frequency;
    let mut best_loss = f64::NEG_INFINITY;
    for (key, loss) in items {
        if feeling_missing && *key == WeakKey::Feeling {
            continue;
        }
        if *loss > best_loss {
            best_loss = *loss;
            best = *key;
        }
    }
    best
}

/// 建议（规范第 10 节）：按最低分项给，且区分「少了」与「多了」两个方向。
#[must_use]
pub fn build_advice(
    weakest: WeakKey,
    goal: ScoreGoal,
    sets: f64,
    avg_reps: Option<f64>,
    total: f64,
    idle: bool,
) -> Vec<String> {
    if total >= 100.0 {
        return vec!["已运动充分。保持当前训练，不要盲目加量。".to_string()];
    }
    if idle {
        return vec!["本周该肌群没有训练记录，每周安排 1 次把它带起来。".to_string()];
    }

    match weakest {
        WeakKey::Frequency => vec!["每周增加 1 次该肌群训练。".to_string()],
        WeakKey::Sets => {
            let [lo, hi] = sets_sweet(goal);
            if sets > hi {
                vec![format!("本周 {} 组偏多，可减量并提高强度。", fmt_num(sets))]
            } else {
                vec![format!(
                    "每周加 2–4 组正式组（现 {} 组，满分区间 {}–{} 组）。",
                    fmt_num(sets),
                    fmt_num(lo),
                    fmt_num(hi)
                )]
            }
        }
        WeakKey::Reps => {
            let [lo, hi] = reps_sweet(goal);
            match avg_reps {
                None => vec!["补记每组次数，才能判断次数是否合适。".to_string()],
                Some(reps) if reps > hi => vec!["每组次数过多，可加重量降次数。".to_string()],
                Some(reps) => vec![format!(
                    "每组约 {} 次偏少，可降重量加次数（满分区间 {}–{} 次）。",
                    fmt_num(reps),
                    fmt_num(lo),
                    fmt_num(hi)
                )],
            }
        }
        WeakKey::Weight => vec!["尝试加重，或提高重量等级。".to_string()],
        WeakKey::Feeling => {
            if goal == ScoreGoal::Bulk {
                vec!["不要继续加量，保持频率，降低组数。".to_string()]
            } else {
                vec!["保持频率，降低强度，增加低强度活动。".to_string()]
            }
        }
    }
}

/// 卡片一句话结论：先说最该管的那件事。
#[must_use]
pub fn summarize(groups: &[GroupScore], trained: &[&GroupScore], average: u32) -> String {
    if trained.is_empty() {
        return "本周还没有力量训练记录".to_string();
    }
    let low = trained.iter().filter(|g| g.score < 60).count();
    let idle = groups.len() - trained.len();
    if low > 0 {
        return format!("{low} 个肌群练得不够，建议补量");
    }
    if idle > 0 && average >= 75 {
        return format!("已练的肌群都够了 · {idle} 个本周未练");
    }
    if average >= 90 {
        return "各肌群都练得很充分".to_string();
    }
    if idle > 0 {
        return format!("{idle} 个肌群本周未练");
    }
    "各肌群基本练够，个别有短板".to_string()
}

/// 全 0 档（一片灰、没有信息）判定：整卡隐藏用。
#[must_use]
pub fn score_all_idle(result: &TrainingScoreResult) -> bool {
    result.empty
}

/// 供热力图把「组分数」投影到 39 个细肌群（同组同色）。
#[must_use]
pub fn group_level_map(result: &TrainingScoreResult) -> BTreeMap<MuscleKey, HeatLevel> {
    let by_group: BTreeMap<ScoreGroupKey, HeatLevel> =
        result.groups.iter().map(|g| (g.group, g.level)).collect();
    let mut out = BTreeMap::new();
    for group in SCORE_GROUPS {
        let level = by_group.get(&group.key).copied().unwrap_or(0);
        for muscle in group.members {
            out.insert(*muscle, level);
        }
    }
    out
}

/// 供热力图悬停副标：细肌群 → 「组名 · 分数 · 档名」。
#[must_use]
pub fn group_tooltip_map(result: &TrainingScoreResult) -> BTreeMap<MuscleKey, String> {
    let by_group: BTreeMap<ScoreGroupKey, &GroupScore> =
        result.groups.iter().map(|g| (g.group, g)).collect();
    let mut out = BTreeMap::new();
    for group in SCORE_GROUPS {
        let score = by_group.get(&group.key).copied();
        // 有氧来源要在悬停副标里点出来：同样的 6 组，是举铁还是跑步，用户看一眼就该知道。
        let aero = match score {
            Some(s) if !s.idle && s.aero_sets > 0.0 && !s.aero_label.is_empty() => {
                format!(" · 含{}等效 {} 组", s.aero_label, fmt_num(s.aero_sets))
            }
            _ => String::new(),
        };
        let text = match score {
            Some(s) if !s.idle => {
                format!("{} {} 分 · {}{}", s.label, s.score, s.band, aero)
            }
            _ => format!("{} · 未练", group.label),
        };
        for muscle in group.members {
            out.insert(*muscle, text.clone());
        }
    }
    out
}

/// 供卡片/抽屉：把组分数做成一份可直接渲染的列表。
#[must_use]
pub fn group_rows(result: &TrainingScoreResult) -> Vec<GroupRow> {
    result
        .groups
        .iter()
        .map(|g| {
            let note = if g.idle {
                "本周未练".to_string()
            } else {
                let aero = if g.aero_sets > 0.0 && !g.aero_label.is_empty() {
                    format!("（含{}等效 {} 组）", g.aero_label, fmt_num(g.aero_sets))
                } else {
                    String::new()
                };
                format!(
                    "{} 组{} · {} 次 · 体感 {}",
                    fmt_num(g.sets_for_score),
                    aero,
                    g.freq_count,
                    g.feeling.score
                )
            };
            GroupRow {
                key: g.group,
                label: g.label.clone(),
                score: g.score,
                level: g.level,
                band: g.band.clone(),
                note,
                idle: g.idle,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        Goal, INTENSITY_SUB, ScoreGoal, freq_score_of, reps_score_of, score_goal_of, score_weights,
        sets_score_of, weight_score_of,
    };

    #[test]
    fn weights_are_the_two_v2_tables() {
        assert_eq!(score_goal_of(Some(Goal::Cut)), ScoreGoal::Cut);
        assert_eq!(score_goal_of(Some(Goal::Bulk)), ScoreGoal::Bulk);
        assert_eq!(score_goal_of(Some(Goal::Keep)), ScoreGoal::Bulk);
        assert_eq!(score_goal_of(None), ScoreGoal::Bulk);

        let bulk = score_weights(ScoreGoal::Bulk);
        assert_eq!(bulk.frequency, 0.3);
        assert_eq!(bulk.intensity, 0.5);
        assert_eq!(bulk.feeling, 0.2);
        let cut = score_weights(ScoreGoal::Cut);
        assert_eq!(cut.frequency, 0.35);
        assert_eq!(cut.intensity, 0.35);
        assert_eq!(cut.feeling, 0.3);

        assert_eq!(INTENSITY_SUB.sets, 0.4);
        assert_eq!(INTENSITY_SUB.reps, 0.3);
        assert_eq!(INTENSITY_SUB.weight, 0.3);
    }

    #[test]
    fn frequency_table_boundaries() {
        let bulk = [0, 1, 2, 3, 4, 5, 9];
        let cut = [0, 1, 2, 3, 4, 5, 9];
        assert_eq!(
            bulk.map(|n| freq_score_of(ScoreGoal::Bulk, n)),
            [0.0, 55.0, 100.0, 100.0, 85.0, 70.0, 70.0]
        );
        assert_eq!(
            cut.map(|n| freq_score_of(ScoreGoal::Cut, n)),
            [0.0, 60.0, 90.0, 100.0, 100.0, 85.0, 85.0]
        );
    }

    #[test]
    fn sets_table_uses_closed_upper_bounds() {
        // 20 组必须是 100（v2 注释里点名的坑），24 组是 85，>24 才是 60。
        let cases = [
            (0.0, 0.0),
            (0.25, 30.0),
            (4.0, 30.0),
            (4.1, 60.0),
            (9.0, 60.0),
            (9.1, 85.0),
            (14.0, 85.0),
            (14.1, 100.0),
            (20.0, 100.0),
            (20.1, 85.0),
            (24.0, 85.0),
            (24.1, 60.0),
        ];
        for (sets, score) in cases {
            assert_eq!(
                sets_score_of(ScoreGoal::Bulk, sets),
                score,
                "bulk sets={sets}"
            );
        }
        let cut_cases = [
            (3.0, 30.0),
            (3.5, 60.0),
            (7.0, 60.0),
            (12.0, 85.0),
            (12.1, 100.0),
            (18.0, 100.0),
            (18.1, 85.0),
            (22.0, 85.0),
            (22.1, 60.0),
        ];
        for (sets, score) in cut_cases {
            assert_eq!(
                sets_score_of(ScoreGoal::Cut, sets),
                score,
                "cut sets={sets}"
            );
        }
    }

    #[test]
    fn reps_table_boundaries() {
        let bulk = [5.0, 5.1, 12.0, 12.1, 20.0, 20.1, 30.0, 30.1];
        assert_eq!(
            bulk.map(|r| reps_score_of(ScoreGoal::Bulk, r)),
            [50.0, 100.0, 100.0, 85.0, 85.0, 60.0, 60.0, 40.0]
        );
        let cut = [5.0, 5.1, 12.0, 12.1, 20.0, 20.1, 30.0, 30.1];
        assert_eq!(
            cut.map(|r| reps_score_of(ScoreGoal::Cut, r)),
            [40.0, 80.0, 80.0, 100.0, 100.0, 85.0, 85.0, 60.0]
        );
    }

    #[test]
    fn weight_ratio_boundaries() {
        assert_eq!(weight_score_of(None, Some(50.0)), 50.0);
        assert_eq!(weight_score_of(Some(0.0), Some(50.0)), 50.0);
        assert_eq!(weight_score_of(Some(50.0), None), 70.0);
        assert_eq!(weight_score_of(Some(50.0), Some(0.0)), 70.0);
        // 比值 = 1.05 / 0.95 / 0.85 三档边界
        assert_eq!(weight_score_of(Some(52.5), Some(50.0)), 100.0);
        assert_eq!(weight_score_of(Some(52.4), Some(50.0)), 80.0);
        assert_eq!(weight_score_of(Some(47.5), Some(50.0)), 80.0);
        assert_eq!(weight_score_of(Some(47.4), Some(50.0)), 60.0);
        assert_eq!(weight_score_of(Some(42.5), Some(50.0)), 60.0);
        assert_eq!(weight_score_of(Some(42.4), Some(50.0)), 40.0);
    }
}
