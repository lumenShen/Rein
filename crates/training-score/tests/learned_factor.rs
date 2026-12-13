#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

//! 器械系数自学习：用**你自己的**历史反推「导轨配重 / 自由重量」的比值。
//!
//! 通用表写的是 0.9，但每个人的器械配重刻度、杠杆比都不同：同一块肌肉，有人
//! 在器械上能推杠铃的 0.7，有人能推 1.05。两种器械各练过 2 次之后就有数据了，
//! 用它比用通用值准。

use rein_training_score::{
    ExerciseKind, ExerciseRecord, PlanExercise, StrengthSetRecord, TrainingAdviceInput,
    compute_training_advice,
};

fn record(name: &str, date: &str, workout_id: i64, weight: f64, reps: f64) -> StrengthSetRecord {
    StrengthSetRecord {
        date: date.to_string(),
        workout_id,
        exercise_name: name.to_string(),
        kind: ExerciseKind::Strength,
        weight_kg: Some(weight),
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

fn suggest(sets: &[StrengthSetRecord], target: &str) -> (Option<f64>, String) {
    let names = &["杠铃卧推", "坐姿器械推胸", "龙门架夹胸", target];
    let out = compute_training_advice(&TrainingAdviceInput {
        sets,
        library: &library(names),
        plan_exercises: &plan(&[target]),
        today: "2026-12-12",
        self_rating: None,
        volume_days: None,
    });
    let item = out.per_exercise.get(target).unwrap();
    (item.suggested_weight, item.confidence.clone())
}

/// 器械明显偏轻的用户：杠铃 60kg×8，器械只要 30kg×8 就等价。
/// 学到比值 ≈ 0.5，往器械换时应当只给杠铃的一半左右。
#[test]
fn 器械偏轻的用户学到低比值() {
    let sets = vec![
        // 自由重量：两次
        record("杠铃卧推", "2026-12-03", 1, 60.0, 8.0),
        record("杠铃卧推", "2026-12-10", 2, 60.0, 8.0),
        // 导轨：两次，明显更轻
        record("坐姿器械推胸", "2026-12-04", 3, 30.0, 8.0),
        record("坐姿器械推胸", "2026-12-11", 4, 30.0, 8.0),
    ];
    let (weight, confidence) = suggest(&sets, "坐姿器械夹胸");
    assert_eq!(confidence, "transferred");
    let weight = weight.unwrap();
    // 通用表会给 0.9×，学到比值后应该明显更低（约 0.5×）。
    assert!(
        weight < 36.0,
        "器械偏轻的用户不该被按通用 0.9 推重量，实际 {weight}"
    );
}

/// 器械偏重的用户：器械上能推杠铃的 1.2 倍。
#[test]
fn 器械偏重的用户学到高比值() {
    let sets = vec![
        record("杠铃卧推", "2026-12-03", 1, 50.0, 8.0),
        record("杠铃卧推", "2026-12-10", 2, 50.0, 8.0),
        record("坐姿器械推胸", "2026-12-04", 3, 60.0, 8.0),
        record("坐姿器械推胸", "2026-12-11", 4, 60.0, 8.0),
    ];
    let (weight, _) = suggest(&sets, "坐姿器械夹胸");
    let weight = weight.unwrap();
    // 只练过杠铃 50kg 的历史，往器械换应当高于 50（通用表只会给 45）。
    assert!(weight > 50.0, "器械偏重的用户应该被推更高，实际 {weight}");
}

/// 数据不足时退回通用表：只有一次器械记录。
#[test]
fn 样本不足时退回通用系数() {
    let sets = vec![
        record("杠铃卧推", "2026-12-03", 1, 60.0, 8.0),
        record("杠铃卧推", "2026-12-10", 2, 60.0, 8.0),
        record("坐姿器械推胸", "2026-12-11", 3, 30.0, 8.0),
    ];
    let (weight, confidence) = suggest(&sets, "坐姿器械夹胸");
    assert_eq!(confidence, "transferred");
    let weight = weight.unwrap();
    // 通用表：自由 → 导轨 ×0.9，所以接近 54 而不是 30。
    assert!(weight > 45.0, "样本不足时应退回通用系数，实际 {weight}");
}
