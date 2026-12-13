//! 纯输入记录：v2 `StrengthSetRecord` / `ExerciseRecord` / `Workout` / `PlanExercise` 的
//! Rust 形状。
//!
//! 这里只保留评分与建议真正读到的字段；`serde` 默认值让 v2 的行数据可以直接反序列化
//! （缺列 = `None` / 默认值），而引擎不关心这些字段从哪来。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::aerobic::{Intensity, WorkoutType};
use crate::feeling::FeelingInput;
use crate::muscles::{Level, MuscleKey};

/// 动作 / 计划项的类别（v2 `PlanExercise['kind']`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExerciseKind {
    #[default]
    Strength,
    Timed,
    Cardio,
}

/// 一条逐组记录（v2 `workout_sets` + `state_json`）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct StrengthSetRecord {
    /// 本地日期 `YYYY-MM-DD`
    pub date: String,
    /// 所属运动记录 id（有氧去重与体感按会话聚合都用它）
    pub workout_id: i64,
    /// 动作库 id；缺省时按动作名兜底解析肌群
    #[serde(default)]
    pub exercise_id: Option<String>,
    /// 动作名（动作库里查不到时的肌群解析输入）
    #[serde(default)]
    pub exercise_name: String,
    #[serde(default)]
    pub kind: ExerciseKind,
    /// 单组重量 kg；自重 / 未记为 `None`
    #[serde(default)]
    pub weight_kg: Option<f64>,
    /// 单组次数
    #[serde(default)]
    pub reps: Option<f64>,
    /// 负重读法：`stack` / `side` / `total` / `hand` / `assist` / `band` / `bw`。
    ///
    /// 缺省（v2 迁移来的历史）按 `total` 处理——那是用户填数字时最直观的理解。
    #[serde(default)]
    pub load_basis: Option<String>,
    /// 这一组只覆盖一侧（单臂 / 单腿）；`side` / `hand` 口径下决定是否乘 2。
    #[serde(default)]
    pub unilateral: Option<bool>,
    /// 计时动作的秒数
    #[serde(default)]
    pub sec: Option<f64>,
    /// 热身组：不参与任何统计
    #[serde(default)]
    pub warmup: bool,
    /// 训练后体感三档（首选来源）
    #[serde(default)]
    pub post_feeling: Option<FeelingInput>,
    /// 训练前自评 1..5（仅兼容层回退用）
    #[serde(default)]
    pub readiness: Option<f64>,
}

impl StrengthSetRecord {
    /// 等效负荷（kg）：把「每只 20」换算成「总共 40」。
    ///
    /// 助力与弹力带返回 `None`：没有可比的绝对负荷，算进 e1RM 会把基线拉低。
    pub fn workload_kg(&self) -> Option<f64> {
        let weight = self.weight_kg?;
        if !weight.is_finite() || weight <= 0.0 {
            return None;
        }
        match self.load_basis.as_deref().unwrap_or("total") {
            "assist" | "band" => None,
            "side" | "hand" if self.unilateral != Some(true) => Some(weight * 2.0),
            _ => Some(weight),
        }
    }
}

/// 动作库记录（v2 `ExerciseRecord`）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ExerciseRecord {
    pub id: String,
    pub name: String,
    /// 动作库里的肌群激活表；空表 = 回退按动作名解析
    #[serde(default)]
    pub muscles: BTreeMap<MuscleKey, Level>,
    /// 动作库的英文 `target`（`pectorals` / `delts` / `lats` …）。
    ///
    /// 名字规则覆盖不到口语名时，这是最可靠的肌群来源。
    #[serde(default)]
    pub target: Option<String>,
    /// 器材步进 kg；`None` / 0 = 不取整
    #[serde(default)]
    pub weight_step: Option<f64>,
    #[serde(default)]
    pub default_reps: Option<f64>,
    #[serde(default)]
    pub default_sets: Option<f64>,
    #[serde(default)]
    pub default_weight_kg: Option<f64>,
}

/// 今日课程的一个计划项（v2 `PlanExercise`）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PlanExercise {
    #[serde(default)]
    pub exercise_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub kind: ExerciseKind,
    #[serde(default)]
    pub reps: Option<f64>,
    #[serde(default)]
    pub sets: Option<f64>,
    #[serde(default)]
    pub weight_kg: Option<f64>,
}

/// 一条运动 / 有氧记录（v2 `workouts`）。
///
/// 字段名与 v2 对齐：`type` 是项目类型，`duration_min` 是分钟数，`intensity` 是客观强度档，
/// `effort` 是手动补录的努力档（存在时优先，见 [`crate::aerobic::effort_to_intensity`]）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkoutRecord {
    pub id: i64,
    pub date: String,
    #[serde(rename = "type")]
    pub workout_type: WorkoutType,
    pub duration_min: f64,
    #[serde(default)]
    pub intensity: Intensity,
    #[serde(default)]
    pub effort: Option<u8>,
}

impl Default for WorkoutRecord {
    fn default() -> Self {
        Self {
            id: 0,
            date: String::new(),
            workout_type: WorkoutType::Other,
            duration_min: 0.0,
            intensity: Intensity::Mid,
            effort: None,
        }
    }
}

impl WorkoutRecord {
    /// 从一次跑步摘要的聚合值构造记录（不依赖 `rein-domain`，保持本 crate 纯算法）。
    ///
    /// `duration_min` 用**运动时长**而不是墙钟：有氧负荷算的是身体实际做了多久。
    /// 配速决定强度档（≤330 s/km 高、≤450 中、否则低）；没有配速（跑步机/无 GPS）
    /// 按中等处理，不猜一个可能把负荷翻倍的档位。
    #[must_use]
    pub fn from_run(
        id: i64,
        date: impl Into<String>,
        duration_min: f64,
        avg_pace_s_per_km: Option<u32>,
    ) -> Option<Self> {
        if !duration_min.is_finite() || duration_min <= 0.0 {
            return None;
        }
        let intensity = match avg_pace_s_per_km {
            Some(pace) if pace <= 330 => Intensity::High,
            Some(pace) if pace <= 450 => Intensity::Mid,
            Some(_) => Intensity::Low,
            None => Intensity::Mid,
        };
        Some(Self {
            id,
            date: date.into(),
            workout_type: WorkoutType::Run,
            duration_min,
            intensity,
            effort: None,
        })
    }

    /// 实际参与折算的强度档：`effort` 优先，缺省用客观 `intensity`（v2 原逻辑）。
    #[must_use]
    pub fn effective_intensity(&self) -> Intensity {
        self.effort
            .map_or(self.intensity, crate::aerobic::effort_to_intensity)
    }
}
