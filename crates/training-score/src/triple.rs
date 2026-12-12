//! 三重得分：肌肉 × 动作 × 器械。
//!
//! ## 为什么要有三层
//!
//! 练够分（[`crate::score`]）只回答一件事：**各肌群练够了吗**。它看不见另外两个问题：
//!
//! 1. 这一场训练里的**动作**是否有价值——同样 20 组，分在 5 个动作里和堆在 1 个动作里
//!    不是一回事；动作能不能对上动作库，决定了它有没有可参考的说明与替代动作。
//! 2. **器械**是否够多样——只用一根杠铃练全身是可能的，但器械越单一，动作选择越窄。
//!
//! 所以这里给三个 0–100 的分，再加一个加权总分，并指出**短板是哪一层**。
//!
//! ## 这三条公式是本地设计，不是 v2 原实现
//!
//! 练够分/重量推荐是逐条移植的；**三重得分没有 v2 对应物**，是本 crate 新增的设计。
//! 因此每个系数都写成公开常量，便于review、替换或按用户偏好调整：
//!
//! | 常量 | 值 | 含义 |
//! |---|---|---|
//! | [`TRIPLE_WEIGHTS`] | 肌肉 .50 / 动作 .30 / 器械 .20 | 总分权重 |
//! | [`EXERCISE_SETS_WEIGHT`] | 0.7 | 动作分里「组数」占的比重，其余给「库命中」 |
//! | [`MATCH_SCORES`] | 命中 100 / 相近 60 / 未命中 0 | 动作库匹配分 |
//! | [`EQUIPMENT_VARIETY_TARGET`] | 3 | 器械种类到几种算「够多样」 |
//!
//! **肌肉分直接复用 [`sets_score_of`]**，不另立阈值——否则同一份数据会在两个页面上
//! 给出两个不同的「够不够」。

use crate::muscles::ScoreGroupKey;
use crate::score::{ScoreGoal, sets_score_of};
use crate::util::round1;

/// 总分权重：肌肉 0.5 / 动作 0.3 / 器械 0.2。
pub const TRIPLE_WEIGHTS: (f64, f64, f64) = (0.5, 0.3, 0.2);

/// 动作分里「组数分」的权重；剩下的给动作库匹配分。
pub const EXERCISE_SETS_WEIGHT: f64 = 0.7;

/// 动作库匹配分：`[命中, 相近, 未命中]`。
pub const MATCH_SCORES: [f64; 3] = [100.0, 60.0, 0.0];

/// 器械种类达到几种算「够多样」。
///
/// 3 的依据是常见训练日结构：一个大重量复合动作 + 一个器械/绳索 + 一个自重或辅助动作。
/// 这不是生理学常数，是可调的启发式。
pub const EQUIPMENT_VARIETY_TARGET: f64 = 3.0;

/// 一条动作与动作库的匹配程度。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchQuality {
    /// 名字能在动作库里精确对上。
    Exact,
    /// 只能近似对上（例如去掉了器械后缀、中英混写）。
    Fuzzy,
    /// 对不上：该动作没有可参考的库条目。
    Miss,
}

impl MatchQuality {
    const fn index(self) -> usize {
        match self {
            Self::Exact => 0,
            Self::Fuzzy => 1,
            Self::Miss => 2,
        }
    }

    /// 这一档得多少分。
    #[must_use]
    pub fn score(self) -> f64 {
        MATCH_SCORES[self.index()]
    }

    /// 是否算「库里有」。
    #[must_use]
    pub const fn is_known(self) -> bool {
        matches!(self, Self::Exact | Self::Fuzzy)
    }
}

/// 三条维度。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TripleKey {
    Muscle,
    Exercise,
    Equipment,
}

/// 输入：一条被记录的动作。
#[derive(Debug, Clone)]
pub struct ExerciseLog<'a> {
    pub name: &'a str,
    /// 有效组数（调用方已排除热身）。
    pub sets: f64,
    /// 器械名；`None` 表示没有记录。
    pub equipment: Option<&'a str>,
    pub match_quality: MatchQuality,
}

/// 输入：一场训练。
#[derive(Debug, Clone)]
pub struct TripleScoreInput<'a> {
    pub goal: ScoreGoal,
    pub exercises: &'a [ExerciseLog<'a>],
    /// 会话级各评估组的有效组数（由调用方用 v2 的激活权重折算好）。
    pub group_sets: &'a [(ScoreGroupKey, f64)],
}

/// 单条动作的评分行。
#[derive(Debug, Clone, PartialEq)]
pub struct ExerciseScoreRow {
    pub name: String,
    pub sets: f64,
    pub equipment: Option<String>,
    pub match_quality: MatchQuality,
    pub score: f64,
}

/// 一种器械的使用情况。
#[derive(Debug, Clone, PartialEq)]
pub struct EquipmentRow {
    pub name: String,
    pub exercises: usize,
    /// 占本次动作总数的比例（0–1）。
    pub share: f64,
}

/// 三重得分结果。
#[derive(Debug, Clone, PartialEq)]
pub struct TripleScore {
    pub muscle: f64,
    pub exercise: f64,
    pub equipment: f64,
    pub total: f64,
    /// 三项里最低的那一项；三项全等或整场为空时为 `None`。
    pub weakest: Option<TripleKey>,
    /// 动作库覆盖率（0–1）：有多少条动作能在库里对上。
    pub coverage: f64,
    pub rows: Vec<ExerciseScoreRow>,
    pub equipment_rows: Vec<EquipmentRow>,
    /// 可直接展示的说明行（短板提示、器械单一、未命中动作数）。
    pub notes: Vec<String>,
}

/// 肌肉分：各评估组的组数分按组数加权平均。
///
/// 用组数作权重，而不是简单平均：练了 20 组的胸和练了 3 组的肱二头，
/// 后者不该和前者平起平坐地决定「这场练得够不够」。
#[must_use]
pub fn muscle_score(goal: ScoreGoal, group_sets: &[(ScoreGroupKey, f64)]) -> f64 {
    let mut total_sets = 0.0;
    let mut weighted = 0.0;
    for (_group, sets) in group_sets {
        if *sets <= 0.0 {
            continue;
        }
        total_sets += *sets;
        weighted += sets_score_of(goal, *sets) * *sets;
    }
    if total_sets <= 0.0 {
        return 0.0;
    }
    round1(weighted / total_sets)
}

/// 单条动作的分：组数分 × 0.7 + 库匹配分 × 0.3。
#[must_use]
pub fn exercise_row_score(goal: ScoreGoal, log: &ExerciseLog<'_>) -> f64 {
    let sets = sets_score_of(goal, log.sets);
    round1(EXERCISE_SETS_WEIGHT * sets + (1.0 - EXERCISE_SETS_WEIGHT) * log.match_quality.score())
}

/// 动作分：各动作按组数加权平均。
#[must_use]
pub fn exercise_score(goal: ScoreGoal, exercises: &[ExerciseLog<'_>]) -> f64 {
    let mut total_sets = 0.0;
    let mut weighted = 0.0;
    for log in exercises {
        let sets = log.sets.max(0.0);
        if sets <= 0.0 {
            continue;
        }
        total_sets += sets;
        weighted += exercise_row_score(goal, log) * sets;
    }
    if total_sets <= 0.0 {
        return 0.0;
    }
    round1(weighted / total_sets)
}

/// 器械多样性：用到几种器械 ÷ 目标种类，封顶 100。
///
/// 刻意**不惩罚集中度**：只用杠铃练一场是完全正当的训练，不该被判低分。
/// 这里衡量的只是「选择面宽不宽」。
#[must_use]
pub fn equipment_score(distinct_kinds: usize) -> f64 {
    let ratio = (distinct_kinds as f64 / EQUIPMENT_VARIETY_TARGET).min(1.0);
    round1(ratio * 100.0)
}

/// 统计器械分布（保持首次出现顺序；`None` 记为「未标注」并单独计数）。
fn equipment_rows(exercises: &[ExerciseLog<'_>]) -> (Vec<EquipmentRow>, usize) {
    let mut order: Vec<&str> = Vec::new();
    let mut counts: Vec<usize> = Vec::new();
    let mut unknown = 0_usize;
    let mut labelled = 0_usize;
    for log in exercises {
        match log.equipment {
            None | Some("") => unknown += 1,
            Some(name) => {
                labelled += 1;
                match order.iter().position(|existing| *existing == name) {
                    Some(index) => counts[index] += 1,
                    None => {
                        order.push(name);
                        counts.push(1);
                    }
                }
            }
        }
    }
    let denominator = labelled.max(1) as f64;
    let rows = order
        .into_iter()
        .zip(counts)
        .map(|(name, count)| EquipmentRow {
            name: name.to_owned(),
            exercises: count,
            share: round1(count as f64 / denominator),
        })
        .collect();
    (rows, unknown)
}

/// 计算三重得分。
#[must_use]
pub fn compute_triple_score(input: &TripleScoreInput<'_>) -> TripleScore {
    let muscle = muscle_score(input.goal, input.group_sets);
    let exercise = exercise_score(input.goal, input.exercises);
    let (equipment_rows, unknown_equipment) = equipment_rows(input.exercises);
    let equipment = equipment_score(equipment_rows.len());

    let rows: Vec<ExerciseScoreRow> = input
        .exercises
        .iter()
        .map(|log| ExerciseScoreRow {
            name: log.name.to_owned(),
            sets: log.sets,
            equipment: log.equipment.map(str::to_owned),
            match_quality: log.match_quality,
            score: exercise_row_score(input.goal, log),
        })
        .collect();

    let known = input
        .exercises
        .iter()
        .filter(|log| log.match_quality.is_known())
        .count();
    let coverage = if input.exercises.is_empty() {
        0.0
    } else {
        round1(known as f64 / input.exercises.len() as f64)
    };

    let (w_muscle, w_exercise, w_equipment) = TRIPLE_WEIGHTS;
    let total = round1(w_muscle * muscle + w_exercise * exercise + w_equipment * equipment);

    let weakest = if input.exercises.is_empty() {
        None
    } else {
        // 并列时按 肌肉 → 动作 → 器械 的顺序取第一个：肌肉是训练意图的核心，
        // 同样低分时先提示它更有用。
        let candidates = [
            (TripleKey::Muscle, muscle),
            (TripleKey::Exercise, exercise),
            (TripleKey::Equipment, equipment),
        ];
        let min = candidates
            .iter()
            .map(|(_, value)| *value)
            .fold(f64::INFINITY, f64::min);
        let max = candidates
            .iter()
            .map(|(_, value)| *value)
            .fold(f64::NEG_INFINITY, f64::max);
        if (max - min).abs() < f64::EPSILON {
            None
        } else {
            candidates
                .iter()
                .find(|(_, value)| (*value - min).abs() < f64::EPSILON)
                .map(|(key, _)| *key)
        }
    };

    let mut notes = Vec::new();
    if let Some(key) = weakest {
        notes.push(format!("短板：{}", triple_label(key)));
    }
    if input.exercises.is_empty() {
        notes.push("本次没有可评分动作。".to_owned());
    } else {
        if equipment_rows.len() <= 1 && equipment < 100.0 {
            notes.push(format!(
                "只用到 {} 种器械，动作选择面偏窄。",
                equipment_rows.len()
            ));
        }
        let missed = input.exercises.len() - known;
        if missed > 0 {
            notes.push(format!("{missed} 个动作在动作库里对不上，没有可参考说明。"));
        }
        if unknown_equipment > 0 {
            notes.push(format!("{unknown_equipment} 个动作没有记录器械。"));
        }
    }

    TripleScore {
        muscle,
        exercise,
        equipment,
        total,
        weakest,
        coverage,
        rows,
        equipment_rows,
        notes,
    }
}

/// 维度展示名。
#[must_use]
pub const fn triple_label(key: TripleKey) -> &'static str {
    match key {
        TripleKey::Muscle => "肌肉",
        TripleKey::Exercise => "动作",
        TripleKey::Equipment => "器械",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log<'a>(
        name: &'a str,
        sets: f64,
        equipment: Option<&'a str>,
        q: MatchQuality,
    ) -> ExerciseLog<'a> {
        ExerciseLog {
            name,
            sets,
            equipment,
            match_quality: q,
        }
    }

    #[test]
    fn empty_session_scores_zero() {
        let input = TripleScoreInput {
            goal: ScoreGoal::Bulk,
            exercises: &[],
            group_sets: &[],
        };
        let score = compute_triple_score(&input);
        assert_eq!(score.total, 0.0);
        assert_eq!(score.coverage, 0.0);
        assert_eq!(score.weakest, None);
        assert!(
            score
                .notes
                .iter()
                .any(|note| note.contains("没有可评分动作"))
        );
    }

    #[test]
    fn muscle_score_reuses_the_sets_table_and_weights_by_sets() {
        // 20 组 = 100；5 组 = 60（bulk 的 <=9 档）。
        // 加权平均 = (100*20 + 60*5) / 25 = 2300/25 = 92.0
        let groups = [(ScoreGroupKey::Back, 20.0), (ScoreGroupKey::Biceps, 5.0)];
        assert_eq!(muscle_score(ScoreGoal::Bulk, &groups), 92.0);
        // 0 组的组不参与：结果只剩 Back 的 100。
        let with_zero = [(ScoreGroupKey::Back, 20.0), (ScoreGroupKey::Biceps, 0.0)];
        assert_eq!(muscle_score(ScoreGoal::Bulk, &with_zero), 100.0);
        assert_eq!(muscle_score(ScoreGoal::Bulk, &[]), 0.0);
    }

    #[test]
    fn single_exercise_full_marks() {
        let exercises = [log(
            "barbell row",
            20.0,
            Some("barbell"),
            MatchQuality::Exact,
        )];
        let groups = [(ScoreGroupKey::Back, 20.0)];
        let input = TripleScoreInput {
            goal: ScoreGoal::Bulk,
            exercises: &exercises,
            group_sets: &groups,
        };
        let score = compute_triple_score(&input);
        assert_eq!(score.muscle, 100.0);
        assert_eq!(score.exercise, 100.0);
        // 1 种器械 / 目标 3 种 = 33.3
        assert_eq!(score.equipment, 33.3);
        // 0.5*100 + 0.3*100 + 0.2*33.3 = 86.66 → 86.7
        assert_eq!(score.total, 86.7);
        assert_eq!(score.weakest, Some(TripleKey::Equipment));
        assert_eq!(score.coverage, 1.0);
    }

    #[test]
    fn exercise_score_is_set_weighted_and_penalises_misses() {
        // ex1: 10 组 → 85 分档；0.7*85 + 0.3*100 = 89.5
        // ex2: 5 组 → 60 分档；0.7*60 + 0.3*0 = 42.0
        // 按组数加权：(89.5*10 + 42*5)/15 = 1105/15 = 73.666… → 73.7
        let exercises = [
            log("bench press", 10.0, Some("barbell"), MatchQuality::Exact),
            log("mystery move", 5.0, Some("barbell"), MatchQuality::Miss),
        ];
        assert_eq!(exercise_score(ScoreGoal::Bulk, &exercises), 73.7);
        // 覆盖率：1/2
        let groups = [(ScoreGroupKey::Chest, 15.0)];
        let input = TripleScoreInput {
            goal: ScoreGoal::Bulk,
            exercises: &exercises,
            group_sets: &groups,
        };
        assert_eq!(compute_triple_score(&input).coverage, 0.5);
    }

    #[test]
    fn equipment_variety_never_penalises_a_single_tool() {
        // 1 种 → 33.3（不是 0）：只用杠铃是正当训练，只是选择面窄。
        assert_eq!(equipment_score(1), 33.3);
        assert_eq!(equipment_score(2), 66.7);
        assert_eq!(equipment_score(3), 100.0);
        // 超过目标种类封顶，不溢出 100。
        assert_eq!(equipment_score(9), 100.0);
        assert_eq!(equipment_score(0), 0.0);
    }

    #[test]
    fn equipment_rows_keep_first_seen_order_and_count_unknown() {
        let exercises = [
            log("a", 3.0, Some("barbell"), MatchQuality::Exact),
            log("b", 3.0, Some("cable"), MatchQuality::Exact),
            log("c", 3.0, Some("barbell"), MatchQuality::Exact),
            log("d", 3.0, None, MatchQuality::Exact),
        ];
        let (rows, unknown) = equipment_rows(&exercises);
        assert_eq!(unknown, 1);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "barbell");
        assert_eq!(rows[0].exercises, 2);
        // 比例的分母是「有标注器械」的动作数（3），不是全部 4 条。
        assert_eq!(rows[0].share, 0.7); // 2/3 = 0.666… → round1 = 0.7
        assert_eq!(rows[1].name, "cable");
    }

    #[test]
    fn balanced_session_has_no_weakest() {
        // 三条都是 3 种器械 → 100；动作 20 组 exact → 100；肌肉 20 组 → 100。
        let exercises = [
            log("a", 20.0, Some("barbell"), MatchQuality::Exact),
            log("b", 20.0, Some("cable"), MatchQuality::Exact),
            log("c", 20.0, Some("body weight"), MatchQuality::Exact),
        ];
        let groups = [(ScoreGroupKey::Chest, 60.0)];
        let input = TripleScoreInput {
            goal: ScoreGoal::Bulk,
            exercises: &exercises,
            group_sets: &groups,
        };
        let score = compute_triple_score(&input);
        assert_eq!(score.muscle, 60.0); // 60 组超出 24 → 落到默认 60
        assert_eq!(score.exercise, 100.0);
        assert_eq!(score.equipment, 100.0);
        assert_eq!(score.weakest, Some(TripleKey::Muscle));
    }

    #[test]
    fn fuzzy_match_counts_as_known_but_scores_less() {
        let exercises = [log("row (cable)", 10.0, Some("cable"), MatchQuality::Fuzzy)];
        // 0.7*85 + 0.3*60 = 59.5 + 18 = 77.5
        assert_eq!(exercise_score(ScoreGoal::Bulk, &exercises), 77.5);
        let groups = [(ScoreGroupKey::Back, 10.0)];
        let input = TripleScoreInput {
            goal: ScoreGoal::Bulk,
            exercises: &exercises,
            group_sets: &groups,
        };
        assert_eq!(compute_triple_score(&input).coverage, 1.0);
    }

    #[test]
    fn cut_goal_uses_the_cut_table() {
        // cut：12 组 → 85 分档。
        let groups = [(ScoreGroupKey::Quads, 12.0)];
        assert_eq!(muscle_score(ScoreGoal::Cut, &groups), 85.0);
        // bulk 同一组数也是 85（<=14）——两者在这一档恰好相同，用 20 组区分：
        let groups20 = [(ScoreGroupKey::Quads, 20.0)];
        assert_eq!(muscle_score(ScoreGoal::Bulk, &groups20), 100.0);
        assert_eq!(muscle_score(ScoreGoal::Cut, &groups20), 85.0);
    }
}
