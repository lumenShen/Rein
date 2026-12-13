//! 跑步轨迹跨设备端点：PUT 覆盖、GET 原样、账号隔离、坏 id/未知轨迹。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, RunTrackId};
use rein_server::{AppState, app, shared_state};
use serde_json::{Value, json};
use tower::ServiceExt;

fn track_body() -> Body {
    Body::from(
        json!({
            "points": [
                { "t_ms": 1_700_000_000_000_i64, "lat": 31.2, "lon": 121.4, "acc_m": 5.0, "alt_m": 10.0, "brk": false },
                { "t_ms": 1_700_000_001_000_i64, "lat": 31.2001, "lon": 121.4001, "acc_m": 6.0, "brk": true }
            ]
        })
        .to_string(),
    )
}

async fn send(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: AccountId,
    body: Body,
) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-rein-account", account.to_string())
        .header("content-type", "application/json")
        .body(body)
        .unwrap();
    let response = app(Arc::clone(state)).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, parsed)
}

#[tokio::test]
async fn put_then_get_track_round_trips() {
    let state = shared_state();
    let account = AccountId::new();
    let track = RunTrackId::new();
    let uri = format!("/v1/run-tracks/{track}");

    let (status, body) = send(&state, "PUT", &uri, account, track_body()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["points"], 2);
    assert!(body["bytes"].as_u64().unwrap_or(0) > 0);

    let (status, body) = send(&state, "GET", &uri, account, Body::empty()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["track_id"], track.to_string());
    let points = body["points"].as_array().unwrap();
    assert_eq!(points.len(), 2);
    assert_eq!(points[1]["brk"], true);
    assert_eq!(points[0]["alt_m"], 10.0);

    let (status, _) = send(
        &state,
        "GET",
        &format!("/v1/run-tracks/{track}"),
        AccountId::new(),
        Body::empty(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "另一个账号读不到");
}

#[tokio::test]
async fn rejects_bad_track_id_and_unknown_track() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = send(
        &state,
        "PUT",
        "/v1/run-tracks/not-a-track",
        account,
        track_body(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap_or("").contains("trk_"));

    let (status, body) = send(
        &state,
        "GET",
        &format!("/v1/run-tracks/{}", RunTrackId::new()),
        account,
        Body::empty(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "track_not_found");
}

#[tokio::test]
async fn deleting_account_removes_tracks() {
    let state = shared_state();
    let account = AccountId::new();
    let track = RunTrackId::new();
    let uri = format!("/v1/run-tracks/{track}");
    let (status, _) = send(&state, "PUT", &uri, account, track_body()).await;
    assert_eq!(status, StatusCode::OK);

    let delete_uri = format!("/v1/account?confirm={account}");
    let (status, _) = send(&state, "DELETE", &delete_uri, account, Body::empty()).await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = send(&state, "GET", &uri, account, Body::empty()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn rejects_invalid_point() {
    let state = shared_state();
    let account = AccountId::new();
    let track = RunTrackId::new();
    let body = Body::from(json!({ "points": [{ "t_ms": 0, "lat": 999, "lon": 0 }] }).to_string());
    let (status, _) = send(
        &state,
        "PUT",
        &format!("/v1/run-tracks/{track}"),
        account,
        body,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
