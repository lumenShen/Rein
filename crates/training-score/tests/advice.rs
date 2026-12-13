#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

//! 重量推荐端到端用例。期望值来自 `target/v2-ref/trainingAdvice.ts` 的公式逐条复算。

use rein_training_score::Level;
use rein_training_score::{
    ExerciseKind, ExerciseRecord, FeelingInput, MuscleKey, MuscleLoadStatus, PlanExercise,
    ReadinessFactorKey, StrengthSetRecord, TrainingAdviceInput, compute_training_advice,
    muscle_label,
};

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-6,
        "expected {expected}, got {actual}"
    );
}

fn bench_library(default_weight_kg: Option<f64>) -> Vec<ExerciseRecord> {
    vec![ExerciseRecord {
        id: "bench".to_string(),
        name: "卧推".to_string(),
        muscles: [(MuscleKey::ChestLow, Level::Primary)]
            .into_iter()
            .collect(),
        target: None,
        weight_step: Some(2.5),
        default_reps: Some(8.0),
        default_sets: Some(3.0),
        default_weight_kg,
    }]
}

fn bench_plan() -> Vec<PlanExercise> {
    vec![PlanExercise {
        exercise_id: "bench".to_string(),
        name: "卧推".to_string(),
        kind: ExerciseKind::Strength,
        reps: None,
        sets: None,
        weight_kg: None,
    }]
}

fn session(
    date: &str,
    workout_id: i64,
    weight_kg: f64,
    reps: f64,
    count: usize,
) -> Vec<StrengthSetRecord> {
    (0..count)
        .map(|_| StrengthSetRecord {
            date: date.to_string(),
            workout_id,
            exercise_id: Some("bench".to_string()),
            exercise_name: "卧推".to_string(),
            kind: ExerciseKind::Strength,
            weight_kg: Some(weight_kg),
            reps: Some(reps),
            post_feeling: Some(FeelingInput::AsExpected),
            ..StrengthSetRecord::default()
        })
        .collect()
}

fn three_progressing_sessions() -> Vec<StrengthSetRecord> {
    let mut sets = Vec::new();
    sets.extend(session("2026-12-01", 1, 60.0, 8.0, 3));
    sets.extend(session("2026-12-05", 2, 62.5, 8.0, 3));
    sets.extend(session("2026-12-08", 3, 65.0, 8.0, 3));
    sets
}

#[test]
fn baseline_ceiling_and_double_progression_match_v2() {
    let sets = three_progressing_sessions();
    let library = bench_library(None);
    let plan = bench_plan();
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &plan,
        "2026-12-11",
    ));

    let bench = advice.per_exercise.get("bench").expect("bench 建议");
    assert_eq!(bench.exercise_id, "bench");
    assert_eq!(bench.name, "卧推");
    assert_eq!(bench.kind, ExerciseKind::Strength);
    assert_eq!(bench.suggested_reps, Some(8.0));
    close(bench.suggested_sets, 3.0);
    assert_eq!(bench.target_rir, Some(2));
    close(bench.weight_step, 2.5);
    close(bench.baseline_e1rm.unwrap(), 80.116_666_666_666_66);
    close(bench.today_ceiling.unwrap(), 81.719);
    close(bench.readiness, 1.02);
    close(bench.suggested_weight.unwrap(), 67.5);
    close(bench.last_weight.unwrap(), 65.0);
    close(bench.last_reps.unwrap(), 8.0);
    assert_eq!(bench.last_date.as_deref(), Some("2026-12-08"));
    close(bench.best_weight.unwrap(), 65.0);
    close(bench.best_reps.unwrap(), 8.0);
    assert_eq!(bench.best_date.as_deref(), Some("2026-12-08"));
    close(bench.best_e1rm.unwrap(), 82.3);
    assert!(bench.has_history);
    assert_eq!(
        bench.anchor_note.as_deref(),
        Some("上次全部做满 8 次 → 递增一个步进（+2.5kg）")
    );

    assert_eq!(
        bench.rationale,
        vec![
            "上次 65kg × 8（估算 1RM 82kg）".to_string(),
            "胸大肌下束距上次训练 72h（超量恢复窗口）".to_string(),
            "本周胸大肌下束 6 组".to_string(),
            "今日状态 ×1.02 = 恢复 ×1.02 · 容量 ×1.00 · 趋势 ×1.00".to_string(),
            "建议 67.5kg × 8 × 3 组 · 约留 1–2 次余力（按上次表现估计）".to_string(),
            "上次全部做满 8 次 → 递增一个步进（+2.5kg）".to_string(),
        ]
    );

    assert_eq!(bench.factors.len(), 4);
    let keys: Vec<ReadinessFactorKey> = bench.factors.iter().map(|factor| factor.key).collect();
    assert_eq!(
        keys,
        vec![
            ReadinessFactorKey::Recovery,
            ReadinessFactorKey::Volume,
            ReadinessFactorKey::Trend,
            ReadinessFactorKey::SelfRating,
        ]
    );
    close(bench.factors[0].value, 1.02);
    close(bench.factors[1].value, 1.0);
    close(bench.factors[2].value, 1.0);
    close(bench.factors[3].value, 1.0);
    assert_eq!(bench.factors[3].note, "未自评");

    let row = advice
        .muscle_load
        .iter()
        .find(|row| row.muscle == MuscleKey::ChestLow)
        .expect("胸大肌下束容量行");
    close(row.sets, 6.0);
    close(row.mev, 4.0);
    close(row.mav, 9.0);
    close(row.mrv, 14.0);
    assert_eq!(row.status, MuscleLoadStatus::Ok);
    assert_eq!(row.last_date.as_deref(), Some("2026-12-08"));

    close(advice.readiness.score, 1.02);
    assert_eq!(advice.readiness.factors.len(), 4);
    assert_eq!(advice.summary, "今日状态 ×1.02，按建议重量训练即可");
}

#[test]
fn high_self_rating_allows_two_steps() {
    let sets = three_progressing_sessions();
    let library = bench_library(None);
    let plan = bench_plan();
    let mut input = TrainingAdviceInput::new(&sets, &library, &plan, "2026-12-11");
    input.self_rating = Some(5);
    let advice = compute_training_advice(&input);
    let bench = advice.per_exercise.get("bench").expect("bench 建议");

    close(bench.factors[3].value, 1.04);
    assert_eq!(bench.factors[3].note, "5/5");
    // 1.02 × 1.04 = 1.0608 → 钳制 1.06
    close(bench.readiness, 1.06);
    // 65 + 2 × 2.5 = 70
    close(bench.suggested_weight.unwrap(), 70.0);
    assert_eq!(
        bench.anchor_note.as_deref(),
        Some("上次全部做满 8 次 → 递增两档（今日状态很好）（+5kg）")
    );
    assert!(
        bench.rationale.contains(
            &"今日状态 ×1.06 = 恢复 ×1.02 · 容量 ×1.00 · 趋势 ×1.00 · 自评 5/5".to_string()
        )
    );
}

#[test]
fn no_history_uses_the_library_default_weight() {
    let library = bench_library(Some(40.0));
    let plan = bench_plan();
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &[],
        &library,
        &plan,
        "2026-12-11",
    ));
    let bench = advice.per_exercise.get("bench").expect("bench 建议");

    close(bench.suggested_weight.unwrap(), 40.0);
    assert_eq!(bench.suggested_reps, Some(8.0));
    close(bench.suggested_sets, 3.0);
    close(bench.readiness, 1.0);
    assert!(bench.baseline_e1rm.is_none());
    assert!(bench.today_ceiling.is_none());
    assert!(bench.last_weight.is_none());
    assert!(bench.best_weight.is_none());
    assert!(!bench.has_history);
    assert!(bench.anchor_note.is_none());
    assert_eq!(
        bench.rationale,
        vec![
            "暂无历史记录".to_string(),
            "该肌群近期无训练记录".to_string(),
            "本周胸大肌下束 0 组".to_string(),
            "今日状态 ×1.00 = 恢复 ×1.00 · 容量 ×1.00 · 趋势 ×1.00".to_string(),
            "首次记录：按建议值 40kg 起步，完成几组后即可给出个性化建议".to_string(),
        ]
    );
    assert_eq!(advice.summary, "今日状态 ×1.00，按建议重量训练即可");
}

#[test]
fn timed_exercise_gets_no_weight_advice() {
    let plan = vec![PlanExercise {
        exercise_id: "plank".to_string(),
        name: "平板支撑".to_string(),
        kind: ExerciseKind::Timed,
        sets: Some(3.0),
        ..PlanExercise::default()
    }];
    let advice = compute_training_advice(&TrainingAdviceInput::new(&[], &[], &plan, "2026-12-11"));
    let plank = advice.per_exercise.get("plank").expect("plank 建议");

    assert_eq!(plank.kind, ExerciseKind::Timed);
    assert!(plank.suggested_weight.is_none());
    assert!(plank.suggested_reps.is_none());
    close(plank.suggested_sets, 3.0);
    assert_eq!(plank.target_rir, None);
    close(plank.readiness, 1.0);
    assert!(plank.factors.is_empty());
    assert_eq!(plank.rationale, vec!["计时动作不做重量建议".to_string()]);
    assert!(advice.readiness.factors.is_empty());
    close(advice.readiness.score, 1.0);
    assert_eq!(advice.summary, "今日状态 ×1.00，按建议重量训练即可");
}

#[test]
fn recovery_factor_boundaries_via_public_engine() {
    // 日期只有天粒度：0 / 24 / 48 / 72 / 120 / 168 小时。
    let cases = [
        ("2026-12-11", 0.9),
        ("2026-12-10", 0.95),
        ("2026-12-09", 1.0),
        ("2026-12-08", 1.02),
        ("2026-12-06", 0.98),
        ("2026-12-04", 0.98),
    ];
    let library = bench_library(None);
    let plan = bench_plan();
    for (last_date, expected) in cases {
        let sets = session(last_date, 1, 60.0, 8.0, 3);
        let advice = compute_training_advice(&TrainingAdviceInput::new(
            &sets,
            &library,
            &plan,
            "2026-12-11",
        ));
        let bench = advice.per_exercise.get("bench").expect("bench 建议");
        close(bench.factors[0].value, expected);
        close(bench.readiness, expected.clamp(0.85, 1.06));
    }
}

#[test]
fn volume_factor_uses_mav_and_mrv() {
    let library = bench_library(None);
    let plan = bench_plan();
    let cases = [(9_usize, 1.0), (10, 0.97), (15, 0.92)];
    for (count, expected) in cases {
        let sets = session("2026-12-11", 1, 60.0, 8.0, count);
        let advice = compute_training_advice(&TrainingAdviceInput::new(
            &sets,
            &library,
            &plan,
            "2026-12-11",
        ));
        let bench = advice.per_exercise.get("bench").expect("bench 建议");
        close(bench.factors[1].value, expected);
        let row = advice
            .muscle_load
            .iter()
            .find(|row| row.muscle == MuscleKey::ChestLow)
            .expect("胸大肌下束");
        close(row.sets, count as f64);
        let status = match count {
            0..=3 => MuscleLoadStatus::Low,
            4..=9 => MuscleLoadStatus::Ok,
            10..=14 => MuscleLoadStatus::High,
            _ => MuscleLoadStatus::Over,
        };
        assert_eq!(row.status, status, "count={count}");
    }
}

#[test]
fn volume_note_says_when_weight_was_lowered() {
    let library = bench_library(None);
    let plan = bench_plan();
    let sets = session("2026-12-11", 1, 60.0, 8.0, 10);
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &plan,
        "2026-12-11",
    ));
    let bench = advice.per_exercise.get("bench").expect("bench 建议");
    assert_eq!(
        bench.factors[1].note,
        "本周胸大肌下束 10 组，容量偏高，今日建议重量已相应下调"
    );
    close(bench.factors[1].value, 0.97);
    // readiness = 0.9（今天练过）× 0.97 × 1 = 0.873
    close(bench.readiness, 0.873);
}

#[test]
fn declining_e1rm_sets_the_trend_factor_to_097() {
    let mut sets = Vec::new();
    sets.extend(session("2026-12-01", 1, 80.0, 8.0, 3));
    sets.extend(session("2026-12-05", 2, 70.0, 8.0, 3));
    sets.extend(session("2026-12-08", 3, 60.0, 8.0, 3));
    let library = bench_library(None);
    let plan = bench_plan();
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &plan,
        "2026-12-11",
    ));
    let bench = advice.per_exercise.get("bench").expect("bench 建议");

    close(bench.factors[2].value, 0.97);
    // 恢复 1.02 × 容量 1.00 × 趋势 0.97 = 0.9894
    close(bench.readiness, 0.9894);
    close(bench.suggested_weight.unwrap(), 62.5);
    assert_eq!(
        bench.anchor_note.as_deref(),
        Some("上次全部做满 8 次 → 递增一个步进（+2.5kg）")
    );
}

#[test]
fn low_readiness_deloads_and_rounds_down_to_the_step() {
    // 今天练过：恢复 ×0.90；上次 60kg → base 54，按 2.5kg 步进落到 52.5。
    let sets = session("2026-12-11", 1, 60.0, 8.0, 3);
    let library = bench_library(None);
    let plan = bench_plan();
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &plan,
        "2026-12-11",
    ));
    let bench = advice.per_exercise.get("bench").expect("bench 建议");

    close(bench.readiness, 0.9);
    close(bench.suggested_weight.unwrap(), 52.5);
    assert_eq!(
        bench.anchor_note.as_deref(),
        Some("今日状态 ×0.90 明显偏低 → 主动降载到 52.5kg（下限为上次的 85%）")
    );
}

#[test]
fn slightly_low_readiness_with_unfinished_sets_holds_the_weight() {
    // 昨天练过：×0.95；上次 60kg × 6 次没做满目标 8 次 → 维持上次重量。
    let sets = session("2026-12-10", 1, 60.0, 6.0, 3);
    let library = bench_library(None);
    let plan = bench_plan();
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &plan,
        "2026-12-11",
    ));
    let bench = advice.per_exercise.get("bench").expect("bench 建议");

    close(bench.factors[0].value, 0.95);
    close(bench.readiness, 0.95);
    close(bench.suggested_weight.unwrap(), 60.0);
    assert_eq!(
        bench.anchor_note.as_deref(),
        Some("今日状态略低 → 维持上次重量，不做递增")
    );
}

#[test]
fn two_consecutive_over_mrv_weeks_trigger_a_deload_note() {
    let mut sets = Vec::new();
    // 本周 [12-05, 12-11] 15 组；上一窗口 [11-28, 12-04] 15 组。
    sets.extend(session("2026-12-11", 1, 60.0, 8.0, 15));
    sets.extend(session("2026-12-04", 2, 60.0, 8.0, 15));
    let library = bench_library(None);
    let plan = bench_plan();
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &plan,
        "2026-12-11",
    ));
    let row = advice
        .muscle_load
        .iter()
        .find(|row| row.muscle == MuscleKey::ChestLow)
        .expect("胸大肌下束");
    assert_eq!(row.status, MuscleLoadStatus::Over);
    close(row.sets, 15.0);
    let expected = "「胸大肌下束」连续两周超过可恢复上限（本周 15 组 / 上限 14 组），建议下周减载：组数降到约 60%，重量不动";
    assert_eq!(advice.summary, expected);
}

#[test]
fn one_over_mrv_week_only_warns_about_high_volume() {
    let sets = session("2026-12-11", 1, 60.0, 8.0, 15);
    let library = bench_library(None);
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &[],
        "2026-12-11",
    ));
    assert_eq!(advice.summary, "1 个肌群本周容量偏高，建议减量或增加休息");
}

#[test]
fn no_plan_empty_history_summary_is_all_in_range() {
    let advice = compute_training_advice(&TrainingAdviceInput::new(&[], &[], &[], "2026-12-11"));
    assert_eq!(advice.summary, "本周各肌群容量都在合理区间");
    assert_eq!(advice.muscle_load.len(), 39);
    assert!(advice.muscle_load.iter().all(|row| row.last_date.is_none()));
    assert!(advice.readiness.factors.is_empty());
    close(advice.readiness.score, 1.0);
}

#[test]
fn low_volume_summary_counts_only_muscles_with_history() {
    let sets = session("2026-12-11", 1, 60.0, 8.0, 3);
    let library = bench_library(None);
    let advice = compute_training_advice(&TrainingAdviceInput::new(
        &sets,
        &library,
        &[],
        "2026-12-11",
    ));
    assert_eq!(advice.summary, "1 个肌群本周容量偏低");
    // 3 组落在 MEV 4 以下。
    let row = advice
        .muscle_load
        .iter()
        .find(|row| row.muscle == MuscleKey::ChestLow)
        .expect("胸大肌下束");
    assert_eq!(row.status, MuscleLoadStatus::Low);
    assert_eq!(row.last_date.as_deref(), Some("2026-12-11"));
}

#[test]
fn exercise_id_falls_back_to_the_name() {
    let mut sets = session("2026-12-08", 1, 60.0, 8.0, 3);
    for record in &mut sets {
        record.exercise_id = None;
        record.exercise_name = "卧推".to_string();
    }
    let plan = vec![PlanExercise {
        exercise_id: String::new(),
        name: "卧推".to_string(),
        kind: ExerciseKind::Strength,
        ..PlanExercise::default()
    }];
    let advice =
        compute_training_advice(&TrainingAdviceInput::new(&sets, &[], &plan, "2026-12-11"));
    let bench = advice.per_exercise.get("卧推").expect("按名字聚合");
    assert!(bench.has_history);
    close(bench.last_weight.unwrap(), 60.0);
    close(bench.suggested_weight.unwrap(), 60.0);
}

#[test]
fn muscle_labels_cover_the_deload_row() {
    assert_eq!(muscle_label(MuscleKey::ChestLow), "胸大肌下束");
    assert_eq!(muscle_label(MuscleKey::QuadsRec), "股直肌");
}

#[test]
fn 久未训练的文案不是尚未恢复() {
    // 实测踩到：59 天没练的动作被写成「尚未恢复」，而系数 0.98 其实表示状态退化。
    // 文案错会让人以为休息不够，实际是练得太少。
    let sets: Vec<_> = session("2026-08-01", 1, 40.0, 8.0, 3);
    let out = compute_training_advice(&TrainingAdviceInput {
        sets: &sets,
        library: &bench_library(None),
        plan_exercises: &bench_plan(),
        today: "2026-10-01",
        self_rating: None,
        volume_days: None,
    });
    let item = out.per_exercise.get("bench").unwrap();
    let note = item
        .rationale
        .iter()
        .find(|line| line.contains("距上次训练"))
        .expect("应该有恢复项说明");
    assert!(!note.contains("尚未恢复"), "久未训练不该说尚未恢复：{note}");
    assert!(note.contains("久未训练"), "应该说清是掉状态了：{note}");
}
