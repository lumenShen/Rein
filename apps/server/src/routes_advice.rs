//! 重量建议：把「下次该用多重」算出来。
//!
//! ## 为什么是**无状态**端点
//!
//! 请求里自带历史组记录（壳从日程条目里取），服务端只做纯计算：
//!
//! ```text
//! 壳（有数据）  ──POST {plan, history}──▶  服务端（有算法）  ──▶  {建议重量, 依据}
//! ```
//!
//! 这样这个端点不需要折叠事件流、不依赖存储、可以直接单测；壳也不必为了一个建议
//! 去多读一次日程。
//!
//! ## 算法不是这里写的
//!
//! 全部在 `crates/training-score`（v2 的 `trainingAdvice` 移植，含 77 条测试）。
//! 这里只负责：把 JSON 转成该 crate 的输入、把结果转回 JSON。

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_training_score::advice::{TrainingAdviceInput, compute_training_advice};
use rein_training_score::record::{ExerciseKind, ExerciseRecord, PlanExercise, StrengthSetRecord};
use rein_training_score::score::{TrainingScoreInput, compute_training_score};
use serde_json::{Value, json};

use crate::AppState;
use crate::routes_conv::AccountAuth;

/// 请求体里的一条历史组记录。
///
/// 用 `Value` 手工解析而不是 `#[derive(Deserialize)]`：`apps/server` 没有直接依赖
/// `serde`（只有 `serde_json`），为一个内部端点加依赖不值得。
struct HistoryRow {
    date: String,
    name: String,
    weight_kg: Option<f64>,
    reps: Option<f64>,
    workout_id: i64,
}

struct AdviceRequest {
    exercises: Vec<String>,
    history: Vec<HistoryRow>,
    self_rating: Option<u8>,
}

fn parse_request(value: &Value) -> Option<AdviceRequest> {
    let exercises = value
        .get("exercises")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let history = value
        .get("history")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    Some(HistoryRow {
                        date: row.get("date")?.as_str()?.to_owned(),
                        name: row.get("name")?.as_str()?.to_owned(),
                        weight_kg: row.get("weight_kg").and_then(Value::as_f64),
                        reps: row.get("reps").and_then(Value::as_f64),
                        workout_id: row.get("workout_id").and_then(Value::as_i64).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let self_rating = value
        .get("self_rating")
        .and_then(Value::as_u64)
        .and_then(|rating| u8::try_from(rating).ok());
    Some(AdviceRequest {
        exercises,
        history,
        self_rating,
    })
}

/// 器械步进：决定建议重量取整到多少。
///
/// v2 的动作库里有 `weight_step` 字段；v3 的日程条目不存器械，所以按动作名里的
/// 器械词推断。**推不出的按 2.5**（最常见的杠铃片组合，也是最小配重单位），
/// 而不是 0——步进为 0 会让建议出现 37.4999999 这种数字。
fn weight_step_for(name: &str) -> f64 {
    if name.contains("器械")
        || name.contains("蝴蝶机")
        || name.contains("哈克")
        || name.contains("倒蹬")
    {
        return 5.0;
    }
    if name.contains("绳索") || name.contains("龙门") || name.contains("滑轮") {
        return 5.0;
    }
    if name.contains("自重") || name.contains("空手") {
        return 0.0;
    }
    2.5
}

/// `POST /v1/training/advice`
pub(crate) async fn advice(
    State(_state): State<Arc<AppState>>,
    _auth: AccountAuth,
    body: Option<Json<Value>>,
) -> Response {
    let Some(request) = body.as_ref().and_then(|Json(value)| parse_request(value)) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "INVALID_BODY", "message": "请求体不是合法 JSON" })),
        )
            .into_response();
    };
    if request.exercises.len() > 40 || request.history.len() > 20_000 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "TOO_LARGE", "message": "动作或历史条数超出上限" })),
        )
            .into_response();
    }

    // 历史 → 记录。缺重量或次数的组跳过：它们对 e1RM 没有信息量，
    // 塞进去只会把基线拉低。
    let sets: Vec<StrengthSetRecord> = request
        .history
        .iter()
        .filter_map(|row| {
            let weight = row.weight_kg?;
            let reps = row.reps?;
            if !(weight.is_finite() && reps.is_finite()) || weight <= 0.0 || reps <= 0.0 {
                return None;
            }
            Some(StrengthSetRecord {
                date: row.date.clone(),
                workout_id: row.workout_id,
                exercise_id: None,
                exercise_name: row.name.clone(),
                kind: ExerciseKind::default(),
                weight_kg: Some(weight),
                reps: Some(reps),
                ..StrengthSetRecord::default()
            })
        })
        .collect();

    // 每个动作的**历史中位次数**：当作处方注入。
    //
    // v2 这个值来自动作库的 `default_reps`；v3 没有那个字段，而 `ExerciseKind`
    // 只有力量/计时/有氧三档，不写处方就会统一按「力量 8 次」给——一个人一直
    // 做 15 次的动作，会被建议 8 次 × 更重，等于教他改练法。用他自己的中位次数
    // 更接近「按你现在的练法，下次该多重」。
    let mut median_reps: std::collections::BTreeMap<&str, Option<f64>> =
        std::collections::BTreeMap::new();
    for row in &request.history {
        if let Some(reps) = row.reps {
            if reps > 0.0 {
                median_reps.entry(row.name.as_str()).or_insert(Some(reps));
            }
        }
    }
    let mut reps_by_name: std::collections::BTreeMap<&str, Vec<f64>> =
        std::collections::BTreeMap::new();
    for row in &request.history {
        if let Some(reps) = row.reps {
            if reps > 0.0 {
                reps_by_name
                    .entry(row.name.as_str())
                    .or_default()
                    .push(reps);
            }
        }
    }
    for (name, values) in reps_by_name {
        if values.is_empty() {
            continue;
        }
        let mut sorted = values;
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mid = sorted.len() / 2;
        median_reps.insert(name, Some(sorted[mid]));
    }

    // 动作库：用请求里出现的动作名现造，肌群表留空（crate 会按名字回退解析）。
    let mut library: Vec<ExerciseRecord> = Vec::new();
    for name in request
        .exercises
        .iter()
        .chain(request.history.iter().map(|r| &r.name))
    {
        if library.iter().any(|entry| &entry.name == name) {
            continue;
        }
        library.push(ExerciseRecord {
            id: name.clone(),
            name: name.clone(),
            muscles: std::collections::BTreeMap::new(),
            weight_step: Some(weight_step_for(name)),
            default_reps: median_reps.get(name.as_str()).copied().flatten(),
            default_sets: None,
            default_weight_kg: None,
        });
    }

    let plan: Vec<PlanExercise> = request
        .exercises
        .iter()
        .map(|name| PlanExercise {
            exercise_id: name.clone(),
            name: name.clone(),
            kind: ExerciseKind::default(),
            reps: None,
            sets: None,
            ..PlanExercise::default()
        })
        .collect();

    let today = today_local();
    let result = compute_training_advice(&TrainingAdviceInput {
        sets: &sets,
        library: &library,
        plan_exercises: &plan,
        today: &today,
        self_rating: request.self_rating,
        volume_days: None,
    });

    // 同一份历史再算一次「练够分」：热力图与 10 群平均就是它。
    // 两个结果共用一次请求，壳不必为健身页多发一轮。
    let score = compute_training_score(&TrainingScoreInput::new(&sets, &library, &today, None));

    Json(advice_view(&result, &request.exercises, &score)).into_response()
}

/// 只把界面要用到的字段吐出来。
///
/// 全量结构里有 `muscle_load` 等周容量分析，这里保留但不展开成每块肌肉的明细——
/// 沉浸页只要「这个动作今天该用多重」，给多了反而没人看。
fn advice_view(
    result: &rein_training_score::advice::TrainingAdvice,
    requested: &[String],
    score: &rein_training_score::score::TrainingScoreResult,
) -> Value {
    let mut per = Vec::new();
    for name in requested {
        let Some(item) = result.per_exercise.get(name) else {
            // 没有历史也照样给一条，界面才能显示「第一次做，按动作库默认」。
            per.push(json!({
                "name": name,
                "has_history": false,
                "suggested_weight": Value::Null,
                "suggested_reps": Value::Null,
                "suggested_sets": Value::Null,
                "rationale": ["没有历史记录：先按能完成目标次数的重量试一组"],
            }));
            continue;
        };
        per.push(json!({
            "name": name,
            "has_history": item.has_history,
            "suggested_weight": item.suggested_weight,
            "suggested_reps": item.suggested_reps,
            "suggested_sets": item.suggested_sets,
            "weight_step": item.weight_step,
            "last_weight": item.last_weight,
            "last_reps": item.last_reps,
            "last_date": item.last_date,
            "best_weight": item.best_weight,
            "baseline_e1rm": item.baseline_e1rm,
            "today_ceiling": item.today_ceiling,
            "readiness": item.readiness,
            "rationale": item.rationale,
            "anchor_note": item.anchor_note,
        }));
    }
    json!({
        "summary": result.summary,
        // 肌肉热力图：10 个评估组的分数与 5 档热力。
        // `level` 是 0..4（未练/不足/基本够/足够/充分），与 v2 图例一致。
        "heatmap": {
            "average": score.average,
            "summary": score.summary,
            "trained": score.trained_count,
            "total": score.total_count,
            "groups": score
                .groups
                .iter()
                .map(|group| json!({
                    "key": format!("{:?}", group.group),
                    "label": group.label,
                    "score": group.score,
                    "level": group.level,
                    "band": group.band,
                    "band_hint": group.band_hint,
                    "sets": (group.sets * 10.0).round() / 10.0,
                    "idle": group.idle,
                }))
                .collect::<Vec<_>>(),
        },
        "readiness": {
            "score": result.readiness.score,
        },
        "per_exercise": per,
    })
}

/// 本地日期 `YYYY-MM-DD`。
///
/// 用 UTC 而不是本地时区：这个值只用于「60 天窗口」与「最近一次」的日期比较，
/// 差一天不影响建议重量。真正需要对时区的场景在壳侧（它直接给 `YYYY-MM-DD`）。
fn today_local() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let days = now / 86_400;
    civil_from_days(days as i64)
}

/// 由 Unix 天数还原 `YYYY-MM-DD`（Howard Hinnant 的 civil_from_days）。
fn civil_from_days(days: i64) -> String {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates_round_trip() {
        assert_eq!(civil_from_days(0), "1970-01-01");
        assert_eq!(civil_from_days(19_000), "2022-01-08");
        // 2026-12-11（本轮实测那天）
        assert_eq!(civil_from_days(20_798), "2026-12-11");
    }

    #[test]
    fn bodyweight_moves_get_no_step() {
        assert_eq!(weight_step_for("自重深蹲"), 0.0);
        assert_eq!(weight_step_for("杠铃卧推"), 2.5);
        assert_eq!(weight_step_for("坐姿器械侧平举"), 5.0);
    }
}
