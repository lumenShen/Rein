//! 设备注册表持久化、设备管理端点与日志格式的行为测试。
//!
//! 覆盖三块：
//! 1. [`rein_server::devices::DeviceStore`] 的文件语义（空表、往返、原子替换、损坏与
//!    版本不符必须报错而不是空表）；
//! 2. `/v1/devices` 与 `/v1/devices/{id}/revoke` 的账号隔离、落盘、幂等与 404 取舍，
//!    以及“撤销后同一票据握手 401”；
//! 3. `REIN_LOG_FORMAT=json` 的输出能被 `serde_json` 解析，且 `audit` 字段恒定存在。
//!
//! 为什么文件测试用临时目录而不是仓内 fixture：并发跑 `cargo test` 时任何写死的路径都
//! 会互相踩；每个用例独立目录才能让“原子替换没有残留 tmp”这类断言真正有区分力。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use rein_identity::{
    DeviceRecord, DeviceSnapshot, Platform, SNAPSHOT_VERSION, SessionTicket, TicketIssuer,
};
use rein_server::auth::{AuthMode, ProductionViolation, ReleaseConfig, ReleaseEnv, SecretSetting};
use rein_server::devices::{
    DEVICES_MEMORY_LABEL, DeviceStore, DeviceTable, DevicesFileSetting, RevokeOutcome,
    devices_source_label,
};
use rein_server::logging::{self, LogFormat, LogFormatError};
use rein_server::{AppState, AuthState, app};
use serde_json::Value;
use tower::ServiceExt;
use tracing_subscriber::EnvFilter;

/// 测试密钥：64 位十六进制来源，非全零。
const TEST_SECRET: [u8; 32] = [0x5a; 32];

fn now() -> Timestamp {
    Timestamp::from_millis(1_796_340_000_000)
}

/// 每个用例独立的临时目录，`Drop` 时清理。
///
/// 不做“目录已存在就复用”：原子替换与 tmp 残留的断言依赖“这个目录是本用例独占的”。
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let ordinal = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "rein-server-devices-{tag}-{}-{ordinal}",
            std::process::id()
        ));
        // 上一次异常退出可能留下同名目录（pid 复用）：先删再建，保证用例从空目录开始。
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("创建临时目录");
        Self { path }
    }

    fn file(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn device_record(account: AccountId, device: DeviceId, name: &str) -> DeviceRecord {
    DeviceRecord::new(
        device,
        account,
        Platform::Windows,
        name,
        "0.1.0",
        1,
        Vec::<String>::new(),
        now(),
    )
    .expect("测试设备字段合法")
}

fn snapshot_of(devices: Vec<DeviceRecord>) -> DeviceSnapshot {
    DeviceSnapshot {
        version: SNAPSHOT_VERSION,
        devices,
    }
}

/// 一张合法的生产配置（除被测字段外全部合规）。
fn production_config(devices_file: DevicesFileSetting) -> ReleaseConfig {
    ReleaseConfig {
        env: ReleaseEnv::Production,
        auth_mode: AuthMode::Ticket,
        secret: SecretSetting::from_raw(Some(&"cd".repeat(32))),
        device_autoregister: false,
        allow_insecure_bind: false,
        devices_file,
    }
}

fn encode_ticket(ticket: &SessionTicket) -> String {
    let json = serde_json::to_string(ticket).expect("SessionTicket 必须可序列化");
    json.as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

async fn call(
    state: Arc<AppState>,
    method: &str,
    uri: &str,
    account: Option<AccountId>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(account) = account {
        builder = builder.header("x-rein-account", account.to_string());
    }
    let response = app(state)
        .oneshot(builder.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, parsed)
}

async fn get_json(
    state: Arc<AppState>,
    uri: &str,
    account: Option<AccountId>,
) -> (StatusCode, Value) {
    call(state, "GET", uri, account).await
}

async fn post_json(
    state: Arc<AppState>,
    uri: &str,
    account: Option<AccountId>,
) -> (StatusCode, Value) {
    call(state, "POST", uri, account).await
}

fn register(state: &AppState, account: AccountId, device: DeviceId) {
    state
        .auth
        .register_device(device_record(account, device, "persist-device"))
        .expect("首次注册必须成功");
}

// ---------------------------------------------------------------------------
// 1) 文件不存在 → 空快照
// ---------------------------------------------------------------------------

#[test]
fn load_missing_file_returns_empty_snapshot() {
    let dir = TempDir::new("missing");
    let store = DeviceStore::new(dir.file("devices.json"));
    let snapshot = store.load().expect("文件不存在必须视为空表（首次启动）");
    assert_eq!(snapshot.version, SNAPSHOT_VERSION);
    assert!(snapshot.devices.is_empty(), "首次启动不应凭空出现设备");
    assert!(
        !store.path().exists(),
        "load 不得为了“空表”而创建文件：写动作必须是显式 save"
    );
}

// ---------------------------------------------------------------------------
// 2) save 后 load 往返一致
// ---------------------------------------------------------------------------

#[test]
fn save_then_load_round_trips() {
    let dir = TempDir::new("roundtrip");
    let store = DeviceStore::new(dir.file("devices.json"));
    let account = AccountId::new();
    let record = device_record(account, DeviceId::new(), "往返设备");
    let snapshot = snapshot_of(vec![record]);
    store.save(&snapshot).expect("保存必须成功");
    let loaded = store.load().expect("刚写完的文件必须能读回");
    assert_eq!(loaded, snapshot, "快照内容必须逐字段往返一致");
}

// ---------------------------------------------------------------------------
// 3) 原子替换：tmp 不残留
// ---------------------------------------------------------------------------

#[test]
fn save_replaces_atomically_and_leaves_no_tmp_file() {
    let dir = TempDir::new("atomic");
    let store = DeviceStore::new(dir.file("devices.json"));
    let tmp = dir.file("devices.json.tmp");
    let account = AccountId::new();

    store.save(&snapshot_of(Vec::new())).expect("首次保存");
    assert!(store.path().exists());
    assert!(!tmp.exists(), "成功路径不得留下 .tmp");

    let snapshot = snapshot_of(vec![device_record(account, DeviceId::new(), "第二次")]);
    store.save(&snapshot).expect("覆盖保存");
    assert!(!tmp.exists(), "覆盖保存后不得留下 .tmp");
    assert_eq!(store.load().expect("可读回"), snapshot);

    // 目标文件里必须是完整 JSON（rename 生效，而不是被截断成半份）。
    let raw = std::fs::read_to_string(store.path()).expect("读取快照文件");
    let parsed = DeviceSnapshot::from_json_str(&raw).expect("目标文件必须是完整快照");
    assert_eq!(parsed, snapshot);
}

// ---------------------------------------------------------------------------
// 4) 损坏 JSON → 错误（不是空表）
// ---------------------------------------------------------------------------

#[test]
fn corrupt_json_is_an_error_not_an_empty_table() {
    let dir = TempDir::new("corrupt");
    let path = dir.file("devices.json");
    std::fs::write(&path, "{ this is not json").expect("写入损坏内容");
    let store = DeviceStore::new(path.clone());

    let error = store.load().expect_err("损坏文件必须报错，不能静默当空表");
    let message = error.to_string();
    assert!(
        message.contains(&path.display().to_string()),
        "错误必须带路径，否则部署方不知道是哪个文件: {message}"
    );
    // 关键：读取失败不得修改文件（人工还有机会修复/取证）。
    assert_eq!(
        std::fs::read_to_string(&path).expect("文件仍应存在"),
        "{ this is not json"
    );

    // 截断的快照同样失败：它既不是空表，也不是可用快照。
    std::fs::write(&path, "{\"version\":1,\"devices\":[").expect("写入截断内容");
    assert!(
        store.load().is_err(),
        "截断文件必须报错：当成空表会让下一次写入覆盖掉原内容"
    );
}

// ---------------------------------------------------------------------------
// 5) 版本不符 → 错误
// ---------------------------------------------------------------------------

#[test]
fn unsupported_version_is_an_error() {
    let dir = TempDir::new("version");
    let path = dir.file("devices.json");
    std::fs::write(&path, r#"{"version":99,"devices":[]}"#).expect("写入未来版本快照");
    let store = DeviceStore::new(path);

    let error = store.load().expect_err("未知版本必须报错");
    let message = error.to_string();
    assert!(
        message.contains("99"),
        "错误要写明读到的版本号，便于判断是“降级部署”还是文件损坏: {message}"
    );
    assert!(
        message.contains("版本"),
        "错误要指出是版本问题而不是 JSON 语法问题: {message}"
    );
}

// ---------------------------------------------------------------------------
// 6) production + 未设 REIN_DEVICES_FILE → 拒绝启动（纯函数）
// ---------------------------------------------------------------------------

#[test]
fn production_requires_devices_file() {
    let violations =
        rein_server::auth::production_violations(&production_config(DevicesFileSetting::Missing));
    assert!(
        violations.contains(&ProductionViolation::DevicesFileMissing),
        "生产缺少设备快照文件必须是一条独立违规项: {violations:?}"
    );
    // 提示必须指名变量：这是部署方唯一的改正线索。
    let message = ProductionViolation::DevicesFileMissing.to_string();
    assert!(
        message.contains("REIN_DEVICES_FILE"),
        "错误消息要指名变量: {message}"
    );

    // 配了文件就不再是违规。
    let configured = production_config(DevicesFileSetting::File(PathBuf::from("devices.json")));
    assert!(
        rein_server::auth::production_violations(&configured).is_empty(),
        "合法生产配置（含设备文件）不应有任何违规项"
    );

    // dev 下不要求：本机开发不该被迫维护一个快照文件。
    let dev = ReleaseConfig {
        env: ReleaseEnv::Dev,
        ..production_config(DevicesFileSetting::Missing)
    };
    assert!(
        rein_server::auth::production_violations(&dev).is_empty(),
        "dev 下允许设备只存在内存"
    );

    // 空白路径等于未设置（不是“根目录”），否则生产会以为自己配过了。
    assert_eq!(
        DevicesFileSetting::from_raw(Some("   ")),
        DevicesFileSetting::Missing
    );
}

// ---------------------------------------------------------------------------
// 6b) dev 下加载失败必须显式失败（不静默当空表），而不是拼出一个空的 AuthState
// ---------------------------------------------------------------------------

#[test]
fn corrupt_snapshot_is_reported_when_attaching_the_store() {
    let dir = TempDir::new("attach");
    let path = dir.file("devices.json");
    std::fs::write(&path, "{}").expect("写入缺 version 的内容");
    let store = DeviceStore::new(path);

    let error = AuthState::insecure_dev()
        .with_device_store(store)
        .expect_err("快照不可用必须上报给调用方，由它决定拒绝启动还是显式降级");
    let message = error.to_string();
    assert!(
        message.contains("设备注册表无法加载"),
        "启动错误必须说清是设备表的问题: {message}"
    );
}

// ---------------------------------------------------------------------------
// 7) GET /v1/devices 只返回当前账号（跨账号隔离）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn devices_endpoint_is_scoped_to_current_account() {
    let state = Arc::new(AppState::with_auth(AuthState::insecure_dev()));
    let alice = AccountId::new();
    let bob = AccountId::new();
    let alice_device = DeviceId::new();
    let alice_other = DeviceId::new();
    let bob_device = DeviceId::new();
    register(&state, alice, alice_device);
    register(&state, alice, alice_other);
    register(&state, bob, bob_device);

    let (status, body) = get_json(state.clone(), "/v1/devices", Some(alice)).await;
    assert_eq!(status, StatusCode::OK, "合法账号必须能读自己的设备: {body}");
    let devices = body["devices"].as_array().expect("devices 必须是数组");
    assert_eq!(devices.len(), 2, "只返回 alice 自己的两台设备: {body}");
    let ids: Vec<&str> = devices
        .iter()
        .map(|device| device["device_id"].as_str().expect("device_id 是字符串"))
        .collect();
    assert!(ids.contains(&alice_device.to_string().as_str()));
    assert!(ids.contains(&alice_other.to_string().as_str()));
    assert!(
        !ids.contains(&bob_device.to_string().as_str()),
        "绝不能把别的账号的设备列出来: {body}"
    );
    // 字段形状：客户端按这些字段渲染设备列表。
    let first = &devices[0];
    assert_eq!(first["platform"], "windows");
    assert_eq!(first["app_version"], "0.1.0");
    assert_eq!(first["protocol_version"], 1);
    assert!(first["capabilities"].is_array());
    assert!(first["last_seen_at"].is_i64());
    assert!(
        first["revoked_at"].is_null(),
        "未撤销设备的 revoked_at 必须是 null"
    );

    // bob 只看到自己的那一台。
    let (status, body) = get_json(state, "/v1/devices", Some(bob)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["devices"].as_array().expect("数组").len(), 1);
}

// ---------------------------------------------------------------------------
// 8) 撤销成功且落盘（重新 load 可见 revoked_at）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn revoke_persists_to_the_snapshot_file() {
    let dir = TempDir::new("revoke");
    let store = DeviceStore::new(dir.file("devices.json"));
    let auth = AuthState::insecure_dev()
        .with_device_store(store.clone())
        .expect("空快照必须能加载");
    let state = Arc::new(AppState::with_auth(auth));
    let account = AccountId::new();
    let device = DeviceId::new();
    register(&state, account, device);
    assert!(
        store.path().exists(),
        "配置了快照文件后，注册就必须写回（否则重启即丢）"
    );

    let uri = format!("/v1/devices/{device}/revoke");
    let (status, body) = post_json(state, &uri, Some(account)).await;
    assert_eq!(status, StatusCode::OK, "撤销必须成功: {body}");
    assert_eq!(body["revoked"], true);
    assert_eq!(body["device_id"], device.to_string());
    assert!(
        body.get("already").is_none(),
        "首次撤销不是幂等重复，不应带 already 字段: {body}"
    );
    // 既有 WS 会话不会被强制断开（本轮不做），响应必须把这件事说清楚。
    assert_eq!(body["already_connected"], true);
    assert_eq!(body["disconnected"], false);

    // 落盘验证：从磁盘重新加载（不是读内存）。
    let on_disk = store.load().expect("撤销后文件必须仍可读");
    let record = on_disk
        .devices
        .iter()
        .find(|record| record.device_id == device)
        .expect("设备必须仍在快照里（撤销不删除记录）");
    assert!(record.revoked_at.is_some(), "revoked_at 必须已落盘");
}

// ---------------------------------------------------------------------------
// 9) 撤销别人的设备 → 404，且原设备未变
// ---------------------------------------------------------------------------

#[tokio::test]
async fn revoking_another_accounts_device_is_not_found_and_leaves_it_untouched() {
    let dir = TempDir::new("cross-account");
    let store = DeviceStore::new(dir.file("devices.json"));
    let state = Arc::new(AppState::with_auth(
        AuthState::insecure_dev()
            .with_device_store(store.clone())
            .expect("空快照必须能加载"),
    ));
    let owner = AccountId::new();
    let attacker = AccountId::new();
    let device = DeviceId::new();
    register(&state, owner, device);

    let uri = format!("/v1/devices/{device}/revoke");
    let (status, body) = post_json(state.clone(), &uri, Some(attacker)).await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "撤销别人的设备必须 404（403 会确认“这台设备存在”）: {body}"
    );
    assert_eq!(body["error"], "DEVICE_REVOKED");
    // 消息里不能回显“这台设备属于别人”这类存在性信息。
    let message = body["message"].as_str().expect("message 是字符串");
    assert!(
        !message.contains("账号") || message.contains("不属于当前账号"),
        "消息只能表达“这个账号下没有这台设备”: {message}"
    );

    // 原设备必须完好：未撤销、仍在 owner 名下。
    let (status, listed) = get_json(state, "/v1/devices", Some(owner)).await;
    assert_eq!(status, StatusCode::OK);
    let devices = listed["devices"].as_array().expect("数组");
    assert_eq!(devices.len(), 1);
    assert!(devices[0]["revoked_at"].is_null(), "越权撤销不得改动设备");
    let on_disk = store.load().expect("读回快照");
    assert!(
        on_disk
            .devices
            .iter()
            .all(|record| record.revoked_at.is_none()),
        "磁盘上也不得有撤销痕迹"
    );
}

// ---------------------------------------------------------------------------
// 10) 重复撤销 → 幂等
// ---------------------------------------------------------------------------

#[tokio::test]
async fn revoke_is_idempotent_and_keeps_the_first_revoked_at() {
    let dir = TempDir::new("idempotent");
    let store = DeviceStore::new(dir.file("devices.json"));
    let state = Arc::new(AppState::with_auth(
        AuthState::insecure_dev()
            .with_device_store(store.clone())
            .expect("空快照必须能加载"),
    ));
    let account = AccountId::new();
    let device = DeviceId::new();
    register(&state, account, device);
    let uri = format!("/v1/devices/{device}/revoke");

    let (status, first) = post_json(state.clone(), &uri, Some(account)).await;
    assert_eq!(status, StatusCode::OK);
    let first_at = first["revoked_at"].as_i64().expect("revoked_at 是毫秒整数");

    let (status, second) = post_json(state.clone(), &uri, Some(account)).await;
    assert_eq!(status, StatusCode::OK, "重复撤销必须成功（幂等）: {second}");
    assert_eq!(second["revoked"], true);
    assert_eq!(second["already"], true, "重复撤销要标出 already: {second}");
    assert_eq!(
        second["revoked_at"].as_i64(),
        Some(first_at),
        "幂等重复不得覆盖首次撤销时刻（审计要的是真正生效的时间）"
    );

    let on_disk = store.load().expect("读回快照");
    let record = on_disk
        .devices
        .iter()
        .find(|record| record.device_id == device)
        .expect("设备仍在快照里");
    assert_eq!(record.revoked_at.map(Timestamp::as_millis), Some(first_at));
}

// ---------------------------------------------------------------------------
// 11) 撤销后同一票据握手 401
// ---------------------------------------------------------------------------

#[tokio::test]
async fn revoked_device_cannot_handshake_with_the_same_ticket() {
    let dir = TempDir::new("ticket-revoked");
    let store = DeviceStore::new(dir.file("devices.json"));
    let issuer = TicketIssuer::new(TEST_SECRET, 60_000).expect("测试密钥可用");
    let auth = AuthState::ticket(issuer.clone(), false)
        .with_device_store(store)
        .expect("空快照必须能加载");
    let state = Arc::new(AppState::with_auth(auth));
    let account = AccountId::new();
    let device = DeviceId::new();
    register(&state, account, device);

    let ticket = issuer
        .issue(account, device, "tk_revoke", Timestamp::system_now())
        .expect("签发票据");
    let encoded = encode_ticket(&ticket);
    // 撤销之前：同一票据必须能通过验签（否则下面的 401 不能说明任何问题）。
    assert!(
        state
            .auth
            .verify_ticket(&encoded, Timestamp::system_now())
            .is_ok(),
        "测试前提：撤销前票据有效"
    );

    let uri = format!("/v1/devices/{device}/revoke?ticket={encoded}");
    let (status, body) = post_json(state.clone(), &uri, None).await;
    assert_eq!(status, StatusCode::OK, "票据模式下用票据撤销: {body}");
    assert_eq!(body["revoked"], true);

    // 撤销之后：同一张票据的新连接必须被拒（握手阶段 401，连接根本不会建立）。
    let ws_uri = format!("/v1/ws?ticket={encoded}");
    let (status, body) = get_json(state.clone(), &ws_uri, None).await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "设备撤销后新连接必须被拒: {body}"
    );
    assert_eq!(body["error"], "UNAUTHORIZED");
    // 直接走验签入口也必须是“设备已撤销”，而不是账号/签名问题。
    let error = state
        .auth
        .verify_ticket(&encoded, Timestamp::system_now())
        .expect_err("撤销后票据必须失效");
    assert!(
        error.to_string().contains("撤销") || error.to_string().contains("不存在"),
        "失败原因必须指向设备状态: {error}"
    );
}

// ---------------------------------------------------------------------------
// 12) REIN_LOG_FORMAT：非法值拒绝启动
// ---------------------------------------------------------------------------

#[test]
fn invalid_log_format_is_rejected() {
    assert_eq!(LogFormat::parse(None).expect("未设置"), LogFormat::Text);
    assert_eq!(LogFormat::parse(Some("")).expect("空值"), LogFormat::Text);
    assert_eq!(
        LogFormat::parse(Some(" text ")).expect("允许首尾空白"),
        LogFormat::Text
    );
    assert_eq!(
        LogFormat::parse(Some("json")).expect("json"),
        LogFormat::Json
    );

    for raw in ["JSON", "Json", "yaml", "jsonl", "jsn"] {
        let error: LogFormatError = LogFormat::parse(Some(raw)).expect_err("非法值必须拒绝");
        assert!(
            error.to_string().contains("REIN_LOG_FORMAT"),
            "拒绝原因要指名变量: {error}"
        );
        assert!(error.detail().contains(raw), "原因要回显实际取值: {error}");
    }
}

// ---------------------------------------------------------------------------
// 12b) json 格式：日志行可被 serde_json 解析，且 audit 字段恒定存在
// ---------------------------------------------------------------------------

/// 把日志字节攒进共享缓冲的 `io::Write`（用 `Arc<Mutex<_>>` 让测试线程能读回）。
#[derive(Clone)]
struct CaptureSink(Arc<Mutex<Vec<u8>>>);

impl io::Write for CaptureSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut sink = self.0.lock().expect("捕获缓冲锁不可中毒");
        sink.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn json_log_lines_are_parseable_and_carry_audit() {
    let buffer = Arc::new(Mutex::new(Vec::new()));
    let sink = CaptureSink(buffer.clone());
    let subscriber = logging::json_subscriber(move || sink.clone(), EnvFilter::new("trace"));

    tracing::subscriber::with_default(subscriber, || {
        tracing::warn!(
            audit = true,
            reason = "device_revoked",
            account_id = "acc_test",
            attempt = 2u64,
            "设备已撤销（审计）"
        );
        tracing::info!("普通日志，没有 audit 字段");
    });

    let captured = {
        let sink = buffer.lock().expect("捕获缓冲锁不可中毒");
        String::from_utf8(sink.clone()).expect("日志必须是 UTF-8")
    };
    let lines: Vec<&str> = captured
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    assert_eq!(lines.len(), 2, "两条事件必须各占一行: {captured:?}");

    // 审计行：必须能被同一个管道解析，且字段类型正确（不是字符串化的 "true"）。
    let audit: Value = serde_json::from_str(lines[0]).expect("审计日志行必须是合法 JSON");
    assert_eq!(audit["audit"], true);
    assert_eq!(audit["reason"], "device_revoked");
    assert_eq!(audit["account_id"], "acc_test");
    assert_eq!(audit["attempt"], 2);
    assert_eq!(audit["message"], "设备已撤销（审计）");
    assert_eq!(audit["level"], "WARN");
    assert!(audit["timestamp"].is_string(), "必须带时间戳: {audit}");
    assert!(audit["target"].is_string(), "必须带 target: {audit}");

    // 普通行：audit 字段恒存在且为 false（下游不需要靠“字段缺失”推断语义）。
    let plain: Value = serde_json::from_str(lines[1]).expect("普通日志行必须是合法 JSON");
    assert_eq!(plain["audit"], false);
    assert_eq!(plain["message"], "普通日志，没有 audit 字段");
}

// ---------------------------------------------------------------------------
// 13) 内存模式与文件模式在启动摘要里必须可区分
// ---------------------------------------------------------------------------

#[test]
fn devices_source_label_distinguishes_memory_from_file() {
    assert_eq!(
        devices_source_label(&DevicesFileSetting::Missing),
        DEVICES_MEMORY_LABEL
    );
    assert_eq!(
        devices_source_label(&DevicesFileSetting::File(PathBuf::from(
            "data/devices.json"
        ))),
        "data/devices.json"
    );

    let state = AuthState::insecure_dev();
    assert_eq!(state.devices_source(), DEVICES_MEMORY_LABEL);
    assert!(!state.devices_load_failed(), "内存模式没有“加载失败”这一说");
}

// ---------------------------------------------------------------------------
// 14) 撤销一个形状非法的设备 ID → 400（不是 404，也不碰任何状态）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn revoke_rejects_malformed_device_id() {
    let state = Arc::new(AppState::with_auth(AuthState::insecure_dev()));
    let account = AccountId::new();
    let (status, body) = post_json(state, "/v1/devices/not-a-device/revoke", Some(account)).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "形状错误必须 400，让调用方去修请求: {body}"
    );
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
}

// ---------------------------------------------------------------------------
// 15) 设备表的落盘与安装语义（不经过 HTTP 的纯逻辑）
// ---------------------------------------------------------------------------

#[test]
fn device_table_persists_and_reinstalls_snapshots() {
    let dir = TempDir::new("table");
    let store = DeviceStore::new(dir.file("devices.json"));
    let account = AccountId::new();
    let device = DeviceId::new();
    let stranger = AccountId::new();
    let other_device = DeviceId::new();

    let mut table = DeviceTable::new(Some(store.clone()));
    table
        .register(device_record(account, device, "table-device"))
        .expect("注册并落盘");
    table
        .register(device_record(stranger, other_device, "别人的设备"))
        .expect("注册");
    assert!(store.path().exists());
    assert_eq!(table.list(account).len(), 1);

    // 撤销通过表接口：首次返回 Revoked，随后同一调用变成 AlreadyRevoked。
    assert!(matches!(
        table.revoke(account, device, now()).expect("撤销"),
        RevokeOutcome::Revoked(_)
    ));
    assert!(matches!(
        table.revoke(account, device, now()).expect("重复撤销"),
        RevokeOutcome::AlreadyRevoked(_)
    ));
    // 别人的设备与“根本不存在”必须是同一个结果（HTTP 层据此统一回 404）。
    assert_eq!(
        table
            .revoke(account, other_device, now())
            .expect("跨账号查询"),
        RevokeOutcome::NotFound,
        "别人的设备必须与“不存在”返回同一个结果"
    );
    assert_eq!(
        table
            .revoke(account, DeviceId::new(), now())
            .expect("不存在的设备"),
        RevokeOutcome::NotFound
    );
    // 快照覆盖整表：两个账号的设备都在，否则重启会丢别的账号。
    assert_eq!(table.snapshot().devices.len(), 2);

    // 新表从磁盘重建：撤销状态必须保留（install 不得把已撤销改回未撤销）。
    let snapshot = store.load().expect("读回快照");
    assert_eq!(snapshot.devices.len(), 2);
    let mut rebuilt = DeviceTable::new(Some(store));
    let report = rebuilt.install(&snapshot);
    assert_eq!(report.installed, 2);
    let reinstalled = rebuilt.list(account);
    assert_eq!(reinstalled.len(), 1);
    assert!(reinstalled[0].is_revoked(), "重建后必须仍是已撤销");
}
