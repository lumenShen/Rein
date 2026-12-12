//! TLS 终止方声明（`REIN_TLS_MODE`）的行为测试。
//!
//! 与 `release.rs` 的分工：那里测认证/发布门槛，这里只测“谁终止 TLS”这条声明——
//! 纯函数判定、取值解析，以及 `/v1/protocol` 的 `tls_mode` 自述。
//!
//! 为什么不“起进程看退出码”：`std::env::set_var` 在 Rust 2024 里是 `unsafe`，测试改环境
//! 变量会污染同进程的其它用例；把判定抽成纯函数之后，每条不变式都能用一份数据快照直接
//! 断言。真正起进程的验证用 `target/debug/rein-server.exe` 手工完成（`REIN_ENV=production`
//! 且缺少 `REIN_TLS_MODE` 时必须以非零码退出并打印可操作原因）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_server::auth::ReleaseEnv;
use rein_server::tls_config::{
    ACCEPTED_TLS_VALUES, ENV_TLS_MODE, TLS_MODE_DISABLED, TLS_MODE_TERMINATED_BY_PROXY,
    TlsConfigError, TlsMode, TlsModeError, TlsViolation, tls_violations, validate,
};
use rein_server::{AppState, AuthState, TlsMode as RootTlsMode, app, shared_state};
use serde_json::Value;
use tower::ServiceExt;

async fn get_json(state: Arc<AppState>, uri: &str) -> (StatusCode, Value) {
    let response = app(state)
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, parsed)
}

// ---------------------------------------------------------------------------
// 1) 未设置 → disabled（dev 的默认值）
// ---------------------------------------------------------------------------

#[test]
fn unset_defaults_to_disabled() {
    let mode = TlsMode::parse(None).expect("未设置是合法的（dev 默认）");
    assert_eq!(mode, TlsMode::Disabled);
    assert_eq!(mode.as_str(), TLS_MODE_DISABLED);
    assert!(!mode.is_terminated_by_proxy());
    // 导出到 crate 根的类型必须是同一个：`main` 与 `/v1/protocol` 都从这里取值。
    assert_eq!(RootTlsMode::parse(None).unwrap(), TlsMode::Disabled);
}

// ---------------------------------------------------------------------------
// 2) terminated-by-proxy 解析成功（两侧空白忽略，显式 disabled 也合法）
// ---------------------------------------------------------------------------

#[test]
fn terminated_by_proxy_parses() {
    for raw in [TLS_MODE_TERMINATED_BY_PROXY, " terminated-by-proxy "] {
        let mode = TlsMode::parse(Some(raw)).expect("合法声明");
        assert_eq!(mode, TlsMode::TerminatedByProxy);
        assert_eq!(mode.as_str(), TLS_MODE_TERMINATED_BY_PROXY);
        assert!(mode.is_terminated_by_proxy());
    }
    assert_eq!(
        TlsMode::parse(Some(TLS_MODE_DISABLED)).expect("显式 disabled 合法"),
        TlsMode::Disabled
    );
}

// ---------------------------------------------------------------------------
// 3) 非法值 / 空串 → 错误，且消息列出可接受值并说明本服务不实现 TLS
// ---------------------------------------------------------------------------

#[test]
fn unknown_and_empty_values_are_rejected() {
    // 空串是刻意的用例：部署脚本里未展开的 `${REIN_TLS_MODE}` 必须拒绝，而不是静默落回明文。
    for raw in [
        "",
        "  ",
        "tls",
        "proxy",
        "TERMINATED-BY-PROXY",
        "terminated_by_proxy",
    ] {
        let error = TlsMode::parse(Some(raw)).expect_err("非法取值必须拒绝");
        assert!(
            matches!(error, TlsModeError::Unknown { .. }),
            "{raw:?} 应报 Unknown: {error:?}"
        );
        let message = error.to_string();
        assert!(
            message.contains(ENV_TLS_MODE),
            "{raw:?} 的消息要指名变量: {message}"
        );
        for accepted in ACCEPTED_TLS_VALUES {
            assert!(
                message.contains(accepted),
                "{raw:?} 的消息要列出 {accepted}: {message}"
            );
        }
        assert!(
            message.contains("不实现 TLS"),
            "{raw:?} 的消息要说清本服务不实现 TLS: {message}"
        );
    }
}

// ---------------------------------------------------------------------------
// 4) production + 未声明 → 拒绝启动（纯函数）
// ---------------------------------------------------------------------------

#[test]
fn production_rejects_undeclared_tls() {
    assert_eq!(
        tls_violations(ReleaseEnv::Production, TlsMode::Disabled),
        vec![TlsViolation::NotDeclaredInProduction],
        "生产下未声明 TLS 终止方必须是一条违规"
    );

    let error = validate(ReleaseEnv::Production, TlsMode::Disabled).expect_err("必须拒绝");
    let message = error.to_string();
    assert!(
        matches!(error, TlsConfigError::Production(_)),
        "错误必须是发布违规: {error:?}"
    );
    assert!(
        message.contains(TLS_MODE_TERMINATED_BY_PROXY),
        "拒绝消息必须给可操作的改正值: {message}"
    );
    assert!(
        message.contains("不实现 TLS"),
        "拒绝消息必须说清原因（本服务不实现 TLS）: {message}"
    );
}

// ---------------------------------------------------------------------------
// 5) production + terminated-by-proxy → 通过
// ---------------------------------------------------------------------------

#[test]
fn production_accepts_terminated_by_proxy() {
    assert!(tls_violations(ReleaseEnv::Production, TlsMode::TerminatedByProxy).is_empty());
    assert!(validate(ReleaseEnv::Production, TlsMode::TerminatedByProxy).is_ok());
}

// ---------------------------------------------------------------------------
// 6) dev + 未声明 → 通过（本机开发直接连明文端口是刻意的）
// ---------------------------------------------------------------------------

#[test]
fn dev_allows_undeclared_tls() {
    assert!(tls_violations(ReleaseEnv::Dev, TlsMode::Disabled).is_empty());
    assert!(validate(ReleaseEnv::Dev, TlsMode::Disabled).is_ok());
    // 对照：dev 下声明 terminated-by-proxy 同样合法（只是没必要）。
    assert!(validate(ReleaseEnv::Dev, TlsMode::TerminatedByProxy).is_ok());
}

// ---------------------------------------------------------------------------
// 7) /v1/protocol 的 tls_mode 自述
// ---------------------------------------------------------------------------

#[tokio::test]
async fn protocol_reports_tls_mode() {
    let (status, body) = get_json(shared_state(), "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["tls_mode"], TLS_MODE_DISABLED,
        "默认状态必须如实自述 disabled: {body}"
    );

    let state = Arc::new(
        AppState::with_auth(AuthState::insecure_dev()).with_tls_mode(TlsMode::TerminatedByProxy),
    );
    let (status, body) = get_json(state, "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["tls_mode"], TLS_MODE_TERMINATED_BY_PROXY,
        "声明必须被原样自述，而不是硬编码默认值: {body}"
    );
}
