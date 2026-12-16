//! 小型频谱/平滑工具：在给定频带内找主峰、估计幅值与能量集中度。

/// 频带内的主峰分析结果。
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct SpectralPeak {
    /// 抛物线插值后的主频（Hz）。
    pub freq_hz: f64,
    /// 主峰附近 ±带宽 内的能量占整段频带的比例，0..=1。
    pub ratio: f64,
    /// 主频分量幅值（与输入信号同单位）。
    pub amplitude: f64,
    /// 去均值后的信号 RMS。
    pub rms: f64,
}

/// 对等间隔信号做加 Hann 窗的 DFT，返回 `[fmin, fmax]` 内的主峰。
///
/// `df` 为频率步进；内部用旋转递推减少三角函数调用。
/// 信号过短或几乎为零时返回 `None`。
pub(crate) fn analyze_signal(
    signal: &[f64],
    dt_s: f64,
    fmin_hz: f64,
    fmax_hz: f64,
    df_hz: f64,
) -> Option<SpectralPeak> {
    let n = signal.len();
    if n < 16
        || !dt_s.is_finite()
        || dt_s <= 0.0
        || !fmin_hz.is_finite()
        || !fmax_hz.is_finite()
        || !df_hz.is_finite()
        || fmin_hz <= 0.0
        || fmax_hz <= fmin_hz
        || df_hz <= 0.0
    {
        return None;
    }

    let mean = signal.iter().sum::<f64>() / n as f64;
    let centered: Vec<f64> = signal.iter().map(|x| x - mean).collect();
    let rms = (centered.iter().map(|x| x * x).sum::<f64>() / n as f64).sqrt();
    if !rms.is_finite() || rms < 1e-9 {
        return None;
    }

    let denom = (n - 1) as f64;
    let weights: Vec<f64> = (0..n)
        .map(|i| {
            let x = i as f64 / denom;
            0.5 - 0.5 * (std::f64::consts::TAU * x).cos()
        })
        .collect();
    let sum_w: f64 = weights.iter().sum();
    if sum_w <= 0.0 {
        return None;
    }

    let bins = (((fmax_hz - fmin_hz) / df_hz).floor() as usize) + 1;
    let mut freqs = Vec::with_capacity(bins);
    let mut powers = Vec::with_capacity(bins);
    let two_pi_dt = std::f64::consts::TAU * dt_s;

    for k in 0..bins {
        let f = fmin_hz + k as f64 * df_hz;
        let angle = two_pi_dt * f;
        let (ds, dc) = angle.sin_cos();
        let (mut s, mut c) = (0.0_f64, 1.0_f64);
        let mut re = 0.0_f64;
        let mut im = 0.0_f64;
        for i in 0..n {
            let x = weights[i] * centered[i];
            re += x * c;
            im -= x * s;
            let next_c = c * dc - s * ds;
            let next_s = s * dc + c * ds;
            c = next_c;
            s = next_s;
        }
        freqs.push(f);
        powers.push(re * re + im * im);
    }

    let mut peak_idx = 0usize;
    for (i, &p) in powers.iter().enumerate() {
        if p > powers[peak_idx] {
            peak_idx = i;
        }
    }
    let total: f64 = powers.iter().sum();
    if total <= 0.0 || !total.is_finite() {
        return None;
    }

    let mut freq = freqs[peak_idx];
    if peak_idx > 0 && peak_idx + 1 < powers.len() {
        let p0 = powers[peak_idx - 1].max(1e-30).ln();
        let p1 = powers[peak_idx].max(1e-30).ln();
        let p2 = powers[peak_idx + 1].max(1e-30).ln();
        let den = p0 - 2.0 * p1 + p2;
        if den.abs() > 1e-12 {
            let delta = (0.5 * (p0 - p2) / den).clamp(-0.5, 0.5);
            freq = fmin_hz + (peak_idx as f64 + delta) * df_hz;
        }
    }

    let window_s = (n as f64 - 1.0) * dt_s;
    let half_band = (2.5 / window_s.max(0.1)).max(0.45);
    let band_power: f64 = freqs
        .iter()
        .zip(powers.iter())
        .filter(|(f, _)| (**f - freq).abs() <= half_band)
        .map(|(_, p)| *p)
        .sum();
    let ratio = (band_power / total).clamp(0.0, 1.0);
    let amplitude = (4.0 * band_power).sqrt() / sum_w;

    Some(SpectralPeak {
        freq_hz: freq,
        ratio,
        amplitude,
        rms,
    })
}

/// 对三轴分别做频谱分析，返回质量最高（能量集中度 × 幅值）的轴与主峰。
///
/// 输入线性加速度已去重力，直接对某一轴做 DFT 才能保留步频基频；
/// 若对模长做 DFT，零均值正弦的模长会翻倍到 2 倍频。
pub(crate) fn analyze_axes(
    xs: &[f64],
    ys: &[f64],
    zs: &[f64],
    dt_s: f64,
    fmin_hz: f64,
    fmax_hz: f64,
    df_hz: f64,
) -> Option<(usize, SpectralPeak)> {
    let mut best: Option<(usize, SpectralPeak)> = None;
    for (axis, signal) in [xs, ys, zs].into_iter().enumerate() {
        let Some(peak) = analyze_signal(signal, dt_s, fmin_hz, fmax_hz, df_hz) else {
            continue;
        };
        let score = peak.ratio * peak.rms;
        match best {
            Some((_, cur)) if cur.ratio * cur.rms >= score => {}
            _ => best = Some((axis, peak)),
        }
    }
    best
}

/// 线性斜坡：`x <= lo` 为 0，`x >= hi` 为 1。
pub(crate) fn ramp_up(x: f64, lo: f64, hi: f64) -> f64 {
    if hi <= lo {
        return if x >= hi { 1.0 } else { 0.0 };
    }
    ((x - lo) / (hi - lo)).clamp(0.0, 1.0)
}

/// 下降斜坡：`x <= lo` 为 1，`x >= hi` 为 0。
pub(crate) fn ramp_down(x: f64, lo: f64, hi: f64) -> f64 {
    if hi <= lo {
        return if x <= lo { 1.0 } else { 0.0 };
    }
    ((hi - x) / (hi - lo)).clamp(0.0, 1.0)
}

/// 三角形带通：`lo..mid` 上升，`mid..hi` 下降。
pub(crate) fn band_pass(x: f64, lo: f64, mid: f64, hi: f64) -> f64 {
    ramp_up(x, lo, mid) * ramp_down(x, mid, hi)
}

/// 线性插值百分位数（输入需非空；`p` 取 0..=1）。
pub(crate) fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = (p.clamp(0.0, 1.0) * (sorted.len() - 1) as f64).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

/// 中位数（内部会排序副本）。
pub(crate) fn median(values: &[f32]) -> Option<f32> {
    if values.is_empty() {
        return None;
    }
    let mut v: Vec<f32> = values.to_vec();
    v.sort_by(|a, b| a.total_cmp(b));
    let mid = v.len() / 2;
    if v.len() % 2 == 0 {
        Some((v[mid - 1] + v[mid]) * 0.5)
    } else {
        Some(v[mid])
    }
}

/// 从带时间戳的样本序列估计平均采样间隔（秒）。
pub(crate) fn mean_dt(first_ms: i64, last_ms: i64, n: usize) -> Option<f64> {
    if n < 2 || last_ms <= first_ms {
        return None;
    }
    Some((last_ms - first_ms) as f64 / 1000.0 / (n - 1) as f64)
}
