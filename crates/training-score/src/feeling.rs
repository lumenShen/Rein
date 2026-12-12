//! 体感三档（`trainingScore.ts` 第 75–121 行）。
//!
//! 两个来源：
//!
//! - **练后**体感 `postFeeling`：`better` / `as_expected` / `worse` → 良好 / 一般 / 差。
//! - **训练前**自评 `readiness` 1..5：5、4 → 良好；3 → 一般；1、2 → 差。
//!   后者是 0.6.1 之前老记录的兼容回退（v2 兼容层 `0.0.1`），只有调用方显式打开
//!   [`crate::score::CompatLayers::readiness_as_feeling`] 才参与。
//!
//! 两者是**不同方向**的量（练得怎么样 vs 开课时感觉如何），不能互相冒充；
//! 回退只是让老记录不至于整段缺失，界面上要标明来源。

use serde::{Deserialize, Serialize};

/// 练够分口径的体感三档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Feeling {
    Good,
    Fair,
    Poor,
}

/// 训练后自评（v2 `state_json.postFeeling`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeelingInput {
    Better,
    AsExpected,
    Worse,
}

/// 体感样本的来源：练后自评，或老记录经兼容层折算。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FeelingSource {
    Post,
    Pre,
}

/// 一条体感样本（分组累加器里按 workoutId 存）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeelingSample {
    pub feeling: Feeling,
    pub source: FeelingSource,
}

/// 体感三档 → 分（规范第 1.3 / 6 节）。
pub const FEELING_SCORE: [(Feeling, f64); 3] = [
    (Feeling::Good, 100.0),
    (Feeling::Fair, 60.0),
    (Feeling::Poor, 20.0),
];

/// 体感三档的展示文案。
pub const FEELING_LABELS: [(Feeling, &str); 3] = [
    (Feeling::Good, "良好"),
    (Feeling::Fair, "一般"),
    (Feeling::Poor, "差"),
];

/// 没填体感时的默认分（规范第 6 节）：60 分 + 降置信度。
pub const FEELING_DEFAULT: f64 = 60.0;

/// 体感档 → 分。
#[must_use]
pub fn feeling_score(feeling: Feeling) -> f64 {
    match feeling {
        Feeling::Good => 100.0,
        Feeling::Fair => 60.0,
        Feeling::Poor => 20.0,
    }
}

/// 训练后三档 → 练够分三档；无法识别 = `None`。
#[must_use]
pub fn feeling_of_post(value: Option<FeelingInput>) -> Option<Feeling> {
    match value {
        Some(FeelingInput::Better) => Some(Feeling::Good),
        Some(FeelingInput::AsExpected) => Some(Feeling::Fair),
        Some(FeelingInput::Worse) => Some(Feeling::Poor),
        None => None,
    }
}

/// 训练前自评 1..5 → 体感三档：5、4 良好 / 3 一般 / 1、2 差。
///
/// `None`、非有限值 → `None`（v2 `v == null || !Number.isFinite(v)`）。
#[must_use]
pub fn feeling_of_readiness(value: Option<f64>) -> Option<Feeling> {
    let v = value?;
    if !v.is_finite() {
        return None;
    }
    if v >= 4.0 {
        Some(Feeling::Good)
    } else if v == 3.0 {
        Some(Feeling::Fair)
    } else {
        Some(Feeling::Poor)
    }
}

#[cfg(test)]
mod tests {
    use super::{Feeling, FeelingInput, feeling_of_post, feeling_of_readiness, feeling_score};

    #[test]
    fn feeling_scores_are_the_three_tiers() {
        assert_eq!(feeling_score(Feeling::Good), 100.0);
        assert_eq!(feeling_score(Feeling::Fair), 60.0);
        assert_eq!(feeling_score(Feeling::Poor), 20.0);
    }

    #[test]
    fn post_feeling_mapping() {
        assert_eq!(
            feeling_of_post(Some(FeelingInput::Better)),
            Some(Feeling::Good)
        );
        assert_eq!(
            feeling_of_post(Some(FeelingInput::AsExpected)),
            Some(Feeling::Fair)
        );
        assert_eq!(
            feeling_of_post(Some(FeelingInput::Worse)),
            Some(Feeling::Poor)
        );
        assert_eq!(feeling_of_post(None), None);
    }

    #[test]
    fn readiness_mapping_uses_4_and_3_as_boundaries() {
        assert_eq!(feeling_of_readiness(Some(5.0)), Some(Feeling::Good));
        assert_eq!(feeling_of_readiness(Some(4.0)), Some(Feeling::Good));
        assert_eq!(feeling_of_readiness(Some(3.0)), Some(Feeling::Fair));
        assert_eq!(feeling_of_readiness(Some(2.0)), Some(Feeling::Poor));
        assert_eq!(feeling_of_readiness(Some(1.0)), Some(Feeling::Poor));
        assert_eq!(feeling_of_readiness(Some(3.9)), Some(Feeling::Poor));
        assert_eq!(feeling_of_readiness(None), None);
        assert_eq!(feeling_of_readiness(Some(f64::NAN)), None);
    }
}
