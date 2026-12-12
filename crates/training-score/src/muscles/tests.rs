//! 肌群表与动作名解析的单元测试（原内联在 muscles.rs 末尾）。

use super::{
    Level, MuscleKey, SCORE_BANDS, ScoreGroupKey, heat_level_of, resolve_activation, score_band_of,
    score_group_of,
};

#[test]
fn every_muscle_has_exactly_one_group() {
    // 39 个键各归一组；10 个组都不空。
    let mut counts = std::collections::BTreeMap::new();
    for key in super::MUSCLE_KEYS {
        *counts.entry(score_group_of(key)).or_insert(0) += 1;
    }
    assert_eq!(counts.len(), 10);
    assert!(counts.values().all(|n| *n > 0));
    assert_eq!(counts.values().sum::<i32>(), 39);
}

#[test]
fn bands_are_six_segments_from_muscles_ts() {
    assert_eq!(SCORE_BANDS.len(), 6);
    assert_eq!(score_band_of(100.0).label, "运动充分");
    assert_eq!(score_band_of(99.9).label, "高度充分");
    assert_eq!(score_band_of(90.0).label, "高度充分");
    assert_eq!(score_band_of(89.9).label, "足够");
    assert_eq!(score_band_of(75.0).label, "足够");
    assert_eq!(score_band_of(74.9).label, "基本够");
    assert_eq!(score_band_of(60.0).label, "基本够");
    assert_eq!(score_band_of(59.9).label, "不够");
    assert_eq!(score_band_of(40.0).label, "不够");
    assert_eq!(score_band_of(39.9).label, "明显不足");
    assert_eq!(score_band_of(0.0).label, "明显不足");
    // 负数也会落到最后一段（v2 `find(...) ?? 最后一段`）。
    assert_eq!(score_band_of(-1.0).label, "明显不足");
    assert_eq!(score_band_of(84.0).hint, "基本够，有短板");
}

#[test]
fn heat_level_zero_is_reserved_for_no_sets() {
    assert_eq!(heat_level_of(0.0, 0.0), 0);
    assert_eq!(heat_level_of(100.0, 0.0), 0);
    assert_eq!(heat_level_of(59.9, 1.0), 1);
    assert_eq!(heat_level_of(60.0, 1.0), 2);
    assert_eq!(heat_level_of(74.9, 1.0), 2);
    assert_eq!(heat_level_of(75.0, 1.0), 3);
    assert_eq!(heat_level_of(89.9, 1.0), 3);
    assert_eq!(heat_level_of(90.0, 1.0), 4);
    assert_eq!(heat_level_of(100.0, 1.0), 4);
}

#[test]
fn bench_press_resolves_to_the_same_table_as_v2() {
    let map = resolve_activation("卧推").expect("卧推必须能解析");
    assert_eq!(map[&MuscleKey::ChestLow], Level::Primary);
    assert_eq!(map[&MuscleKey::ChestUp], Level::Assist);
    assert_eq!(map[&MuscleKey::Triceps], Level::Assist);
    assert_eq!(map[&MuscleKey::DeltAnt], Level::Assist);
    assert_eq!(map[&MuscleKey::Abs], Level::Stable);
    assert_eq!(map.len(), 5);
    assert_eq!(score_group_of(MuscleKey::ChestLow), ScoreGroupKey::Chest);
}

#[test]
fn rule_order_is_priority_order() {
    // 「反向飞鸟」必须先于「飞鸟」；「深蹲跳」先于「深蹲」；「腿弯举」先于「弯举」。
    let rev = resolve_activation("反向飞鸟").expect("应命中");
    assert_eq!(rev[&MuscleKey::DeltPost], Level::Primary);
    assert_eq!(rev.get(&MuscleKey::ChestLow), None);

    let jump = resolve_activation("深蹲跳").expect("应命中");
    assert_eq!(jump[&MuscleKey::Calves], Level::Primary);
    let squat = resolve_activation("深蹲").expect("应命中");
    assert_eq!(squat[&MuscleKey::Calves], Level::Stable);

    let leg_curl = resolve_activation("腿弯举").expect("应命中");
    assert_eq!(leg_curl[&MuscleKey::Hamstrings], Level::Primary);
    assert_eq!(leg_curl.get(&MuscleKey::Biceps), None);
}

#[test]
fn ascii_matching_is_case_insensitive() {
    assert!(resolve_activation("HIIT").is_some());
    assert!(resolve_activation("hiit 间歇").is_some());
    assert!(resolve_activation("RDL").is_some());
    assert!(resolve_activation("Plank").is_some());
    // 「伸展 / 拉伸 / 瑜伽」显式返回 null（不猜）。
    assert_eq!(resolve_activation("瑜伽"), None);
    assert_eq!(resolve_activation("拉伸放松"), None);
    assert_eq!(resolve_activation(""), None);
}
