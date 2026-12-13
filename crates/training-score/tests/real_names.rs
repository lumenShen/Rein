//! 真实 v2 库里出现过的动作名必须都能解析到肌群。
//!
//! 名单取自 `com.gozaoo.rein` 的 `workout_sets.exercise_name`（36 个 distinct 值）。
//! 这不是「示例数据」——它们就是用户实际写的名字，包括口语化的「碎颅者」「倒蹬机」
//! 「中束提拉」。解析不到的动作不会报错，只会**静默地不计入任何肌群**，
//! 于是练够分偏低而用户看不出为什么。

use rein_training_score::muscles::{MuscleKey, resolve_activation};

const REAL_NAMES: [&str; 36] = [
    "上斜哑铃卧推",
    "中束提拉",
    "倒蹬机",
    "反向蝴蝶机飞鸟",
    "反手飞鸟",
    "反握腕弯举",
    "哈克深蹲",
    "哑铃侧平举",
    "哑铃飞鸟",
    "坐姿哑铃肩推",
    "坐姿器械侧平举",
    "坐姿器械推胸",
    "坐姿绳索划船",
    "坐姿肩推机",
    "坐姿腿弯举",
    "坐姿髋内收",
    "坐姿髋外展",
    "杠铃划船",
    "杠铃划船反手握",
    "杠铃划船正握",
    "杠铃卧推",
    "杠铃弯举",
    "杠铃耸肩",
    "直臂下拉",
    "碎颅者",
    "站姿提踵",
    "绳索下压",
    "绳索肩外旋",
    "罗马尼亚硬拉",
    "腕弯举",
    "腿屈伸",
    "蝴蝶机夹胸",
    "锤式弯举",
    "面拉",
    "颈后绳索臂屈伸",
    "高位下拉",
];

#[test]
fn every_real_v2_exercise_name_resolves() {
    let missing: Vec<&str> = REAL_NAMES
        .iter()
        .copied()
        .filter(|name| resolve_activation(name).is_none())
        .collect();
    assert!(
        missing.is_empty(),
        "这些真实动作名解析不到肌群: {missing:?}"
    );
}

/// 口语名不能只「能解析」，还得落在对的肌群上——否则分数会归错组。
#[test]
fn colloquial_names_hit_the_right_primary_muscle() {
    // 这个 crate 开了 `clippy::expect_used`，用 `let ... else` 代替 expect。
    let Some(delt) = resolve_activation("中束提拉") else {
        panic!("中束提拉 解析不到");
    };
    assert!(
        delt.iter().any(|(muscle, _)| *muscle == MuscleKey::DeltLat),
        "中束提拉应打到三角肌中束"
    );

    let Some(quad) = resolve_activation("倒蹬机") else {
        panic!("倒蹬机 解析不到");
    };
    assert!(
        quad.iter()
            .any(|(muscle, _)| *muscle == MuscleKey::QuadsRec),
        "倒蹬机应打到股四头"
    );

    let Some(tri) = resolve_activation("碎颅者") else {
        panic!("碎颅者 解析不到");
    };
    assert!(
        tri.iter().any(|(muscle, _)| *muscle == MuscleKey::Triceps),
        "碎颅者应打到三头"
    );
}

#[test]
fn v2_口语名推肩也能解析() {
    // v2 里最常见的写法之一；没有这条，「器械推肩」会解析不到肌群，
    // 建议直接变成 None。
    let Some(map) = resolve_activation("器械推肩") else {
        panic!("器械推肩 应该解析到三角肌");
    };
    assert!(
        map.contains_key(&MuscleKey::DeltAnt),
        "应命中三角肌前束：{map:?}"
    );
}
