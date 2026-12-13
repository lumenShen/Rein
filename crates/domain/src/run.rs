//! 跑步：一次户外跑的结果摘要。
//!
//! 摘要随训练结果进日程（`WorkoutDetail.run`），**不含轨迹点**：轨迹是
//! 本机/对象存储里的 `trk_` 记录，摘要只带 id、点数与距离。理由与心率一致：
//! 日程列表会整份返回条目，几千个点会把列表撑爆（`crates/domain/src/workout.rs`）。
//!
//! 口径：
//! - 距离是 GPS 入账距离（`run-engine` 的闸门之后），不是轨迹几何长度；
//! - 平均配速用**运动时长**（不含手动/自动暂停），不是墙钟；
//! - 分段是每公里，最后不足 1 km 且 ≥200 m 的尾段也保留；
//! - 爬升是过滤后的 GPS 估算，不可用时为 `None`（不是 0）。
//!
//! 任何字段改动都要同步 `apps/nsh-shell/src/lib/run.ts` 与
//! `docs/design/run.md` 的线上契约。

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::ids::RunTrackId;

/// 单场跑步可信距离上限（米）。
pub const MAX_RUN_DISTANCE_M: u32 = 1_000_000;

/// 单场跑步可信时长上限（秒，24 小时）。
pub const MAX_RUN_DURATION_S: u32 = 86_400;

/// 分段上限：全马 42 段，留余量；超出的只保留整公里段。
pub const MAX_RUN_SPLITS: usize = 60;

/// 数据来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunSource {
    /// GPS 记录。
    Gps,
    /// 无 GPS，手动填距离/时长。
    Manual,
    /// 从文件/其他应用导入（GPX）。
    Imported,
}

/// 计算口径版本。改闸门/分段算法必须升版本，历史记录才能解释。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunAlgorithm {
    /// v2 移植：ACC 30m / DT 10s / 自动暂停 600-540 / 4 点防抖。
    ReinRunV1,
}

/// 热量来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KcalSource {
    /// ACSM 速度+坡度公式（有距离时优先）。
    Acsm,
    /// 心率估算。
    HeartRate,
    /// MET 估算（无距离/无心率）。
    Met,
    /// 用户手填。
    Manual,
}

/// 目标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RunGoal {
    /// 自由跑。
    #[default]
    Open,
    /// 目标时长。
    Time {
        /// 秒。
        target_s: u32,
    },
    /// 目标距离。
    Distance {
        /// 米。
        target_m: u32,
    },
}

/// 轨迹编码版本。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackEncoding {
    /// `[dt_ms, lat_e7, lon_e7, acc_cm, alt_dm]` 的紧凑 JSON。
    V1,
}

/// 轨迹引用（不含点）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunTrackRef {
    /// `trk_` 前缀的轨迹 id。
    pub id: RunTrackId,
    /// 点数（入账点，不是原始 fix 数）。
    pub points: u32,
    /// 编码版本。
    pub encoding: TrackEncoding,
    /// 轨迹几何长度（米），只用于展示与对账。
    pub distance_m: u32,
    /// 是否已同步到 Service（跨设备可看）。
    #[serde(default)]
    pub synced: bool,
    /// 压缩后字节数；未知时为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u32>,
}

/// 断档统计。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunGapSummary {
    /// 段数。
    pub count: u16,
    /// 总秒数。
    pub seconds: u32,
    /// 补记距离（米）。
    pub meters: u32,
}

/// 一个整公里（或尾段）分段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunSplit {
    /// 1-based 序号。
    pub index: u16,
    /// 本段距离（米）。
    pub distance_m: u32,
    /// 本段时长（秒）。
    pub duration_s: u32,
    /// 本段配速（秒/公里）；距离太短时为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pace_s_per_km: Option<u32>,
    /// 本段爬升（米）；海拔不可用时为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ascent_m: Option<u32>,
    /// 数据可疑（长间隔/速度过低）。
    #[serde(default)]
    pub suspect: bool,
}

/// 一次跑步的结果摘要。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunSummary {
    /// GPS 入账距离（米）。
    pub distance_m: u32,
    /// 墙钟总时长（秒，含暂停）。
    pub duration_s: u32,
    /// 运动时长（秒，不含手动/自动暂停与未补记断档）。
    pub moving_s: u32,
    /// 手动暂停（秒）。
    pub paused_s: u32,
    /// 自动暂停（秒）。
    pub auto_paused_s: u32,
    /// 自动暂停次数。
    pub auto_pause_count: u16,
    /// 平均配速（秒/公里，用运动时长）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_pace_s_per_km: Option<u32>,
    /// 最快分段配速（排除 suspect）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_pace_s_per_km: Option<u32>,
    /// 累计爬升（米）；不可用为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elevation_gain_m: Option<u32>,
    /// 累计下降（米）；不可用为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elevation_loss_m: Option<u32>,
    /// 消耗（千卡）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kcal: Option<u32>,
    /// 热量来源。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kcal_source: Option<KcalSource>,
    /// 逐公里分段。
    #[serde(default)]
    pub splits: Vec<RunSplit>,
    /// 断档。
    #[serde(default)]
    pub gaps: RunGapSummary,
    /// 轨迹引用。
    pub track: RunTrackRef,
    /// 目标。
    #[serde(default)]
    pub goal: RunGoal,
    /// 目标是否达成；自由跑为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_achieved: Option<bool>,
    /// 数据来源。
    pub source: RunSource,
    /// 计算口径。
    pub algorithm: RunAlgorithm,
    /// 开始（UTC 毫秒）。
    pub started_at_ms: i64,
    /// 结束（UTC 毫秒）。
    pub ended_at_ms: i64,
}

impl RunSummary {
    /// 平均配速（秒/公里）；由引擎写入，这里是返回值。
    ///
    /// 不在读取时重算：同一条记录在不同设备上四舍五入可能差 1 秒，
    /// 展示与统计必须用同一个数。`validate` 会检查它和距离/时长是否自洽。
    #[must_use]
    pub fn avg_pace_s_per_km(&self) -> Option<u32> {
        self.avg_pace_s_per_km
    }

    /// 按距离与运动时长算出的配速，用于校验。
    #[must_use]
    pub fn computed_pace(&self) -> Option<u32> {
        if self.distance_m < 50 || self.moving_s == 0 {
            return None;
        }
        Some(
            ((u64::from(self.moving_s) * 1_000 + u64::from(self.distance_m) / 2)
                / u64::from(self.distance_m)) as u32,
        )
    }

    /// 训练强度分档（v2 口径）：≤330 s/km 高，≤450 中，否则低。
    ///
    /// 没有配速（跑步机/无 GPS）时按 `moving_s` 与距离都不可用处理，返回
    /// `Moderate`，不猜。
    #[must_use]
    pub fn intensity(&self) -> RunIntensity {
        match self.avg_pace_s_per_km() {
            Some(pace) if pace <= 330 => RunIntensity::High,
            Some(pace) if pace <= 450 => RunIntensity::Moderate,
            Some(_) => RunIntensity::Low,
            None => RunIntensity::Moderate,
        }
    }

    /// 校验摘要的自洽性。
    ///
    /// # Errors
    ///
    /// 距离/时长越界、运动时长大于总时长、配速不合理、分段过多、
    /// 轨迹点数为 0、时间倒置。
    pub fn validate(&self) -> Result<(), RunError> {
        if self.distance_m > MAX_RUN_DISTANCE_M {
            return Err(RunError::Invalid {
                field: "distance_m",
                reason: "超过单场距离上限",
            });
        }
        if self.duration_s == 0 || self.duration_s > MAX_RUN_DURATION_S {
            return Err(RunError::Invalid {
                field: "duration_s",
                reason: "时长必须在 1 秒到 24 小时之间",
            });
        }
        if self.moving_s > self.duration_s {
            return Err(RunError::Invalid {
                field: "moving_s",
                reason: "运动时长不能大于总时长",
            });
        }
        let paused = self.paused_s + self.auto_paused_s;
        if paused > self.duration_s + 5 {
            return Err(RunError::Invalid {
                field: "paused_s",
                reason: "暂停时长不能大于总时长",
            });
        }
        if let Some(pace) = self.avg_pace_s_per_km {
            if !(120..=3_600).contains(&pace) {
                return Err(RunError::Invalid {
                    field: "avg_pace_s_per_km",
                    reason: "配速必须在 2'00\"–60'00\"/km 之间",
                });
            }
            if let Some(computed) = self.computed_pace() {
                if pace.abs_diff(computed) > 1 {
                    return Err(RunError::Invalid {
                        field: "avg_pace_s_per_km",
                        reason: "配速与距离/运动时长不一致",
                    });
                }
            }
        }
        if self.splits.len() > MAX_RUN_SPLITS {
            return Err(RunError::Invalid {
                field: "splits",
                reason: "分段数量超过上限",
            });
        }
        for split in &self.splits {
            if split.distance_m == 0 || split.duration_s == 0 {
                return Err(RunError::Invalid {
                    field: "splits",
                    reason: "分段距离与时长必须大于 0",
                });
            }
        }
        if self.track.points == 0 && self.source != RunSource::Manual {
            return Err(RunError::Invalid {
                field: "track.points",
                reason: "GPS 跑步必须带轨迹点",
            });
        }
        if self.started_at_ms <= 0 || self.ended_at_ms < self.started_at_ms {
            return Err(RunError::Invalid {
                field: "started_at_ms",
                reason: "时间范围无效",
            });
        }
        Ok(())
    }
}

/// 跑步强度分档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunIntensity {
    /// 轻松（>7'30"/km）。
    Low,
    /// 中等（5'30"–7'30"/km）。
    Moderate,
    /// 高强度（≤5'30"/km）。
    High,
}

/// 摘要校验错误。
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum RunError {
    /// 字段不合法。
    #[error("跑步摘要字段 {field} 无效：{reason}")]
    Invalid {
        /// 字段名。
        field: &'static str,
        /// 人类可读原因。
        reason: &'static str,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(index: u16, pace: u32) -> RunSplit {
        RunSplit {
            index,
            distance_m: 1_000,
            duration_s: pace,
            pace_s_per_km: Some(pace),
            ascent_m: Some(0),
            suspect: false,
        }
    }

    fn summary() -> RunSummary {
        RunSummary {
            distance_m: 5_230,
            duration_s: 1_830,
            moving_s: 1_790,
            paused_s: 20,
            auto_paused_s: 20,
            auto_pause_count: 2,
            avg_pace_s_per_km: Some(342),
            best_pace_s_per_km: Some(330),
            elevation_gain_m: Some(84),
            elevation_loss_m: Some(79),
            kcal: Some(412),
            kcal_source: Some(KcalSource::Acsm),
            splits: vec![split(1, 342), split(2, 330)],
            gaps: RunGapSummary {
                count: 1,
                seconds: 12,
                meters: 30,
            },
            track: RunTrackRef {
                id: RunTrackId::new(),
                points: 4_321,
                encoding: TrackEncoding::V1,
                distance_m: 5_230,
                synced: false,
                bytes: Some(48_000),
            },
            goal: RunGoal::Open,
            goal_achieved: None,
            source: RunSource::Gps,
            algorithm: RunAlgorithm::ReinRunV1,
            started_at_ms: 1_700_000_000_000,
            ended_at_ms: 1_700_001_830_000,
        }
    }

    #[test]
    fn manual_run_may_have_no_track() {
        let mut manual = summary();
        manual.source = RunSource::Manual;
        manual.track.points = 0;
        manual.track.id = RunTrackId::new();
        manual.distance_m = 5_000;
        manual.moving_s = 1_790;
        manual.avg_pace_s_per_km = Some(358);
        assert!(manual.validate().is_ok());
    }

    #[test]
    fn validates_a_normal_run() {
        let run = summary();
        assert!(run.validate().is_ok());
        assert_eq!(run.avg_pace_s_per_km(), Some(342));
        assert_eq!(run.intensity(), RunIntensity::Moderate);
    }

    #[test]
    fn rejects_inconsistent_values() {
        let mut run = summary();
        run.moving_s = run.duration_s + 1;
        assert!(run.validate().is_err());

        let mut run = summary();
        run.duration_s = 0;
        assert!(run.validate().is_err());

        let mut run = summary();
        run.track.points = 0;
        assert!(run.validate().is_err());

        let mut run = summary();
        run.avg_pace_s_per_km = Some(60);
        assert!(run.validate().is_err());

        let mut run = summary();
        run.ended_at_ms = run.started_at_ms - 1;
        assert!(run.validate().is_err());
    }

    #[test]
    fn pace_and_intensity_are_derived_not_stored_guesses() {
        let mut run = summary();
        run.distance_m = 0;
        run.avg_pace_s_per_km = None;
        assert_eq!(run.avg_pace_s_per_km(), None);
        assert_eq!(run.intensity(), RunIntensity::Moderate);

        let mut fast = summary();
        fast.avg_pace_s_per_km = Some(300);
        assert_eq!(fast.intensity(), RunIntensity::High);
    }

    #[test]
    fn json_round_trip_keeps_the_contract() {
        let run = summary();
        let json = serde_json::to_string(&run).expect("序列化");
        for key in [
            "\"distance_m\":5230",
            "\"avg_pace_s_per_km\":342",
            "\"track\"",
            "\"algorithm\":\"rein_run_v1\"",
        ] {
            assert!(json.contains(key), "{key} 不在 {json}");
        }
        let back: RunSummary = serde_json::from_str(&json).expect("反序列化");
        assert_eq!(back, run);
    }
}
