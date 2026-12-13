//! 跑步引擎：GPS 闸门、断档分类、自动暂停、配速、分段与爬升。
//!
//! 这一层是 v2 三份实现（Kotlin 运行时 / Rust spec / TS gate）的合并：
//! **只保留一份**，由应用自带的 nshm 在设备上运行，服务端与测试复用同一份。
//!
//! 口径来源：`C:\Users\Administrator\Documents\Rein` 的
//! `src-tauri/src/modules/tracking/model.rs::spec`（V1–V21 向量）与
//! `src/utils/geo.ts`（分段/爬升）。移植时保留常量与状态转移顺序，
//! 任何改动都必须同时更新 `docs/design/run.md` 的对照表。

pub mod engine;
pub mod geo;
pub mod summary;

pub use engine::spec::{Core as RunEngine, Fix, GapKind, Outcome, VectorResult};
pub use geo::{TrackPoint, ascent_loss, haversine_m, track_length_m, track_splits};
pub use summary::{SummaryError, SummaryInput, accepted_point, estimate_acsm_kcal, summarize};

#[cfg(test)]
mod tests {
    #[test]
    fn v2_vectors_still_hold() {
        let results = crate::engine::spec::run_vectors();
        assert!(!results.is_empty());
        let failed: Vec<_> = results.iter().filter(|result| !result.ok).collect();
        assert!(
            failed.is_empty(),
            "{:?}",
            failed
                .iter()
                .map(|result| (result.name, result.detail.clone()))
                .collect::<Vec<_>>()
        );
    }
}
