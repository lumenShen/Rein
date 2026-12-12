//! `rein-server` 服务端子模块：rate_limit

#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::router::*;

/// 环境变量：写入限流速率（每秒命令数）。`0` 或未设置 = 默认值。
pub const ENV_WRITE_RATE_LIMIT: &str = "REIN_WRITE_RATE_LIMIT";

/// 默认每秒写命令数（`REIN_WRITE_RATE_LIMIT=0` 或未设置时生效）。
pub const DEFAULT_WRITE_RATE_PER_SECOND: u32 = 20;

/// 默认突发容量 = 2 × 每秒次数。
///
/// 2 倍是为了容忍“客户端一次批量重放”这种正常突发，同时仍然把持续速率压在
/// `per_second` 上：真正的滥用（持续高速写入）会在几秒内被挡住。
pub const DEFAULT_WRITE_RATE_BURST: u32 = DEFAULT_WRITE_RATE_PER_SECOND * 2;

/// 写入限流配置（每秒次数 + 突发容量）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WriteRateLimit {
    /// 稳态速率（每秒命令数）。
    per_second: u32,
    /// 令牌桶容量（允许的瞬时突发）。
    burst: u32,
}

impl WriteRateLimit {
    /// 默认配置：每秒 [`DEFAULT_WRITE_RATE_PER_SECOND`] 次、突发
    /// [`DEFAULT_WRITE_RATE_BURST`]。
    #[must_use]
    pub const fn standard() -> Self {
        Self {
            per_second: DEFAULT_WRITE_RATE_PER_SECOND,
            burst: DEFAULT_WRITE_RATE_BURST,
        }
    }

    /// 只给每秒次数，突发按 2× 推导。
    ///
    /// `per_second == 0` 时返回默认值而不是“关闭限流”：见 [`Self::from_raw`] 的说明。
    #[must_use]
    pub const fn from_per_second(per_second: u32) -> Self {
        if per_second == 0 {
            return Self::standard();
        }
        Self {
            per_second,
            burst: per_second.saturating_mul(2),
        }
    }

    /// 显式指定每秒次数与突发（测试与将来的配额配置用）。
    ///
    /// 两个参数都必须非零：零速率或零容量会让令牌桶既不放行也不给出有意义的
    /// `retry_after_ms`，属于配置错误而不是“关闭限流”。
    #[must_use]
    pub const fn new(per_second: u32, burst: u32) -> Self {
        if per_second == 0 || burst == 0 {
            return Self::standard();
        }
        Self { per_second, burst }
    }

    /// 每秒次数。
    #[must_use]
    pub const fn per_second_rate(&self) -> u32 {
        self.per_second
    }

    /// 突发容量。
    #[must_use]
    pub const fn burst_capacity(&self) -> u32 {
        self.burst
    }

    /// 解析 `REIN_WRITE_RATE_LIMIT` 的原始取值。
    ///
    /// 纯函数：不读环境变量，因此“哪些写法算合法”可以被单测钉住
    /// （Rust 2024 里 `std::env::set_var` 是 `unsafe`，测试不能安全地改环境变量）。
    ///
    /// # 为什么 `0` 表示“默认值”而不是“关闭限流”
    ///
    /// 限流是**滥用防护**，不是可选优化：把它写成“0 = 关闭”意味着部署方随手填个 0
    /// 就能让进程变成无上限的写入口，而且这件事在 `/healthz` 与 `/metrics` 上完全看不
    /// 出来（指标只会显示“没有被限流”，与“没有滥用”无法区分）。这与仓库里
    /// `REIN_AUTH_MODE` 空串落到 `insecure-dev` 的处理原则相反：**削弱保护的值必须
    /// 走默认值，而不是关掉保护**。真要放宽，就把值填大（例如 `1000`），这样它是
    /// 一条显式的、能被读出来的决定。
    ///
    /// # Errors
    ///
    /// 非空、非 `0` 且无法解析成 `u32` 的取值（`abc`、`-1`、`1.5`、`0x10`、
    /// 超出 `u32` 上限）都返回 [`WriteRateLimitError::Invalid`]：拼写错误若被静默当成
    /// 默认值，部署方会以为限流已按自己的意图生效。
    pub fn from_raw(raw: Option<&str>) -> Result<Self, WriteRateLimitError> {
        match raw.map(str::trim) {
            // 未设置与空值等价：与 `REIN_DEVICE_AUTOREGISTER` 的“空值等于未设置”一致。
            None | Some("") => Ok(Self::standard()),
            Some(text) => match text.parse::<u32>() {
                Ok(per_second) => Ok(Self::from_per_second(per_second)),
                Err(error) => Err(WriteRateLimitError::Invalid {
                    raw: text.to_owned(),
                    detail: error.to_string(),
                }),
            },
        }
    }

    /// 从环境变量读取（`0` / 未设置 → 默认值）。
    ///
    /// # Errors
    ///
    /// 取值非法（见 [`Self::from_raw`]）或环境变量不是合法 UTF-8 时返回错误，
    /// 调用方必须**拒绝启动**：静默降级成默认值等于让部署方误判限流强度。
    pub fn from_env() -> Result<Self, WriteRateLimitError> {
        match std::env::var(ENV_WRITE_RATE_LIMIT) {
            Ok(raw) => Self::from_raw(Some(&raw)),
            Err(std::env::VarError::NotPresent) => Ok(Self::standard()),
            Err(error) => Err(WriteRateLimitError::Env {
                detail: error.to_string(),
            }),
        }
    }
}

impl Default for WriteRateLimit {
    fn default() -> Self {
        Self::standard()
    }
}

/// 写入限流配置的解析错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteRateLimitError {
    /// 取值无法解析成正整数。
    Invalid {
        /// 原始取值（已 trim）。
        raw: String,
        /// 解析器给出的原因。
        detail: String,
    },
    /// 读取环境变量失败（非 UTF-8 等）。
    Env {
        /// 具体原因。
        detail: String,
    },
}

impl std::fmt::Display for WriteRateLimitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid { raw, detail } => write!(
                f,
                "{ENV_WRITE_RATE_LIMIT} 取值非法: {raw:?}（只接受正整数，0 表示默认值 {DEFAULT_WRITE_RATE_PER_SECOND}/s: {detail}）"
            ),
            Self::Env { detail } => {
                write!(f, "读取环境变量 {ENV_WRITE_RATE_LIMIT} 失败: {detail}")
            }
        }
    }
}

impl std::error::Error for WriteRateLimitError {}

/// 单个账号的令牌桶状态。
#[derive(Debug)]
pub(crate) struct WriteBucket {
    /// 可用令牌数（可以是小数：按毫秒连续补充）。
    tokens: f64,
    /// 上次补充时刻（Unix 毫秒）。
    last_ms: i64,
}

/// 按账号的写入限流器（令牌桶）。
///
/// # 为什么键是账号而不是会话/设备
///
/// 限流的目的是“一个账号不要把服务端写爆”。按会话限流可以通过重连绕过，按设备限流
/// 可以通过换设备绕过；而账号是票据与写路径共同的授权主体，也是配额最自然的计费单位。
///
/// # 时钟
///
/// 用调用方传入的 [`Timestamp`]（请求处理时的那一个 `now`）而不是内部读钟：同一帧内
/// 的所有判定看到同一时刻，测试也能用注入的时间推进“等待窗口”而不必真的 sleep。
/// 时钟回拨不会倒退 `last_ms`（见 [`Self::try_acquire`]），因此回拨只会延迟补充。
#[derive(Debug)]
pub struct WriteRateLimiter {
    /// 生效配置（构造后不变）。
    config: WriteRateLimit,
    /// 账号 → 桶。
    buckets: Mutex<BTreeMap<AccountId, WriteBucket>>,
}

/// 同时跟踪的账号上限。
///
/// 满桶（令牌数 = 突发容量）等价于“没有历史”，可以随时丢弃。超过上限时先回收满桶，
/// 避免一个不断更换账号的客户端把这张表撑成无界内存增长；真的全是活跃账号时宁可
/// 继续增长，也不误伤正在被限流的账号。
pub(crate) const MAX_TRACKED_ACCOUNTS: usize = 4096;

impl WriteRateLimiter {
    /// 用给定配置构造。
    #[must_use]
    pub fn new(config: WriteRateLimit) -> Self {
        Self {
            config,
            buckets: Mutex::new(BTreeMap::new()),
        }
    }

    /// 生效配置。
    #[must_use]
    pub const fn config(&self) -> WriteRateLimit {
        self.config
    }

    /// 尝试为账号取一个令牌。
    ///
    /// 返回 `Ok(())` 表示放行；`Err(retry_after_ms)` 表示超限，并给出“再等多久就一定能
    /// 成功”的毫秒数（直接填进 `ServerError::retry_after_ms`，客户端据此退避，
    /// 而不是立刻重试把队列打得更满）。
    ///
    /// # Errors
    ///
    /// 令牌不足时返回建议等待时间。
    pub fn try_acquire(&self, account: AccountId, now: Timestamp) -> Result<(), u64> {
        let burst = f64::from(self.config.burst);
        let rate = f64::from(self.config.per_second);
        // 锁中毒说明上一次持有者 panic 过；桶表是纯内存数据，继续用比让所有写命令失败更合理。
        let mut buckets = self.buckets.lock().unwrap_or_else(PoisonError::into_inner);
        if !buckets.contains_key(&account) && buckets.len() >= MAX_TRACKED_ACCOUNTS {
            // 满桶不携带任何历史，回收它们不会改变任何账号的限流行为。
            buckets.retain(|_, bucket| bucket.tokens < burst);
        }
        let now_ms = now.as_millis();
        let bucket = buckets.entry(account).or_insert(WriteBucket {
            // 新账号从一个满桶开始：冷启动的第一次请求不应被“历史”惩罚。
            tokens: burst,
            last_ms: now_ms,
        });
        // 时钟回拨时 `saturating_sub` 得到 0（不补充），且 `last_ms` 只增不减：
        // 回拨只会推迟补充，绝不会因为“时间倒流”凭空多出令牌。
        let elapsed_ms = now_ms.saturating_sub(bucket.last_ms);
        if elapsed_ms > 0 {
            let refill = (elapsed_ms as f64 / 1000.0) * rate;
            bucket.tokens = (bucket.tokens + refill).min(burst);
            bucket.last_ms = now_ms;
        }
        if bucket.tokens >= 1.0 {
            bucket.tokens -= 1.0;
            return Ok(());
        }
        let deficit = 1.0 - bucket.tokens;
        // 向上取整：宁可多等 1ms，也不要给一个“按 retry_after_ms 重试仍然被拒”的建议，
        // 那会让客户端陷入“立即重试 → 再被拒”的忙等。
        let wait_ms = (deficit / rate * 1000.0).ceil().clamp(1.0, 60_000.0);
        Err(wait_ms as u64)
    }
}
