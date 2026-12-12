//! 生产模式安全默认（`REIN_ENV=production`）的行为测试。
//!
//! 与 `http.rs` 的分工：这里只测“发布门槛”本身——纯函数判定、启动配置不变式、
//! production 下认证不再接受自报账号，以及 `/v1/protocol` 的 `env` 自述。
//!
//! 为什么用纯函数而不是“起进程看退出码”：`std::env::set_var` 在 Rust 2024 里是 `unsafe`，
//! 测试改环境变量会污染同进程的其它用例；而把判定抽成 [`production_violations`] 之后，
//! 每条不变式都能用一份数据快照直接断言。真正起进程的验证手动用
//! `target/debug/rein-server.exe` 完成（例如 `REIN_ENV=production REIN_AUTH_MODE=insecure-dev`
//! 必须以非零码退出并打印两条违规原因）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, DeviceId};
use rein_identity::{DeviceRecord, Platform, SessionTicket, TicketIssuer};
use rein_server::auth::{
    AuthError, BindAllowance, ProductionViolation, ReleaseConfig, ReleaseEnv, SecretSetting,
    bind_allowance, production_violations,
};
use rein_server::{AppState, AuthMode, AuthState, app, new_session, shared_state};
use serde_json::{Value, json};
use tower::ServiceExt;

/// 测试密钥：64 位十六进制，非全零。
const SECRET: [u8; 32] = [0xcd; 32];

/// 合法的生产票据配置（认证模式 + 密钥都对）。
fn production_ticket_config() -> ReleaseConfig {
    ReleaseConfig {
        env: ReleaseEnv::Production,
        auth_mode: AuthMode::Ticket,
        secret: SecretSetting::from_raw(Some(&"cd".repeat(32))),
        device_autoregister: false,
        allow_insecure_bind: false,
        // 设备持久化也是发布要求：没有快照文件时设备只存在内存，重启即全部丢失。
        devices_file: rein_server::devices::DevicesFileSetting::File(std::path::PathBuf::from(
            "devices.json",
        )),
    }
}

/// 非回环地址：`0.0.0.0` 是“所有网卡”，也是 `REIN_BIND` 最容易被写成的值。
fn wildcard() -> SocketAddr {
    "0.0.0.0:0".parse().expect("合法地址")
}

/// 生产 ticket 状态的共享状态（外加一把同密钥签发器）。
fn production_state() -> (Arc<AppState>, TicketIssuer) {
    let issuer = TicketIssuer::new(SECRET, 60_000).expect("测试密钥非全零且有效期为正");
    let state = Arc::new(AppState::with_auth(
        AuthState::ticket(issuer.clone(), false).with_env(ReleaseEnv::Production),
    ));
    (state, issuer)
}

/// 生产 + `insecure-dev`：启动门槛**不可能**产生的状态，用于验证“绕过后也 fail closed”。
fn defensive_misconfigured_state() -> Arc<AppState> {
    Arc::new(AppState::with_auth(
        AuthState::insecure_dev().with_env(ReleaseEnv::Production),
    ))
}

fn encode_ticket(ticket: &SessionTicket) -> String {
    let json = serde_json::to_string(ticket).expect("SessionTicket 必须可序列化");
    json.as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn register_device(state: &AppState, account: AccountId, device: DeviceId) {
    let record = DeviceRecord::new(
        device,
        account,
        Platform::Windows,
        "release-test-device",
        "0.1.0",
        1,
        Vec::<String>::new(),
        rein_domain::time::Timestamp::system_now(),
    )
    .expect("测试设备字段合法");
    state
        .auth
        .register_device(record)
        .expect("首次注册必须成功");
}

async fn call_json(
    state: Arc<AppState>,
    method: &str,
    uri: &str,
    account: Option<AccountId>,
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json");
    if let Some(account) = account {
        builder = builder.header("x-rein-account", account.to_string());
    }
    let response = app(state)
        .oneshot(builder.body(Body::from(body.to_string())).unwrap())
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
// 1) production + insecure-dev → 拒绝（含“显式写 insecure-dev 也算错”）
// ---------------------------------------------------------------------------

#[test]
fn production_rejects_insecure_dev_auth_mode() {
    let config = ReleaseConfig {
        auth_mode: AuthMode::InsecureDev,
        ..production_ticket_config()
    };
    let violations = production_violations(&config);
    assert_eq!(
        violations.len(),
        1,
        "密钥合法时只应有“认证模式不是 ticket”这一条: {violations:?}"
    );
    assert!(
        matches!(
            violations.as_slice(),
            [ProductionViolation::AuthModeNotTicket {
                actual: AuthMode::InsecureDev
            }]
        ),
        "显式写 REIN_AUTH_MODE=insecure-dev 必须是错误，而不是“覆盖生产声明”: {violations:?}"
    );
}

// ---------------------------------------------------------------------------
// 2) production + 缺密钥 → 拒绝
// ---------------------------------------------------------------------------

#[test]
fn production_requires_server_secret() {
    let config = ReleaseConfig {
        secret: SecretSetting::Missing,
        ..production_ticket_config()
    };
    let violations = production_violations(&config);
    assert!(
        matches!(violations.as_slice(), [ProductionViolation::MissingSecret]),
        "缺 REIN_SERVER_SECRET 必须拒绝发布: {violations:?}"
    );
    // 提示必须带上变量名：这是部署方唯一的改正线索。
    let message = violations[0].to_string();
    assert!(
        message.contains("REIN_SERVER_SECRET"),
        "错误消息要指名变量: {message}"
    );
}

// ---------------------------------------------------------------------------
// 3) production + 密钥非十六进制 → 拒绝
// ---------------------------------------------------------------------------

#[test]
fn production_rejects_non_hex_secret() {
    for raw in ["not-hex", &"z".repeat(64), &"ab".repeat(16)] {
        let config = ReleaseConfig {
            secret: SecretSetting::from_raw(Some(raw)),
            ..production_ticket_config()
        };
        let violations = production_violations(&config);
        assert!(
            matches!(
                violations.as_slice(),
                [ProductionViolation::InvalidSecret(_)]
            ),
            "{raw:?} 不是 64 位十六进制，必须拒绝发布: {violations:?}"
        );
    }

    // 对照：合法密钥不产生任何违规项，否则上面的断言会变成“永远失败也不会被发现”。
    assert!(production_violations(&production_ticket_config()).is_empty());
}

// ---------------------------------------------------------------------------
// 4) production + REIN_ALLOW_INSECURE_BIND=1 + 非回环 → 仍然拒绝
// ---------------------------------------------------------------------------

#[test]
fn production_ignores_insecure_bind_override() {
    let config = ReleaseConfig {
        auth_mode: AuthMode::InsecureDev,
        allow_insecure_bind: true,
        ..production_ticket_config()
    };
    let violations = production_violations(&config);
    assert!(
        violations.contains(&ProductionViolation::AuthModeNotTicket {
            actual: AuthMode::InsecureDev
        }),
        "生产不允许 insecure-dev，无论覆盖开关怎么设: {violations:?}"
    );
    assert!(
        violations.contains(&ProductionViolation::InsecureBindOverride),
        "生产里设置 REIN_ALLOW_INSECURE_BIND 本身说明部署方想削弱认证，必须一起拒绝: {violations:?}"
    );

    // 绑定门槛本身也不放行：覆盖开关只在 dev 有效。
    assert!(
        matches!(
            bind_allowance(ReleaseEnv::Production, AuthMode::InsecureDev, &wildcard(), true),
            Err(AuthError::InsecureBind { addr }) if addr == wildcard()
        ),
        "REIN_ALLOW_INSECURE_BIND=1 在生产环境不生效"
    );
    // 对照：同样一条配置在 dev 下确实会被“显式覆盖”放行（否则上面那条断言没有区分力）。
    assert!(matches!(
        bind_allowance(ReleaseEnv::Dev, AuthMode::InsecureDev, &wildcard(), true),
        Ok(BindAllowance::InsecureOverride(addr)) if addr == wildcard()
    ));
}

// ---------------------------------------------------------------------------
// 5) production + REIN_DEVICE_AUTOREGISTER=1 → 拒绝
// ---------------------------------------------------------------------------

#[test]
fn production_rejects_device_autoregister() {
    let config = ReleaseConfig {
        device_autoregister: true,
        ..production_ticket_config()
    };
    let violations = production_violations(&config);
    assert!(
        matches!(
            violations.as_slice(),
            [ProductionViolation::DeviceAutoregister]
        ),
        "任意设备自助注册在生产是危险的默认，必须拒绝: {violations:?}"
    );
    let message = violations[0].to_string();
    assert!(
        message.contains("REIN_DEVICE_AUTOREGISTER"),
        "错误消息要指名变量: {message}"
    );
}

// ---------------------------------------------------------------------------
// 6) production + 合法 ticket 配置 + 非回环 → 允许
// ---------------------------------------------------------------------------

#[test]
fn production_allows_ticket_on_non_loopback() {
    let config = production_ticket_config();
    assert!(
        production_violations(&config).is_empty(),
        "合法的 ticket 配置不应有任何违规项"
    );
    for raw in ["0.0.0.0:0", "[::]:8080", "10.0.0.7:8443"] {
        let addr: SocketAddr = raw.parse().expect("合法地址");
        assert_eq!(
            bind_allowance(ReleaseEnv::Production, AuthMode::Ticket, &addr, false)
                .expect("ticket 模式有服务端可验证的身份，监听范围由部署方决定"),
            BindAllowance::Safe,
            "{raw} 应被允许"
        );
    }
}

// ---------------------------------------------------------------------------
// 7) dev 下 x-rein-account 仍可用（回归）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn dev_still_accepts_account_header() {
    let state = shared_state();
    assert_eq!(state.auth.env, ReleaseEnv::Dev);
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        Some(AccountId::new()),
        json!({ "title": "dev 仍然可用" }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::CREATED,
        "本机开发必须保持零配置可用: {body}"
    );
    assert!(body["conversation_id"].is_string());
}

// ---------------------------------------------------------------------------
// 8) production 的 AccountAuth 拒绝 x-rein-account
// ---------------------------------------------------------------------------

#[tokio::test]
async fn production_rejects_account_header() {
    let (state, _issuer) = production_state();
    // 只带自报账号、不带票据：401，且绝不能因为“有个像账号的请求头”而建会话。
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        Some(AccountId::new()),
        json!({}),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "生产下 x-rein-account 必须完全失效: {body}"
    );
    assert_eq!(body["error"], "UNAUTHORIZED");

    // 带上合法票据时账号取票据，而不是同一请求里伪造的请求头。
    let account = AccountId::new();
    let device = DeviceId::new();
    register_device(&state, account, device);
    let issuer = TicketIssuer::new(SECRET, 60_000).expect("测试密钥可用");
    let ticket = issuer
        .issue(
            account,
            device,
            "tk_release",
            rein_domain::time::Timestamp::system_now(),
        )
        .expect("签发票据");
    let uri = format!("/v1/conversations?ticket={}", encode_ticket(&ticket));
    let (status, body) = call_json(
        state.clone(),
        "POST",
        &uri,
        Some(AccountId::new()),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "合法票据必须可用: {body}");
    let conversation =
        rein_domain::ids::ConversationId::parse(body["conversation_id"].as_str().unwrap())
            .expect("合法会话 ID");
    let owner = state
        .command
        .lock()
        .unwrap()
        .ports()
        .conversation_owner(conversation);
    assert_eq!(
        owner,
        Some(account),
        "归属必须来自票据，伪造的请求头不得污染账号"
    );
}

// ---------------------------------------------------------------------------
// 8b) 防御：production + insecure-dev（启动门槛不可能产生）也不接受自报账号
// ---------------------------------------------------------------------------

#[tokio::test]
async fn production_misconfiguration_fails_closed_instead_of_trusting_header() {
    let state = defensive_misconfigured_state();
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        Some(AccountId::new()),
        json!({}),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "配置自相矛盾时必须 500，而不是把请求头当账号: {body}"
    );
    assert_eq!(body["error"], "INTERNAL_RETRYABLE");

    // WebSocket 与 WS 会话装配是同一属性的另外两条路径，必须一起 fail closed。
    let (status, _body) = get_json(state.clone(), "/v1/ws").await;
    assert_eq!(
        status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "生产下握手也不能退化成“账号来自 hello”"
    );
    let hello = rein_protocol::Hello {
        v: 1,
        device_id: DeviceId::new(),
        client_version: "0.1.0-test".to_owned(),
        protocol_version: 1,
        requested_account_id: AccountId::new(),
        known_capability_version: 7,
    };
    let error =
        new_session(&state, None, &hello).expect_err("生产下不允许用 hello 的自报账号建会话");
    assert!(
        matches!(error, AuthError::InsecureAuthInProduction),
        "会话装配必须返回明确错误，而不是悄悄建立无认证会话"
    );
}

// ---------------------------------------------------------------------------
// 9) /v1/protocol 的 env
// ---------------------------------------------------------------------------

#[tokio::test]
async fn protocol_reports_release_env() {
    let (status, body) = get_json(shared_state(), "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["env"], "dev", "默认环境必须是 dev: {body}");
    assert_eq!(body["auth_mode"], "insecure-dev");
    assert_eq!(body["features"]["ai_runs"], "not_implemented");

    let (state, _issuer) = production_state();
    let (status, body) = get_json(state, "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["env"], "production",
        "env 必须反映真实声明，不能继续谎报 dev"
    );
    assert_eq!(body["auth_mode"], "ticket");
    // 发布状态描述的是配置门槛，不是能力：AI Run 仍是 dev 回显。
    assert_eq!(
        body["features"]["ai_runs"], "not_implemented",
        "不得因为声明 production 就把未实现的能力标成可用"
    );
}

// ---------------------------------------------------------------------------
// 9b) production + insecure-dev 的 /v1/protocol 必须 500（不静默自述）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn protocol_refuses_to_advertise_impossible_production_state() {
    let (status, body) = get_json(defensive_misconfigured_state(), "/v1/protocol").await;
    assert_eq!(
        status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "不可能的生产状态不能返回 200 自述: {body}"
    );
    assert_eq!(body["error"], "INTERNAL_RETRYABLE");
    assert!(
        body.get("auth_mode").is_none(),
        "500 响应不得暴露任何认证模式字段: {body}"
    );
}

// ---------------------------------------------------------------------------
// 10) REIN_ENV 非法值 → 拒绝
// ---------------------------------------------------------------------------

#[test]
fn release_env_rejects_unknown_values() {
    for raw in ["", "prod", "Production", "DEV", "staging", "true"] {
        assert!(
            matches!(
                ReleaseEnv::parse(raw),
                Err(AuthError::UnknownReleaseEnv(ref value)) if value == raw.trim()
            ),
            "{raw:?} 必须被拒绝：静默回落 dev 会把生产部署降级成开发环境"
        );
    }
    assert_eq!(ReleaseEnv::parse("dev").expect("dev 合法"), ReleaseEnv::Dev);
    assert_eq!(
        ReleaseEnv::parse(" production ").expect("应忽略首尾空白"),
        ReleaseEnv::Production
    );
}
