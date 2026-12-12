#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

//! 练够分端到端用例。期望值来自 `target/v2-ref/trainingScore.ts` 的公式逐条复算
//! （见交付说明里的探针脚本），不是凭空写的整数。

use std::collections::BTreeMap;

use rein_training_score::{
    CompatLayers, Confidence, ExerciseRecord, FeelingInput, Goal, GroupScore, Intensity, Level,
    MuscleKey, ScoreGoal, ScoreGroupKey, StrengthSetRecord, TrainingScoreInput, WeakKey,
    WorkoutRecord, WorkoutType, compute_training_score, group_level_map, group_rows,
    group_tooltip_map, heat_level_of, score_all_idle, score_band_of,
};

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-9,
        "expected {expected}, got {actual}"
    );
}

fn exercise(id: &str, name: &str, muscles: &[(MuscleKey, Level)]) -> ExerciseRecord {
    ExerciseRecord {
        id: id.to_string(),
        name: name.to_string(),
        muscles: muscles.iter().copied().collect(),
        ..ExerciseRecord::default()
    }
}

fn set(
    date: &str,
    workout_id: i64,
    exercise_id: &str,
    name: &str,
    weight_kg: Option<f64>,
    reps: Option<f64>,
    feeling: Option<FeelingInput>,
) -> StrengthSetRecord {
    StrengthSetRecord {
        date: date.to_string(),
        workout_id,
        exercise_id: Some(exercise_id.to_string()),
        exercise_name: name.to_string(),
        weight_kg,
        reps,
        post_feeling: feeling,
        ..StrengthSetRecord::default()
    }
}

fn group(result: &rein_training_score::TrainingScoreResult, key: ScoreGroupKey) -> &GroupScore {
    result
        .groups
        .iter()
        .find(|g| g.group == key)
        .expect("评估组必须存在")
}

fn chest_only_library() -> Vec<ExerciseRecord> {
    vec![exercise(
        "bench",
        "卧推",
        &[(MuscleKey::ChestLow, Level::Primary)],
    )]
}

/// 3 天 × 3 组，60kg × 10 次；体感 good / good / fair。
fn nine_bench_sets(feelings: [Option<FeelingInput>; 3]) -> Vec<StrengthSetRecord> {
    let dates = ["2026-12-08", "2026-12-09", "2026-12-10"];
    let mut sets = Vec::new();
    for (index, date) in dates.iter().enumerate() {
        for _ in 0..3 {
            sets.push(set(
                date,
                index as i64 + 1,
                "bench",
                "卧推",
                Some(60.0),
                Some(10.0),
                feelings[index],
            ));
        }
    }
    sets
}

#[test]
fn bulk_nine_sets_matches_v2_expectations() {
    let sets = nine_bench_sets([
        Some(FeelingInput::Better),
        Some(FeelingInput::Better),
        Some(FeelingInput::AsExpected),
    ]);
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert_eq!(chest.score, 85);
    assert_eq!(chest.band, "足够");
    assert_eq!(chest.band_hint, "基本够，有短板");
    assert_eq!(chest.level, 3);
    assert_eq!(chest.confidence, Confidence::High);
    assert_eq!(chest.weakest, WeakKey::Sets);
    assert_eq!(
        chest.advice,
        vec!["每周加 2–4 组正式组（现 9 组，满分区间 15–20 组）。".to_string()]
    );
    assert!(!chest.idle);
    assert_eq!(chest.freq_count, 3);
    close(chest.sets, 9.0);
    close(chest.aero_sets, 0.0);
    close(chest.sets_for_score, 9.0);
    assert_eq!(chest.aero_label, "");
    assert_eq!(chest.base_sets, 0);
    assert_eq!(chest.sets_target, [15.0, 20.0]);
    close(chest.avg_reps.unwrap(), 10.0);
    close(chest.avg_weight.unwrap(), 60.0);
    assert!(chest.base_weight.is_none());
    assert_eq!(chest.feeling_samples, 3);
    assert_eq!(chest.feeling_sources.post, 3);
    assert_eq!(chest.feeling_sources.pre, 0);
    assert!(!chest.feeling_missing);

    // 频率 100×0.3=30；强度 75×0.5=37.5；体感 86.67×0.2=17.3。
    assert_eq!(chest.frequency.score, 100);
    close(chest.frequency.contribution, 30.0);
    assert_eq!(chest.intensity.score, 75);
    close(chest.intensity.contribution, 37.5);
    assert_eq!(chest.feeling.score, 87);
    close(chest.feeling.contribution, 17.3);
    // 强度内部：组数 60×0.4=24、次数 100×0.3=30、重量 70×0.3=21。
    assert_eq!(chest.sets_score.score, 60);
    close(chest.sets_score.contribution, 24.0);
    assert_eq!(chest.reps_score.score, 100);
    close(chest.reps_score.contribution, 30.0);
    assert_eq!(chest.weight_score.score, 70);
    close(chest.weight_score.contribution, 21.0);

    assert_eq!(chest.frequency.note, "本周 3 次（同日合并计 1 次）");
    assert_eq!(
        chest.intensity.note,
        "9 组 · 每组约 10 次 · 平均 60kg · 无 4 周基线"
    );
    assert_eq!(chest.sets_score.note, "9 组 · 满分区间 15–20 组");
    assert_eq!(chest.reps_score.note, "每组约 10 次 · 满分区间 6–12 次");
    assert_eq!(chest.weight_score.note, "平均 60kg · 无 4 周基线");
    assert_eq!(chest.feeling.note, "本周 3 次训练后自评的平均分");

    assert_eq!(result.goal, ScoreGoal::Bulk);
    assert_eq!(result.average, 85);
    assert_eq!(result.trained_count, 1);
    assert_eq!(result.total_count, 10);
    assert!(!result.empty);
    assert_eq!(result.summary, "已练的肌群都够了 · 9 个本周未练");
    close(result.weights.frequency, 0.3);
    close(result.weights.intensity, 0.5);
    close(result.weights.feeling, 0.2);
}

#[test]
fn cut_weights_change_the_same_input_to_89() {
    let sets = nine_bench_sets([
        Some(FeelingInput::Better),
        Some(FeelingInput::Better),
        Some(FeelingInput::AsExpected),
    ]);
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Cut),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert_eq!(chest.score, 89);
    assert_eq!(chest.band, "足够");
    assert_eq!(chest.level, 3);
    assert_eq!(chest.weakest, WeakKey::Weight);
    assert_eq!(chest.advice, vec!["尝试加重，或提高重量等级。".to_string()]);
    // 频率 35；强度 (85×0.4 + 80×0.3 + 70×0.3=79)×0.35=27.65；体感 86.67×0.3=26。
    close(chest.frequency.contribution, 35.0);
    assert_eq!(chest.intensity.score, 79);
    close(chest.intensity.contribution, 27.7);
    close(chest.feeling.contribution, 26.0);
    assert_eq!(chest.sets_score.score, 85);
    assert_eq!(chest.reps_score.score, 80);
    assert_eq!(chest.sets_target, [13.0, 18.0]);
}

#[test]
fn twenty_sets_must_score_100_not_85() {
    // v2 注释点名的坑：20 组落在满分区间 [15,20] 的上界，必须是 100。
    let mut sets = Vec::new();
    for (workout_id, date, feeling) in [
        (1_i64, "2026-12-08", FeelingInput::Better),
        (2, "2026-12-10", FeelingInput::AsExpected),
    ] {
        for _ in 0..10 {
            sets.push(set(
                date,
                workout_id,
                "bench",
                "卧推",
                Some(60.0),
                Some(8.0),
                Some(feeling),
            ));
        }
    }
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);
    close(chest.sets, 20.0);
    close(chest.sets_for_score, 20.0);
    assert_eq!(chest.sets_score.score, 100);
    // 强度 = 100×0.4 + 100×0.3 + 70×0.3 = 91；体感 80。
    assert_eq!(chest.intensity.score, 91);
    assert_eq!(chest.score, 92);
    assert_eq!(chest.band, "高度充分");
    assert_eq!(chest.level, 4);
    assert_eq!(chest.weakest, WeakKey::Weight);
}

#[test]
fn missing_feeling_defaults_to_60_and_lowers_confidence() {
    let sets = nine_bench_sets([None, None, None]);
    let library = chest_only_library();
    let mut input = TrainingScoreInput::new(&sets, &library, "2026-12-11", Some(Goal::Bulk));
    input.compat = CompatLayers {
        readiness_as_feeling: false,
    };
    let result = compute_training_score(&input);
    let chest = group(&result, ScoreGroupKey::Chest);

    assert!(chest.feeling_missing);
    assert_eq!(chest.feeling.score, 60);
    close(chest.feeling.contribution, 12.0);
    assert_eq!(chest.confidence, Confidence::Low);
    assert_eq!(chest.score, 80);
    assert_eq!(chest.weakest, WeakKey::Sets);
    assert_eq!(chest.feeling.note, "3 次训练均未自评 · 按规范默认 60 分计");
    assert_eq!(chest.feeling_samples, 0);
}

#[test]
fn legacy_readiness_fallback_marks_samples_as_pre() {
    let mut sets = nine_bench_sets([None, None, None]);
    for record in &mut sets {
        record.readiness = Some(5.0);
    }
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert!(!chest.feeling_missing);
    assert_eq!(chest.feeling_samples, 3);
    assert_eq!(chest.feeling_sources.post, 0);
    assert_eq!(chest.feeling_sources.pre, 3);
    assert_eq!(chest.feeling.score, 100);
    // 30 + 37.5 + 20 = 87.5 → 88
    assert_eq!(chest.score, 88);
    assert_eq!(chest.confidence, Confidence::High);
    assert_eq!(
        chest.feeling.note,
        "本周 3 次体感，其中 3 次为旧记录按训练前自评折算"
    );
}

#[test]
fn poor_feeling_becomes_the_weakest_dimension() {
    let sets = nine_bench_sets([
        Some(FeelingInput::Worse),
        Some(FeelingInput::Worse),
        Some(FeelingInput::AsExpected),
    ]);
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert_eq!(chest.weakest, WeakKey::Feeling);
    // 体感 33.33：30 + 37.5 + 6.667 = 74.167 → 74。
    assert_eq!(chest.score, 74);
    assert_eq!(chest.band, "基本够");
    assert_eq!(chest.level, 2);
    assert_eq!(
        chest.advice,
        vec!["不要继续加量，保持频率，降低组数。".to_string()]
    );
    // 强度没有问题时，体感项才会赢；这里组数仍是低分，但体感损失 20 > 组数损失 8。
    close(chest.intensity.contribution, 37.5);
}

#[test]
fn zero_sets_is_an_idle_group_everywhere() {
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &[],
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));

    assert!(result.empty);
    assert_eq!(result.average, 0);
    assert_eq!(result.trained_count, 0);
    assert_eq!(result.total_count, 10);
    assert!(score_all_idle(&result));
    assert_eq!(result.summary, "本周还没有力量训练记录");
    for scored in &result.groups {
        assert!(scored.idle);
        assert_eq!(scored.score, 0);
        assert_eq!(scored.level, 0);
        assert_eq!(scored.band, "明显不足");
        assert_eq!(scored.band_hint, "本周没有任何刺激");
        assert_eq!(scored.confidence, Confidence::Low);
        assert_eq!(scored.weakest, WeakKey::Frequency);
        assert_eq!(
            scored.advice,
            vec!["本周该肌群没有训练记录，每周安排 1 次把它带起来。".to_string()]
        );
        assert_eq!(scored.sets_target, [15.0, 20.0]);
        assert_eq!(scored.frequency.score, 0);
        assert_eq!(scored.intensity.score, 0);
        assert_eq!(scored.sets_score.score, 0);
        assert_eq!(scored.reps_score.score, 0);
        assert_eq!(scored.weight_score.score, 0);
        assert_eq!(scored.feeling.score, 0);
    }
    assert_eq!(heat_level_of(0.0, 0.0), 0);
    assert!(group_level_map(&result).values().all(|level| *level == 0));
    assert_eq!(
        group_tooltip_map(&result)[&MuscleKey::ChestLow],
        "胸 · 未练"
    );
    assert!(group_rows(&result).iter().all(|row| row.note == "本周未练"));
}

#[test]
fn one_walk_scores_four_groups_and_core_gets_no_frequency_day() {
    let workout = WorkoutRecord {
        id: 10,
        date: "2026-12-11".to_string(),
        workout_type: WorkoutType::Walk,
        duration_min: 40.0,
        intensity: Intensity::Mid,
        effort: None,
    };
    let mut input = TrainingScoreInput::new(&[], &[], "2026-12-11", Some(Goal::Bulk));
    input.workouts = std::slice::from_ref(&workout);
    let result = compute_training_score(&input);

    assert!(!result.empty);
    assert_eq!(result.trained_count, 4);
    assert_eq!(result.average, 47);
    assert_eq!(result.summary, "4 个肌群练得不够，建议补量");

    let quads = group(&result, ScoreGroupKey::Quads);
    close(quads.sets, 0.0);
    close(quads.aero_sets, 2.0);
    close(quads.sets_for_score, 2.0);
    assert_eq!(quads.freq_count, 1);
    assert_eq!(quads.score, 51);
    assert_eq!(quads.band, "不够");
    assert_eq!(quads.level, 1);
    assert_eq!(quads.confidence, Confidence::Low);
    assert_eq!(quads.weakest, WeakKey::Sets);
    assert_eq!(quads.aero_label, "快走");
    assert_eq!(
        quads.advice,
        vec!["每周加 2–4 组正式组（现 2 组，满分区间 15–20 组）。".to_string()]
    );
    assert_eq!(
        quads.sets_score.note,
        "2 组（含快走等效 2 组） · 满分区间 15–20 组"
    );
    assert_eq!(quads.intensity.score, 45);

    let calves = group(&result, ScoreGroupKey::Calves);
    close(calves.aero_sets, 4.0);
    assert_eq!(calves.sets_score.score, 30);
    assert_eq!(calves.score, 51);

    // 核心只被 abs:1 顺带刺激：组数 1、没有频率日、频率分 0。
    let core = group(&result, ScoreGroupKey::Core);
    close(core.sets, 0.0);
    close(core.aero_sets, 1.0);
    close(core.sets_for_score, 1.0);
    assert_eq!(core.freq_count, 0);
    assert_eq!(core.frequency.score, 0);
    assert_eq!(core.score, 35);
    assert_eq!(core.band, "明显不足");
    assert_eq!(core.level, 1);
    assert_eq!(core.weakest, WeakKey::Frequency);
    assert_eq!(core.advice, vec!["每周增加 1 次该肌群训练。".to_string()]);

    // 胸没有任何刺激。
    assert!(group(&result, ScoreGroupKey::Chest).idle);
    assert_eq!(
        group_tooltip_map(&result)[&MuscleKey::QuadsRec],
        "腿前 51 分 · 不够 · 含快走等效 2 组"
    );
    let row = group_rows(&result)
        .into_iter()
        .find(|row| row.key == ScoreGroupKey::Quads)
        .expect("腿前一行");
    assert_eq!(row.note, "2 组（含快走等效 2 组） · 1 次 · 体感 60");
}

#[test]
fn aerobic_only_fills_up_to_the_sweet_spot_lower_bound() {
    // 力量 10 组 + 有氧 6 组 → 补到 15（bulk 下沿），不是 16。
    let mut sets = Vec::new();
    for (workout_id, date) in [(1_i64, "2026-12-08"), (2, "2026-12-10")] {
        for _ in 0..5 {
            sets.push(set(
                date,
                workout_id,
                "row",
                "划船",
                Some(60.0),
                Some(8.0),
                Some(FeelingInput::Better),
            ));
        }
    }
    let workouts = [
        WorkoutRecord {
            id: 10,
            date: "2026-12-09".to_string(),
            workout_type: WorkoutType::Row,
            duration_min: 40.0,
            intensity: Intensity::Mid,
            effort: None,
        },
        WorkoutRecord {
            id: 11,
            date: "2026-12-11".to_string(),
            workout_type: WorkoutType::Row,
            duration_min: 40.0,
            intensity: Intensity::Mid,
            effort: None,
        },
    ];
    let library = vec![exercise(
        "row",
        "划船",
        &[(MuscleKey::Lats, Level::Primary)],
    )];
    let mut input = TrainingScoreInput::new(&sets, &library, "2026-12-11", Some(Goal::Bulk));
    input.workouts = &workouts;
    let result = compute_training_score(&input);
    let back = group(&result, ScoreGroupKey::Back);

    close(back.sets, 10.0);
    close(back.aero_sets, 6.0);
    // max(10, min(10 + 6, 15)) = 15
    close(back.sets_for_score, 15.0);
    assert_eq!(back.sets_score.score, 100);
    assert_eq!(back.freq_count, 4);
    assert_eq!(back.aero_label, "划船机");

    // cut 的满分区下沿是 13：max(10, min(16, 13)) = 13。
    let mut cut_input = TrainingScoreInput::new(&sets, &library, "2026-12-11", Some(Goal::Cut));
    cut_input.workouts = &workouts;
    let cut = compute_training_score(&cut_input);
    close(group(&cut, ScoreGroupKey::Back).sets_for_score, 13.0);
    assert_eq!(group(&cut, ScoreGroupKey::Back).sets_score.score, 100);
}

#[test]
fn nineteen_strength_sets_plus_six_aerobic_stays_19_not_25() {
    let mut sets = Vec::new();
    for (workout_id, date) in [(1_i64, "2026-12-08"), (2, "2026-12-10")] {
        for _ in 0..10 {
            sets.push(set(
                date,
                workout_id,
                "row",
                "划船",
                Some(60.0),
                Some(8.0),
                Some(FeelingInput::Better),
            ));
        }
    }
    sets.pop(); // 19 组
    let workouts = [
        WorkoutRecord {
            id: 10,
            date: "2026-12-09".to_string(),
            workout_type: WorkoutType::Row,
            duration_min: 40.0,
            intensity: Intensity::Mid,
            effort: None,
        },
        WorkoutRecord {
            id: 11,
            date: "2026-12-11".to_string(),
            workout_type: WorkoutType::Row,
            duration_min: 40.0,
            intensity: Intensity::Mid,
            effort: None,
        },
    ];
    let library = vec![exercise(
        "row",
        "划船",
        &[(MuscleKey::Lats, Level::Primary)],
    )];
    let mut input = TrainingScoreInput::new(&sets, &library, "2026-12-11", Some(Goal::Bulk));
    input.workouts = &workouts;
    let result = compute_training_score(&input);
    let back = group(&result, ScoreGroupKey::Back);

    close(back.sets, 19.0);
    close(back.aero_sets, 6.0);
    // max(19, min(25, 15)) = 19：有氧不能把堆量降档的锅扣到用户头上。
    close(back.sets_for_score, 19.0);
    assert_eq!(back.sets_score.score, 100);
}

#[test]
fn base_window_supplies_the_weight_baseline() {
    let mut sets = nine_bench_sets([
        Some(FeelingInput::Better),
        Some(FeelingInput::Better),
        Some(FeelingInput::AsExpected),
    ]);
    // 基线窗口 = [2026-11-07, 2026-12-05)；3 组 60kg。
    for index in 0..3 {
        sets.push(set(
            "2026-11-10",
            90 + index,
            "bench",
            "卧推",
            Some(60.0),
            Some(10.0),
            None,
        ));
    }
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert_eq!(chest.base_sets, 3);
    close(chest.base_weight.unwrap(), 60.0);
    assert_eq!(chest.weight_score.score, 80);
    assert_eq!(chest.weight_score.note, "平均 60kg · 为 4 周基线的 100%");
    // 30 + (60×0.4 + 100×0.3 + 80×0.3=78)×0.5 + 17.333 = 86.333 → 86
    assert_eq!(chest.score, 86);
    assert_eq!(chest.weakest, WeakKey::Sets);
}

#[test]
fn sets_before_the_base_window_are_ignored() {
    // base start = 2026-11-07；11-06 差一天，不应计。
    let sets = vec![
        set(
            "2026-11-06",
            90,
            "bench",
            "卧推",
            Some(60.0),
            Some(10.0),
            None,
        ),
        set(
            "2026-11-07",
            91,
            "bench",
            "卧推",
            Some(60.0),
            Some(10.0),
            None,
        ),
    ];
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert!(chest.idle);
    // 11-07 在基线窗口内（base start = 11-07），11-06 不计：base_sets 只应为 1。
    assert_eq!(chest.base_sets, 1);
}

#[test]
fn confidence_is_mid_when_some_sets_lack_weight() {
    let mut sets = nine_bench_sets([
        Some(FeelingInput::Better),
        Some(FeelingInput::Better),
        Some(FeelingInput::AsExpected),
    ]);
    sets[0].weight_kg = None;
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert_eq!(chest.confidence, Confidence::Mid);
    assert_eq!(chest.score, 85);
    close(chest.avg_weight.unwrap(), 60.0);
}

#[test]
fn same_day_strength_and_aerobic_count_as_one_frequency_day() {
    let sets = vec![set(
        "2026-12-11",
        1,
        "bench",
        "卧推",
        Some(60.0),
        Some(10.0),
        Some(FeelingInput::Better),
    )];
    let workout = WorkoutRecord {
        id: 10,
        date: "2026-12-11".to_string(),
        workout_type: WorkoutType::Walk,
        duration_min: 40.0,
        intensity: Intensity::Mid,
        effort: None,
    };
    let library = chest_only_library();
    let mut input = TrainingScoreInput::new(&sets, &library, "2026-12-11", Some(Goal::Bulk));
    input.workouts = std::slice::from_ref(&workout);
    let result = compute_training_score(&input);

    let quads = group(&result, ScoreGroupKey::Quads);
    close(quads.sets, 0.0);
    close(quads.aero_sets, 2.0);
    assert_eq!(quads.freq_count, 1);
    assert_eq!(quads.score, 51);

    let chest = group(&result, ScoreGroupKey::Chest);
    assert_eq!(chest.freq_count, 1);
    assert_eq!(chest.frequency.score, 55);
}

#[test]
fn a_hundred_score_gets_the_maintain_advice() {
    // 16 组（满分区间） + 10 次（增肌满分） + 重量为基线 120%（≥1.05） + 2 次/周 + 体感良好。
    let mut sets = Vec::new();
    for (workout_id, date) in [(1_i64, "2026-12-08"), (2, "2026-12-10")] {
        for _ in 0..8 {
            sets.push(set(
                date,
                workout_id,
                "bench",
                "卧推",
                Some(60.0),
                Some(10.0),
                Some(FeelingInput::Better),
            ));
        }
    }
    for index in 0..3 {
        sets.push(set(
            "2026-11-10",
            90 + index,
            "bench",
            "卧推",
            Some(50.0),
            Some(10.0),
            None,
        ));
    }
    let library = chest_only_library();
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    let chest = group(&result, ScoreGroupKey::Chest);

    assert_eq!(chest.sets_score.score, 100);
    assert_eq!(chest.reps_score.score, 100);
    assert_eq!(chest.weight_score.score, 100);
    assert_eq!(chest.frequency.score, 100);
    assert_eq!(chest.feeling.score, 100);
    assert_eq!(chest.score, 100);
    assert_eq!(chest.band, "运动充分");
    assert_eq!(chest.level, 4);
    assert_eq!(
        chest.advice,
        vec!["已运动充分。保持当前训练，不要盲目加量。".to_string()]
    );
}

#[test]
fn band_and_heat_tables_are_from_the_single_source() {
    // 六段档名与阈值必须来自 muscles.rs 的 SCORE_BANDS，而不是测试里另抄一份。
    assert_eq!(score_band_of(84.0).label, "足够");
    assert_eq!(score_band_of(84.0).hint, "基本够，有短板");
    assert_eq!(score_band_of(100.0).label, "运动充分");
    assert_eq!(heat_level_of(84.0, 20.0), 3);
    assert_eq!(heat_level_of(84.0, 0.0), 0);
}

#[test]
fn library_muscles_override_name_rules() {
    // 动作库给的表优先；即使名字是「卧推」，也只按自定义表算胸。
    let library = vec![exercise(
        "bench",
        "卧推",
        &[(MuscleKey::Triceps, Level::Primary)],
    )];
    let sets = vec![set(
        "2026-12-11",
        1,
        "bench",
        "卧推",
        Some(60.0),
        Some(10.0),
        Some(FeelingInput::Better),
    )];
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    assert!(!group(&result, ScoreGroupKey::Triceps).idle);
    assert!(group(&result, ScoreGroupKey::Chest).idle);
    assert!(group(&result, ScoreGroupKey::Shoulder).idle);
}

#[test]
fn name_rules_are_used_when_the_library_has_no_muscles() {
    let library = vec![ExerciseRecord {
        id: "bench".to_string(),
        name: "卧推".to_string(),
        ..ExerciseRecord::default()
    }];
    let sets = vec![set(
        "2026-12-11",
        1,
        "bench",
        "卧推",
        Some(60.0),
        Some(10.0),
        Some(FeelingInput::Better),
    )];
    let result = compute_training_score(&TrainingScoreInput::new(
        &sets,
        &library,
        "2026-12-11",
        Some(Goal::Bulk),
    ));
    // 卧推 → 胸(主攻) / 三头、前束(辅助) / 核心(稳定)。
    assert_eq!(result.trained_count, 4);
    assert!(!group(&result, ScoreGroupKey::Chest).idle);
    assert!(!group(&result, ScoreGroupKey::Triceps).idle);
    assert!(!group(&result, ScoreGroupKey::Shoulder).idle);
    assert!(!group(&result, ScoreGroupKey::Core).idle);
    assert_muscle_map_has_all_groups(&result);
}

fn assert_muscle_map_has_all_groups(result: &rein_training_score::TrainingScoreResult) {
    let levels: BTreeMap<MuscleKey, u8> = group_level_map(result);
    assert_eq!(levels.len(), 39);
    assert_eq!(
        levels[&MuscleKey::ChestLow],
        group(result, ScoreGroupKey::Chest).level
    );
}
