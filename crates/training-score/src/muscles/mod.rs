//! 肌群定义、动作名 → 激活表、练够分档位（`muscles.ts` 的移植）。
//!
//! 只搬练够分 / 重量推荐真正用到的部分：
//!
//! - 39 个肌束键 [`MuscleKey`] 与展示名；
//! - 10 个评估组 [`SCORE_GROUPS`] 及细肌群 → 评估组的唯一折叠 [`score_group_of`]；
//! - 六段档位 [`SCORE_BANDS`]（**阈值只此一份**，`score_band_of` 查表，不重抄数字）；
//! - 五档热力 [`HeatLevel`]；
//! - 动作名关键词规则 [`resolve_activation`]（顺序即优先级，逐条照抄）。
//!
//! 未搬：`MUSCLE_DESCS` / `MUSCLE_GROUPS`（纯 UI 文案与表单排版，不参与计算）、
//! `normalizeActivation`（落库校验，不属于评分引擎）。
#![allow(unused_imports)]

pub(crate) use std::collections::BTreeMap;

pub(crate) use serde::de::Error as _;
pub(crate) use serde::{Deserialize, Deserializer, Serialize, Serializer};
// 本文件原来是 1202 行的单文件，其中 `RULES` 一张激活表就占 590 行。
// 拆开后仍从 `crate::muscles` 导出同一批名字。

mod bands;
mod groups;
mod keys;
mod rules;
mod targets;

pub use bands::*;
pub use groups::*;
pub use keys::*;
pub use rules::*;
pub use targets::*;

#[cfg(test)]
mod tests;
