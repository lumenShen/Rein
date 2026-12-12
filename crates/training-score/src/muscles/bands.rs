//! 肌群表的子模块：bands

#[allow(unused_imports)]
use super::keys::*;
#[allow(unused_imports)]
use super::*;

/// 激活档位 → 计组权重：辅助 / 稳定肌群的间接刺激按比例折算。
pub const ACTIVATION_WEIGHT: [(Level, f64); 3] = [
    (Level::Stable, 0.25),
    (Level::Assist, 0.5),
    (Level::Primary, 1.0),
];

/// 激活档位 → 计组权重。
#[must_use]
pub fn activation_weight(level: Level) -> f64 {
    match level {
        Level::Stable => 0.25,
        Level::Assist => 0.5,
        Level::Primary => 1.0,
    }
}

/// 练够分档位分界（规范第 0 节）——**六段**，向上取最近的档，`min` 含等号。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScoreBand {
    pub min: f64,
    pub label: &'static str,
    pub hint: &'static str,
}

/// 六段档位。阈值只有这一份 —— 与 v2 的 `config/muscles.SCORE_BANDS` 同源。
pub const SCORE_BANDS: &[ScoreBand] = &[
    ScoreBand {
        min: 100.0,
        label: "运动充分",
        hint: "当前目标下已经练够，维持即可",
    },
    ScoreBand {
        min: 90.0,
        label: "高度充分",
        hint: "很够，可小幅渐进",
    },
    ScoreBand {
        min: 75.0,
        label: "足够",
        hint: "基本够，有短板",
    },
    ScoreBand {
        min: 60.0,
        label: "基本够",
        hint: "需要补一项或两项",
    },
    ScoreBand {
        min: 40.0,
        label: "不够",
        hint: "刺激不足或体感拖后腿",
    },
    ScoreBand {
        min: 0.0,
        label: "明显不足",
        hint: "优先查频率、强度或体感",
    },
];

/// 分数 → 六段档位。查表，不重抄阈值。
#[must_use]
pub fn score_band_of(score: f64) -> ScoreBand {
    SCORE_BANDS
        .iter()
        .copied()
        .find(|band| score >= band.min)
        .unwrap_or(SCORE_BANDS[SCORE_BANDS.len() - 1])
}

/// 热力档位：0 未练 / 1 不足 / 2 基本够 / 3 足够 / 4 充分。
pub type HeatLevel = u8;

/// 热力档位的展示文案。
pub const HEAT_LABELS: [&str; 5] = ["未练", "不足", "基本够", "足够", "充分"];

/// 热力档位 → 展示文案。
#[must_use]
pub fn heat_label(level: HeatLevel) -> &'static str {
    HEAT_LABELS
        .get(level as usize)
        .copied()
        .unwrap_or(HEAT_LABELS[0])
}

/// 分数 → 热力档位（MuscleMap 只认 5 档）。
///
/// **未练（0 组）单独占 0 档（灰）**：「没有数据」与「练了但只有 20 分」必须
/// 在颜色上分开，前者不是值、后者是。
#[must_use]
pub fn heat_level_of(score: f64, sets: f64) -> HeatLevel {
    if sets <= 0.0 {
        return 0;
    }
    if score >= 90.0 {
        4
    } else if score >= 75.0 {
        3
    } else if score >= 60.0 {
        2
    } else {
        1
    }
}
