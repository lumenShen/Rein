//! # 练够分与重量推荐（v2 纯函数引擎的 Rust 移植）
//!
//! 本 crate 是 `target/v2-ref/` 下四份 v2 源码的逐条移植：
//!
//! - [`score`]：`trainingScore.ts` —— 十个肌群的练够分（频率 / 强度 / 体感）。
//! - [`aerobic`]：`aerobicLoad.ts` —— 运动记录折算成等效力量组。
//! - [`advice`]：`trainingAdvice.ts` —— 重量推荐（e1RM 基线、四因子、建议重量）。
//! - [`muscles`]：`muscles.ts` —— 肌群定义、动作名解析、六段 `SCORE_BANDS`。
//!
//! 纪律：
//!
//! 1. **纯函数**：输入是结构体切片，输出是结构体；不读文件、不碰数据库、不联网。
//! 2. **逐表逐阈值照抄**：权重、档位表、话术字符串都按 v2 原样保留；注释里标出
//!    原文件中的坑（例如组数分 20 组必须得 100）。
//! 3. **日期只用 `YYYY-MM-DD` 字符串**：窗口比较沿用 v2 的字符串比较；日期加减由
//!    [`date`] 里的小型公历算法完成（UTC 日历天，不引入 `chrono` / `time`）。
//!
//! 与 v2 的两处外部依赖没有源码副本，移植时按调用侧等价物替代（详见各函数注释）：
//!
//! - `libraryMuscles()`：v2 的动作库兜底表。这里退化为
//!   `resolve_activation(name)`（与 `trainingAdvice.musclesOfExercise` 的兜底一致）。
//! - `WORKOUT_META` / `effortToIntensity`：v2 的 MET 表与 effort 映射不在参考副本里；
//!   [`aerobic::WORKOUT_MET`] 明确标注为**重建表**，只有「快走 3.5 / 划船机 7.0」两个
//!   值来自 `aerobicLoad.ts` 的注释锚点。
//!
//! `ExerciseAdvice` 的 `trend`（`strengthTrend.ts`）与 `load`（`loadBasis.ts`）同样没有
//! 参考源码，本 crate **不猜公式**，对应字段不输出；其余字段逐条保留。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod advice;
pub mod aerobic;
pub mod date;
pub mod feeling;
pub mod from_workout;
pub mod muscles;
pub mod record;
pub mod score;
pub mod triple;
mod util;

pub use advice::{
    DEFAULT_TARGET_RIR, ExerciseAdvice, GlobalReadiness, MAX_E1RM_REPS, MUSCLE_VOLUME_TARGETS,
    MuscleLoadRow, MuscleLoadStatus, ReadinessFactor, ReadinessFactorKey, TrainingAdvice,
    TrainingAdviceInput, VolumeTarget, compute_training_advice, estimate_one_rep_max,
    readiness_factor, recovery_factor, round_to_step, volume_target, weight_for_reps,
    weighted_baseline,
};
pub use aerobic::{
    AEROBIC_WEEK_CAP, AerobicGroupLoad, Intensity, NET_MET_MIN_PER_SET, WORKOUT_MET, WorkoutMeta,
    WorkoutType, aerobic_sets_by_group, effort_to_intensity, session_units, workout_meta,
};
pub use date::{add_days, days_between};
pub use feeling::{
    FEELING_DEFAULT, FEELING_LABELS, FEELING_SCORE, Feeling, FeelingInput, FeelingSample,
    FeelingSource, feeling_of_post, feeling_of_readiness, feeling_score,
};
pub use from_workout::{
    ScoredExercise, WorkoutScore, equipment_of, group_label, group_sets_from_exercises,
    score_workout,
};
pub use muscles::{
    ACTIVATION_WEIGHT, HEAT_LABELS, HeatLevel, Level, MuscleKey, SCORE_BANDS, SCORE_GROUPS,
    ScoreBand, ScoreGroup, ScoreGroupKey, activation_weight, heat_label, heat_level_of,
    muscle_label, muscles_from_target, resolve_activation, score_band_of, score_group_of,
    score_groups,
};
pub use record::{ExerciseKind, ExerciseRecord, PlanExercise, StrengthSetRecord, WorkoutRecord};
pub use score::{
    CONFIDENCE_LABELS, CompatLayers, Confidence, Dimension, DimensionKey, FREQ_SCORES, FREQ_TAIL,
    FeelingSources, Goal, GroupRow, GroupScore, INTENSITY_SUB, IntensitySub, SCORE_BASE_DAYS,
    SCORE_WEEK_DAYS, SCORE_WEIGHTS, SETS_STEPS, SETS_SWEET, ScoreGoal, SubScore, SubScoreKey,
    TrainingScoreInput, TrainingScoreResult, WEAK_LABELS, WEIGHT_BODYWEIGHT, WEIGHT_NO_BASELINE,
    WeakKey, Weights, build_advice, compute_training_score, freq_score_of, group_level_map,
    group_rows, group_tooltip_map, pick_weakest, reps_score_of, reps_sweet, score_all_idle,
    score_goal_of, score_weights, sets_score_of, sets_sweet, summarize, weight_score_of,
};
pub use triple::{
    EQUIPMENT_VARIETY_TARGET, EXERCISE_SETS_WEIGHT, EquipmentRow, ExerciseLog, ExerciseScoreRow,
    MATCH_SCORES, MatchQuality, TRIPLE_WEIGHTS, TripleKey, TripleScore, TripleScoreInput,
    compute_triple_score, equipment_score, exercise_row_score, exercise_score, muscle_score,
    triple_label,
};
