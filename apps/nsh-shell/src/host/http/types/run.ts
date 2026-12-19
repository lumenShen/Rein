// 服务端 DTO 类型（按域拆分，由 ../types.ts 统一转出）。
//
// 这些是「服务端说 JSON 长什么样」的唯一事实来源：解码、校验、投影都以它们为准，
// 不要在页面里另写一份形状。

export interface RunCreated {
  run_id: string;
  conversation_id: string;
  status: string;
}


export interface RunEvent {
  kind: string;
  seq: number;
  payload: unknown;
}


export interface RunPage {
  run_id: string;
  events: RunEvent[];
  cursor: number;
  has_more: boolean;
  status: string;
}
/**
 * 日程附件（元数据）。`uri` 可以是 `https://`、`file://` 或插件路由，
 * 壳原样交给系统打开——解析前缀只会让未知协议变成打不开的附件。
 */

export interface HeartRateSummaryDto {
  sample_count: number;
  started_at_ms: number;
  ended_at_ms: number;
  min_bpm: number;
  max_bpm: number;
  avg_bpm: number;
  max_hr_bpm: number;
  max_hr_source: string;
  zone_seconds: readonly number[];
  gap_seconds: number;
  contact_lost_samples: number;
}

/** 跑步摘要的线上形状（与 Rust RunSummary 一致）。 */

export interface RunSummaryDto {
  distance_m: number;
  duration_s: number;
  moving_s: number;
  paused_s: number;
  auto_paused_s: number;
  auto_pause_count: number;
  avg_pace_s_per_km: number | null;
  best_pace_s_per_km: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  kcal: number | null;
  kcal_source: string | null;
  splits: readonly {
    index: number;
    distance_m: number;
    duration_s: number;
    pace_s_per_km: number | null;
    ascent_m: number | null;
    suspect: boolean;
  }[];
  gaps: { count: number; seconds: number; meters: number };
  track: {
    id: string;
    points: number;
    encoding: string;
    distance_m: number;
    synced: boolean;
    bytes: number | null;
  };
  goal:
    | { kind: "open" }
    | { kind: "time"; target_s: number }
    | { kind: "distance"; target_m: number };
  goal_achieved: boolean | null;
  source: string;
  algorithm: string;
  started_at_ms: number;
  ended_at_ms: number;
}


export interface RunTrackPointDto {
  t_ms: number;
  lat: number;
  lon: number;
  acc_m: number;
  alt_m: number | null;
  alt_acc_m: number | null;
  brk: boolean;
}

