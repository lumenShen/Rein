//! 心率：一次训练期间从蓝牙心率带读到的样本、区间分布与摘要。
//!
//! 为什么放在领域层而不是 UI：区间边界、平均心率的加权口径、断档处理都会影响
//! 「这次训练有多累」的判断。前端各画一套，同一次训练在两块屏上就会得到两份不同的
//! 有氧时长；统计口径必须只有一份。
//!
//! 数据来源是 GATT 心率服务（Heart Rate Service `0x180D` / Heart Rate Measurement
//! `0x2A37`）。设备按自己的节奏上报（通常 1 Hz，运动中可能更快），所以这里**不假设
//! 固定间隔**：所有时长按相邻样本的时间差积分，而不是「样本数 × 1 秒」。这也是
//! 为什么平均心率是时间加权平均——10 秒的 180 bpm 和 1 秒的 180 bpm 不该同权。
//!
//! 边界：
//! - 本模块不解析 GATT 字节（那是原生桥接层的职责），只接收已经解码的样本；
//! - 不做医疗判断：五档是训练强度分区，不是诊断或康复建议；
//! - RR 间期只随样本保留、不参与统计，落盘格式也刻意不存它（体积换不到用途）。
//!
//! 落盘格式见 [`encode_samples`] / [`decode_samples`]：它同时是壳侧本地记录与
//! 将来同步通道的线上形状，因此改字段必须走 `v` 版本号。

use std::fmt;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::ids::{EntityId, HeartRateSessionId};

/// 可信心率下限（次/分）。
///
/// 低于它几乎都是设备在「没接触皮肤」时报的 0，或解码错位读出的垃圾值。
pub const MIN_BPM: u16 = 25;

/// 可信心率上限（次/分）。
///
/// 人的极限心率极少超过 230；250 之上的读数只会把最小区间与平均值一起污染。
pub const MAX_BPM: u16 = 250;

/// 两个样本之间超过这个间隔就算断档，不再把时间记到上一档区间里。
///
/// 心率带在组间休息时会暂停上报，或者干脆被放到一边：把 3 分钟没有读数的空档
/// 算成「有氧 3 分钟」会直接虚构训练量。
pub const MAX_SAMPLE_GAP_MS: i64 = 5_000;

/// 一次记录最多保留的样本数（120 小时 × 1 Hz）。
///
/// 上限不是为了业务，而是为了不让一次连接异常（重复推送同一时刻）把内存吃光。
pub const MAX_SAMPLES: usize = 432_000;

/// 没有用户最大心率时使用的估算值（220 − 30）。
///
/// 明确写成一个常量并在摘要里标注来源，而不是「按用户年龄猜」：猜错的分母
/// 会让同一段心率落到完全不同的区间，而用户看不到自己没填过这个数。
pub const DEFAULT_MAX_HR_BPM: u16 = 190;

/// 手动最大心率的可信范围。
pub const MIN_MAX_HR_BPM: u16 = 100;

/// 手动最大心率的可信范围。
pub const MAX_MAX_HR_BPM: u16 = 220;

/// 一个心率样本。
///
/// 字段刻意用 `u16` / `i64` 而不是浮点：心率是整数次/分，时间戳是 UTC 毫秒。
/// 浮点会带来「同一条数据在两台机器上不相等」的比较问题，而样本要参与
/// `Eq`、去重与幂等写入。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeartRateSample {
    /// UTC 毫秒。
    pub at_ms: i64,
    /// 次/分。
    pub bpm: u16,
    /// 皮肤接触状态。`None` 表示设备没有上报这一项（多数胸带会报）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact: Option<bool>,
    /// 最近一个 RR 间期（毫秒）。只保留，不参与统计。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rr_ms: Option<u16>,
}

impl HeartRateSample {
    /// 校验后构造一个样本。
    ///
    /// # Errors
    ///
    /// `at_ms` 必须为正，`bpm` 必须落在 [`MIN_BPM`]..=[`MAX_BPM`]，
    /// `rr_ms`（若有）必须在 `1..=3_000`。
    pub fn new(
        at_ms: i64,
        bpm: u16,
        contact: Option<bool>,
        rr_ms: Option<u16>,
    ) -> Result<Self, HeartRateError> {
        if at_ms <= 0 {
            return Err(HeartRateError::InvalidTimestamp { at_ms });
        }
        if !(MIN_BPM..=MAX_BPM).contains(&bpm) {
            return Err(HeartRateError::BpmOutOfRange { bpm });
        }
        if let Some(rr) = rr_ms {
            if rr == 0 || rr > 3_000 {
                return Err(HeartRateError::RrOutOfRange { rr_ms: rr });
            }
        }
        Ok(Self {
            at_ms,
            bpm,
            contact,
            rr_ms,
        })
    }

    /// 这一条是否可用于统计（接触明确为「没有」的读数不算）。
    #[must_use]
    pub fn is_measurable(&self) -> bool {
        self.contact != Some(false) && (MIN_BPM..=MAX_BPM).contains(&self.bpm)
    }
}

/// 心率样本/序列的校验错误。
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum HeartRateError {
    /// 时间戳不是正的 UTC 毫秒。
    #[error("心率样本时间戳无效：{at_ms}")]
    InvalidTimestamp {
        /// 原始时间戳。
        at_ms: i64,
    },
    /// 心率超出可信范围。
    #[error("心率 {bpm} 超出可信范围 {MIN_BPM}..={MAX_BPM}")]
    BpmOutOfRange {
        /// 原始读数。
        bpm: u16,
    },
    /// RR 间期超出范围。
    #[error("RR 间期 {rr_ms}ms 超出范围 1..=3000")]
    RrOutOfRange {
        /// 原始间期。
        rr_ms: u16,
    },
    /// 设备标识为空或过长。
    #[error("心率设备标识无效：{reason}")]
    InvalidDeviceId {
        /// 人类可读原因。
        reason: &'static str,
    },
    /// 落盘数据不是本模块认识的格式。
    #[error("心率序列无法解析：{reason}")]
    InvalidWire {
        /// 人类可读原因。
        reason: &'static str,
    },
    /// 落盘数据版本不认识（未来版本写下的数据不能被旧客户端猜着读）。
    #[error("心率序列版本 {version} 不受支持")]
    UnsupportedVersion {
        /// 数据里的版本号。
        version: u8,
    },
    /// 样本数量超过上限。
    #[error("心率样本数量 {count} 超过上限 {MAX_SAMPLES}")]
    TooManySamples {
        /// 实际数量。
        count: usize,
    },
    /// 时间戳没有严格递增（序列必须有序，否则积分没有意义）。
    #[error("心率样本未按时间递增：{previous_ms} 之后出现了 {at_ms}")]
    NotOrdered {
        /// 前一个样本的时间戳。
        previous_ms: i64,
        /// 当前样本的时间戳。
        at_ms: i64,
    },
}

/// 设备上报的佩戴位置（GATT Body Sensor Location `0x2A38`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BodySensorLocation {
    /// 其它位置。
    Other,
    /// 胸前（胸带）。
    Chest,
    /// 手腕。
    Wrist,
    /// 手指。
    Finger,
    /// 手部。
    Hand,
    /// 耳部。
    Ear,
    /// 脚部。
    Foot,
}

impl BodySensorLocation {
    /// 从 GATT 枚举值解析；`0xFF` 之外未定义的取值返回 `None`。
    #[must_use]
    pub const fn from_gatt_byte(value: u8) -> Option<Self> {
        match value {
            0 => Some(Self::Other),
            1 => Some(Self::Chest),
            2 => Some(Self::Wrist),
            3 => Some(Self::Finger),
            4 => Some(Self::Hand),
            5 => Some(Self::Ear),
            6 => Some(Self::Foot),
            _ => None,
        }
    }

    /// 写回 GATT 枚举值。
    #[must_use]
    pub const fn gatt_byte(self) -> u8 {
        match self {
            Self::Other => 0,
            Self::Chest => 1,
            Self::Wrist => 2,
            Self::Finger => 3,
            Self::Hand => 4,
            Self::Ear => 5,
            Self::Foot => 6,
        }
    }
}

/// 参与记录的心率设备。
///
/// `id` 是平台给的稳定标识：Android 是 MAC（`AA:BB:CC:DD:EE:FF`），
/// Windows 是 WinRT 的 `BluetoothAddress` 或设备 Id。它不稳定跨平台，
/// 所以只用于「重新连接同一台设备」，不进入账号级身份。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeartRateDevice {
    /// 平台设备标识。
    pub id: String,
    /// 广播名（`Polar H10`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// 佩戴位置，设备支持时才存在。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sensor_location: Option<BodySensorLocation>,
}

impl HeartRateDevice {
    /// 构造并校验设备标识。
    ///
    /// # Errors
    ///
    /// 标识去除首尾空白后必须非空、不超过 128 字节、不含控制字符。
    pub fn new(
        id: impl Into<String>,
        name: Option<String>,
        sensor_location: Option<BodySensorLocation>,
    ) -> Result<Self, HeartRateError> {
        let id = id.into();
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return Err(HeartRateError::InvalidDeviceId {
                reason: "不能为空"
            });
        }
        if trimmed.len() > 128 {
            return Err(HeartRateError::InvalidDeviceId {
                reason: "超过 128 字节",
            });
        }
        if trimmed.chars().any(char::is_control) {
            return Err(HeartRateError::InvalidDeviceId {
                reason: "含控制字符",
            });
        }
        let name = name
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        Ok(Self {
            id: trimmed.to_owned(),
            name,
            sensor_location,
        })
    }
}

/// 训练强度五档。
///
/// 边界取自 v2 的心率卡（热身 <60% / 燃脂 60–70% / 有氧 70–80% / 无氧 80–90% /
/// 极限 ≥90%）。顺序即 `ALL` 的顺序，也是 `zone_seconds` 数组的下标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HeartRateZone {
    /// 热身。
    Warmup,
    /// 燃脂。
    FatBurn,
    /// 有氧。
    Cardio,
    /// 无氧。
    Anaerobic,
    /// 极限。
    Peak,
}

impl HeartRateZone {
    /// 五档，按强度升序。
    pub const ALL: [Self; 5] = [
        Self::Warmup,
        Self::FatBurn,
        Self::Cardio,
        Self::Anaerobic,
        Self::Peak,
    ];

    /// 数组下标（`zone_seconds` 用）。
    #[must_use]
    pub const fn index(self) -> usize {
        match self {
            Self::Warmup => 0,
            Self::FatBurn => 1,
            Self::Cardio => 2,
            Self::Anaerobic => 3,
            Self::Peak => 4,
        }
    }

    /// 中文标签（界面与导出共用，避免两处各写一份）。
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Warmup => "热身",
            Self::FatBurn => "燃脂",
            Self::Cardio => "有氧",
            Self::Anaerobic => "无氧",
            Self::Peak => "极限",
        }
    }

    /// 区间下界（占最大心率的百分比，含）。
    #[must_use]
    pub const fn lower_percent(self) -> u8 {
        match self {
            Self::Warmup => 0,
            Self::FatBurn => 60,
            Self::Cardio => 70,
            Self::Anaerobic => 80,
            Self::Peak => 90,
        }
    }

    /// 区间上界（占最大心率的百分比，不含；`Peak` 为 100）。
    #[must_use]
    pub const fn upper_percent(self) -> u8 {
        match self {
            Self::Warmup => 60,
            Self::FatBurn => 70,
            Self::Cardio => 80,
            Self::Anaerobic => 90,
            Self::Peak => 100,
        }
    }

    /// 读数落在哪一档。
    ///
    /// 用整数百分比（向下取整）比较，边界值为闭下界：最大心率 200 时，
    /// 120 bpm 刚好是 60%，属于燃脂而不是热身。
    #[must_use]
    pub fn for_bpm(bpm: u16, max_hr_bpm: u16) -> Self {
        let max = max_hr_bpm.clamp(MIN_MAX_HR_BPM, MAX_MAX_HR_BPM);
        let percent = (u32::from(bpm) * 100 / u32::from(max)).min(100);
        Self::ALL
            .into_iter()
            .rev()
            .find(|zone| percent >= u32::from(zone.lower_percent()))
            .unwrap_or(Self::Warmup)
    }
}

/// 最大心率的来源。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaxHrSource {
    /// 用户在设置里填的。
    Manual,
    /// 按年龄估算（220 − 年龄）。
    Age,
    /// 用户没填、也没有年龄时的默认值。
    #[default]
    Default,
}

/// 最大心率的配置方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[derive(Default)]
pub enum MaxHr {
    /// 用户手填。
    Manual {
        /// 次/分，[`MIN_MAX_HR_BPM`]..=[`MAX_MAX_HR_BPM`]。
        bpm: u16,
    },
    /// 按年龄估算。
    Age {
        /// 岁。
        age: u8,
    },
    /// 没有配置：用 [`DEFAULT_MAX_HR_BPM`]，摘要里标成默认来源。
    #[default]
    Default,
}

/// 解析后的最大心率与来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct MaxHrValue {
    /// 次/分。
    pub bpm: u16,
    /// 来源。
    pub source: MaxHrSource,
}

impl MaxHr {
    /// 按年龄构造（10–100 岁之外不估算：那多半是用户填错了）。
    #[must_use]
    pub fn from_age(age: u8) -> Option<Self> {
        (10..=100).contains(&age).then_some(Self::Age { age })
    }

    /// 按手动值构造。
    #[must_use]
    pub fn manual(bpm: u16) -> Option<Self> {
        (MIN_MAX_HR_BPM..=MAX_MAX_HR_BPM)
            .contains(&bpm)
            .then_some(Self::Manual { bpm })
    }

    /// 解析成实际使用的分母。
    #[must_use]
    pub fn resolve(self) -> MaxHrValue {
        match self {
            Self::Manual { bpm } => MaxHrValue {
                bpm: bpm.clamp(MIN_MAX_HR_BPM, MAX_MAX_HR_BPM),
                source: MaxHrSource::Manual,
            },
            Self::Age { age } => MaxHrValue {
                bpm: 220_u16
                    .saturating_sub(u16::from(age))
                    .clamp(MIN_MAX_HR_BPM, MAX_MAX_HR_BPM),
                source: MaxHrSource::Age,
            },
            Self::Default => MaxHrValue {
                bpm: DEFAULT_MAX_HR_BPM,
                source: MaxHrSource::Default,
            },
        }
    }
}

/// 一次训练的心率摘要。
///
/// 它跟着训练结果一起落盘/同步，**不含样本**：样本在本地序列里，摘要足够回答
/// 「这次练得有多累」。字段全是整数，因此可以参与 `Eq` 与幂等比较。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeartRateSummary {
    /// 计入统计的样本数（接触丢失与越界读数不计）。
    pub sample_count: u32,
    /// 第一个可测样本的 UTC 毫秒。
    pub started_at_ms: i64,
    /// 最后一个可测样本的 UTC 毫秒。
    pub ended_at_ms: i64,
    /// 最小心率。
    pub min_bpm: u16,
    /// 最大心率。
    pub max_bpm: u16,
    /// 时间加权平均心率。
    pub avg_bpm: u16,
    /// 计算区间用的最大心率。
    pub max_hr_bpm: u16,
    /// 最大心率的来源。
    pub max_hr_source: MaxHrSource,
    /// 五档区间的秒数，下标同 [`HeartRateZone::ALL`]。
    pub zone_seconds: [u32; 5],
    /// 断档（相邻样本间隔超过 [`MAX_SAMPLE_GAP_MS`]）的秒数。
    pub gap_seconds: u32,
    /// 设备明确报告「没有接触」的样本数。
    pub contact_lost_samples: u32,
}

impl HeartRateSummary {
    /// 从样本序列计算摘要；没有可测样本时返回 `None`。
    ///
    /// 输入可以乱序（设备时钟偶尔回跳），这里会按时间排序；同一毫秒的重复样本
    /// 只保留最后一条——它通常是最新解析出来的那条。
    #[must_use]
    pub fn from_samples(samples: &[HeartRateSample], max_hr: MaxHr) -> Option<Self> {
        // 先按时间排序再去重：设备时钟回跳、同一帧被解析两次都真实发生过。
        // 不排序就无法积分；不去重就会把同一毫秒算两次。
        let mut ordered: Vec<HeartRateSample> = samples
            .iter()
            .copied()
            .filter(|sample| sample.at_ms > 0 && (MIN_BPM..=MAX_BPM).contains(&sample.bpm))
            .collect();
        if ordered.is_empty() {
            return None;
        }
        ordered.sort_by_key(|sample| sample.at_ms);
        let mut deduped: Vec<HeartRateSample> = Vec::with_capacity(ordered.len());
        for sample in ordered {
            match deduped.last_mut() {
                // 同一毫秒保留最后一条：它通常是最新解析出来的那条。
                Some(last) if last.at_ms == sample.at_ms => *last = sample,
                _ => deduped.push(sample),
            }
        }

        let measurable: Vec<&HeartRateSample> = deduped
            .iter()
            .filter(|sample| sample.is_measurable())
            .collect();
        if measurable.is_empty() {
            return None;
        }

        let contact_lost_samples =
            u32::try_from(deduped.iter().filter(|s| s.contact == Some(false)).count())
                .unwrap_or(u32::MAX);
        let resolved = max_hr.resolve();
        let max_gap_ms = MAX_SAMPLE_GAP_MS.unsigned_abs();
        let mut zone_ms = [0_u64; 5];
        let mut gap_ms = 0_u64;
        let mut tracked_ms = 0_u64;
        let mut weighted_bpm = 0_u64;

        for pair in deduped.windows(2) {
            let (previous, next) = (&pair[0], &pair[1]);
            let delta = next.at_ms.saturating_sub(previous.at_ms);
            if delta <= 0 {
                continue;
            }
            let dt = delta.unsigned_abs();
            // 接触丢失的样本是屏障：它前后的时间都不属于任何区间。
            if dt > max_gap_ms || !previous.is_measurable() || !next.is_measurable() {
                gap_ms = gap_ms.saturating_add(dt);
                continue;
            }
            tracked_ms = tracked_ms.saturating_add(dt);
            weighted_bpm = weighted_bpm.saturating_add(u64::from(previous.bpm) * dt);
            let zone = HeartRateZone::for_bpm(previous.bpm, resolved.bpm).index();
            zone_ms[zone] = zone_ms[zone].saturating_add(dt);
        }

        let min_bpm = measurable.iter().map(|sample| sample.bpm).min()?;
        let max_bpm = measurable.iter().map(|sample| sample.bpm).max()?;
        // 平均心率的口径有两个：有跟踪时间时按时间加权，没有时退回可测样本的算术平均
        // （而不是把 0 当成「平均心率 0」）。这里先选出分子分母，再做一次**显式**
        // 除零检查——写成 `if denom == 0 { .. } else { .. / denom }` 会被 clippy
        // 认定为手工实现 checked division，也确实更容易在改动中漏掉。
        let sample_sum: u64 = measurable.iter().map(|sample| u64::from(sample.bpm)).sum();
        let sample_count = u64::try_from(measurable.len()).unwrap_or(1).max(1);
        let (numerator, denominator) = if tracked_ms == 0 {
            (sample_sum, sample_count)
        } else {
            (weighted_bpm, tracked_ms)
        };
        let avg_bpm = u16::try_from(
            (numerator + denominator / 2)
                .checked_div(denominator)
                .unwrap_or(0),
        )
        .unwrap_or(MAX_BPM)
        .clamp(MIN_BPM, MAX_BPM);

        Some(Self {
            sample_count: u32::try_from(measurable.len()).unwrap_or(u32::MAX),
            started_at_ms: measurable.first()?.at_ms,
            ended_at_ms: measurable.last()?.at_ms,
            min_bpm,
            max_bpm,
            avg_bpm,
            max_hr_bpm: resolved.bpm,
            max_hr_source: resolved.source,
            zone_seconds: zone_ms.map(millis_to_seconds),
            gap_seconds: millis_to_seconds(gap_ms),
            contact_lost_samples,
        })
    }

    /// 计入统计的总秒数（五档之和）。不含断档。
    #[must_use]
    pub fn tracked_seconds(&self) -> u32 {
        self.zone_seconds.iter().copied().sum()
    }

    /// 某个区间占了多久。
    #[must_use]
    pub fn seconds_in(&self, zone: HeartRateZone) -> u32 {
        self.zone_seconds[zone.index()]
    }
}

fn millis_to_seconds(ms: u64) -> u32 {
    u32::try_from((ms + 500) / 1_000).unwrap_or(u32::MAX)
}

/// 向记录里推样本的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushOutcome {
    /// 已追加。
    Accepted,
    /// 同一毫秒已有样本，替换成新的。
    ReplacedLast,
    /// 比上一个样本还早，丢弃（时钟回跳或迟到的重复帧）。
    OutOfOrder,
    /// 读数不可信，丢弃。
    Invalid,
    /// 已达 [`MAX_SAMPLES`]，丢弃。
    Full,
}

/// 一次记录的累加器。
///
/// 界面每秒轮询一次原生桥接层，拿到的样本直接推进来即可；排序、去重、上限都在
/// 这里处理，调用方不需要自己维护「最后一条是什么时候」。
#[derive(Debug, Clone)]
pub struct HeartRateRecording {
    device: HeartRateDevice,
    max_hr: MaxHr,
    samples: Vec<HeartRateSample>,
}

impl HeartRateRecording {
    /// 开始一次记录。
    #[must_use]
    pub fn new(device: HeartRateDevice, max_hr: MaxHr) -> Self {
        Self {
            device,
            max_hr,
            samples: Vec::new(),
        }
    }

    /// 设备。
    #[must_use]
    pub fn device(&self) -> &HeartRateDevice {
        &self.device
    }

    /// 最大心率配置。
    #[must_use]
    pub fn max_hr(&self) -> MaxHr {
        self.max_hr
    }

    /// 已记录的样本。
    #[must_use]
    pub fn samples(&self) -> &[HeartRateSample] {
        &self.samples
    }

    /// 样本数。
    #[must_use]
    pub fn len(&self) -> usize {
        self.samples.len()
    }

    /// 还没有任何样本。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    /// 推入一个样本。
    ///
    /// 读数越界或时间戳无效时整条丢弃：把 `bpm = 0` 收进序列会让平均值与区间
    /// 一起失真，而它通常只是「胸带被拿下来」的产物。
    pub fn push(&mut self, sample: HeartRateSample) -> PushOutcome {
        if sample.at_ms <= 0 || !(MIN_BPM..=MAX_BPM).contains(&sample.bpm) {
            return PushOutcome::Invalid;
        }
        if let Some(last) = self.samples.last() {
            if sample.at_ms < last.at_ms {
                return PushOutcome::OutOfOrder;
            }
            if sample.at_ms == last.at_ms {
                self.samples.pop();
                self.samples.push(sample);
                return PushOutcome::ReplacedLast;
            }
        }
        if self.samples.len() >= MAX_SAMPLES {
            return PushOutcome::Full;
        }
        self.samples.push(sample);
        PushOutcome::Accepted
    }

    /// 当前摘要。没有可测样本时返回 `None`。
    #[must_use]
    pub fn summary(&self) -> Option<HeartRateSummary> {
        HeartRateSummary::from_samples(&self.samples, self.max_hr)
    }

    /// 结束记录，返回摘要与原始样本。
    #[must_use]
    pub fn finish(self) -> Option<(HeartRateSummary, Vec<HeartRateSample>)> {
        let summary = HeartRateSummary::from_samples(&self.samples, self.max_hr)?;
        Some((summary, self.samples))
    }
}

/// 落盘序列的版本号。
pub const WIRE_VERSION: u8 = 1;

/// 落盘用的紧凑序列。
///
/// `s` 是 `[相对上一条的毫秒差, bpm]`：1 Hz、90 分钟的训练约 5 400 条，
/// 逐条写完整时间戳会让 JSON 大一倍，而时间差几乎总是 1000。
///
/// 不存 `contact` 与 `rr_ms`：前者已经折算进摘要的 `contact_lost_samples`，
/// 后者当前没有消费方。真要存，另起一个版本，不要偷偷加字段。
#[derive(Debug, Serialize, Deserialize)]
struct WireV1 {
    v: u8,
    /// 第一条的时间戳（UTC 毫秒）。
    t: i64,
    /// `[dt_ms, bpm]`。
    s: Vec<[i64; 2]>,
}

/// 把样本序列编码成落盘字符串。
///
/// # Errors
///
/// 空序列、越界读数、时间倒流、超过 [`MAX_SAMPLES`] 都会返回错误——落盘的数据
/// 不校验，读回来时就只能猜。
pub fn encode_samples(samples: &[HeartRateSample]) -> Result<String, HeartRateError> {
    if samples.is_empty() {
        return Err(HeartRateError::InvalidWire {
            reason: "序列为空"
        });
    }
    if samples.len() > MAX_SAMPLES {
        return Err(HeartRateError::TooManySamples {
            count: samples.len(),
        });
    }
    let mut previous = 0_i64;
    let mut rows = Vec::with_capacity(samples.len());
    for (index, sample) in samples.iter().enumerate() {
        if sample.at_ms <= 0 {
            return Err(HeartRateError::InvalidTimestamp {
                at_ms: sample.at_ms,
            });
        }
        if !(MIN_BPM..=MAX_BPM).contains(&sample.bpm) {
            return Err(HeartRateError::BpmOutOfRange { bpm: sample.bpm });
        }
        if index > 0 && sample.at_ms <= previous {
            return Err(HeartRateError::NotOrdered {
                previous_ms: previous,
                at_ms: sample.at_ms,
            });
        }
        let delta = if index == 0 {
            0
        } else {
            sample.at_ms.saturating_sub(previous)
        };
        rows.push([delta, i64::from(sample.bpm)]);
        previous = sample.at_ms;
    }
    let wire = WireV1 {
        v: WIRE_VERSION,
        t: samples[0].at_ms,
        s: rows,
    };
    serde_json::to_string(&wire).map_err(|_| HeartRateError::InvalidWire {
        reason: "序列化失败",
    })
}

/// 解码落盘字符串。
///
/// 解码出来的样本不含 `contact` / `rr_ms`（见 [`WireV1`]）。
///
/// # Errors
///
/// JSON 形状不对、版本不认识、时间差为负、心率越界、累计时间溢出都会报错；
/// 坏数据不会被「尽力修复」成一条看起来正常的心率曲线。
pub fn decode_samples(encoded: &str) -> Result<Vec<HeartRateSample>, HeartRateError> {
    let wire: WireV1 = serde_json::from_str(encoded).map_err(|_| HeartRateError::InvalidWire {
        reason: "不是合法的心率序列 JSON",
    })?;
    if wire.v != WIRE_VERSION {
        return Err(HeartRateError::UnsupportedVersion { version: wire.v });
    }
    if wire.s.is_empty() {
        return Err(HeartRateError::InvalidWire {
            reason: "序列为空"
        });
    }
    if wire.s.len() > MAX_SAMPLES {
        return Err(HeartRateError::TooManySamples {
            count: wire.s.len(),
        });
    }
    if wire.t <= 0 {
        return Err(HeartRateError::InvalidTimestamp { at_ms: wire.t });
    }
    let mut at = wire.t;
    let mut samples = Vec::with_capacity(wire.s.len());
    for (index, row) in wire.s.iter().enumerate() {
        let [delta, raw_bpm] = *row;
        if delta < 0 {
            return Err(HeartRateError::InvalidWire {
                reason: "时间差为负",
            });
        }
        if index == 0 && delta != 0 {
            return Err(HeartRateError::InvalidWire {
                reason: "首条时间差必须为 0（t 就是首条时间）",
            });
        }
        if index > 0 && delta == 0 {
            return Err(HeartRateError::InvalidWire {
                reason: "时间差为 0（同一毫秒出现两次）",
            });
        }
        at = at
            .checked_add(delta)
            .ok_or(HeartRateError::InvalidTimestamp { at_ms: i64::MAX })?;
        let bpm = u16::try_from(raw_bpm).map_err(|_| HeartRateError::InvalidWire {
            reason: "心率不是 0..=65535 的整数",
        })?;
        if !(MIN_BPM..=MAX_BPM).contains(&bpm) {
            return Err(HeartRateError::BpmOutOfRange { bpm });
        }
        samples.push(HeartRateSample {
            at_ms: at,
            bpm,
            contact: None,
            rr_ms: None,
        });
    }
    Ok(samples)
}

/// 折线图上的一个桶。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChartBucket {
    /// 桶的起点（UTC 毫秒）。
    pub at_ms: i64,
    /// 桶内最小读数。
    pub min_bpm: u16,
    /// 桶内最大读数。
    pub max_bpm: u16,
    /// 桶内时间加权平均读数。
    pub avg_bpm: u16,
}

/// 把长序列压到最多 `max_points` 个点，保留每个桶的极值。
///
/// 直接等距抽样会把冲刺时的尖峰抽掉，画出来的曲线看起来「很稳」，与摘要里的
/// `max_bpm` 对不上。按桶保留最小/最大，`max_bpm` 一定能在图上找到。
#[must_use]
pub fn downsample(samples: &[HeartRateSample], max_points: usize) -> Vec<ChartBucket> {
    let usable: Vec<HeartRateSample> = samples
        .iter()
        .copied()
        .filter(|sample| sample.is_measurable())
        .collect();
    if usable.is_empty() || max_points == 0 {
        return Vec::new();
    }
    let bucket_count = max_points.clamp(1, usable.len());
    let chunk = usable.len().div_ceil(bucket_count);
    usable
        .chunks(chunk)
        .map(|chunk| {
            let mut min_bpm = u16::MAX;
            let mut max_bpm = u16::MIN;
            let mut sum = 0_u64;
            for sample in chunk {
                min_bpm = min_bpm.min(sample.bpm);
                max_bpm = max_bpm.max(sample.bpm);
                sum = sum.saturating_add(u64::from(sample.bpm));
            }
            let count = u64::try_from(chunk.len()).unwrap_or(1).max(1);
            let avg_bpm = u16::try_from((sum + count / 2) / count).unwrap_or(MAX_BPM);
            ChartBucket {
                at_ms: chunk[0].at_ms,
                min_bpm,
                max_bpm,
                avg_bpm,
            }
        })
        .collect()
}

/// 一次已落盘的心率记录。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeartRateSession {
    /// 记录标识。
    pub id: HeartRateSessionId,
    /// 关联的日程条目（训练结果）。还没落库时是 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workout_item_id: Option<EntityId>,
    /// 设备。
    pub device: HeartRateDevice,
    /// 摘要。
    pub summary: HeartRateSummary,
    /// 原始样本。
    pub samples: Vec<HeartRateSample>,
    /// 记录结束时间（UTC 毫秒）。
    pub created_at_ms: i64,
}

impl HeartRateSession {
    /// 构造并校验记录。
    ///
    /// # Errors
    ///
    /// 摘要的样本数必须与样本数一致，时间范围必须覆盖样本；否则这条记录
    /// 会在列表里显示一个与自己数据对不上的摘要。
    pub fn new(
        id: HeartRateSessionId,
        workout_item_id: Option<EntityId>,
        device: HeartRateDevice,
        summary: HeartRateSummary,
        samples: Vec<HeartRateSample>,
        created_at_ms: i64,
    ) -> Result<Self, HeartRateError> {
        if created_at_ms <= 0 {
            return Err(HeartRateError::InvalidTimestamp {
                at_ms: created_at_ms,
            });
        }
        if summary.started_at_ms > summary.ended_at_ms {
            return Err(HeartRateError::InvalidWire {
                reason: "摘要时间范围倒置",
            });
        }
        let measurable = samples
            .iter()
            .filter(|sample| sample.at_ms > 0 && sample.is_measurable())
            .count();
        let measurable = u32::try_from(measurable).unwrap_or(u32::MAX);
        if measurable != summary.sample_count {
            return Err(HeartRateError::InvalidWire {
                reason: "摘要样本数与样本不符",
            });
        }
        Ok(Self {
            id,
            workout_item_id,
            device,
            summary,
            samples,
            created_at_ms,
        })
    }

    /// 计入统计的样本。
    pub fn measurable_samples(&self) -> impl Iterator<Item = &HeartRateSample> {
        self.samples.iter().filter(|sample| sample.is_measurable())
    }

    /// 五分钟一桶的时间线，供折线图与导出使用。
    #[must_use]
    pub fn timeline(&self, max_points: usize) -> Vec<ChartBucket> {
        downsample(&self.samples, max_points)
    }
}

impl fmt::Display for HeartRateZone {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.label())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(at_ms: i64, bpm: u16) -> HeartRateSample {
        HeartRateSample::new(at_ms, bpm, None, None).expect("样本合法")
    }

    #[test]
    fn bpm_and_time_are_validated() {
        assert!(HeartRateSample::new(1_000, 24, None, None).is_err());
        assert!(HeartRateSample::new(1_000, 251, None, None).is_err());
        assert!(HeartRateSample::new(0, 120, None, None).is_err());
        assert!(HeartRateSample::new(1_000, 120, None, Some(0)).is_err());
        assert!(HeartRateSample::new(1_000, 120, None, Some(3_001)).is_err());
        assert!(HeartRateSample::new(1_000, 120, None, Some(1_000)).is_ok());
    }

    #[test]
    fn zones_are_closed_at_the_lower_edge() {
        // 最大心率 200 时，每一档的起点必须落在新的那一档里。
        for (bpm, expected) in [
            (119, HeartRateZone::Warmup),
            (120, HeartRateZone::FatBurn),
            (139, HeartRateZone::FatBurn),
            (140, HeartRateZone::Cardio),
            (160, HeartRateZone::Anaerobic),
            (180, HeartRateZone::Peak),
            (200, HeartRateZone::Peak),
        ] {
            assert_eq!(HeartRateZone::for_bpm(bpm, 200), expected, "{bpm} bpm");
        }
        // 最大心率非法（低于 100）时夹到下限，不能除零。
        assert_eq!(HeartRateZone::for_bpm(120, 100), HeartRateZone::Peak);
        assert_eq!(HeartRateZone::for_bpm(59, 100), HeartRateZone::Warmup);
    }

    #[test]
    fn average_is_time_weighted_not_sample_weighted() {
        // 不均匀采样：100 bpm 持续 14 秒，200 bpm 持续 5 秒，再 100 bpm 1 秒。
        // 按样本平均是 (10×100 + 200 + 2×100) / 13 ≈ 108，按时间加权是 125。
        let mut samples: Vec<HeartRateSample> = (0..10)
            .map(|second| sample(1_000 + second * 1_000, 100))
            .collect();
        samples.push(sample(15_000, 200));
        samples.push(sample(20_000, 100));
        samples.push(sample(21_000, 100));
        let summary =
            HeartRateSummary::from_samples(&samples, MaxHr::manual(200).unwrap()).expect("摘要");
        assert_eq!(summary.avg_bpm, 125, "{summary:?}");
        assert_eq!(summary.min_bpm, 100);
        assert_eq!(summary.max_bpm, 200);
        assert_eq!(summary.tracked_seconds(), 20);
    }

    #[test]
    fn gaps_are_not_counted_as_zone_time() {
        // 0s 120bpm、1s 120bpm、61s 120bpm：2 秒有效 + 60 秒断档。
        let samples = vec![sample(1_000, 120), sample(2_000, 120), sample(62_000, 120)];
        let summary =
            HeartRateSummary::from_samples(&samples, MaxHr::manual(200).unwrap()).expect("摘要");
        assert_eq!(summary.tracked_seconds(), 1);
        assert_eq!(summary.gap_seconds, 60);
        assert_eq!(summary.seconds_in(HeartRateZone::FatBurn), 1);
    }

    #[test]
    fn contact_lost_samples_are_counted_but_not_timed() {
        let mut samples = vec![
            sample(1_000, 120),
            HeartRateSample::new(2_000, 120, Some(false), None).unwrap(),
            sample(3_000, 130),
        ];
        let summary = HeartRateSummary::from_samples(&samples, MaxHr::default()).expect("摘要");
        assert_eq!(summary.contact_lost_samples, 1);
        assert_eq!(summary.sample_count, 2);
        // 接触丢失的样本把前后两段隔开：2 秒都算断档，不落到任何区间。
        assert_eq!(summary.tracked_seconds(), 0);
        assert_eq!(summary.gap_seconds, 2);
        // 没有有效停留时间时，平均心率退回可测样本的算术平均。
        assert_eq!(summary.avg_bpm, 125);

        samples.clear();
        let solo = vec![sample(1_000, 120)];
        let summary = HeartRateSummary::from_samples(&solo, MaxHr::default()).expect("摘要");
        assert_eq!(summary.avg_bpm, 120, "单条样本报读数本身");
        assert_eq!(summary.tracked_seconds(), 0);
    }

    #[test]
    fn summary_is_none_without_measurable_samples() {
        assert!(HeartRateSummary::from_samples(&[], MaxHr::default()).is_none());
        let only_lost = vec![HeartRateSample::new(1_000, 120, Some(false), None).unwrap()];
        assert!(HeartRateSummary::from_samples(&only_lost, MaxHr::default()).is_none());
    }

    #[test]
    fn max_hr_resolves_with_a_source() {
        assert_eq!(
            MaxHr::from_age(30).unwrap().resolve(),
            MaxHrValue {
                bpm: 190,
                source: MaxHrSource::Age
            }
        );
        assert_eq!(
            MaxHr::manual(200).unwrap().resolve(),
            MaxHrValue {
                bpm: 200,
                source: MaxHrSource::Manual
            }
        );
        assert!(MaxHr::from_age(5).is_none());
        assert!(MaxHr::manual(99).is_none());
        assert!(MaxHr::manual(221).is_none());
        assert_eq!(
            MaxHr::default().resolve(),
            MaxHrValue {
                bpm: DEFAULT_MAX_HR_BPM,
                source: MaxHrSource::Default
            }
        );
    }

    #[test]
    fn wire_round_trip_preserves_times_and_bpm() {
        let samples = vec![sample(1_700_000_000_000, 72), sample(1_700_000_001_001, 73)];
        let encoded = encode_samples(&samples).expect("编码");
        assert!(encoded.contains(r#""v":1"#), "{encoded}");
        let decoded = decode_samples(&encoded).expect("解码");
        assert_eq!(decoded.len(), 2);
        assert_eq!(decoded[0].at_ms, samples[0].at_ms);
        assert_eq!(decoded[0].bpm, 72);
        assert_eq!(decoded[1].at_ms, samples[1].at_ms);
        assert_eq!(decoded[1].bpm, 73);
    }

    #[test]
    fn wire_rejects_bad_data_instead_of_repairing_it() {
        assert!(encode_samples(&[]).is_err());
        assert!(decode_samples(r#"{"v":2,"t":1,"s":[[0,70]]}"#).is_err());
        assert!(decode_samples(r#"{"v":1,"t":1,"s":[[-1,70]]}"#).is_err());
        assert!(decode_samples(r#"{"v":1,"t":1,"s":[[5,70]]}"#).is_err());
        assert!(decode_samples(r#"{"v":1,"t":1,"s":[[0,0]]}"#).is_err());
        assert!(decode_samples(r#"{"v":1,"t":1,"s":[[0,70],[0,71]]}"#).is_err());
        let mut unsorted = vec![sample(2_000, 70)];
        unsorted.push(sample(1_000, 71));
        assert!(encode_samples(&unsorted).is_err());
    }

    #[test]
    fn recording_replaces_same_timestamp_and_rejects_older() {
        let mut recording = HeartRateRecording::new(
            HeartRateDevice::new("AA:BB:CC:DD:EE:FF", None, None).unwrap(),
            MaxHr::default(),
        );
        assert_eq!(recording.push(sample(1_000, 120)), PushOutcome::Accepted);
        assert_eq!(recording.push(sample(2_000, 121)), PushOutcome::Accepted);
        assert_eq!(
            recording.push(sample(2_000, 122)),
            PushOutcome::ReplacedLast
        );
        assert_eq!(recording.push(sample(1_500, 123)), PushOutcome::OutOfOrder);
        assert_eq!(recording.len(), 2);
        assert_eq!(recording.samples()[1].bpm, 122);
    }

    #[test]
    fn downsample_keeps_the_extremes() {
        let mut samples = Vec::new();
        for second in 0..1_000 {
            samples.push(sample(1_000 + second * 1_000, 100));
        }
        samples[500] = sample(1_000 + 500 * 1_000, 200);
        let buckets = downsample(&samples, 10);
        assert_eq!(buckets.len(), 10);
        assert!(
            buckets.iter().any(|bucket| bucket.max_bpm == 200),
            "尖峰必须保留：{buckets:?}"
        );
        assert!(buckets.iter().all(|bucket| bucket.min_bpm >= 100));
    }

    #[test]
    fn device_ids_are_trimmed_and_bounded() {
        let device = HeartRateDevice::new(
            "  AA:BB:CC:DD:EE:FF ",
            Some(" Polar H10 ".to_owned()),
            Some(BodySensorLocation::Chest),
        )
        .expect("设备合法");
        assert_eq!(device.id, "AA:BB:CC:DD:EE:FF");
        assert_eq!(device.name.as_deref(), Some("Polar H10"));
        assert!(HeartRateDevice::new("   ", None, None).is_err());
        assert!(HeartRateDevice::new("x".repeat(129), None, None).is_err());
    }

    #[test]
    fn session_checks_its_summary() {
        let samples = vec![sample(1_000, 120), sample(2_000, 130)];
        let summary = HeartRateSummary::from_samples(&samples, MaxHr::default()).expect("摘要");
        let device = HeartRateDevice::new("dev", None, None).unwrap();
        let session = HeartRateSession::new(
            HeartRateSessionId::new(),
            None,
            device.clone(),
            summary.clone(),
            samples.clone(),
            3_000,
        )
        .expect("记录合法");
        assert_eq!(session.measurable_samples().count(), 2);

        let mut wrong = summary;
        wrong.sample_count += 1;
        assert!(
            HeartRateSession::new(
                HeartRateSessionId::new(),
                None,
                device,
                wrong,
                samples,
                3_000
            )
            .is_err()
        );
    }
}
