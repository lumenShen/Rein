#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

//! 同类外推：没有历史的动作，靠同主攻肌群 + 器械换算给出一个能用的起点。
//!
//! 这层存在的理由很实际：用户换个器械（哑铃改杠铃、器械改绳索）就没有历史，
//! 原来只会拿到「—」，只能瞎试一组。给一个有依据的初值 + 明确标注「外推」，
//! 比给空更有用，也比假装是实测更诚实。

use rein_training_score::{
    ExerciseKind, ExerciseRecord, PlanExercise, StrengthSetRecord, TrainingAdviceInput,
    compute_training_advice,
};

fn record(name: &str, date: &str, workout_id: i64, weight_kg: f64, reps: f64) -> StrengthSetRecord {
    StrengthSetRecord {
        date: date.to_string(),
        workout_id,
        exercise_name: name.to_string(),
        kind: ExerciseKind::Strength,
        weight_kg: Some(weight_kg),
        reps: Some(reps),
        ..StrengthSetRecord::default()
    }
}

fn library(names: &[&str]) -> Vec<ExerciseRecord> {
    names
        .iter()
        .map(|name| ExerciseRecord {
            id: (*name).to_string(),
            name: (*name).to_string(),
            muscles: std::collections::BTreeMap::new(),
            target: None,
            weight_step: Some(2.5),
            default_reps: None,
            default_sets: None,
            default_weight_kg: None,
        })
        .collect()
}

fn plan(names: &[&str]) -> Vec<PlanExercise> {
    names
        .iter()
        .map(|name| PlanExercise {
            exercise_id: (*name).to_string(),
            name: (*name).to_string(),
            kind: ExerciseKind::Strength,
            reps: None,
            sets: None,
            weight_kg: None,
        })
        .collect()
}

fn advice_for(sets: &[StrengthSetRecord], names: &[&str]) -> rein_training_score::TrainingAdvice {
    compute_training_advice(&TrainingAdviceInput {
        sets,
        library: &library(names),
        plan_exercises: &plan(names),
        today: "2026-12-13",
        self_rating: None,
        volume_days: None,
    })
}

#[test]
fn 同肌群同器械可以直接借用上次重量() {
    // 只练过「坐姿器械推胸」，今天要练「坐姿器械夹胸」：同为主攻胸大肌、同为器械。
    // 两次训练才构成基线：只练过一次的重量可能是试重，不能当起点。
    let sets = vec![
        record("坐姿器械推胸", "2026-12-03", 1, 40.0, 10.0),
        record("坐姿器械推胸", "2026-12-10", 2, 40.0, 10.0),
    ];
    let out = advice_for(&sets, &["坐姿器械夹胸"]);
    let item = out.per_exercise.get("坐姿器械夹胸").unwrap();

    assert!(!item.has_history, "这条本来就没有自己的历史");
    assert_eq!(item.confidence, "transferred");
    assert_eq!(item.transfer_from.as_deref(), Some("坐姿器械推胸"));
    let suggested = item.suggested_weight.unwrap();
    // 同器械 ×1.0，取整到 2.5 的档位；再加今日状态不会差太多。
    assert!(
        (suggested - 40.0).abs() <= 2.5,
        "同器械同肌群应该接近上次的 40kg，实际 {suggested}"
    );
}

#[test]
fn 杠铃换哑铃要打折而不是平移() {
    // 只练过杠铃卧推 40kg；今天用哑铃卧推（每只）。
    let sets = vec![
        record("杠铃卧推", "2026-12-03", 1, 40.0, 8.0),
        record("杠铃卧推", "2026-12-10", 2, 40.0, 8.0),
    ];
    let out = advice_for(&sets, &["哑铃卧推"]);
    let item = out.per_exercise.get("哑铃卧推").unwrap();
    assert_eq!(item.confidence, "transferred");
    let suggested = item.suggested_weight.unwrap();
    assert!(
        suggested < 40.0,
        "哑铃要分别稳定两只，等效重量必须低于杠铃总重，实际 {suggested}"
    );
    assert!(
        suggested >= 30.0,
        "折算过头会让第一组太轻，失去意义，实际 {suggested}"
    );
}

#[test]
fn 肌群不同就不硬借() {
    // 只练过腿：「坐姿腿屈伸」。今天练三头下压，不该借用。
    let sets = vec![
        record("坐姿腿屈伸", "2026-12-03", 1, 60.0, 12.0),
        record("坐姿腿屈伸", "2026-12-10", 2, 60.0, 12.0),
    ];
    let out = advice_for(&sets, &["绳索下压"]);
    let item = out.per_exercise.get("绳索下压").unwrap();
    assert_eq!(
        item.confidence, "first",
        "跨肌群外推没有依据，必须老老实实说这是第一次"
    );
    assert_eq!(item.transfer_from, None);
    assert_eq!(item.suggested_weight, None);
}

#[test]
fn 有自己历史时不用外推() {
    let sets = vec![
        record("绳索下压", "2026-12-03", 1, 25.0, 12.0),
        record("绳索下压", "2026-12-10", 2, 25.0, 12.0),
        record("坐姿器械推胸", "2026-12-10", 3, 40.0, 10.0),
    ];
    let out = advice_for(&sets, &["绳索下压"]);
    let item = out.per_exercise.get("绳索下压").unwrap();
    assert_eq!(item.confidence, "measured");
    assert_eq!(item.transfer_from, None);
}

#[test]
fn 借的是最近一次而不是最重的一次() {
    // 「坐姿器械推胸」在 11 月练过 60kg，12 月练过 35kg。干预来自最近的表现，
    // 不是巅峰成绩：隔了一个月还按巅峰给，第一组就压垮人。
    let sets = vec![
        record("坐姿器械推胸", "2026-11-01", 1, 60.0, 6.0),
        record("坐姿器械推胸", "2026-12-12", 2, 35.0, 10.0),
    ];
    let out = advice_for(&sets, &["坐姿器械夹胸"]);
    let item = out.per_exercise.get("坐姿器械夹胸").unwrap();
    let suggested = item.suggested_weight.unwrap();
    assert!(
        suggested <= 40.0,
        "应该跟最近一次的 35kg 走，实际 {suggested}"
    );
}

#[test]
fn 只练过一次不外推() {
    // 一次可能是试重、可能是动作走样。拿它当基线会把后面几周都带偏，
    // 所以宁可给空（first），也不要给一个假的精确值。
    let sets = vec![record("坐姿器械推胸", "2026-12-10", 1, 40.0, 10.0)];
    let out = advice_for(&sets, &["坐姿器械夹胸"]);
    let item = out.per_exercise.get("坐姿器械夹胸").unwrap();
    assert_eq!(item.confidence, "first", "只练过一次不该被当作基线");
    assert_eq!(item.suggested_weight, None);
}
