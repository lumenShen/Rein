//! 跑步进入训练负荷的映射：配速→强度，时长→等效有氧组。
#![allow(clippy::expect_used)]

use rein_training_score::{Intensity, WorkoutRecord, WorkoutType, aerobic_sets_by_group};

#[test]
fn run_record_uses_moving_minutes_and_pace_intensity() {
    let easy = WorkoutRecord::from_run(1, "2026-12-13", 30.0, Some(480)).expect("记录");
    assert_eq!(easy.workout_type, WorkoutType::Run);
    assert_eq!(easy.intensity, Intensity::Low);
    assert_eq!(easy.duration_min, 30.0);

    let steady = WorkoutRecord::from_run(2, "2026-12-13", 45.0, Some(400)).expect("记录");
    assert_eq!(steady.intensity, Intensity::Mid);

    let fast = WorkoutRecord::from_run(3, "2026-12-13", 20.0, Some(300)).expect("记录");
    assert_eq!(fast.intensity, Intensity::High);

    // 没有配速（跑步机/无 GPS）按中等，不猜高档。
    let treadmill = WorkoutRecord::from_run(4, "2026-12-13", 30.0, None).expect("记录");
    assert_eq!(treadmill.intensity, Intensity::Mid);
}

#[test]
fn empty_or_negative_duration_is_rejected() {
    assert!(WorkoutRecord::from_run(1, "2026-12-13", 0.0, Some(360)).is_none());
    assert!(WorkoutRecord::from_run(1, "2026-12-13", -5.0, Some(360)).is_none());
    assert!(WorkoutRecord::from_run(1, "2026-12-13", f64::NAN, Some(360)).is_none());
}

#[test]
fn run_contributes_aerobic_load() {
    let run = WorkoutRecord::from_run(1, "2026-12-13", 30.0, Some(400)).expect("记录");
    let loads = aerobic_sets_by_group([&run]);
    assert!(!loads.is_empty(), "跑步必须计入有氧负荷");
    let total: f64 = loads.values().map(|load| load.sets).sum();
    assert!(total > 0.0, "等效组数必须大于 0：{loads:?}");
    assert!(
        loads.values().any(|load| load.label.contains("跑")),
        "负荷应标注为跑步：{loads:?}"
    );
}
