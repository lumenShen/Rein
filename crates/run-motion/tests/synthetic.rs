//! 50 Hz 合成波形与状态机测试。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use run_motion::{
    AutoPauseAction, AutoPauseController, FusionSource, ImuSample, MotionFusion, MotionProcessor,
    MotionSnapshot, Placement, PlacementClassifier, StrideCalibrator,
};

const DT_MS: i64 = 20; // 50 Hz

struct Lcg(u64);

impl Lcg {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(6364136223846793005).wrapping_add(1))
    }

    /// 均匀分布 [-1, 1)。
    fn next(&mut self) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let x = (self.0 >> 11) as f64 / (1u64 << 53) as f64;
        x * 2.0 - 1.0
    }
}

/// 生成一段 50 Hz 合成 IMU 数据。
///
/// - `spm_at(t_s)`：t 秒时的步频；
/// - `scale_at(t_s)`：加速度振幅缩放；
/// - `irreg_at(t_s)`：额外非周期噪声强度；
/// - `placement` 决定各轴/陀螺的幅值特征。
fn generate(
    placement: Placement,
    start_ms: i64,
    seconds: f64,
    spm_at: &dyn Fn(f64) -> f64,
    scale_at: &dyn Fn(f64) -> f64,
    irreg_at: &dyn Fn(f64) -> f64,
    seed: u64,
) -> Vec<ImuSample> {
    let n = (seconds * 1000.0 / DT_MS as f64).round() as usize;
    let mut rng = Lcg::new(seed);
    let mut phase = 0.0_f64;
    let dt_s = DT_MS as f64 / 1000.0;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let t_s = i as f64 * dt_s;
        let spm = spm_at(t_s);
        let f = spm / 60.0;
        phase += std::f64::consts::TAU * f * dt_s;
        let scale = scale_at(t_s);
        let irreg = irreg_at(t_s);
        let (ax, ay, az, gx, gy, gz) = match placement {
            Placement::Waist => {
                let noise = |rng: &mut Lcg, a: f64| a * rng.next();
                let az =
                    scale * 14.0 * phase.sin() + irreg * 14.0 * rng.next() + noise(&mut rng, 0.25);
                let ax = scale * 0.7 * (0.5 * phase).sin()
                    + irreg * 5.0 * rng.next()
                    + noise(&mut rng, 0.2);
                let ay = scale * 0.7 * (0.5 * phase).cos()
                    + irreg * 5.0 * rng.next()
                    + noise(&mut rng, 0.2);
                let gx = 0.25 * (0.5 * phase).sin() + noise(&mut rng, 0.03);
                let gy = 0.15 * (0.5 * phase).cos() + noise(&mut rng, 0.03);
                let gz = 0.10 * phase.sin() + noise(&mut rng, 0.03);
                (ax, ay, az, gx, gy, gz)
            }
            Placement::Pocket => {
                let noise = |rng: &mut Lcg, a: f64| a * rng.next();
                let ax =
                    scale * 5.5 * phase.sin() + irreg * 7.0 * rng.next() + noise(&mut rng, 0.4);
                let ay = scale * 8.0 * (phase + 0.4).sin()
                    + irreg * 7.0 * rng.next()
                    + noise(&mut rng, 0.4);
                let az = scale * 10.0 * (phase + 0.2).sin()
                    + irreg * 7.0 * rng.next()
                    + noise(&mut rng, 0.4);
                let gx = 3.4 * (0.5 * phase).sin() + noise(&mut rng, 0.12);
                let gy = 0.9 * (0.5 * phase + 0.5).sin() + noise(&mut rng, 0.12);
                let gz = 0.5 * (0.5 * phase + 1.0).sin() + noise(&mut rng, 0.12);
                (ax, ay, az, gx, gy, gz)
            }
            Placement::Hand => {
                let noise = |rng: &mut Lcg, a: f64| a * rng.next();
                let ax =
                    scale * 6.0 * phase.sin() + irreg * 3.0 * rng.next() + noise(&mut rng, 0.3);
                let ay = scale * 4.0 * (phase + 0.7).sin()
                    + irreg * 3.0 * rng.next()
                    + noise(&mut rng, 0.3);
                let az = scale * 2.0 * (phase + 1.3).sin()
                    + irreg * 3.0 * rng.next()
                    + noise(&mut rng, 0.3);
                let gx = 7.0 * phase.sin() + noise(&mut rng, 0.2);
                let gy = 2.5 * (phase + 0.4).sin() + noise(&mut rng, 0.2);
                let gz = 1.0 * (phase + 0.9).sin() + noise(&mut rng, 0.2);
                (ax, ay, az, gx, gy, gz)
            }
            Placement::Unknown => {
                // 静止：小幅噪声。
                let ax = 0.03 * rng.next();
                let ay = 0.03 * rng.next();
                let az = 0.03 * rng.next();
                let gx = 0.012 * rng.next();
                let gy = 0.012 * rng.next();
                let gz = 0.012 * rng.next();
                (ax, ay, az, gx, gy, gz)
            }
        };
        out.push(ImuSample {
            t_ms: start_ms + i as i64 * DT_MS,
            ax,
            ay,
            az,
            gx,
            gy,
            gz,
        });
    }
    out
}

fn constant_run(placement: Placement, seconds: f64, spm: f64) -> Vec<ImuSample> {
    generate(placement, 0, seconds, &|_| spm, &|_| 1.0, &|_| 0.0, 42)
}

fn run_process(processor: &mut MotionProcessor, samples: &[ImuSample]) -> Vec<MotionSnapshot> {
    let mut out = Vec::new();
    for sample in samples {
        if let Some(snapshot) = processor.push_sample(*sample) {
            out.push(snapshot);
        }
    }
    out
}

#[test]
fn cadence_and_placement_for_all_three_positions() {
    for (placement, seed) in [
        (Placement::Hand, 7u64),
        (Placement::Pocket, 11),
        (Placement::Waist, 13),
    ] {
        let samples = generate(placement, 0, 14.0, &|_| 180.0, &|_| 1.0, &|_| 0.0, seed);
        let mut processor = MotionProcessor::new();
        let snapshots = run_process(&mut processor, &samples);
        assert!(!snapshots.is_empty());
        let last = snapshots.last().unwrap();
        let cadence = last.cadence_spm.expect("cadence should be detected");
        assert!(
            (cadence - 180.0).abs() <= 2.0,
            "{placement:?} cadence {cadence} not within 2 spm of 180"
        );
        assert!(
            last.cadence_confidence > 0.5,
            "cadence conf {}",
            last.cadence_confidence
        );
        assert_eq!(last.placement, placement);
        assert!(
            last.placement_confidence > 0.5,
            "{placement:?} placement conf {}",
            last.placement_confidence
        );
        assert!(last.moving, "{placement:?} should be moving");
    }
}

#[test]
fn stationary_has_no_cadence_and_unknown_placement() {
    let samples = generate(
        Placement::Unknown,
        0,
        10.0,
        &|_| 0.0,
        &|_| 1.0,
        &|_| 0.0,
        99,
    );
    let mut processor = MotionProcessor::new();
    let snapshots = run_process(&mut processor, &samples);
    let last = snapshots.last().expect("snapshots");
    assert!(
        last.cadence_spm.is_none(),
        "stationary cadence {:?}",
        last.cadence_spm
    );
    assert!(last.cadence_confidence < 0.1);
    assert_eq!(last.placement, Placement::Unknown);
    assert!(!last.moving);
    assert!(last.vertical_osc_m.is_none());
    assert!(last.impact_g.is_none());
}

#[test]
fn slow_walk_detected_with_waist_placement() {
    let samples = constant_run(Placement::Waist, 14.0, 100.0);
    let mut processor = MotionProcessor::new();
    let snapshots = run_process(&mut processor, &samples);
    let last = snapshots.last().unwrap();
    assert_eq!(last.placement, Placement::Waist);
    let cadence = last.cadence_spm.expect("slow walk cadence");
    assert!(
        (cadence - 100.0).abs() <= 3.0,
        "slow walk cadence {cadence}"
    );
}

#[test]
fn placement_classifier_hysteresis_and_reset() {
    let mut classifier = PlacementClassifier::new();
    // 腰包 4 秒 → 手持 2 秒内不应立刻抖动，随后应稳定切到手持。
    for s in generate(Placement::Waist, 0, 4.0, &|_| 180.0, &|_| 1.0, &|_| 0.0, 1) {
        classifier.push(s);
    }
    assert_eq!(classifier.current().0, Placement::Waist);
    for s in generate(
        Placement::Hand,
        4000,
        4.0,
        &|_| 180.0,
        &|_| 1.0,
        &|_| 0.0,
        2,
    ) {
        classifier.push(s);
    }
    assert_eq!(classifier.current().0, Placement::Hand);
    classifier.reset();
    assert_eq!(classifier.current(), (Placement::Unknown, 0.0));
}

#[test]
fn stride_calibration_converges_per_placement_and_serde_roundtrip() {
    let mut cal = StrideCalibrator::new();
    // 未校准不伪造。
    assert!(cal.stride_for(Placement::Pocket).is_none());
    assert!(!cal.is_calibrated(Placement::Pocket));

    // 裤袋：真实步长 0.9 m（180 spm，2.7 m/s），带噪声。
    let mut rng = Lcg::new(5);
    for _ in 0..25 {
        let speed = 2.7 + 0.08 * rng.next();
        cal.calibrate(Placement::Pocket, speed, 180.0);
    }
    let pocket = cal
        .stride_for(Placement::Pocket)
        .expect("pocket calibrated");
    assert!((pocket - 0.9).abs() < 0.04, "pocket stride {pocket}");
    assert!(cal.is_calibrated(Placement::Pocket));
    assert!(cal.stride_for(Placement::Waist).is_none());

    // 腰包：真实步长 1.1 m，独立于裤袋。
    for _ in 0..20 {
        cal.calibrate(Placement::Waist, 3.3, 180.0);
    }
    let waist = cal.stride_for(Placement::Waist).expect("waist calibrated");
    assert!((waist - 1.1).abs() < 0.03, "waist stride {waist}");
    assert!((cal.stride_for(Placement::Pocket).unwrap() - 0.9).abs() < 0.04);

    // 边界限制 0.4–2.5 m。
    for _ in 0..5 {
        cal.calibrate(Placement::Hand, 9.0, 60.0);
    }
    let hand = cal.stride_for(Placement::Hand).unwrap();
    assert!((0.4..=2.5).contains(&hand), "hand stride {hand}");
    assert!((hand - 2.5).abs() < 1e-4);

    // serde 导出 / 导入。
    let json = serde_json::to_string(&cal).unwrap();
    let restored: StrideCalibrator = serde_json::from_str(&json).unwrap();
    assert!((restored.stride_for(Placement::Pocket).unwrap() - pocket).abs() < 1e-6);
    assert!((restored.stride_for(Placement::Waist).unwrap() - waist).abs() < 1e-6);
}

#[test]
fn processor_does_not_fabricate_before_calibration_then_estimates_speed_and_distance() {
    let mut processor = MotionProcessor::new();
    let samples = constant_run(Placement::Waist, 24.0, 180.0);
    let mut snapshots = Vec::new();
    for sample in &samples {
        if sample.t_ms % 1000 == 0 && sample.t_ms >= 8000 {
            // 从 8 s 起 GPS 有效：3.0 m/s、精度 5 m。
            processor.set_gps_speed(3.0, 5.0, sample.t_ms);
        }
        if let Some(s) = processor.push_sample(*sample) {
            snapshots.push(s);
        }
    }
    assert!(!snapshots.is_empty());

    // 校准前（t = 7 s 快照）：不伪造。
    let before = snapshots
        .iter()
        .find(|s| s.t_ms == 7000)
        .expect("snapshot at 7s");
    assert!(!before.stride_calibrated);
    assert!(before.stride_m.is_none());
    assert_eq!(before.estimated_speed_mps, 0.0);
    assert_eq!(before.estimated_distance_m, 0.0);

    let last = snapshots.last().unwrap();
    assert!(last.stride_calibrated);
    let stride = last.stride_m.expect("stride");
    assert!((stride - 1.0).abs() < 0.05, "stride {stride}");
    assert!(
        (last.estimated_speed_mps - 3.0).abs() < 0.15,
        "speed {}",
        last.estimated_speed_mps
    );
    // 约从 10 s 校准完成累计到 24 s，约 14 s × 3 m/s = 42 m。
    assert!(
        last.estimated_distance_m > 30.0 && last.estimated_distance_m < 48.0,
        "distance {}",
        last.estimated_distance_m
    );

    // 导出/导入校准器继续使用。
    let restored: StrideCalibrator =
        serde_json::from_str(&serde_json::to_string(processor.calibrator()).unwrap()).unwrap();
    assert!(restored.is_calibrated(Placement::Waist));

    // 重置清空。
    processor.reset();
    assert_eq!(processor.snapshot().estimated_distance_m, 0.0);
    assert!(processor.snapshot().cadence_spm.is_none());
}

#[test]
fn auto_pause_state_machine() {
    // 未 start：任何输入都不动作。
    let mut c = AutoPauseController::new();
    for i in 0..20 {
        let t = i * 1000;
        assert_eq!(c.update(false, 0.0, 0.0, t), AutoPauseAction::None);
    }

    // start 后静止 5 s → Pause。
    c.on_user_start();
    assert_eq!(c.update(false, 0.0, 0.0, 0), AutoPauseAction::None);
    assert_eq!(c.update(false, 0.0, 0.0, 4000), AutoPauseAction::None);
    assert_eq!(c.update(false, 0.0, 0.0, 5000), AutoPauseAction::Pause);
    assert!(c.is_auto_paused());

    // 自动暂停后连续运动 3 s → Resume。
    assert_eq!(c.update(true, 0.9, 2.5, 6000), AutoPauseAction::None);
    assert_eq!(c.update(true, 0.9, 2.5, 8000), AutoPauseAction::None);
    assert_eq!(c.update(true, 0.9, 2.5, 9000), AutoPauseAction::Resume);
    assert!(c.is_armed() && !c.is_auto_paused());

    // 迟滞：静止 4 s 后动一下再静止，重新计时。
    assert_eq!(c.update(false, 0.0, 0.0, 10000), AutoPauseAction::None);
    assert_eq!(c.update(false, 0.0, 0.0, 14000), AutoPauseAction::None);
    assert_eq!(c.update(true, 0.8, 0.0, 14500), AutoPauseAction::None);
    assert_eq!(c.update(false, 0.0, 0.0, 15000), AutoPauseAction::None);
    assert_eq!(c.update(false, 0.0, 0.0, 19000), AutoPauseAction::None);
    assert_eq!(c.update(false, 0.0, 0.0, 20000), AutoPauseAction::Pause);

    // 手动暂停后绝不被传感器自动恢复。
    c.on_user_pause();
    for i in 0..20 {
        assert_eq!(
            c.update(true, 1.0, 3.5, 21000 + i * 1000),
            AutoPauseAction::None
        );
    }
    assert!(c.is_user_paused());
    c.on_user_resume();
    assert!(c.is_armed());

    // GPS 仍在移动（2.5 m/s）但 IMU 静止：不误停。
    for i in 0..15 {
        assert_eq!(
            c.update(false, 0.1, 2.5, 50000 + i * 1000),
            AutoPauseAction::None
        );
    }
    assert!(!c.is_auto_paused());
}

#[test]
fn fusion_uses_gps_falls_back_to_imu_and_recovers() {
    let mut fusion = MotionFusion::new();

    // 新鲜 GPS：用 GPS。
    assert!(fusion.set_gps_speed(3.0, 5.0, 1000));
    let r = fusion.update(1500, Some(2.0), 0.9);
    assert_eq!(r.source, FusionSource::Gps);
    assert!(
        (r.fused_speed_mps - 3.0).abs() < 0.05,
        "fused {}",
        r.fused_speed_mps
    );
    assert_eq!(r.gps_stale_ms, Some(500));

    // 宽限期：质量加权 Fused，介于 IMU 与 GPS 之间。
    let r = fusion.update(4500, Some(2.4), 0.9);
    assert_eq!(r.source, FusionSource::Fused);
    assert!(
        r.fused_speed_mps > 2.4 && r.fused_speed_mps < 3.0,
        "fused {}",
        r.fused_speed_mps
    );

    // 断档超过宽限期：IMU 桥接，来源 ImuEstimate。
    let mut f2 = MotionFusion::new();
    f2.set_gps_speed(3.0, 4.0, 1000);
    let r = f2.update(7000, Some(2.6), 0.9);
    assert_eq!(r.source, FusionSource::ImuEstimate);
    assert!(
        (r.fused_speed_mps - 2.6).abs() < 0.1,
        "fused {}",
        r.fused_speed_mps
    );
    assert_eq!(r.gps_stale_ms, Some(6000));

    // 弱信号（精度差）：不直接用 GPS，回落到 IMU。
    let mut f3 = MotionFusion::new();
    f3.set_gps_speed(3.0, 35.0, 1000);
    let r = f3.update(1500, Some(2.5), 0.9);
    assert_eq!(r.source, FusionSource::ImuEstimate);
    assert!((r.fused_speed_mps - 2.5).abs() < 0.1);

    // GPS 恢复：回到 Gps 来源。
    f2.set_gps_speed(3.2, 4.0, 8000);
    let r = f2.update(8100, Some(2.6), 0.9);
    assert_eq!(r.source, FusionSource::Gps);
    assert!(
        (r.fused_speed_mps - 3.2).abs() < 0.1,
        "fused {}",
        r.fused_speed_mps
    );

    // 既无 GPS 也无 IMU：输出 0 且不伪造。
    let mut f4 = MotionFusion::new();
    let r = f4.update(100, None, 0.0);
    assert_eq!(r.fused_speed_mps, 0.0);
    assert_eq!(r.gps_stale_ms, None);
}

#[test]
fn form_metrics_for_body_placements_and_none_for_hand() {
    for placement in [Placement::Pocket, Placement::Waist] {
        let samples = generate(
            placement,
            0,
            14.0,
            &|_| 180.0,
            &|_| 1.0,
            &|_| 0.0,
            if placement == Placement::Pocket {
                21
            } else {
                22
            },
        );
        let mut processor = MotionProcessor::new();
        let snapshots = run_process(&mut processor, &samples);
        let last = snapshots.last().unwrap();
        assert_eq!(last.placement, placement);
        let osc = last
            .vertical_osc_m
            .expect("vertical osc for body placement");
        assert!(osc > 0.02 && osc < 0.3, "{placement:?} vertical osc {osc}");
        let impact = last.impact_g.expect("impact for body placement");
        assert!(
            impact > 0.3 && impact < 10.0,
            "{placement:?} impact {impact}"
        );
        assert!(last.rhythm_regularity > 0.5);
        assert!(last.cadence_stability > 0.5);
    }

    let hand_samples = generate(Placement::Hand, 0, 14.0, &|_| 180.0, &|_| 1.0, &|_| 0.0, 23);
    let mut processor = MotionProcessor::new();
    let snapshots = run_process(&mut processor, &hand_samples);
    let last = snapshots.last().unwrap();
    assert_eq!(last.placement, Placement::Hand);
    assert!(
        last.vertical_osc_m.is_none(),
        "hand vertical osc should be None"
    );
    assert!(last.impact_g.is_none(), "hand impact should be None");
}

#[test]
fn fatigue_score_rises_with_cadence_drop_and_oscillation_growth() {
    // 0–12 s：180 spm，振幅 1.0；12–32 s：160 spm，振幅 1.4，节奏噪声增大。
    let samples = generate(
        Placement::Waist,
        0,
        32.0,
        &|t| if t < 12.0 { 180.0 } else { 160.0 },
        &|t| if t < 12.0 { 1.0 } else { 1.4 },
        &|t| if t < 12.0 { 0.0 } else { 0.5 },
        31,
    );
    let mut processor = MotionProcessor::new();
    let snapshots = run_process(&mut processor, &samples);
    assert!(!snapshots.is_empty());
    let early = snapshots
        .iter()
        .find(|s| s.t_ms == 11000)
        .expect("snapshot at 11 s");
    let last = snapshots.last().unwrap();

    let late_cadence = last.cadence_spm.expect("late cadence");
    assert!(
        (late_cadence - 160.0).abs() <= 3.0,
        "late cadence {late_cadence}"
    );

    let early_osc = early.vertical_osc_m.expect("early osc");
    let late_osc = last.vertical_osc_m.expect("late osc");
    assert!(
        late_osc > early_osc * 1.15,
        "osc should grow: {early_osc} -> {late_osc}"
    );
    assert!(
        last.fatigue_score > early.fatigue_score + 0.2,
        "fatigue should rise: {} -> {}",
        early.fatigue_score,
        last.fatigue_score
    );
    assert!(last.fatigue_score > 0.25, "fatigue {}", last.fatigue_score);
    assert!(
        early.fatigue_score < 0.15,
        "early fatigue {}",
        early.fatigue_score
    );
}

#[test]
fn snapshot_serde_uses_snake_case() {
    assert_eq!(
        serde_json::to_string(&Placement::Pocket).unwrap(),
        "\"pocket\""
    );
    assert_eq!(
        serde_json::to_string(&FusionSource::ImuEstimate).unwrap(),
        "\"imu_estimate\""
    );
    let mut processor = MotionProcessor::new();
    let samples = constant_run(Placement::Waist, 8.0, 180.0);
    let snapshots = run_process(&mut processor, &samples);
    let last = snapshots.last().unwrap();
    let value = serde_json::to_value(last).unwrap();
    for key in [
        "t_ms",
        "moving",
        "motion_confidence",
        "placement",
        "placement_confidence",
        "cadence_spm",
        "cadence_confidence",
        "stride_m",
        "estimated_speed_mps",
        "estimated_distance_m",
        "stride_calibrated",
        "fused_speed_mps",
        "source",
        "gps_stale_ms",
        "vertical_osc_m",
        "impact_g",
        "rhythm_regularity",
        "cadence_stability",
        "fatigue_score",
    ] {
        assert!(value.get(key).is_some(), "missing snapshot field {key}");
    }
    let roundtrip: MotionSnapshot = serde_json::from_value(value).unwrap();
    assert_eq!(&roundtrip, last);
}
