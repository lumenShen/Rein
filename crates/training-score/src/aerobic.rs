//! 有氧 → 练够分「等效组」换算（`aerobicLoad.ts` 的移植）。
//!
//! 折算口径（全端唯一一份）：
//!
//! ```text
//! U_session = min(6, (MET − 1) × durationMin / 25)
//! ```
//!
//! - `MET` 取 [`WorkoutMeta::met`] 的强度档；强度档取 `effort`（手动补录）优先，
//!   缺省用记录里的客观 `intensity`。
//! - 减 1 是**净代谢**口径：1 MET 是人坐着不动也有的那部分，不产生训练刺激。
//! - 25 分钟/组是产品标定：40 分钟中等强度快走（MET 3.5）恰好折算 4.0 组。
//! - 再按该运动的肌群激活档位折算（主攻 1 / 辅助 0.5 / 稳定 0.25），
//!   同一评估组只按组内**最高**激活档折一次。
//! - 每肌群每周封顶 [`AEROBIC_WEEK_CAP`] = 6 组：有氧是补量不是主课。
//! - 换算**不区分目标**；目标只决定「补到满分区下沿」那一刀，在
//!   [`crate::score`] 里做。
//!
//! ## 与 v2 的一处重建（必须知道）
//!
//! v2 的 `WORKOUT_META`（30 类运动的 MET 表）与 `effortToIntensity` **没有**随
//! `target/v2-ref` 提供。这里按 `aerobicLoad.ts` 注释里的两个锚点重建：
//!
//! - `walk` 中等强度 MET = 3.5（40 分钟 → 4.0 组）；
//! - `row` 中等强度 MET = 7.0（40 分钟 → 封顶 6 组）。
//!
//! 其余数值取自 Compendium of Physical Activities 的常见条目，**不是 v2 原值**；
//! 若拿到 v2 的 `config/domain.ts`，只需要替换 [`WORKOUT_MET`]，算法本身不动。
//! `effortToIntensity` 同样按「1–2 低 / 3 中 / ≥4 高」重建（对 1–3 与 1–5 两种
//! 努力量表都给出同一结果）。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::muscles::{
    Level, MuscleKey, ScoreGroupKey, activation_weight, resolve_activation, score_group_of,
};
use crate::record::WorkoutRecord;

/// 有氧等效组的单次上限（理由见文件头）。
pub const AEROBIC_WEEK_CAP: f64 = 6.0;

/// 每组等效组对应的净 MET-分钟（产品标定，见文件头）。
pub const NET_MET_MIN_PER_SET: f64 = 25.0;

/// 运动强度档（v2 `Intensity`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Intensity {
    #[serde(alias = "easy")]
    Low,
    #[default]
    #[serde(alias = "moderate")]
    Mid,
    #[serde(alias = "hard")]
    High,
}

impl Intensity {
    /// 在 [`WorkoutMeta::met`] 里的下标：低 / 中 / 高。
    #[must_use]
    pub fn index(self) -> usize {
        match self {
            Self::Low => 0,
            Self::Mid => 1,
            Self::High => 2,
        }
    }
}

/// 30 个运动类型（v2 `WorkoutType`）。
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "lowercase")]
pub enum WorkoutType {
    Walk,
    Stairs,
    Run,
    Cycle,
    Hiit,
    Rope,
    Elliptical,
    Row,
    Ball,
    Basketball,
    Badminton,
    Tennis,
    Pingpong,
    Football,
    Swim,
    Boxing,
    Hike,
    Chores,
    Dogwalk,
    Dance,
    Golf,
    Kayak,
    Strength,
    Yoga,
    Pilates,
    Martial,
    Climbing,
    Skate,
    Ski,
    #[default]
    Other,
}

/// 一类运动的展示名与 MET 表（低 / 中 / 高）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorkoutMeta {
    pub label: &'static str,
    pub met: [f64; 3],
}

/// 30 类运动的元数据。
///
/// **注意**：除 `walk` 中档 3.5、`row` 中档 7.0 两个锚点外，其余 MET 是重建值，
/// 详见模块文档。
pub const WORKOUT_MET: [(WorkoutType, WorkoutMeta); 30] = [
    (
        WorkoutType::Walk,
        WorkoutMeta {
            label: "快走",
            met: [2.8, 3.5, 5.0],
        },
    ),
    (
        WorkoutType::Stairs,
        WorkoutMeta {
            label: "爬楼梯",
            met: [4.0, 8.0, 11.0],
        },
    ),
    (
        WorkoutType::Run,
        WorkoutMeta {
            label: "跑步",
            met: [6.0, 9.8, 12.5],
        },
    ),
    (
        WorkoutType::Cycle,
        WorkoutMeta {
            label: "骑行",
            met: [3.5, 7.0, 10.0],
        },
    ),
    (
        WorkoutType::Hiit,
        WorkoutMeta {
            label: "HIIT",
            met: [6.0, 8.0, 10.0],
        },
    ),
    (
        WorkoutType::Rope,
        WorkoutMeta {
            label: "跳绳",
            met: [8.8, 11.0, 12.3],
        },
    ),
    (
        WorkoutType::Elliptical,
        WorkoutMeta {
            label: "椭圆机",
            met: [4.0, 6.0, 8.0],
        },
    ),
    (
        WorkoutType::Row,
        WorkoutMeta {
            label: "划船机",
            met: [4.0, 7.0, 10.0],
        },
    ),
    (
        WorkoutType::Ball,
        WorkoutMeta {
            label: "球类",
            met: [4.5, 6.5, 8.0],
        },
    ),
    (
        WorkoutType::Basketball,
        WorkoutMeta {
            label: "篮球",
            met: [4.5, 6.5, 8.5],
        },
    ),
    (
        WorkoutType::Badminton,
        WorkoutMeta {
            label: "羽毛球",
            met: [4.0, 5.5, 7.0],
        },
    ),
    (
        WorkoutType::Tennis,
        WorkoutMeta {
            label: "网球",
            met: [4.0, 6.0, 8.0],
        },
    ),
    (
        WorkoutType::Pingpong,
        WorkoutMeta {
            label: "乒乓球",
            met: [3.5, 4.0, 5.0],
        },
    ),
    (
        WorkoutType::Football,
        WorkoutMeta {
            label: "足球",
            met: [5.0, 7.0, 10.0],
        },
    ),
    (
        WorkoutType::Swim,
        WorkoutMeta {
            label: "游泳",
            met: [4.0, 7.0, 10.0],
        },
    ),
    (
        WorkoutType::Boxing,
        WorkoutMeta {
            label: "拳击",
            met: [5.0, 7.8, 10.0],
        },
    ),
    (
        WorkoutType::Hike,
        WorkoutMeta {
            label: "徒步",
            met: [3.0, 5.0, 7.0],
        },
    ),
    (
        WorkoutType::Chores,
        WorkoutMeta {
            label: "做家务",
            met: [2.5, 3.5, 5.0],
        },
    ),
    (
        WorkoutType::Dogwalk,
        WorkoutMeta {
            label: "遛狗",
            met: [2.5, 3.0, 4.0],
        },
    ),
    (
        WorkoutType::Dance,
        WorkoutMeta {
            label: "跳舞",
            met: [3.5, 5.0, 7.0],
        },
    ),
    (
        WorkoutType::Golf,
        WorkoutMeta {
            label: "高尔夫",
            met: [3.0, 4.3, 5.5],
        },
    ),
    (
        WorkoutType::Kayak,
        WorkoutMeta {
            label: "皮划艇",
            met: [3.0, 5.0, 8.0],
        },
    ),
    (
        WorkoutType::Strength,
        WorkoutMeta {
            label: "力量训练",
            met: [3.0, 5.0, 6.0],
        },
    ),
    (
        WorkoutType::Yoga,
        WorkoutMeta {
            label: "瑜伽",
            met: [2.0, 2.5, 3.0],
        },
    ),
    (
        WorkoutType::Pilates,
        WorkoutMeta {
            label: "普拉提",
            met: [2.5, 3.0, 3.5],
        },
    ),
    (
        WorkoutType::Martial,
        WorkoutMeta {
            label: "武术散打",
            met: [5.0, 7.8, 10.0],
        },
    ),
    (
        WorkoutType::Climbing,
        WorkoutMeta {
            label: "攀岩",
            met: [5.0, 7.0, 9.0],
        },
    ),
    (
        WorkoutType::Skate,
        WorkoutMeta {
            label: "滑冰轮滑",
            met: [5.0, 7.0, 9.0],
        },
    ),
    (
        WorkoutType::Ski,
        WorkoutMeta {
            label: "滑雪",
            met: [5.0, 7.0, 9.0],
        },
    ),
    (
        WorkoutType::Other,
        WorkoutMeta {
            label: "其他",
            met: [3.0, 4.0, 6.0],
        },
    ),
];

/// 类型 → MET 元数据。
#[must_use]
pub fn workout_meta(workout_type: WorkoutType) -> WorkoutMeta {
    for (key, meta) in WORKOUT_MET {
        if key == workout_type {
            return meta;
        }
    }
    WORKOUT_MET[WORKOUT_MET.len() - 1].1
}

/// 手动努力档 → 强度档。
///
/// v2 的 `effortToIntensity` 没有源码副本；这里按常见 1–5 努力量表重建：
/// 1、2 → 低；3 → 中；4、5 → 高。对 1–3 量表（1 低 / 2 中 / 3 高）会得到
/// 「1 低、2 低、3 中」，这一点也标注为重建差异。
#[must_use]
pub fn effort_to_intensity(effort: u8) -> Intensity {
    if effort >= 4 {
        Intensity::High
    } else if effort == 3 {
        Intensity::Mid
    } else {
        Intensity::Low
    }
}

/// 一次运动 → 等效组：净 MET-分钟换算，封顶 6（口径见文件头）。
#[must_use]
pub fn session_units(workout_type: WorkoutType, intensity: Intensity, duration_min: f64) -> f64 {
    let met = workout_meta(workout_type).met[intensity.index()];
    (((met - 1.0) * duration_min) / NET_MET_MIN_PER_SET).min(AEROBIC_WEEK_CAP)
}

/// 一个评估组的有氧折算结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AerobicGroupLoad {
    /// 等效组数（已按激活档折算、已封顶 [`AEROBIC_WEEK_CAP`]）
    pub sets: f64,
    /// 贡献过的日期 —— 只收**辅助及以上**（激活 ≥2）的日期
    pub days: BTreeSet<String>,
    /// 贡献最多的类型显示名（如「跑步」）
    pub label: String,
}

/// 复用表：自身解析不出肌群表的两个类型，显式借用最近亲的运动表。
///
/// 徒步与快走是同一套动作模式（走），武术散打与拳击同属上肢主导的搏击 ——
/// 借表比按名字硬解析可靠，也避免这两类在用户侧凭空消失。
fn table_alias(workout_type: WorkoutType) -> WorkoutType {
    match workout_type {
        WorkoutType::Hike => WorkoutType::Walk,
        WorkoutType::Martial => WorkoutType::Boxing,
        other => other,
    }
}

/// 类型 → 肌群表（别名类型解析的是被借用类型的表）。
fn aerobic_table_of(workout_type: WorkoutType) -> Option<BTreeMap<MuscleKey, Level>> {
    resolve_activation(workout_meta(table_alias(workout_type)).label)
}

/// 组内取最高激活档：与 `trainingScore` 逐组记录的 byGroup 规则同源。
fn max_activation_of(act: &BTreeMap<MuscleKey, Level>) -> BTreeMap<ScoreGroupKey, Level> {
    let mut by_group: BTreeMap<ScoreGroupKey, Level> = BTreeMap::new();
    for (muscle, level) in act {
        let group = score_group_of(*muscle);
        match by_group.get(&group) {
            Some(current) if level <= current => {}
            _ => {
                by_group.insert(group, *level);
            }
        }
    }
    by_group
}

struct MidLoad {
    sets: f64,
    days: BTreeSet<String>,
    by_type: Vec<(WorkoutType, f64)>,
}

/// 运动记录 → 各评估组的等效组（≤ [`AEROBIC_WEEK_CAP`] / 组）。
///
/// 调用方负责先按 workoutId 去掉「已有逐组记录」的课（那种课由 sets 代表，
/// 否则同一堂课会被记两遍）；本函数只看记录本身，不查库、不认 store。
#[must_use]
pub fn aerobic_sets_by_group<'a, I>(workouts: I) -> BTreeMap<ScoreGroupKey, AerobicGroupLoad>
where
    I: IntoIterator<Item = &'a WorkoutRecord>,
{
    let mut mid: BTreeMap<ScoreGroupKey, MidLoad> = BTreeMap::new();

    for workout in workouts {
        if workout.duration_min <= 0.0 || workout.duration_min.is_nan() {
            continue;
        }
        let Some(act) = aerobic_table_of(workout.workout_type) else {
            continue;
        };
        let intensity = workout.effective_intensity();
        let unit = session_units(workout.workout_type, intensity, workout.duration_min);

        for (group, level) in max_activation_of(&act) {
            let current = mid.entry(group).or_insert_with(|| MidLoad {
                sets: 0.0,
                days: BTreeSet::new(),
                by_type: Vec::new(),
            });
            let eq = unit * activation_weight(level);
            current.sets += eq;
            // 频率日期只收辅助及以上（激活 ≥2）：与 trainingScore 力量侧
            // `if (lv >= 2) days.add(...)` 同口径 —— 否则「快走」里顺带的 abs:1
            // 会让核心记上一次训练，而同样只被 level-1 顺带刺激的核心走力量路径
            // 却记 0 次。组数照计（稳定档折算 0.25 组），只是不冒充「今天专门练过它」。
            if level >= Level::Assist {
                current.days.insert(workout.date.clone());
            }
            match current
                .by_type
                .iter_mut()
                .find(|(kind, _)| *kind == workout.workout_type)
            {
                Some((_, total)) => *total += eq,
                None => current.by_type.push((workout.workout_type, eq)),
            }
        }
    }

    let mut out: BTreeMap<ScoreGroupKey, AerobicGroupLoad> = BTreeMap::new();
    for (group, load) in mid {
        // 频率上限与类型名都按「封顶前」的实际贡献判定；封顶只削组数。
        let mut label = String::new();
        let mut best = 0.0;
        for (kind, value) in &load.by_type {
            if *value > best {
                best = *value;
                label = workout_meta(*kind).label.to_string();
            }
        }
        out.insert(
            group,
            AerobicGroupLoad {
                sets: load.sets.min(AEROBIC_WEEK_CAP),
                days: load.days,
                label,
            },
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::{
        AEROBIC_WEEK_CAP, Intensity, WORKOUT_MET, WorkoutRecord, WorkoutType,
        aerobic_sets_by_group, effort_to_intensity, session_units, workout_meta,
    };
    use crate::muscles::{ScoreGroupKey, resolve_activation};

    fn workout(id: i64, date: &str, kind: WorkoutType, minutes: f64) -> WorkoutRecord {
        WorkoutRecord {
            id,
            date: date.to_string(),
            workout_type: kind,
            duration_min: minutes,
            intensity: Intensity::Mid,
            effort: None,
        }
    }

    #[test]
    fn session_units_uses_net_met_minutes_and_caps_at_six() {
        // aerobicLoad.ts 的两个锚点：快走 40 分钟 3.5 MET → 4.0 组；划船机 7.0 MET → 封顶 6。
        assert!((session_units(WorkoutType::Walk, Intensity::Mid, 40.0) - 4.0).abs() < 1e-9);
        assert!((session_units(WorkoutType::Row, Intensity::Mid, 40.0) - 6.0).abs() < 1e-9);
        // 10 分钟快走：(3.5 - 1) * 10 / 25 = 1.0
        assert!((session_units(WorkoutType::Walk, Intensity::Mid, 10.0) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn one_walk_spreads_activation_across_four_groups() {
        let load = aerobic_sets_by_group([&workout(1, "2026-12-11", WorkoutType::Walk, 40.0)]);
        // 快走激活：quads-lat 2 / glute-max 2 / glute-med 2 / calves 3 / soleus 2 /
        // tibialis 2 / abs 1。按最高档折算：腿前 2、臀 2、小腿 4、核心 1。
        assert!((load[&ScoreGroupKey::Quads].sets - 2.0).abs() < 1e-9);
        assert!((load[&ScoreGroupKey::Glutes].sets - 2.0).abs() < 1e-9);
        assert!((load[&ScoreGroupKey::Calves].sets - 4.0).abs() < 1e-9);
        assert!((load[&ScoreGroupKey::Core].sets - 1.0).abs() < 1e-9);
        assert_eq!(load[&ScoreGroupKey::Quads].label, "快走");
        assert_eq!(
            load[&ScoreGroupKey::Quads].days,
            BTreeSet::from(["2026-12-11".to_string()])
        );
        // 核心只被稳定档（abs:1）顺带刺激：计 0.25 组/单位，但不算「今天练过」。
        assert!(load[&ScoreGroupKey::Core].days.is_empty());
        assert_eq!(load.len(), 4);
    }

    #[test]
    fn weekly_cap_is_six_and_label_uses_pre_cap_contribution() {
        let load = aerobic_sets_by_group([
            &workout(1, "2026-12-10", WorkoutType::Row, 40.0),
            &workout(2, "2026-12-11", WorkoutType::Row, 40.0),
        ]);
        // 两次划船：每次 unit 封顶 6，背阔肌主攻 → 背 6+6，最终封顶 6。
        assert!((load[&ScoreGroupKey::Back].sets - AEROBIC_WEEK_CAP).abs() < 1e-9);
        assert_eq!(load[&ScoreGroupKey::Back].label, "划船机");
        assert_eq!(load[&ScoreGroupKey::Back].days.len(), 2);
        // 腘绳肌只被稳定档（hamstrings:1）刺激：6 × 0.25 × 2 = 3，未封顶。
        assert!((load[&ScoreGroupKey::Hamstrings].sets - 3.0).abs() < 1e-9);
        assert!(load[&ScoreGroupKey::Hamstrings].days.is_empty());
    }

    #[test]
    fn hike_and_martial_borrow_tables() {
        let hike = aerobic_sets_by_group([&workout(1, "2026-12-11", WorkoutType::Hike, 40.0)]);
        assert_eq!(hike[&ScoreGroupKey::Calves].label, "徒步");
        // hike 复用 walk 表，所以小腿/腿前/臀/核心都有折算。
        assert!(hike.contains_key(&ScoreGroupKey::Quads));
        assert!(hike.contains_key(&ScoreGroupKey::Core));

        let martial =
            aerobic_sets_by_group([&workout(2, "2026-12-11", WorkoutType::Martial, 40.0)]);
        assert_eq!(martial[&ScoreGroupKey::Shoulder].label, "武术散打");
        assert!(martial.contains_key(&ScoreGroupKey::Triceps));
    }

    #[test]
    fn counted_type_labels_resolve_to_the_v2_probe_counts() {
        // aerobicLoad.ts 文件头的实测探针：括号 = 解析出的肌束数。
        let expected = [
            (WorkoutType::Walk, 7),
            (WorkoutType::Stairs, 11),
            (WorkoutType::Run, 10),
            (WorkoutType::Cycle, 6),
            (WorkoutType::Hiit, 9),
            (WorkoutType::Rope, 7),
            (WorkoutType::Elliptical, 6),
            (WorkoutType::Row, 12),
            (WorkoutType::Ball, 7),
            (WorkoutType::Basketball, 7),
            (WorkoutType::Badminton, 7),
            (WorkoutType::Tennis, 7),
            (WorkoutType::Pingpong, 7),
            (WorkoutType::Football, 7),
            (WorkoutType::Swim, 6),
            (WorkoutType::Boxing, 8),
        ];
        assert_eq!(WORKOUT_MET.len(), 30);
        for (kind, count) in expected {
            let map = resolve_activation(workout_meta(kind).label).expect("应能解析");
            assert_eq!(map.len(), count, "{kind:?} 的肌束数");
        }
        // 别名借用：徒步 = 快走 7、武术散打 = 拳击 8。
        assert_eq!(
            super::aerobic_table_of(WorkoutType::Hike)
                .expect("hike 借 walk 表")
                .len(),
            7
        );
        assert_eq!(
            super::aerobic_table_of(WorkoutType::Martial)
                .expect("martial 借 boxing 表")
                .len(),
            8
        );
    }

    #[test]
    fn twelve_types_explicitly_do_not_count() {
        // aerobicLoad.ts 文件头：18 类进练够分、12 类不计。
        let ignored = [
            WorkoutType::Chores,
            WorkoutType::Dogwalk,
            WorkoutType::Dance,
            WorkoutType::Golf,
            WorkoutType::Kayak,
            WorkoutType::Strength,
            WorkoutType::Yoga,
            WorkoutType::Pilates,
            WorkoutType::Climbing,
            WorkoutType::Skate,
            WorkoutType::Ski,
            WorkoutType::Other,
        ];
        for (i, kind) in ignored.into_iter().enumerate() {
            let load = aerobic_sets_by_group([&workout(i as i64, "2026-12-11", kind, 60.0)]);
            assert!(load.is_empty(), "{kind:?} 不应进练够分");
        }
    }

    #[test]
    fn effort_overrides_objective_intensity() {
        let mut w = workout(1, "2026-12-11", WorkoutType::Walk, 40.0);
        w.intensity = Intensity::Low;
        // 无 effort：2.8 MET → (2.8 - 1) * 40 / 25 = 2.88
        assert!((session_units(w.workout_type, w.effective_intensity(), 40.0) - 2.88).abs() < 1e-9);
        w.effort = Some(5);
        assert_eq!(w.effective_intensity(), Intensity::High);
        // effort=5 → 5.0 MET → 6.4，封顶 6
        assert!((session_units(w.workout_type, w.effective_intensity(), 40.0) - 6.0).abs() < 1e-9);
        assert_eq!(effort_to_intensity(1), Intensity::Low);
        assert_eq!(effort_to_intensity(3), Intensity::Mid);
        assert_eq!(effort_to_intensity(4), Intensity::High);
    }

    #[test]
    fn zero_duration_is_skipped() {
        let load = aerobic_sets_by_group([&workout(1, "2026-12-11", WorkoutType::Run, 0.0)]);
        assert!(load.is_empty());
    }
}
