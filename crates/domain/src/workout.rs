//! 训练明细：一条日程条目代表的训练里，用户实际做了哪些动作、每组多重多少次。
//!
//! v2 的 `workout_sets` 把一次训练拆成「动作 → 组」两层，而 [`AgendaItem`](crate::agenda::AgendaItem)
//! 是扁平的：标题只能写「推日 · 9 个动作 29 组 9597.5kg」这类摘要，点开之后没有动作清单，
//! 用户无法照着再练一遍。这里补上结构化明细，**不**把它塞进 `title` 或 `note`：
//!
//! - 标题会截断，重建一份动作清单需要解析字符串，而字符串格式不是契约；
//! - 明细需要独立查询（按动作看历史重量），必须有自己的形状；
//! - `note` 是用户手写的正文，塞入机器生成的结构会把它变成两种东西混在一起的字段。
//!
//! 明细只描述「发生了什么」，不描述「计划做什么」：v2 的 `workout_plans` 是模板，不属于
//! 这里（见 `docs/trainnote-analysis.md` §4 与本仓库 v2-import 模块文档）。

use serde::{Deserialize, Serialize};

use crate::heart_rate::HeartRateSummary;
use crate::run::RunSummary;

/// 一次训练的动作清单。
///
/// 只在日程条目确实代表一次训练、且库里有逐组明细时存在；没有明细时是 `None`，
/// **不是**一个空数组——「这次训练没有记录组」与「这次训练不存在」对界面是两件事。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct WorkoutDetail {
    /// 动作，按第一次出现的顺序；同名动作已合并。
    pub exercises: Vec<WorkoutExercise>,
    /// 这次训练的心率摘要（可选）。
    ///
    /// 只放摘要，不放样本：日程条目在列表接口里整份返回，几万条样本会把
    /// 时间轴拖成几十 MB。样本留在 `hrs_` 记录里，摘要负责回答「练得多累」。
    ///
    /// 用 `skip_serializing_if` 而不是空对象：没有心率数据的训练不该多出
    /// 一个 `"heart_rate": null` 键，否则「没有设备」与「设备没读到」在线上
    /// 无法区分。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heart_rate: Option<HeartRateSummary>,
    /// 这次训练如果是跑步，带一份跑步摘要（不含轨迹点）。
    ///
    /// 与 `heart_rate` 同样的约定：没有跑步时不写键；轨迹只带 `track.id`，
    /// 点存在本机/轨迹存储里，避免日程列表被几千个坐标撑爆。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<RunSummary>,
}

/// 一个动作及其全部组。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkoutExercise {
    /// 动作名（用户看到的名称，例如「杠铃卧推」）。
    pub name: String,
    /// 这一动作的组，按记录顺序。
    pub sets: Vec<WorkoutSet>,
}

/// 一组训练记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkoutSet {
    /// 重量（kg）。
    ///
    /// `None` 表示没有重量数据（有氧 / 自重 / 用户没记）；`Some(0.0)` 是「记了 0kg」，
    /// 两者不能合并——前者是缺失，后者是事实。
    pub weight_kg: Option<f64>,
    /// 次数。`None` 表示没有记录（有氧组只有秒数，而秒数在 v3 的明细里没有位置）。
    pub reps: Option<u32>,
    /// 是否热身组。热身不是训练量，但它是「照着再练一遍」的一部分。
    pub warmup: bool,
    /// 负重读法：`stack` / `side` / `total` / `hand` / `assist` / `band` / `bw`。
    ///
    /// 同一个数字 `40` 在挂片器械上是每侧、在杠铃上是含杠总重、在哑铃上是每只。
    /// 不记口径，容量与 e1RM 就会把「每只 20」当成「总重 20」，少算一倍。
    ///
    /// `None` = 这条记录没记口径（v2 迁移来的历史、或旧版本写入的），
    /// 读的时候按「总重」兜底——那是用户填数字时最直观的理解。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_basis: Option<String>,
    /// 单侧记录：这一组只覆盖一侧（单臂 / 单腿）。
    ///
    /// `side` / `hand` 口径下「20kg × 10 次」到底是举起 200kg 还是 400kg，
    /// 取决于这一组做的是单侧还是双侧。没这个标记就只能猜，而猜错正好差一倍。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unilateral: Option<bool>,
}

/// `f64` 不实现 `Eq`（`NaN != NaN`），但 [`WorkoutSet`] 需要 `Eq`，因为
/// [`AgendaItem`](crate::agenda::AgendaItem) 与迁移计划一直按值对象使用（`assert_eq!`、
/// `PartialEq + Eq` 的派生链）。
///
/// 这里按**位模式**比较重量：`NaN` 与自身相等、`0.0` 与 `-0.0` 不相等，满足 `Eq` 要求的
/// 自反性与传递性。正常数据里两种边界都不会出现——导入时非有限值已经收敛成 `None`，
/// 而 `-0.0 kg` 与 `0.0 kg` 没有业务区别。
impl PartialEq for WorkoutSet {
    fn eq(&self, other: &Self) -> bool {
        self.weight_kg.map(f64::to_bits) == other.weight_kg.map(f64::to_bits)
            && self.reps == other.reps
            && self.warmup == other.warmup
            && self.load_basis == other.load_basis
            && self.unilateral == other.unilateral
    }
}

impl Eq for WorkoutSet {}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(weight_kg: Option<f64>, reps: Option<u32>, warmup: bool) -> WorkoutSet {
        WorkoutSet {
            weight_kg,
            reps,
            warmup,
            load_basis: None,
            unilateral: None,
        }
    }

    #[test]
    fn detail_round_trips_through_json() {
        let detail = WorkoutDetail {
            exercises: vec![WorkoutExercise {
                name: "杠铃卧推".to_owned(),
                sets: vec![
                    set(Some(40.0), Some(10), true),
                    set(Some(60.0), Some(8), false),
                    set(None, None, false),
                ],
            }],
            heart_rate: None,
            run: None,
        };
        let json = serde_json::to_string(&detail).expect("序列化");
        let back: WorkoutDetail = serde_json::from_str(&json).expect("反序列化");
        assert_eq!(back, detail);
        // `name` / `warmup` 是线上契约的一部分，键名不能被 serde 重命名。
        assert!(json.contains(r#""name":"杠铃卧推""#), "{json}");
        assert!(json.contains(r#""warmup":true"#), "{json}");
    }

    #[test]
    fn heart_rate_is_carried_by_the_workout_and_absent_without_it() {
        let samples = vec![
            crate::heart_rate::HeartRateSample::new(1_000, 120, None, None).expect("样本"),
            crate::heart_rate::HeartRateSample::new(2_000, 130, None, None).expect("样本"),
        ];
        let summary = crate::heart_rate::HeartRateSummary::from_samples(
            &samples,
            crate::heart_rate::MaxHr::manual(200).expect("最大心率"),
        )
        .expect("摘要");
        let detail = WorkoutDetail {
            exercises: vec![WorkoutExercise {
                name: "杠铃卧推".to_owned(),
                sets: vec![set(Some(60.0), Some(8), false)],
            }],
            heart_rate: Some(summary.clone()),
            run: None,
        };
        let json = serde_json::to_string(&detail).expect("序列化");
        assert!(json.contains(r#""heart_rate""#), "{json}");
        let back: WorkoutDetail = serde_json::from_str(&json).expect("反序列化");
        assert_eq!(back.heart_rate, Some(summary));

        // 没有心率数据时不写出键：`null` 会让「没设备」与「没读到」混在一起。
        let without = WorkoutDetail {
            exercises: Vec::new(),
            heart_rate: None,
            run: None,
        };
        let json = serde_json::to_string(&without).expect("序列化");
        assert!(!json.contains("heart_rate"), "{json}");
    }

    #[test]
    fn eq_is_reflexive_for_every_weight() {
        // `Eq` 要求 `a == a`：普通值、NaN、±0 都要满足。
        for weight in [0.0, -0.0, 60.0, f64::NAN, f64::INFINITY] {
            let value = set(Some(weight), Some(8), false);
            assert_eq!(value, value.clone(), "{weight}");
        }
        // 位模式不同就是不同（NaN 不会等于普通数，0.0 与 -0.0 也不相等）。
        assert_ne!(set(Some(0.0), None, false), set(Some(-0.0), None, false));
        assert_ne!(
            set(Some(f64::NAN), None, false),
            set(Some(1.0), None, false)
        );
    }
}
