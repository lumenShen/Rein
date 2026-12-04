//! 指数退避 + 随机抖动（规范 4.5）。
//!
//! 重连必须“指数退避 + 抖动”，否则一批设备会在同一时刻成团重连，把服务端打穿。
//! 这里只做纯计算：随机源由调用方以 `entropy` 传入（`u64`），领域与应用层都不读系统时钟，
//! 因此同一输入可复现，测试无需注入假时钟。
//!
//! 不变量（任何输入都必须满足）：
//! - 返回值为 `0` 之外的毫秒数；
//! - 返回值不超过 [`BackoffConfig::max_ms`]（配置为 0 时按 1ms 处理，见
//!   [`BackoffConfig::normalized`]）；
//! - 返回值不低于 `base_ms.min(max_ms)`。

/// 退避参数。
#[derive(Debug, Clone, Copy)]
pub struct BackoffConfig {
    /// 首次退避基准（毫秒）。
    pub base_ms: u64,
    /// 单次等待上限（毫秒）。
    pub max_ms: u64,
    /// 抖动比例：`0.2` 表示 ±20%；负值按绝对值处理，`NaN`/无穷按 0 处理。
    pub jitter_ratio: f64,
}

impl Default for BackoffConfig {
    fn default() -> Self {
        Self {
            base_ms: 500,
            max_ms: 30_000,
            jitter_ratio: 0.2,
        }
    }
}

impl BackoffConfig {
    /// 归一化配置，保证退避结果永远落在可发送的区间内。
    ///
    /// `max_ms == 0` 是未定义配置：此时“不得返回 0”与“不得超过 max”无法同时成立，
    /// 这里按 1ms 处理并优先保证不会返回 0（否则调用方会热循环重连）。
    fn normalized(self) -> (u64, u64, f64) {
        let max = self.max_ms.max(1);
        let base = self.base_ms.clamp(1, max);
        let ratio = if self.jitter_ratio.is_finite() {
            self.jitter_ratio.abs().min(1.0)
        } else {
            0.0
        };
        (base, max, ratio)
    }
}

/// 指数退避器。
///
/// 每次 [`Backoff::next_delay`] 先按当前尝试计数算出等待时间，再把计数加一；
/// 重连成功后调用 [`Backoff::reset`] 回到基准档。
#[derive(Debug)]
pub struct Backoff {
    config: BackoffConfig,
    attempt: u32,
}

impl Backoff {
    #[must_use]
    pub const fn new(config: BackoffConfig) -> Self {
        Self { config, attempt: 0 }
    }

    /// 已经计算过的退避次数（即下一次翻倍的指数）。
    #[must_use]
    pub const fn attempt(&self) -> u32 {
        self.attempt
    }

    /// 连接恢复后清零，让下一次失败重新从基准档开始。
    pub fn reset(&mut self) {
        self.attempt = 0;
    }

    /// 计算下一次等待毫秒数，并把尝试计数加一。
    ///
    /// - 指数：`base * 2^attempt`，达到 `max` 后饱和（不依赖移位，避免溢出）；
    /// - 抖动：`1 + ((entropy % 1000) / 1000 - 0.5) * 2 * jitter_ratio`；
    /// - 结果 clamp 到 `[base.min(max), max]`。
    pub fn next_delay(&mut self, entropy: u64) -> u64 {
        let (base, max, ratio) = self.config.normalized();

        let mut raw = base;
        let mut remaining = self.attempt;
        while remaining > 0 && raw < max {
            raw = raw.saturating_mul(2).min(max);
            remaining -= 1;
        }
        // attempt 饱和递增：长时间离线后计数只会停在上限，不会回绕。
        self.attempt = self.attempt.saturating_add(1);

        let unit = (entropy % 1000) as f64 / 1000.0;
        let factor = 1.0 + (unit - 0.5) * 2.0 * ratio;
        // `as u64` 对 NaN / 超范围浮点做饱和转换（Rust 1.45+），随后 clamp 兜底。
        let jittered = (raw as f64 * factor).round() as u64;
        let lower = base.min(max);
        jittered.clamp(lower, max)
    }
}

impl Default for Backoff {
    fn default() -> Self {
        Self::new(BackoffConfig::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: BackoffConfig = BackoffConfig {
        base_ms: 500,
        max_ms: 30_000,
        jitter_ratio: 0.2,
    };

    #[test]
    fn delay_grows_exponentially_and_saturates_at_max() {
        let mut backoff = Backoff::new(CONFIG);
        let mut delays = Vec::new();
        for entropy in [0_u64, 250, 500, 750, 999] {
            delays.push(backoff.next_delay(entropy));
        }
        assert!(delays[0] >= 500, "首次退避不得低于基准: {delays:?}");
        assert!(
            delays[1] >= 900 && delays[1] <= 1_200,
            "第二次约 1s: {delays:?}"
        );
        assert!(
            delays[4] >= 7_500 && delays[4] <= 9_600,
            "第五次约 8s: {delays:?}"
        );
        assert_eq!(backoff.attempt(), 5);

        // 继续翻倍直到上限：之后每次都必须饱和在 max_ms，不会溢出也不会超过上限。
        let mut last = 0;
        for _ in 0..40 {
            last = backoff.next_delay(999);
            assert!(last <= 30_000);
        }
        assert_eq!(last, 30_000, "达到上限后必须饱和");
        assert!(backoff.attempt() >= 45);
    }

    #[test]
    fn every_input_stays_within_bounds_and_never_zero() {
        let configs = [
            CONFIG,
            BackoffConfig {
                base_ms: 0,
                max_ms: 0,
                jitter_ratio: 0.0,
            },
            BackoffConfig {
                base_ms: 10_000,
                max_ms: 1_000,
                jitter_ratio: 5.0,
            },
            BackoffConfig {
                base_ms: 1,
                max_ms: u64::MAX,
                jitter_ratio: f64::NAN,
            },
        ];
        let entropies = [0_u64, 1, 499, 500, 501, 999, u64::MAX];
        for config in configs {
            let (base, max, _) = config.normalized();
            let mut backoff = Backoff::new(config);
            for _ in 0..10 {
                for entropy in entropies {
                    let delay = backoff.next_delay(entropy);
                    assert!(delay >= base, "低于下界 base={base} max={max}: {delay}");
                    assert!(delay <= max, "超过上界 max={max}: {delay}");
                    assert!(delay > 0, "退避不得返回 0");
                }
            }
        }
    }

    #[test]
    fn zero_jitter_is_deterministic_and_reset_returns_to_base() {
        let mut backoff = Backoff::new(BackoffConfig {
            base_ms: 1_000,
            max_ms: 30_000,
            jitter_ratio: 0.0,
        });
        assert_eq!(backoff.next_delay(0), 1_000);
        assert_eq!(backoff.next_delay(999), 2_000);
        assert_eq!(backoff.next_delay(123), 4_000);
        backoff.reset();
        assert_eq!(backoff.attempt(), 0);
        assert_eq!(backoff.next_delay(999), 1_000);
    }

    #[test]
    fn jitter_stays_within_configured_ratio() {
        let mut backoff = Backoff::new(BackoffConfig {
            base_ms: 1_000,
            max_ms: 60_000,
            jitter_ratio: 0.2,
        });
        // attempt = 1 时基准为 2s，±20% 得到 [1600, 2400]，不会落回下界。
        let _ = backoff.next_delay(0);
        assert_eq!(backoff.next_delay(0), 1_600);
        backoff.reset();
        let _ = backoff.next_delay(0);
        assert_eq!(backoff.next_delay(999), 2_399);
    }
}
