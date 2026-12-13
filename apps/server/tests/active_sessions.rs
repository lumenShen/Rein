//! 跨设备活动会话 presence / 租约 / 代管关闭集成测试（ADR 0004 §6）。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use rein_domain::ids::AccountId;
use rein_server::sessions_http::{
    ActiveSessionStore, HeartbeatRequest, HeartbeatRole, StopRequest,
};
use rein_server::{AppState, app};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn json_body(response: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .expect("read body");
    serde_json::from_slice(&bytes).expect("json")
}

#[tokio::test]
async fn owner_heartbeat_viewer_presence_and_idempotent_stop() {
    let state = Arc::new(AppState::new());
    let router = app(state);
    let account = AccountId::new().to_string();

    // 1. 执行端登记心跳
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/active-sessions/run_001/heartbeat")
                .header("content-type", "application/json")
                .header("x-rein-account", &account)
                .body(Body::from(
                    json!({
                        "device_id": "dev_phone",
                        "role": "owner",
                        "kind": "run",
                        "title": "户外跑步 2.4km"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = json_body(resp).await;
    assert_eq!(body["session"]["owner_device"], "dev_phone");
    assert_eq!(body["session"]["lease_epoch"], 1);
    assert_eq!(body["session"]["owner_alive"], true);

    // 2. 观看端报到
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/active-sessions/run_001/heartbeat")
                .header("content-type", "application/json")
                .header("x-rein-account", &account)
                .body(Body::from(
                    json!({
                        "device_id": "dev_desktop",
                        "role": "viewer"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = json_body(resp).await;
    assert_eq!(body["session"]["active_viewers"], json!(["dev_desktop"]));

    // 3. 执行端租约未过期时，观看端不能代管停止
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/active-sessions/run_001/stop")
                .header("content-type", "application/json")
                .header("x-rein-account", &account)
                .body(Body::from(
                    json!({
                        "device_id": "dev_desktop",
                        "expected_epoch": 1
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let body = json_body(resp).await;
    assert_eq!(body["error"], "owner_lease_active");

    // 4. 另一个账号看不到该会话
    let other_account = AccountId::new().to_string();
    let resp = router
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/active-sessions")
                .header("x-rein-account", &other_account)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = json_body(resp).await;
    assert_eq!(body["sessions"], json!([]));

    // 5. 执行端自停成功；第二次停幂等返回 already_stopped=true
    for expected_already in [false, true] {
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/active-sessions/run_001/stop")
                    .header("content-type", "application/json")
                    .header("x-rein-account", &account)
                    .body(Body::from(
                        json!({
                            "device_id": "dev_phone",
                            "expected_epoch": 1
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = json_body(resp).await;
        assert_eq!(body["already_stopped"], expected_already);
    }

    // 6. 已停止后旧执行端继续心跳被 fencing 拒绝
    let resp = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/active-sessions/run_001/heartbeat")
                .header("content-type", "application/json")
                .header("x-rein-account", &account)
                .body(Body::from(
                    json!({
                        "device_id": "dev_phone",
                        "role": "owner",
                        "lease_epoch": 1
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let body = json_body(resp).await;
    assert_eq!(body["error"], "session_already_stopped");
}

#[test]
fn expired_lease_allows_custodial_stop_and_epoch_fencing() {
    let mut store = ActiveSessionStore::default();
    let account = AccountId::new();
    let t0 = 1_700_000_000_000_i64;

    let session = store
        .heartbeat(
            account,
            "run_custody".into(),
            HeartbeatRequest {
                device_id: "dev_phone".into(),
                role: HeartbeatRole::Owner,
                kind: Some("run".into()),
                title: Some("跑步".into()),
                lease_epoch: None,
                ttl_ms: Some(60_000),
            },
            t0,
        )
        .expect("create");
    assert_eq!(session.lease_epoch, 1);

    // 61 秒后租约过期，代管端停止成功
    let outcome = store
        .stop(
            account,
            "run_custody",
            &StopRequest {
                device_id: "dev_desktop".into(),
                expected_epoch: Some(1),
                reason: Some("custodial_close".into()),
            },
            t0 + 61_000,
        )
        .expect("custodial stop");
    assert!(!outcome.already_stopped);
    assert_eq!(outcome.lease_epoch, 2);

    // 旧执行端再续租返回 409 session_already_stopped
    let err = store
        .heartbeat(
            account,
            "run_custody".into(),
            HeartbeatRequest {
                device_id: "dev_phone".into(),
                role: HeartbeatRole::Owner,
                kind: None,
                title: None,
                lease_epoch: Some(1),
                ttl_ms: None,
            },
            t0 + 62_000,
        )
        .unwrap_err();
    assert_eq!(err.0, StatusCode::CONFLICT);
    assert_eq!(err.1, "session_already_stopped");
}
