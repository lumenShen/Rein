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

    #[test]
    fn accuracy_gate_defaults_to_30_and_can_be_raised_per_platform() {
        use crate::engine::spec::{ACC_GATE_M, Core, Fix};

        let mut default_engine = Core::new(0, 0, 0, 0.0);
        assert!((default_engine.accuracy_gate_m() - ACC_GATE_M).abs() < f64::EPSILON);
        let coarse = Fix {
            t: 1_700_000_000_000,
            lat: 0.0,
            lon: 0.0,
            acc: 71.0,
        };
        assert!(default_engine.on_fix(coarse).dropped);

        let mut desktop_engine = Core::new(0, 0, 0, 0.0);
        desktop_engine.set_accuracy_gate_m(150.0);
        assert!((desktop_engine.accuracy_gate_m() - 150.0).abs() < f64::EPSILON);
        let outcome = desktop_engine.on_fix(coarse);
        assert!(!outcome.dropped);
        assert!(outcome.accepted);
        assert!(
            desktop_engine
                .on_fix(Fix {
                    acc: 151.0,
                    ..coarse
                })
                .dropped
        );
    }

    #[test]
    fn motion_auto_pause_respects_manual_pause_and_enable_switch() {
        use crate::engine::spec::Core;

        let mut core = Core::new(600, 540, 0, 0.0);
        assert!(core.motion_auto_pause(1_000));
        assert!(core.auto_paused);
        assert_eq!(core.auto_pause_count, 1);
        // 重复进入不重复计数
        assert!(!core.motion_auto_pause(1_500));
        assert_eq!(core.auto_pause_count, 1);
        let settled = core.motion_auto_resume(6_000);
        assert_eq!(settled, 5_000);
        assert!(!core.auto_paused);

        // 手动暂停优先：传感器不能自动恢复，也不能重新自动暂停
        core.set_manual_paused(true);
        assert!(!core.motion_auto_pause(7_000));
        assert!(!core.auto_paused);
        core.set_manual_paused(false);

        // 用户关闭自动暂停开关（enter=0）时不生效
        let mut disabled = Core::new(0, 0, 0, 0.0);
        assert!(!disabled.motion_auto_pause(1_000));
        assert!(!disabled.auto_paused);
    }
}
