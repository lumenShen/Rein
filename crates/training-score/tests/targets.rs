#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

//! 动作库 `target` → 肌群。
//!
//! 这张表是「名字规则猜不到时」的兜底，也是 1324 条动作最可靠的肌群来源。
//! 主攻肌群分错比漏标更糟——恢复与容量判断全按它走，所以这里逐条固定下来。

use rein_training_score::muscles_from_target;
use rein_training_score::{Level, MuscleKey, ScoreGroupKey, group_label, score_group_of};

fn primary(target: &str) -> Vec<MuscleKey> {
    let mut out: Vec<MuscleKey> = muscles_from_target(target)
        .into_iter()
        .filter(|(_, level)| *level == Level::Primary)
        .map(|(muscle, _)| muscle)
        .collect();
    out.sort_by_key(|muscle| format!("{muscle:?}"));
    out
}

#[test]
fn 十九个目标都有归宿() {
    // 数据集里出现的全部取值（`python` 统计自 exercises.ts）。
    let targets = [
        "abs",
        "pectorals",
        "biceps",
        "glutes",
        "delts",
        "triceps",
        "upper back",
        "lats",
        "calves",
        "quads",
        "forearms",
        "hamstrings",
        "spine",
        "traps",
        "adductors",
        "serratus anterior",
        "abductors",
        "levator scapulae",
    ];
    for target in targets {
        assert_eq!(
            primary(target).len(),
            1,
            "{target} 必须恰好有一个主攻肌群，实际 {:?}",
            primary(target)
        );
    }
    // 有氧不是力量肌群：空表，调用方会退回名字规则。
    assert!(muscles_from_target("cardiovascular system").is_empty());
}

#[test]
fn 主攻肌群落在正确的评估组里() {
    let cases = [
        ("pectorals", ScoreGroupKey::Chest),
        ("lats", ScoreGroupKey::Back),
        ("delts", ScoreGroupKey::Shoulder),
        ("biceps", ScoreGroupKey::Biceps),
        ("triceps", ScoreGroupKey::Triceps),
        ("glutes", ScoreGroupKey::Glutes),
        ("quads", ScoreGroupKey::Quads),
        ("hamstrings", ScoreGroupKey::Hamstrings),
        ("calves", ScoreGroupKey::Calves),
        ("abs", ScoreGroupKey::Core),
        ("abductors", ScoreGroupKey::Glutes),
        ("traps", ScoreGroupKey::Back),
        // 下背（竖脊肌）在这个 10 组模型里归「背」，不是「核心」——
        // 核心组只装腹直肌与腹斜肌。
        ("spine", ScoreGroupKey::Back),
    ];
    for (target, expected) in cases {
        let muscle = primary(target)[0];
        assert_eq!(
            score_group_of(muscle),
            expected,
            "{target} → {muscle:?} 落在了 {}，期望 {}",
            group_label(score_group_of(muscle)),
            group_label(expected)
        );
    }
}

#[test]
fn 大小写与空白不影响() {
    assert_eq!(primary("Pectorals"), primary("pectorals"));
    assert_eq!(primary("  delts  "), primary("delts"));
}

#[test]
fn 未知目标返回空表而不是瞎猜() {
    assert!(muscles_from_target("").is_empty());
    assert!(muscles_from_target("neck").is_empty());
}

/// 名字规则解析不到的动作，靠 `target` 也能落到正确肌群。
///
/// 这正是「器械推肩」那类 v2 口语名的问题：`resolve_activation` 是空表，于是
/// 恢复项、容量项、同类外推全部失效。加上 target 之后必须能恢复。
#[test]
fn 名字猜不到时_target_兜底() {
    use rein_training_score::{
        ExerciseKind, ExerciseRecord, PlanExercise, StrengthSetRecord, TrainingAdviceInput,
        compute_training_advice,
    };

    let plan_name = "某某奇特动作";
    let history_name = "另一个奇特动作";

    let entry = |name: &str, target: Option<&str>| ExerciseRecord {
        id: name.to_string(),
        name: name.to_string(),
        muscles: std::collections::BTreeMap::new(),
        target: target.map(str::to_string),
        weight_step: Some(2.5),
        default_reps: None,
        default_sets: None,
        default_weight_kg: None,
    };

    // 两次训练才构成基线（只练过一次不外推）。
    let sets = vec![
        StrengthSetRecord {
            date: "2026-12-03".to_string(),
            workout_id: 1,
            exercise_name: history_name.to_string(),
            kind: ExerciseKind::Strength,
            weight_kg: Some(30.0),
            reps: Some(10.0),
            ..StrengthSetRecord::default()
        },
        StrengthSetRecord {
            date: "2026-12-10".to_string(),
            workout_id: 2,
            exercise_name: history_name.to_string(),
            kind: ExerciseKind::Strength,
            weight_kg: Some(30.0),
            reps: Some(10.0),
            ..StrengthSetRecord::default()
        },
    ];
    let plan = vec![PlanExercise {
        exercise_id: plan_name.to_string(),
        name: plan_name.to_string(),
        kind: ExerciseKind::Strength,
        reps: None,
        sets: None,
        weight_kg: None,
    }];

    let advice_with = |with_target: bool| {
        let library = vec![
            entry(plan_name, with_target.then_some("delts")),
            entry(history_name, with_target.then_some("delts")),
        ];
        let out = compute_training_advice(&TrainingAdviceInput {
            sets: &sets,
            library: &library,
            plan_exercises: &plan,
            today: "2026-12-12",
            self_rating: None,
            volume_days: None,
        });
        out.per_exercise.get(plan_name).unwrap().confidence.clone()
    };

    assert_eq!(advice_with(false), "first", "没有 target 时无据可依");
    assert_eq!(
        advice_with(true),
        "transferred",
        "有 target 就该外推到三角肌"
    );
}
