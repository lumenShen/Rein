//! 从一次训练的动作清单，算出三重得分与各肌群的组数。
//!
//! 这一层负责 **动作名 → 肌群 → 评估组** 的换算：
//!
//! ```text
//! "碎颅者"  ──resolve_activation──▶  [(Triceps, Primary)]
//!            ──activation_weight──▶  1.0
//!            ──SCORE_GROUPS 反查──▶  (Arms, +1.0 × 组数)
//! ```
//!
//! 换算权重沿用 v2：主动 1.0 / 辅助 0.5 / 稳定 0.25（[`activation_weight`]）。
//! **没有另立一套**，否则同一个动作在「练够分」和「三重得分」里会被算成两份不同的量。
//!
//! 解析不到肌群的动作不计入任何组——这是刻意的：编一个组名比少算更糟。
//! 调用方应当把这类动作数报给用户（[`WorkoutScore::unresolved`]）。

use crate::muscles::{
    Level, MuscleKey, SCORE_GROUPS, ScoreGroupKey, activation_weight, resolve_activation,
};
use crate::score::ScoreGoal;
use crate::triple::{
    ExerciseLog, MatchQuality, TripleScore, TripleScoreInput, compute_triple_score,
};

/// 一条待评分的动作：名字 + 有效组数（已排除热身）。
#[derive(Debug, Clone, PartialEq)]
pub struct ScoredExercise {
    pub name: String,
    pub sets: f64,
    /// 器械名（可选，用于器械多样性）
    pub equipment: Option<String>,
}

/// 一次训练的评分结果。
#[derive(Debug, Clone, PartialEq)]
pub struct WorkoutScore {
    pub triple: TripleScore,
    /// 各评估组的有效组数（未练的组不出现）。
    pub groups: Vec<(ScoreGroupKey, f64)>,
    /// 解析不到肌群的动作名。
    pub unresolved: Vec<String>,
}

/// 从动作名里认器械。
///
/// v2 的 `workout_sets` 只有动作名，没有器械字段。但名字里**几乎总带着器械**
/// （「杠铃卧推」「坐姿绳索划船」「哑铃飞鸟」）。按名字认，比让器械分恒为
/// 「未标注」更有用——器械分本来就是衡量多样性，全部未标注等于这项永远 0。
///
/// 认不出就返回 `None`，**不猜**：一个「飞鸟」可能是哑铃也可能是绳索。
#[must_use]
pub fn equipment_of(name: &str) -> Option<&'static str> {
    // 顺序有讲究：先长后短，「杠铃」要在「铃」之前，「史密斯机」要在「器械」之前。
    const RULES: &[(&str, &str)] = &[
        ("史密斯", "smith machine"),
        ("六角", "trap bar"),
        ("史密斯机", "smith machine"),
        ("EZ", "ez barbell"),
        ("杠铃", "barbell"),
        ("哑铃", "dumbbell"),
        ("绳索", "cable"),
        ("龙门", "cable"),
        ("弹力带", "band"),
        ("壶铃", "kettlebell"),
        ("药球", "medicine ball"),
        ("瑞士球", "stability ball"),
        ("器械", "leverage machine"),
        ("蝴蝶机", "leverage machine"),
        ("哈克", "leverage machine"),
        ("倒蹬", "leverage machine"),
        ("滚轮", "roller"),
        ("健腹轮", "wheel roller"),
        ("自重", "body weight"),
    ];
    RULES
        .iter()
        .find(|(needle, _)| name.contains(needle))
        .map(|(_, equipment)| *equipment)
}

/// `MuscleKey` → 它属于哪个评估组。
///
/// 由 [`SCORE_GROUPS`] 反查得到，**不手抄第二份映射**：那张表改了这里自动跟上。
pub fn score_group_of(muscle: MuscleKey) -> Option<ScoreGroupKey> {
    SCORE_GROUPS
        .iter()
        .find(|group| group.members.contains(&muscle))
        .map(|group| group.key)
}

/// 把动作清单换算成「评估组 → 有效组数」。
///
/// 同一个动作可能影响多个组（卧推 → 胸主动、三头辅助），每组各按权重计入。
pub fn group_sets_from_exercises(
    exercises: &[ScoredExercise],
) -> (Vec<(ScoreGroupKey, f64)>, Vec<String>) {
    // 用 Vec 保序：输出顺序要跟 SCORE_GROUPS 一致，BTreeMap 会按枚举声明序，恰好也行，
    // 但这里更愿意显式按表顺序排。
    let mut totals: Vec<(ScoreGroupKey, f64)> = SCORE_GROUPS.iter().map(|g| (g.key, 0.0)).collect();
    let mut unresolved = Vec::new();
    for exercise in exercises {
        let Some(activation) = resolve_activation(&exercise.name) else {
            unresolved.push(exercise.name.clone());
            continue;
        };
        // `resolve_activation` 返回 `BTreeMap<MuscleKey, Level>`，按值迭代。
        for (muscle, level) in activation {
            let Some(group) = score_group_of(muscle) else {
                continue;
            };
            let weight = activation_weight(level);
            if let Some(entry) = totals.iter_mut().find(|(key, _)| *key == group) {
                entry.1 += exercise.sets * weight;
            }
        }
    }
    totals.retain(|(_, sets)| *sets > 0.0);
    (totals, unresolved)
}

/// 给这次训练的每条动作判一个「动作库匹配度」。
///
/// 当前没有中文名 ↔ 英文库的匹配层，所以只能判「解析得到肌群」= 相近、
/// 解析不到 = 未命中。等有了动作库映射再细化，**不假装现在是精确匹配**。
fn match_quality(name: &str) -> MatchQuality {
    if resolve_activation(name).is_some() {
        MatchQuality::Fuzzy
    } else {
        MatchQuality::Miss
    }
}

/// 算一次训练的三重得分。
#[must_use]
pub fn score_workout(goal: ScoreGoal, exercises: &[ScoredExercise]) -> WorkoutScore {
    let (groups, unresolved) = group_sets_from_exercises(exercises);
    let logs: Vec<ExerciseLog<'_>> = exercises
        .iter()
        .map(|exercise| ExerciseLog {
            name: exercise.name.as_str(),
            sets: exercise.sets,
            equipment: exercise.equipment.as_deref(),
            match_quality: match_quality(&exercise.name),
        })
        .collect();
    let triple = compute_triple_score(&TripleScoreInput {
        goal,
        exercises: &logs,
        group_sets: &groups,
    });
    WorkoutScore {
        triple,
        groups,
        unresolved,
    }
}

/// 评估组的中文名（与 `SCORE_GROUPS` 一致）。
#[must_use]
pub fn group_label(key: ScoreGroupKey) -> &'static str {
    SCORE_GROUPS
        .iter()
        .find(|group| group.key == key)
        .map_or("未知", |group| group.label)
}

/// 稳定等级的顺序名，用于测试与调试。
#[must_use]
pub const fn level_label(level: Level) -> &'static str {
    match level {
        Level::Primary => "主动",
        Level::Assist => "辅助",
        Level::Stable => "稳定",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ex(name: &str, sets: f64) -> ScoredExercise {
        ScoredExercise {
            name: name.to_string(),
            sets,
            equipment: None,
        }
    }

    #[test]
    fn bench_press_counts_chest_primary_and_triceps_assist() {
        let (groups, unresolved) = group_sets_from_exercises(&[ex("杠铃卧推", 10.0)]);
        assert!(unresolved.is_empty());
        // 一个动作可以对**同一评估组内的多个肌束**产生激活（卧推同时打到胸上束与胸下束），
        // 权重按肌束相加：主动 1.0 + 辅助 0.5 = 1.5 → 10 组 × 1.5 = 15。
        // 这不是重复计数：它表示的是一次动作对整块胸部施加的复合刺激。
        let chest = groups
            .iter()
            .find(|(k, _)| *k == ScoreGroupKey::Chest)
            .map(|(_, v)| *v);
        assert_eq!(chest, Some(15.0));
        // 三头是辅助（0.5 权重）：10 组 → 5 组
        let arms = groups
            .iter()
            .find(|(k, _)| *k == ScoreGroupKey::Triceps)
            .map(|(_, v)| *v);
        assert_eq!(arms, Some(5.0), "卧推对三头是辅助，按 0.5 计");
    }

    #[test]
    fn unresolved_names_are_reported_not_silently_dropped() {
        let (groups, unresolved) = group_sets_from_exercises(&[ex("某种没人听过的动作", 5.0)]);
        assert_eq!(unresolved, vec!["某种没人听过的动作"]);
        assert!(groups.is_empty(), "解析不到就一个组都不加");
    }

    #[test]
    fn colloquial_real_names_are_scored() {
        let exercises = vec![ex("碎颅者", 4.0), ex("倒蹬机", 6.0), ex("中束提拉", 3.0)];
        let score = score_workout(ScoreGoal::Bulk, &exercises);
        assert!(score.unresolved.is_empty());
        assert!(score.triple.total > 0.0);
        assert!(
            score
                .groups
                .iter()
                .any(|(k, _)| *k == ScoreGroupKey::Triceps)
        );
        assert!(score.groups.iter().any(|(k, _)| *k == ScoreGroupKey::Quads));
        assert!(
            score
                .groups
                .iter()
                .any(|(k, _)| *k == ScoreGroupKey::Shoulder)
        );
    }

    #[test]
    fn a_full_push_day_separates_muscle_and_equipment() {
        // 三个动作都用杠铃 → 器械分低（只有 1 种），肌肉分高。
        let exercises = vec![
            ScoredExercise {
                name: "杠铃卧推".into(),
                sets: 8.0,
                equipment: Some("barbell".into()),
            },
            ScoredExercise {
                name: "杠铃划船".into(),
                sets: 8.0,
                equipment: Some("barbell".into()),
            },
            ScoredExercise {
                name: "杠铃卧推".into(),
                sets: 4.0,
                equipment: Some("barbell".into()),
            },
        ];
        let score = score_workout(ScoreGoal::Bulk, &exercises);
        assert_eq!(score.triple.equipment, 33.3, "只有一种器械");
        assert!(score.triple.muscle >= 60.0);
        assert_eq!(
            score.triple.weakest,
            Some(crate::triple::TripleKey::Equipment)
        );
    }

    #[test]
    fn empty_workout_scores_zero() {
        let score = score_workout(ScoreGoal::Bulk, &[]);
        assert_eq!(score.triple.total, 0.0);
        assert!(score.groups.is_empty());
        assert!(score.unresolved.is_empty());
    }

    #[test]
    fn group_labels_match_the_score_groups_table() {
        for group in SCORE_GROUPS {
            assert_eq!(group_label(group.key), group.label);
        }
    }
}
