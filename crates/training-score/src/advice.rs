//! 重量推荐（`trainingAdvice.ts` 的移植）。
//!
//! 回答一个问题：**今天这个动作练多重、多少组多少次**。
//!
//! 保留的核心：
//!
//! - e1RM 估算：次数 ≤12 用 Epley `w×(1+r/30)`；13–20 次用 Brzycki `w×36/(37−r)`；
//!   超过 [`MAX_E1RM_REPS`] 视为不可估（返回 0）。
//! - e1RM 加权基线：近 3 次训练按 0.2 / 0.3 / 0.5（越近权重越高）。
//! - 今日状态四因子：恢复 / 容量 / 趋势 / 自评，乘积钳制在 0.85–1.06。
//! - 建议重量：以上次重量为锚，做满计划次数加一档（双重渐进）；状态差降载；
//!   今日极限封顶，且不低于上次已完成的重量。
//! - 每肌群每周容量地标（MEV / MAV / MRV）与减载侦测（连续两周 > MRV）。
//!
//! ## 未移植（参考副本里没有源码，**不猜公式**）
//!
//! - `ExerciseAdvice.trend`：来自 `utils/strengthTrend.ts`，参考副本未提供。
//! - `ExerciseAdvice.load`：来自 `utils/loadBasis.ts`（每侧 / 含杠 / 每只的口径），未提供。
//! - `PlanExercise` 的 `equipment` 只影响 `load`，因此一并省略。
//!
//! 其余字段与文案逐条保留。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::date::days_between;
use crate::from_workout::equipment_of;
use crate::muscles::{
    Level, MuscleKey, ScoreGroupKey, activation_weight, muscle_label, resolve_activation,
    score_group_of,
};
use crate::record::{ExerciseKind, ExerciseRecord, PlanExercise, StrengthSetRecord};
use crate::util::{fmt_advice, fmt_fixed, fmt_num, js_round, round1};

/// 每肌群每周组数地标（MEV / MAV / MRV），针对力量训练的中等强度容量。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct VolumeTarget {
    pub mev: f64,
    pub mav: f64,
    pub mrv: f64,
}

/// 39 条肌束的容量地标（顺序 = v2 `MUSCLE_VOLUME_TARGETS` 的声明顺序）。
pub const MUSCLE_VOLUME_TARGETS: [(MuscleKey, VolumeTarget); 39] = [
    (
        MuscleKey::ChestUp,
        VolumeTarget {
            mev: 4.0,
            mav: 9.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::ChestLow,
        VolumeTarget {
            mev: 4.0,
            mav: 9.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::Lats,
        VolumeTarget {
            mev: 8.0,
            mav: 16.0,
            mrv: 22.0,
        },
    ),
    (
        MuscleKey::TrapsUp,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::TrapsMid,
        VolumeTarget {
            mev: 4.0,
            mav: 10.0,
            mrv: 16.0,
        },
    ),
    (
        MuscleKey::TrapsLow,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::DeltAnt,
        VolumeTarget {
            mev: 4.0,
            mav: 10.0,
            mrv: 16.0,
        },
    ),
    (
        MuscleKey::DeltLat,
        VolumeTarget {
            mev: 4.0,
            mav: 12.0,
            mrv: 18.0,
        },
    ),
    (
        MuscleKey::DeltPost,
        VolumeTarget {
            mev: 4.0,
            mav: 10.0,
            mrv: 16.0,
        },
    ),
    (
        MuscleKey::LowerBack,
        VolumeTarget {
            mev: 4.0,
            mav: 10.0,
            mrv: 16.0,
        },
    ),
    (
        MuscleKey::GluteMax,
        VolumeTarget {
            mev: 4.0,
            mav: 12.0,
            mrv: 20.0,
        },
    ),
    (
        MuscleKey::GluteMed,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::Biceps,
        VolumeTarget {
            mev: 6.0,
            mav: 14.0,
            mrv: 20.0,
        },
    ),
    (
        MuscleKey::Triceps,
        VolumeTarget {
            mev: 6.0,
            mav: 14.0,
            mrv: 20.0,
        },
    ),
    (
        MuscleKey::Forearm,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::QuadsLat,
        VolumeTarget {
            mev: 4.0,
            mav: 10.0,
            mrv: 16.0,
        },
    ),
    (
        MuscleKey::QuadsRec,
        VolumeTarget {
            mev: 4.0,
            mav: 10.0,
            mrv: 16.0,
        },
    ),
    (
        MuscleKey::QuadsMed,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::Adductors,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::Hamstrings,
        VolumeTarget {
            mev: 6.0,
            mav: 14.0,
            mrv: 20.0,
        },
    ),
    (
        MuscleKey::Calves,
        VolumeTarget {
            mev: 6.0,
            mav: 14.0,
            mrv: 20.0,
        },
    ),
    (
        MuscleKey::Soleus,
        VolumeTarget {
            mev: 4.0,
            mav: 10.0,
            mrv: 16.0,
        },
    ),
    (
        MuscleKey::Tibialis,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::Abs,
        VolumeTarget {
            mev: 4.0,
            mav: 12.0,
            mrv: 20.0,
        },
    ),
    (
        MuscleKey::Obliques,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::Scm,
        VolumeTarget {
            mev: 2.0,
            mav: 6.0,
            mrv: 10.0,
        },
    ),
    (
        MuscleKey::TeresMajor,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::Rhomboids,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::RotatorCuff,
        VolumeTarget {
            mev: 2.0,
            mav: 6.0,
            mrv: 12.0,
        },
    ),
    (
        MuscleKey::SerratusAnt,
        VolumeTarget {
            mev: 1.0,
            mav: 4.0,
            mrv: 8.0,
        },
    ),
    (
        MuscleKey::Iliopsoas,
        VolumeTarget {
            mev: 1.0,
            mav: 4.0,
            mrv: 8.0,
        },
    ),
    (
        MuscleKey::GluteMin,
        VolumeTarget {
            mev: 1.0,
            mav: 4.0,
            mrv: 10.0,
        },
    ),
    (
        MuscleKey::VastusIntermedius,
        VolumeTarget {
            mev: 2.0,
            mav: 8.0,
            mrv: 14.0,
        },
    ),
    (
        MuscleKey::LevatorScapulae,
        VolumeTarget {
            mev: 1.0,
            mav: 4.0,
            mrv: 8.0,
        },
    ),
    (
        MuscleKey::TibialisPost,
        VolumeTarget {
            mev: 1.0,
            mav: 4.0,
            mrv: 8.0,
        },
    ),
    (
        MuscleKey::Fibularis,
        VolumeTarget {
            mev: 1.0,
            mav: 4.0,
            mrv: 8.0,
        },
    ),
    (
        MuscleKey::Plantaris,
        VolumeTarget {
            mev: 0.0,
            mav: 2.0,
            mrv: 6.0,
        },
    ),
    (
        MuscleKey::Popliteus,
        VolumeTarget {
            mev: 0.0,
            mav: 2.0,
            mrv: 6.0,
        },
    ),
    (
        MuscleKey::QuadratusFemoris,
        VolumeTarget {
            mev: 0.0,
            mav: 2.0,
            mrv: 6.0,
        },
    ),
];

/// 肌束 → 容量地标。
#[must_use]
pub fn volume_target(muscle: MuscleKey) -> Option<VolumeTarget> {
    MUSCLE_VOLUME_TARGETS
        .iter()
        .find(|(key, _)| *key == muscle)
        .map(|(_, target)| *target)
}

/// 增肌目标强度：留 2 次余量（RIR 2 ≈ RPE 8，对应约 95% 的当日极限）。
pub const DEFAULT_TARGET_RIR: u8 = 2;

/// 自评 1..5 → readiness 系数。
#[must_use]
pub fn readiness_factor(rating: u8) -> f64 {
    match rating {
        1 => 0.9,
        2 => 0.95,
        3 => 1.0,
        4 => 1.02,
        5 => 1.04,
        _ => 1.0,
    }
}

/// 可估算 1RM 的次数上限。
///
/// Brzycki 的系数 `36/(37−r)` 在 r 逼近 37 时发散；20 是这条曲线还站得住的最后一格。
/// 超出上限一律返回 0 =「不可估」，由调用方按「没有估算值」处理。
pub const MAX_E1RM_REPS: f64 = 20.0;

/// 估算 1RM：次数 ≤12 用 Epley，13–[`MAX_E1RM_REPS`] 用 Brzycki；次数 ≤0 或 > 上限视为不可估。
#[must_use]
pub fn estimate_one_rep_max(weight_kg: f64, reps: f64) -> f64 {
    if !weight_kg.is_finite() || !reps.is_finite() || weight_kg <= 0.0 || reps <= 0.0 {
        return 0.0;
    }
    if reps > MAX_E1RM_REPS {
        return 0.0;
    }
    if reps > 12.0 {
        (weight_kg * 36.0) / (37.0 - reps)
    } else {
        weight_kg * (1.0 + reps / 30.0)
    }
}

/// [`estimate_one_rep_max`] 的反函数：给定估算极限与目标次数，回推工作重量。
#[must_use]
pub fn weight_for_reps(e1rm: f64, reps: f64) -> f64 {
    if !e1rm.is_finite() || !reps.is_finite() || e1rm <= 0.0 || reps <= 0.0 {
        return 0.0;
    }
    if reps > MAX_E1RM_REPS {
        return 0.0;
    }
    if reps > 12.0 {
        (e1rm * (37.0 - reps)) / 36.0
    } else {
        e1rm / (1.0 + reps / 30.0)
    }
}

/// 按器材步进取整（向下取整到步进，避免建议重量超出今日能力）；`step ≤ 0` = 不取整。
#[must_use]
pub fn round_to_step(kg: f64, step: f64) -> f64 {
    if !kg.is_finite() {
        return kg;
    }
    if step <= 0.0 || step.is_nan() {
        return round1(kg);
    }
    js_round((kg / step + 1e-6).floor() * step * 10.0) / 10.0
}

/// 近 3 次训练的 e1RM 加权基线（越近权重越高：0.2 / 0.3 / 0.5）。
#[must_use]
pub fn weighted_baseline(e1rms: &[f64]) -> Option<f64> {
    let recent = if e1rms.len() > 3 {
        &e1rms[e1rms.len() - 3..]
    } else {
        e1rms
    };
    if recent.is_empty() {
        return None;
    }
    let weights: &[f64] = match recent.len() {
        3 => &[0.2, 0.3, 0.5],
        2 => &[0.35, 0.65],
        _ => &[1.0],
    };
    let mut sum = 0.0;
    let mut weight_sum = 0.0;
    for (index, value) in recent.iter().enumerate() {
        let weight = weights.get(index).copied().unwrap_or(0.5);
        sum += value * weight;
        weight_sum += weight;
    }
    if weight_sum > 0.0 {
        Some(sum / weight_sum)
    } else {
        None
    }
}

/// 恢复项：同主攻肌群上次训练距今的小时数 → 系数。
///
/// 无记录 = 中性 1.0，不是扣分：没数据不等于没恢复。
#[must_use]
pub fn recovery_factor(hours_since: Option<f64>) -> f64 {
    let Some(hours) = hours_since else {
        return 1.0;
    };
    if !hours.is_finite() {
        return 1.0;
    }
    if hours < 24.0 {
        0.9
    } else if hours < 48.0 {
        0.95
    } else if hours < 72.0 {
        1.0
    } else if hours < 120.0 {
        1.02
    } else {
        0.98
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MuscleLoadStatus {
    Low,
    Ok,
    High,
    Over,
}

/// 一条肌群的周容量地标行。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MuscleLoadRow {
    pub muscle: MuscleKey,
    pub label: String,
    /// 近 volumeDays 天的加权组数
    pub sets: f64,
    pub mev: f64,
    pub mav: f64,
    pub mrv: f64,
    pub status: MuscleLoadStatus,
    /// 最近一次练到该肌群的日期（含间接刺激）
    pub last_date: Option<String>,
}

/// 四因子的键。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReadinessFactorKey {
    Recovery,
    Volume,
    Trend,
    #[serde(rename = "self")]
    SelfRating,
}

/// 今日状态的一个因子。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReadinessFactor {
    pub key: ReadinessFactorKey,
    pub label: String,
    pub value: f64,
    pub note: String,
}

/// 全局今日状态（页面抬头展示）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GlobalReadiness {
    pub score: f64,
    pub factors: Vec<ReadinessFactor>,
}

/// 单个动作的建议。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExerciseAdvice {
    pub exercise_id: String,
    pub name: String,
    pub kind: ExerciseKind,
    pub suggested_weight: Option<f64>,
    pub suggested_reps: Option<f64>,
    pub suggested_sets: f64,
    /// 目标余力（RIR）；力量动作为 2，其余为 `None`
    pub target_rir: Option<u8>,
    pub weight_step: f64,
    /// 平均状态：近几次训练的 e1RM 加权基线
    pub baseline_e1rm: Option<f64>,
    /// 今日极限状态：基线 × readiness
    pub today_ceiling: Option<f64>,
    /// 该动作的今日状态系数（0.85–1.06）
    pub readiness: f64,
    pub last_weight: Option<f64>,
    pub last_reps: Option<f64>,
    pub last_date: Option<String>,
    /// 历史最高：单组最大重量（不限窗口）
    pub best_weight: Option<f64>,
    pub best_reps: Option<f64>,
    pub best_date: Option<String>,
    /// 历史最高估算极限 e1RM（不限窗口）
    pub best_e1rm: Option<f64>,
    pub has_history: bool,
    /// 逐条中文依据
    pub rationale: Vec<String>,
    /// 该动作自己的今日状态四因子
    pub factors: Vec<ReadinessFactor>,
    /// 锚定修正一句话（做满递增 / 状态差降载），无修正时为 `None`
    pub anchor_note: Option<String>,
    /// 这个建议有多可信：`measured` 有本动作历史，`transferred` 靠同类外推，
    /// `first` 完全没有依据（第一次做这个动作）。
    #[serde(default)]
    pub confidence: String,
    /// 外推时借用了哪个动作的历史（`confidence == "transferred"` 时有值）。
    #[serde(default)]
    pub transfer_from: Option<String>,
}

/// 器械换算系数：把「A 器械上的重量」换成「B 器械上的等效重量」。
///
/// 只处理能说得清的几组关系，其余一律 1.0（不猜）：
/// - 同器械 → 1.0
/// - 杠铃 ↔ 哑铃：哑铃要分别稳定两只，同重量更难 → 哑铃侧 ×0.85
/// - 杠铃/哑铃 ↔ 绳索/器械：导轨与凸轮让同一重量更省力 → ×0.9（从自由重量换算过去）
/// - 器械 ↔ 绳索：两者都是「配重块读数」，按 1.0
///
/// 这套系数是**保守的**：宁可给低一档让用户加，也不给高了让人第一组就失败。
/// 器械家族：自由重量 / 导轨配重 / 其它。
///
/// 「同类器械」换算只在自由重量与导轨之间才有意义——同家族的换算系数是 1，
/// 不需要学。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EquipmentFamily {
    Free,
    Guided,
    Other,
}

fn equipment_family(equipment: Option<&str>) -> EquipmentFamily {
    match equipment {
        Some("barbell" | "dumbbell" | "ez barbell" | "kettlebell") => EquipmentFamily::Free,
        // 史密斯是导轨：轨迹固定，与自由重量不是一回事。
        Some("cable" | "leverage machine" | "machine" | "smith") => EquipmentFamily::Guided,
        _ => EquipmentFamily::Other,
    }
}

fn median(values: &mut [f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    Some(values[values.len() / 2])
}

/// 用**这个用户自己的**历史反推「导轨 / 自由重量」的比值。
///
/// 通用表里写的是 0.9，但每个人的器械配重刻度、杠杆比都不一样：有人器械偏轻
/// （比值 0.7），有人偏重（1.1）。同一肌群在两种器械上各练过 2 次以上之后，
/// 就能算出他自己的系数，比通用值准得多。
///
/// 结果钳在 `[0.5, 1.8]`：超出这个范围多半是动作不同源（比如器械硬拉 vs 杠铃
/// 弯举都归到同一组），不能拿来换算。
fn learned_ratio(
    group: ScoreGroupKey,
    e1rms: &BTreeMap<ScoreGroupKey, (Vec<f64>, Vec<f64>)>,
) -> Option<f64> {
    let (free, guided) = e1rms.get(&group)?;
    if free.len() < 2 || guided.len() < 2 {
        return None;
    }
    let mut free_sorted = free.clone();
    let mut guided_sorted = guided.clone();
    let free_median = median(&mut free_sorted)?;
    let guided_median = median(&mut guided_sorted)?;
    if free_median <= 0.0 {
        return None;
    }
    Some(clamp(guided_median / free_median, 0.5, 1.8).max(0.01))
}

/// 优先用用户自己的比值，没有就退回通用表。
fn learned_or_default_factor(
    group: ScoreGroupKey,
    from: Option<&str>,
    to: Option<&str>,
    e1rms: &BTreeMap<ScoreGroupKey, (Vec<f64>, Vec<f64>)>,
) -> f64 {
    let from_family = equipment_family(from);
    let to_family = equipment_family(to);
    // 只有「跨家族」才谈得上学习：杠铃 ↔ 哑铃同属自由重量，但哑铃要分别稳定
    // 两只，通用表里的 0.85 仍然适用，不能被「同家族 = 1.0」吃掉。
    if from_family == to_family {
        return equipment_factor(from, to);
    }
    if let Some(ratio) = learned_ratio(group, e1rms) {
        // `ratio` 的定义是「导轨 / 自由重量」。往导轨换就用它，往自由重量换就取倒数。
        return if to_family == EquipmentFamily::Guided {
            ratio
        } else if to_family == EquipmentFamily::Free {
            1.0 / ratio
        } else {
            1.0
        };
    }
    equipment_factor(from, to)
}

fn equipment_factor(from: Option<&str>, to: Option<&str>) -> f64 {
    let (Some(from), Some(to)) = (from, to) else {
        return 1.0;
    };
    if from == to {
        return 1.0;
    }
    let free = |e: &str| e == "barbell" || e == "dumbbell" || e == "ez barbell" || e == "smith";
    let guided = |e: &str| e == "cable" || e == "leverage machine" || e == "machine";
    if free(from) && free(to) {
        return 0.85;
    }
    if free(from) && guided(to) {
        return 0.9;
    }
    if guided(from) && free(to) {
        return 1.1;
    }
    1.0
}

/// 建议引擎输出。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrainingAdvice {
    pub readiness: GlobalReadiness,
    /// 键 = exerciseId（为空时用动作名）。v2 是插入序对象，这里用 `BTreeMap` 排序。
    pub per_exercise: BTreeMap<String, ExerciseAdvice>,
    pub muscle_load: Vec<MuscleLoadRow>,
    pub summary: String,
}

/// 建议引擎输入。
#[derive(Debug, Clone, Copy)]
pub struct TrainingAdviceInput<'a> {
    /// 近 N 天逐组记录（含热身组）
    pub sets: &'a [StrengthSetRecord],
    /// 动作库（肌群表、重量步进、默认处方）
    pub library: &'a [ExerciseRecord],
    /// 今日课程的处方（可为空：只算周容量）
    pub plan_exercises: &'a [PlanExercise],
    /// 本地今天（`YYYY-MM-DD`）
    pub today: &'a str,
    /// 今日状态自评 1..5；`None` = 未自评（纯自动推断）
    pub self_rating: Option<u8>,
    /// 容量统计窗口（天），默认 7
    pub volume_days: Option<u32>,
}

impl<'a> TrainingAdviceInput<'a> {
    #[must_use]
    pub fn new(
        sets: &'a [StrengthSetRecord],
        library: &'a [ExerciseRecord],
        plan_exercises: &'a [PlanExercise],
        today: &'a str,
    ) -> Self {
        Self {
            sets,
            library,
            plan_exercises,
            today,
            self_rating: None,
            volume_days: None,
        }
    }
}

#[derive(Debug, Clone)]
struct SessionPerf {
    workout_id: i64,
    date: String,
    top_weight: f64,
    top_reps: f64,
    e1rm: f64,
    working: Vec<(f64, f64)>,
}

#[derive(Debug, Clone)]
struct ExerciseStat {
    sessions: Vec<SessionPerf>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Intent {
    Up,
    Down,
    Hold,
}

fn clamp(value: f64, lo: f64, hi: f64) -> f64 {
    value.max(lo).min(hi)
}

fn muscles_of_exercise(
    exercise: Option<&ExerciseRecord>,
    name: &str,
) -> BTreeMap<MuscleKey, Level> {
    if let Some(exercise) = exercise {
        if !exercise.muscles.is_empty() {
            return exercise.muscles.clone();
        }
        // 动作库的 target 比从名字里猜准：1324 条动作只有 19 个取值，且是人工标的。
        if let Some(target) = exercise.target.as_deref() {
            let from_target = crate::muscles::muscles_from_target(target);
            if !from_target.is_empty() {
                return from_target;
            }
        }
    }
    resolve_activation(name).unwrap_or_default()
}

fn baseline_of_sessions(sessions: &[SessionPerf]) -> Option<f64> {
    let recent = if sessions.len() > 3 {
        &sessions[sessions.len() - 3..]
    } else {
        sessions
    };
    let values: Vec<f64> = recent.iter().map(|session| session.e1rm).collect();
    weighted_baseline(&values)
}

/// 主入口：算每肌群容量与今日每个动作的重量建议。
#[must_use]
pub fn compute_training_advice(input: &TrainingAdviceInput<'_>) -> TrainingAdvice {
    let lib_by_id: BTreeMap<&str, &ExerciseRecord> = input
        .library
        .iter()
        .map(|exercise| (exercise.id.as_str(), exercise))
        .collect();

    /* ---- 1. 按动作聚合历史（正式组） ---- */
    let mut stats: BTreeMap<String, ExerciseStat> = BTreeMap::new();
    for record in input.sets {
        if record.warmup {
            continue;
        }
        let (Some(weight_kg), Some(reps)) = (record.weight_kg, record.reps) else {
            continue;
        };
        if record.kind != ExerciseKind::Strength {
            continue;
        }
        // 助力器械与弹力带没有可比的绝对负荷：算进 e1RM 会把基线拉低，
        // 于是「建议重量」会一路往下掉。这里直接不参与。
        //
        // 注意**不做单位换算**：同一个动作的记录口径一致（要么都每只、要么都总重），
        // e1RM 与建议值保持录入单位，用户看到的数字就是他该往器械上放的数字。
        if matches!(record.load_basis.as_deref(), Some("assist" | "band")) {
            continue;
        }
        let key = record
            .exercise_id
            .clone()
            .unwrap_or_else(|| record.exercise_name.clone());
        let stat = stats.entry(key.clone()).or_insert_with(|| ExerciseStat {
            sessions: Vec::new(),
        });
        let index = match stat
            .sessions
            .iter()
            .position(|session| session.workout_id == record.workout_id)
        {
            Some(index) => index,
            None => {
                stat.sessions.push(SessionPerf {
                    workout_id: record.workout_id,
                    date: record.date.clone(),
                    top_weight: weight_kg,
                    top_reps: reps,
                    e1rm: 0.0,
                    working: Vec::new(),
                });
                stat.sessions.len() - 1
            }
        };
        let perf = &mut stat.sessions[index];
        perf.working.push((weight_kg, reps));
        let one_rm = estimate_one_rep_max(weight_kg, reps);
        if one_rm > perf.e1rm {
            perf.e1rm = one_rm;
            perf.top_weight = weight_kg;
            perf.top_reps = reps;
        }
    }
    for stat in stats.values_mut() {
        stat.sessions.sort_by(|a, b| {
            a.date
                .cmp(&b.date)
                .then_with(|| a.workout_id.cmp(&b.workout_id))
        });
    }

    /* ---- 2. 每肌群近 volumeDays 天加权组数 + 上一窗口 + 最近训练日期 ---- */
    let volume_days = i64::from(input.volume_days.unwrap_or(7));
    let mut weekly: BTreeMap<MuscleKey, f64> = BTreeMap::new();
    let mut weekly_prev: BTreeMap<MuscleKey, f64> = BTreeMap::new();
    let mut last_trained: BTreeMap<MuscleKey, String> = BTreeMap::new();
    let mut primary_last: BTreeMap<MuscleKey, String> = BTreeMap::new();
    // 窗口是**含今天在内**的 volumeDays 个日历天（默认 7 → [today−6, today]），
    // 与练够分的 SCORE_WEEK_DAYS 同口径。
    let window_start = crate::date::add_days(input.today, -(volume_days - 1));
    let prev_window_start = crate::date::add_days(input.today, -(volume_days * 2 - 1));
    for record in input.sets {
        if record.warmup {
            continue;
        }
        if record.weight_kg.is_none() && record.reps.is_none() && record.sec.is_none() {
            continue;
        }
        let exercise = record
            .exercise_id
            .as_deref()
            .and_then(|id| lib_by_id.get(id).copied());
        let muscles = muscles_of_exercise(exercise, &record.exercise_name);
        for (muscle, level) in &muscles {
            let weight = activation_weight(*level);
            if record.date.as_str() >= window_start.as_str() {
                *weekly.entry(*muscle).or_insert(0.0) += weight;
            } else if record.date.as_str() >= prev_window_start.as_str() {
                *weekly_prev.entry(*muscle).or_insert(0.0) += weight;
            }
            let newer = match last_trained.get(muscle) {
                None => true,
                Some(prev) => record.date.as_str() > prev.as_str(),
            };
            if newer {
                last_trained.insert(*muscle, record.date.clone());
            }
            if *level == Level::Primary {
                let newer = match primary_last.get(muscle) {
                    None => true,
                    Some(prev) => record.date.as_str() > prev.as_str(),
                };
                if newer {
                    primary_last.insert(*muscle, record.date.clone());
                }
            }
        }
    }

    /* ---- 3. 目标区间与肌群容量行 ---- */
    let mut muscle_load: Vec<MuscleLoadRow> = MUSCLE_VOLUME_TARGETS
        .iter()
        .map(|(muscle, target)| {
            let sets_done = round1(weekly.get(muscle).copied().unwrap_or(0.0));
            let status = if sets_done > target.mrv {
                MuscleLoadStatus::Over
            } else if sets_done > target.mav {
                MuscleLoadStatus::High
            } else if sets_done < target.mev {
                MuscleLoadStatus::Low
            } else {
                MuscleLoadStatus::Ok
            };
            MuscleLoadRow {
                muscle: *muscle,
                label: muscle_label(*muscle).to_string(),
                sets: sets_done,
                mev: target.mev,
                mav: target.mav,
                mrv: target.mrv,
                status,
                last_date: last_trained.get(muscle).cloned(),
            }
        })
        .collect();
    muscle_load.sort_by(|a, b| b.sets.total_cmp(&a.sets));

    /* ---- 4. 逐动作建议 ---- */
    let self_rating = input.self_rating.filter(|rating| *rating != 0);
    let self_factor = self_rating.map_or(1.0, readiness_factor);
    let mut readiness_list: Vec<f64> = Vec::new();
    let mut global_factors: Vec<ReadinessFactor> = Vec::new();
    let mut per_exercise: BTreeMap<String, ExerciseAdvice> = BTreeMap::new();

    let mut name_by_key: BTreeMap<&str, &str> = BTreeMap::new();
    for record in input.sets {
        if record.warmup || record.exercise_name.is_empty() {
            continue;
        }
        let key = record
            .exercise_id
            .as_deref()
            .unwrap_or(record.exercise_name.as_str());
        name_by_key
            .entry(key)
            .or_insert(record.exercise_name.as_str());
    }
    // ---- 用户自己的器械比值 ----
    //
    // 按评估组收集「自由重量」与「导轨配重」两种器械上的 e1RM 样本，供换算用。
    let mut e1rms: BTreeMap<ScoreGroupKey, (Vec<f64>, Vec<f64>)> = BTreeMap::new();
    for (key, stat) in &stats {
        let Some(name) = name_by_key.get(key.as_str()) else {
            continue;
        };
        let family = equipment_family(equipment_of(name));
        if family == EquipmentFamily::Other {
            continue;
        }
        let Some(activation) = resolve_activation(name) else {
            continue;
        };
        for muscle in activation.keys() {
            if activation.get(muscle) != Some(&Level::Primary) {
                continue;
            }
            let entry = e1rms.entry(score_group_of(*muscle)).or_default();
            for session in &stat.sessions {
                if !(session.e1rm.is_finite() && session.e1rm > 0.0) {
                    continue;
                }
                if family == EquipmentFamily::Free {
                    entry.0.push(session.e1rm);
                } else {
                    entry.1.push(session.e1rm);
                }
            }
        }
    }
    let learned_ratios = &e1rms;

    // ---- 同肌群外推索引 ----
    //
    // 用户真正的痛点不是「这个动作练多重」（那有历史），而是「换了个器械/动作，
    // 我该从多重开始」。这里为每个评估组建一个「最近练过、且有重量」的代表，
    // 供没有历史的动作借用。
    //
    // 只用**主攻**肌群：借「胸」的动作去推「三头」的重量会离谱，宁可给空。
    let mut transfer: BTreeMap<ScoreGroupKey, (String, f64, Option<&'static str>, String)> =
        BTreeMap::new();
    for (key, stat) in &stats {
        let Some(last) = stat.sessions.last() else {
            continue;
        };
        // **门槛**：至少 2 次训练才值得当基线。
        // 只练过一次的重量可能是当天试重、也可能动作做走了，拿它当起点会把人带偏。
        if stat.sessions.len() < 2 {
            continue;
        }
        if !(last.top_weight.is_finite() && last.top_weight > 0.0) {
            continue;
        }
        let Some(name) = name_by_key.get(key.as_str()) else {
            continue;
        };
        // 候选动作的肌群也要走同一套解析：优先动作库的 `target`，其次名字规则。
        // 只按名字解析会让「库里能查到、但名字猜不到」的动作被漏掉。
        let lib = input
            .library
            .iter()
            .find(|entry| entry.name == *name || entry.id == *key);
        let activation = muscles_of_exercise(lib, name);
        if activation.is_empty() {
            continue;
        }
        for muscle in activation.keys() {
            if activation.get(muscle) != Some(&Level::Primary) {
                continue;
            }
            let group = score_group_of(*muscle);
            let replace = match transfer.get(&group) {
                None => true,
                Some((_, _, _, date)) => last.date > *date,
            };
            if replace {
                transfer.insert(
                    group,
                    (
                        (*name).to_string(),
                        last.top_weight,
                        equipment_of(name),
                        last.date.clone(),
                    ),
                );
            }
        }
    }

    for item in input.plan_exercises {
        let lib = lib_by_id.get(item.exercise_id.as_str()).copied();
        let key = if item.exercise_id.is_empty() {
            item.name.clone()
        } else {
            item.exercise_id.clone()
        };
        let stat = stats.get(&key);
        let name = lib.map_or_else(|| item.name.clone(), |exercise| exercise.name.clone());
        let weight_step = lib
            .and_then(|exercise| exercise.weight_step)
            .filter(|step| *step > 0.0)
            .unwrap_or(0.0);
        let target_reps = item
            .reps
            .or_else(|| lib.and_then(|exercise| exercise.default_reps))
            .unwrap_or(8.0);
        let target_sets = item
            .sets
            .or_else(|| lib.and_then(|exercise| exercise.default_sets))
            .unwrap_or(3.0);
        let mut rationale: Vec<String> = Vec::new();

        if item.kind != ExerciseKind::Strength {
            per_exercise.insert(
                key.clone(),
                ExerciseAdvice {
                    exercise_id: key,
                    name,
                    kind: item.kind,
                    suggested_weight: None,
                    suggested_reps: None,
                    suggested_sets: target_sets,
                    target_rir: None,
                    weight_step,
                    baseline_e1rm: None,
                    today_ceiling: None,
                    readiness: 1.0,
                    last_weight: None,
                    last_reps: None,
                    last_date: None,
                    best_weight: None,
                    best_reps: None,
                    best_date: None,
                    best_e1rm: None,
                    has_history: false,
                    rationale: vec![if item.kind == ExerciseKind::Timed {
                        "计时动作不做重量建议".to_string()
                    } else {
                        "有氧动作不做重量建议".to_string()
                    }],
                    factors: Vec::new(),
                    anchor_note: None,
                    confidence: "first".to_string(),
                    transfer_from: None,
                },
            );
            continue;
        }

        let map = muscles_of_exercise(lib, &name);
        let primaries: Vec<MuscleKey> = map
            .iter()
            .filter(|(_, level)| **level == Level::Primary)
            .map(|(muscle, _)| *muscle)
            .collect();
        let relevant: Vec<MuscleKey> = if primaries.is_empty() {
            map.keys().copied().collect()
        } else {
            primaries
        };

        // 恢复项：同主攻肌群上次训练距今的小时数（整天 × 24 近似）。
        let mut hours_since: Option<f64> = None;
        let mut recovery_muscle: Option<MuscleKey> = None;
        for muscle in &relevant {
            let Some(date) = primary_last
                .get(muscle)
                .or_else(|| last_trained.get(muscle))
            else {
                continue;
            };
            let hours = (days_between(date, input.today).max(0) as f64) * 24.0;
            let better = match hours_since {
                None => true,
                Some(current) => hours < current,
            };
            if better {
                hours_since = Some(hours);
                recovery_muscle = Some(*muscle);
            }
        }
        let recovery = recovery_factor(hours_since);
        let recovery_note = match hours_since {
            None => "该肌群近期无训练记录".to_string(),
            Some(hours) => {
                let label = recovery_muscle.map_or("肌群", muscle_label);
                // 文案必须按**小时数**判断，不能只看系数：系数 0.98 既可能来自
                // 「昨天练过还没恢复」，也可能来自「两个月没练、状态退化」。
                // 一律写成「尚未恢复」在后者是错的（实测踩到：1416h 说尚未恢复）。
                let state = if hours < 48.0 {
                    "尚未恢复"
                } else if hours > 336.0 {
                    // 14 天以上没练：不是没恢复，是掉了。
                    "久未训练，按保守值起步"
                } else if recovery >= 1.02 {
                    "超量恢复窗口"
                } else {
                    "已恢复"
                };
                format!("{label}距上次训练 {}h（{state}）", fmt_num(js_round(hours)))
            }
        };

        // 容量项：主攻肌群里「最接近/超出上限」的那个。
        let mut volume_factor = 1.0;
        let mut volume_note = "本周容量适中".to_string();
        let mut worst: Option<&MuscleLoadRow> = None;
        for muscle in &relevant {
            let Some(row) = muscle_load.iter().find(|row| row.muscle == *muscle) else {
                continue;
            };
            let better = match worst {
                None => true,
                Some(current) => row.sets / row.mav > current.sets / current.mav,
            };
            if better {
                worst = Some(row);
            }
        }
        if let Some(worst) = worst {
            volume_factor = if worst.sets > worst.mrv {
                0.92
            } else if worst.sets > worst.mav {
                0.97
            } else {
                1.0
            };
            volume_note = format!(
                "本周{} {} 组{}",
                worst.label,
                fmt_num(worst.sets),
                if volume_factor < 1.0 {
                    "，容量偏高，今日建议重量已相应下调"
                } else {
                    ""
                }
            );
        }

        // 趋势项：上次 e1RM 相对基线的偏离。
        let last = stat.and_then(|stat| stat.sessions.last());
        let baseline_e1rm = stat.and_then(|stat| baseline_of_sessions(&stat.sessions));
        let trend_factor = match (last, baseline_e1rm) {
            (Some(last), Some(baseline)) if last.e1rm < baseline * 0.95 => 0.97,
            _ => 1.0,
        };
        let trend_note = match last {
            Some(last) => format!(
                "上次 {}kg × {}（估算 1RM {}kg）",
                fmt_advice(last.top_weight),
                fmt_advice(last.top_reps),
                fmt_num(js_round(last.e1rm))
            ),
            None => "暂无历史记录".to_string(),
        };

        // 历史最高：单组最大重量（不限窗口）；趋势只看近两周（未移植，见模块文档）。
        let empty_sessions: &[SessionPerf] = &[];
        let sessions = stat.map_or(empty_sessions, |stat| stat.sessions.as_slice());
        let mut best_perf: Option<&SessionPerf> = None;
        let mut best_e1rm = 0.0;
        for perf in sessions {
            let better = match best_perf {
                None => true,
                Some(current) => perf.top_weight > current.top_weight,
            };
            if better {
                best_perf = Some(perf);
            }
            if perf.e1rm > best_e1rm {
                best_e1rm = perf.e1rm;
            }
        }

        let readiness = (recovery * volume_factor * trend_factor * self_factor).clamp(0.85, 1.06);
        let today_ceiling = baseline_e1rm.map(|baseline| baseline * readiness);

        rationale.push(trend_note.clone());
        rationale.push(recovery_note.clone());
        if worst.is_some() {
            rationale.push(volume_note.clone());
        }
        rationale.push(format!(
            "今日状态 ×{} = 恢复 ×{} · 容量 ×{} · 趋势 ×{}{}",
            fmt_fixed(readiness, 2),
            fmt_fixed(recovery, 2),
            fmt_fixed(volume_factor, 2),
            fmt_fixed(trend_factor, 2),
            self_rating.map_or_else(String::new, |rating| format!(" · 自评 {rating}/5"))
        ));

        let mut suggested_weight: Option<f64> = None;
        let suggested_reps = Some(target_reps);
        let mut anchor_note: Option<String> = None;
        if stat.is_none() || last.is_none() {
            // 无历史：按课程/库内建议值起步。
            suggested_weight = item
                .weight_kg
                .or_else(|| lib.and_then(|exercise| exercise.default_weight_kg));
            rationale.push(match suggested_weight {
                Some(weight) => format!(
                    "首次记录：按建议值 {}kg 起步，完成几组后即可给出个性化建议",
                    fmt_advice(weight)
                ),
                None => "首次记录：自重动作按次数推进即可".to_string(),
            });
        } else if let (Some(last), Some(ceiling)) = (last, today_ceiling) {
            // 建议重量 = 负荷锚定 + 自体调节（不直接由 e1RM 反推绝对重量）：
            // 以上次重量为锚，做满计划次数就加一档（双重渐进）；今日状态差则降载；
            // 今日极限只用来封顶（且不低于上次已完成过的重量）。
            let all_sets_done = last.working.len() as f64 >= target_sets.max(1.0)
                && last.working.iter().all(|(_, reps)| *reps >= target_reps);
            let mut base = last.top_weight;
            let mut intent = Intent::Hold;
            let mut up_steps: u8 = 0;
            if all_sets_done && weight_step > 0.0 {
                up_steps = if readiness >= 1.03 { 2 } else { 1 };
                base += weight_step * f64::from(up_steps);
                intent = Intent::Up;
            }
            if readiness < 0.95 {
                base = last.top_weight * readiness;
                intent = Intent::Down;
            } else if readiness < 0.98 && !all_sets_done {
                base = last.top_weight;
                intent = Intent::Hold;
            }
            // 今日极限封顶：目标次数下的等价重量（走 weightForReps，与 estimateOneRepMax
            // 同一口径）；但不低于上次实际完成过的重量（已证明可行）。
            let mut cap = last.top_weight.max(weight_for_reps(ceiling, target_reps));
            // 全部做满时封顶不得低于递增后的值：用户已经用实际表现证明能做到目标次数。
            if intent == Intent::Up {
                cap = cap.max(base);
            }
            let lo = (last.top_weight * 0.85).max(0.0);
            let clamped = clamp(base, lo, cap);
            let suggested = if weight_step > 0.0 {
                round_to_step(clamped, weight_step)
            } else {
                round1(clamped)
            };
            suggested_weight = Some(suggested);
            // 解释按**实际落定的值**写（含取整与封顶的后果），不写意图。
            let delta = round1(suggested - last.top_weight);
            match intent {
                Intent::Up => {
                    anchor_note = Some(if delta > 0.0 {
                        format!(
                            "上次全部做满 {} 次 → 递增{}（{}{}kg）",
                            fmt_advice(target_reps),
                            if up_steps == 2 {
                                "两档（今日状态很好）"
                            } else {
                                "一个步进"
                            },
                            if delta > 0.0 { "+" } else { "" },
                            fmt_advice(delta)
                        )
                    } else {
                        format!(
                            "上次全部做满 {} 次，但今日极限封顶在 {}kg —— 这次维持，不加档",
                            fmt_advice(target_reps),
                            fmt_advice(suggested)
                        )
                    });
                }
                Intent::Down => {
                    anchor_note = Some(format!(
                        "今日状态 ×{} 明显偏低 → 主动降载到 {}kg（下限为上次的 85%）",
                        fmt_fixed(readiness, 2),
                        fmt_advice(suggested)
                    ));
                }
                Intent::Hold => {
                    anchor_note = Some("今日状态略低 → 维持上次重量，不做递增".to_string());
                }
            }
            rationale.push(format!(
                "建议 {}kg × {} × {} 组 · 约留 1–2 次余力（按上次表现估计）",
                fmt_advice(suggested),
                fmt_advice(target_reps),
                fmt_advice(target_sets)
            ));
        }
        if let Some(note) = &anchor_note {
            rationale.push(note.clone());
        }

        let self_note =
            self_rating.map_or_else(|| "未自评".to_string(), |rating| format!("{rating}/5"));
        let ex_factors = vec![
            ReadinessFactor {
                key: ReadinessFactorKey::Recovery,
                label: "恢复".to_string(),
                value: recovery,
                note: recovery_note,
            },
            ReadinessFactor {
                key: ReadinessFactorKey::Volume,
                label: "容量".to_string(),
                value: volume_factor,
                note: volume_note,
            },
            ReadinessFactor {
                key: ReadinessFactorKey::Trend,
                label: "趋势".to_string(),
                value: trend_factor,
                note: trend_note,
            },
            ReadinessFactor {
                key: ReadinessFactorKey::SelfRating,
                label: "自评".to_string(),
                value: self_factor,
                note: self_note,
            },
        ];

        // 全局状态：今日课程各动作 readiness 的均值（页面抬头展示），分解取首个动作。
        readiness_list.push(readiness);
        if global_factors.is_empty() {
            global_factors = ex_factors.clone();
        }

        // ---- 没有历史时的同类外推 ----
        //
        // 「—」对用户没有帮助：换个器械就不知道从多重开始，只能瞎试一组。
        // 这里借同主攻肌群、最近练过的动作的重量，按器械系数换算，并标注
        // `transferred`——界面据此显示「参考」而不是「建议」，别让人以为有实测。
        let mut confidence = if last.is_some() { "measured" } else { "first" };
        let mut transfer_from: Option<String> = None;
        if suggested_weight.is_none() {
            for muscle in &relevant {
                let group = score_group_of(*muscle);
                let Some((candidate, candidate_weight, candidate_equipment, _)) =
                    transfer.get(&group)
                else {
                    continue;
                };
                // 方向是 candidate → plan：把候选动作的重量换成今天这个动作的等效值。
                // 写反了在自由重量之间看不出来（0.85 对称），一遇「杠铃 → 绳索」
                // 就会从 ×0.9 变成 ×1.1。
                let factor = learned_or_default_factor(
                    group,
                    *candidate_equipment,
                    equipment_of(&name),
                    learned_ratios,
                );
                let raw = candidate_weight * factor;
                let suggestion = if weight_step > 0.0 {
                    round_to_step(raw, weight_step)
                } else {
                    round1(raw)
                };
                suggested_weight = Some(suggestion);
                transfer_from = Some(candidate.clone());
                confidence = "transferred";
                rationale.push(format!(
                    "同类外推：{} 上次 {}kg，按器械换算 ×{} → {}kg",
                    candidate,
                    fmt_advice(*candidate_weight),
                    fmt_fixed(factor, 2),
                    fmt_advice(suggestion)
                ));
                break;
            }
        }

        per_exercise.insert(
            key.clone(),
            ExerciseAdvice {
                exercise_id: key,
                name,
                kind: item.kind,
                suggested_weight,
                suggested_reps,
                suggested_sets: target_sets,
                target_rir: Some(DEFAULT_TARGET_RIR),
                weight_step,
                baseline_e1rm,
                today_ceiling,
                readiness,
                last_weight: last.map(|last| last.top_weight),
                last_reps: last.map(|last| last.top_reps),
                last_date: last.map(|last| last.date.clone()),
                best_weight: best_perf.map(|perf| perf.top_weight),
                best_reps: best_perf.map(|perf| perf.top_reps),
                best_date: best_perf.map(|perf| perf.date.clone()),
                best_e1rm: if best_e1rm > 0.0 {
                    Some(round1(best_e1rm))
                } else {
                    None
                },
                has_history: last.is_some(),
                rationale,
                factors: ex_factors,
                anchor_note,
                confidence: confidence.to_string(),
                transfer_from,
            },
        );
    }

    let global_readiness = if readiness_list.is_empty() {
        1.0
    } else {
        readiness_list.iter().sum::<f64>() / readiness_list.len() as f64
    };
    let low_count = muscle_load
        .iter()
        .filter(|row| row.status == MuscleLoadStatus::Low && row.last_date.is_some())
        .count();
    let over_count = muscle_load
        .iter()
        .filter(|row| row.status == MuscleLoadStatus::Over)
        .count();

    // 减载侦测：**连续两个窗口**都超过可恢复上限（MRV）。单周超上限很常见，
    // 减载建议要的是趋势不是单次事件。
    let over_two_weeks: Vec<&MuscleLoadRow> = muscle_load
        .iter()
        .filter(|row| {
            let prev_sets = weekly_prev.get(&row.muscle).copied().unwrap_or(0.0);
            row.sets > row.mrv && prev_sets > row.mrv
        })
        .collect();
    let deload_note = match over_two_weeks.first() {
        None => String::new(),
        Some(first) => format!(
            "「{}」连续两周超过可恢复上限（本周 {} 组 / 上限 {} 组），建议下周减载：组数降到约 60%，重量不动",
            over_two_weeks
                .iter()
                .map(|row| row.label.as_str())
                .collect::<Vec<_>>()
                .join("、"),
            fmt_num(first.sets),
            fmt_num(first.mrv)
        ),
    };

    let summary = if !deload_note.is_empty() {
        deload_note
    } else if over_count > 0 {
        format!("{over_count} 个肌群本周容量偏高，建议减量或增加休息")
    } else if !input.plan_exercises.is_empty() {
        let base = format!(
            "今日状态 ×{}，按建议重量训练即可",
            fmt_fixed(global_readiness, 2)
        );
        if low_count > 0 {
            format!("{base}；{low_count} 个肌群容量偏低")
        } else {
            base
        }
    } else if low_count > 0 {
        format!("{low_count} 个肌群本周容量偏低")
    } else {
        "本周各肌群容量都在合理区间".to_string()
    };

    TrainingAdvice {
        readiness: GlobalReadiness {
            score: global_readiness,
            factors: global_factors,
        },
        per_exercise,
        muscle_load,
        summary,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        estimate_one_rep_max, readiness_factor, recovery_factor, round_to_step, weight_for_reps,
        weighted_baseline,
    };

    #[test]
    fn e1rm_uses_epley_until_12_and_brzycki_after() {
        assert!((estimate_one_rep_max(60.0, 10.0) - 80.0).abs() < 1e-9);
        // 12 次仍走 Epley：60 × 1.4 = 84
        assert!((estimate_one_rep_max(60.0, 12.0) - 84.0).abs() < 1e-9);
        // 13 次换 Brzycki：60 × 36 / 24 = 90
        assert!((estimate_one_rep_max(60.0, 13.0) - 90.0).abs() < 1e-9);
        // 20 次是上限：60 × 36 / 17
        assert!((estimate_one_rep_max(60.0, 20.0) - 127.058_823_529_411_77).abs() < 1e-9);
        // 21 次 = 不可估
        assert_eq!(estimate_one_rep_max(60.0, 21.0), 0.0);
        assert_eq!(estimate_one_rep_max(0.0, 10.0), 0.0);
    }

    #[test]
    fn weight_for_reps_is_the_inverse() {
        assert!((weight_for_reps(80.0, 10.0) - 60.0).abs() < 1e-9);
        assert!((weight_for_reps(80.0, 15.0) - 48.888_888_888_888_886).abs() < 1e-9);
        assert_eq!(weight_for_reps(80.0, 21.0), 0.0);
        assert_eq!(weight_for_reps(0.0, 10.0), 0.0);
    }

    #[test]
    fn round_to_step_rounds_down() {
        assert_eq!(round_to_step(61.2, 2.5), 60.0);
        assert_eq!(round_to_step(60.0, 2.5), 60.0);
        assert_eq!(round_to_step(61.2, 0.0), 61.2);
    }

    #[test]
    fn baseline_weights_are_02_03_05() {
        assert_eq!(weighted_baseline(&[]), None);
        assert_eq!(weighted_baseline(&[100.0]), Some(100.0));
        assert!((weighted_baseline(&[100.0, 110.0]).unwrap() - 106.5).abs() < 1e-9);
        let three = weighted_baseline(&[76.0, 79.166_666_666_666_66, 82.333_333_333_333_33]);
        assert!((three.unwrap() - 80.116_666_666_666_66).abs() < 1e-9);
    }

    #[test]
    fn recovery_boundaries_match_v2() {
        assert_eq!(recovery_factor(None), 1.0);
        assert_eq!(recovery_factor(Some(0.0)), 0.9);
        assert_eq!(recovery_factor(Some(23.0)), 0.9);
        assert_eq!(recovery_factor(Some(24.0)), 0.95);
        assert_eq!(recovery_factor(Some(47.0)), 0.95);
        assert_eq!(recovery_factor(Some(48.0)), 1.0);
        assert_eq!(recovery_factor(Some(71.0)), 1.0);
        assert_eq!(recovery_factor(Some(72.0)), 1.02);
        assert_eq!(recovery_factor(Some(119.0)), 1.02);
        assert_eq!(recovery_factor(Some(120.0)), 0.98);
        assert_eq!(recovery_factor(Some(168.0)), 0.98);
    }

    #[test]
    fn readiness_table_matches_v2() {
        assert_eq!(readiness_factor(1), 0.9);
        assert_eq!(readiness_factor(2), 0.95);
        assert_eq!(readiness_factor(3), 1.0);
        assert_eq!(readiness_factor(4), 1.02);
        assert_eq!(readiness_factor(5), 1.04);
        assert_eq!(readiness_factor(0), 1.0);
        assert_eq!(readiness_factor(6), 1.0);
    }
}
