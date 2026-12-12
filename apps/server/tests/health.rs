//! 存活/就绪分离（`/healthz` vs `/readyz`）与日志落盘（`REIN_LOG_SINK`）的测试。
//!
//! 为什么日志测试放在这里：本次改动允许新增的测试文件只有 `tls.rs` 与 `health.rs`，
//! 而“审计日志必须真的写进文件”与就绪探测是同一批运维关注点（探针与日志都必须在
//! 故障时仍然可信），因此合在这一个文件里，并用注释分段。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_server::logging::{self, LogFormat, LogSink, LogSinkError};
use rein_server::{AppState, AuthState, Backend, TlsMode, WriteRateLimit, app, health};
use rein_server_store::ServerStore;
use serde_json::Value;
use tower::ServiceExt;
use tracing_subscriber::EnvFilter;

/// 测试用临时目录；`Drop` 时整棵删除（SQLite 的 `-wal` / `-shm` 也一并清掉）。
///
/// 与 `backend.rs` / `devices.rs` 的同名辅助一致：不引第三方 tempfile，只需要“同一进程内
/// 唯一 + 结束时清理”。
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = format!(
            "rein-server-health-test-{tag}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&path).expect("创建临时目录");
        Self { path }
    }

    fn file(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }

    fn db(&self) -> PathBuf {
        self.path.join("store.db")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // 清理失败不影响断言结论；临时目录留给系统回收。
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// 用 SQLite 后端构造共享状态；`migrate=false` 用来构造“库开着、但 schema 还没就绪”的状态。
fn sqlite_state(dir: &TempDir, migrate: bool) -> Arc<AppState> {
    sqlite_state_at(dir.db(), migrate)
}

fn sqlite_state_at(path: PathBuf, migrate: bool) -> Arc<AppState> {
    let store = ServerStore::open(path).expect("打开 SQLite 库");
    if migrate {
        store.migrate().expect("执行迁移");
    }
    Arc::new(AppState::with_backend(
        AuthState::insecure_dev(),
        WriteRateLimit::standard(),
        Backend::sqlite(store),
    ))
}

async fn get_response(state: Arc<AppState>, uri: &str) -> (StatusCode, String) {
    let response = app(state)
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        String::from_utf8(bytes.to_vec()).expect("响应体必须是 UTF-8"),
    )
}

async fn get_json(state: Arc<AppState>, uri: &str) -> (StatusCode, Value) {
    let (status, text) = get_response(state, uri).await;
    let parsed = if text.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&text).expect("响应体必须是合法 JSON")
    };
    (status, parsed)
}

// ---------------------------------------------------------------------------
// 1) /healthz 恒 200：与后端状态无关（包括“库还没就绪”的实例）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn healthz_stays_alive_regardless_of_store_state() {
    let dir = TempDir::new("healthz");
    for (label, state) in [
        ("memory", rein_server::shared_state()),
        ("sqlite", sqlite_state(&dir, true)),
        // 另一个库文件：同一个文件被迁移过之后就不再是“未迁移”状态了。
        (
            "sqlite-unmigrated",
            sqlite_state_at(dir.file("unmigrated.db"), false),
        ),
    ] {
        let (status, body) = get_json(state, "/healthz").await;
        assert_eq!(
            status,
            StatusCode::OK,
            "{label}: 存活探测不做存储判定（否则一次磁盘抖动会变成重启风暴）: {body}"
        );
        assert_eq!(body["status"], "ok");
        assert_eq!(body["service"], "rein-server");
        assert!(body["uptime_ms"].is_u64(), "uptime_ms 必须存在: {body}");
    }
}

// ---------------------------------------------------------------------------
// 2) /readyz 内存后端 → 200，checks.store == "ok"
// ---------------------------------------------------------------------------

#[tokio::test]
async fn readyz_memory_backend_is_ready() {
    let (status, body) = get_json(rein_server::shared_state(), "/readyz").await;
    assert_eq!(status, StatusCode::OK, "内存后端没有可失败的读: {body}");
    assert_eq!(body["ready"], true);
    assert_eq!(body["server_store"], "memory");
    assert_eq!(
        body["checks"]["store"], "ok",
        "即便恒 ok 也必须返回完整结构（统一探针）: {body}"
    );
}

// ---------------------------------------------------------------------------
// 3) /readyz SQLite 后端（已迁移）→ 200 且自述 sqlite
// ---------------------------------------------------------------------------

#[tokio::test]
async fn readyz_sqlite_backend_is_ready() {
    let dir = TempDir::new("ready-sqlite");
    let (status, body) = get_json(sqlite_state(&dir, true), "/readyz").await;
    assert_eq!(status, StatusCode::OK, "已迁移的库必须就绪: {body}");
    assert_eq!(body["ready"], true);
    assert_eq!(body["server_store"], "sqlite");
    assert_eq!(body["checks"]["store"], "ok");
}

// ---------------------------------------------------------------------------
// 4) /readyz 后端探测失败 → 503（且不回原因）
// ---------------------------------------------------------------------------

#[tokio::test]
async fn readyz_fails_with_503_when_store_is_not_usable() {
    let dir = TempDir::new("ready-broken");
    // 库文件开着但没迁移：读 `PRAGMA user_version` 得到 0，与程序支持的版本不符。
    // 这是**真实**的“后端不可用”状态，不需要在 `Backend` 上加任何测试后门。
    let (status, text) = get_response(sqlite_state(&dir, false), "/readyz").await;
    assert_eq!(
        status,
        StatusCode::SERVICE_UNAVAILABLE,
        "库不可用时必须 503，负载均衡据此摘流量: {text}"
    );
    let body: Value = serde_json::from_str(&text).expect("响应体必须是合法 JSON");
    assert_eq!(body["ready"], false);
    assert_eq!(body["server_store"], "sqlite");
    assert_eq!(body["checks"]["store"], "error");
    assert!(
        !text.contains("schema_version") && !text.contains("user_version"),
        "失败原因（含 SQL/表名）不得出现在未认证的探针响应里: {text}"
    );
    assert!(
        !text.contains("store.db"),
        "库文件路径不得出现在响应里: {text}"
    );
}

// ---------------------------------------------------------------------------
// 5) 探测结论：详细原因只给日志，响应体只给 ok/error
// ---------------------------------------------------------------------------

#[tokio::test]
async fn probe_detail_never_reaches_the_response_body() {
    let dir = TempDir::new("probe-detail");
    let db = dir.db();
    let secret = db.display().to_string();
    let report = health::probe_with("sqlite", || {
        Err(format!(
            "StoreError: 打开 {secret} 失败（SELECT last_seq FROM streams）"
        ))
    });
    assert!(!report.is_ready());
    assert_eq!(report.server_store(), "sqlite");
    let detail = report.detail().expect("失败必须保留原因给日志");
    assert!(
        detail.contains(&secret),
        "日志里必须能看到真实路径（这正是排障需要的信息）: {detail}"
    );

    let response = report.response();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let text = String::from_utf8(bytes.to_vec()).expect("响应体必须是 UTF-8");
    assert!(!text.contains(&secret), "路径不得进响应体: {text}");
    assert!(!text.contains("SELECT"), "SQL 不得进响应体: {text}");
    let body: Value = serde_json::from_str(&text).expect("响应体必须是合法 JSON");
    let object = body.as_object().expect("响应体必须是对象");
    let keys: Vec<&str> = object.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        vec!["checks", "ready", "server_store"],
        "响应体只允许有 ready/server_store/checks 三个字段: {text}"
    );
    assert_eq!(body["checks"]["store"], "error");
}

// ---------------------------------------------------------------------------
// 6) 探测函数本身：内存后端恒 ready，SQLite 走真实读
// ---------------------------------------------------------------------------

#[tokio::test]
async fn probe_reads_the_real_backend() {
    let memory = health::probe(&Backend::memory());
    assert!(memory.is_ready());
    assert_eq!(memory.server_store(), "memory");
    assert!(memory.detail().is_none());

    let dir = TempDir::new("probe-real");
    let migrated = sqlite_state(&dir, true);
    assert!(
        health::probe_state(&migrated).is_ready(),
        "已迁移的库必须就绪"
    );
    let unmigrated = sqlite_state_at(dir.file("unmigrated.db"), false);
    let report = health::probe_state(&unmigrated);
    assert!(!report.is_ready(), "未迁移的库不是就绪状态");
    assert!(
        report
            .detail()
            .is_some_and(|detail| detail.contains("schema_version")),
        "原因必须指出是哪一层读错了: {:?}",
        report.detail()
    );
}

// ---------------------------------------------------------------------------
// 7) REIN_LOG_SINK 解析：stdout 默认 / file:<path> / 非法值与空路径
// ---------------------------------------------------------------------------

#[test]
fn log_sink_parses_stdout_and_file() {
    assert_eq!(
        LogSink::parse(None).expect("未设置是默认值"),
        LogSink::Stdout
    );
    assert_eq!(
        LogSink::parse(Some(" stdout ")).expect("显式 stdout"),
        LogSink::Stdout
    );
    // 空变量按“未设置”处理（与 REIN_LOG_FORMAT / REIN_SERVER_STORE 一致，不是安全开关）。
    assert_eq!(
        LogSink::parse(Some("")).expect("空值取默认"),
        LogSink::Stdout
    );

    let dir = TempDir::new("sink-parse");
    let path = dir.file("server.log");
    let raw = format!("file:{}", path.display());
    match LogSink::parse(Some(&raw)).expect("file:<path> 合法") {
        LogSink::File(parsed) => assert_eq!(parsed, path),
        other => panic!("应解析为文件目标: {other:?}"),
    }
}

#[test]
fn log_sink_rejects_invalid_values_and_empty_path() {
    let error = LogSink::parse(Some("file:")).expect_err("空路径必须拒绝");
    assert!(matches!(error, LogSinkError::EmptyPath), "{error:?}");
    let message = error.to_string();
    assert!(message.contains("REIN_LOG_SINK"), "要指名变量: {message}");
    assert!(
        message.contains("拒绝启动"),
        "要让部署方知道这是启动门槛: {message}"
    );

    for raw in ["syslog", "File:out.log", "stderr"] {
        let error = LogSink::parse(Some(raw)).expect_err("未知取值必须拒绝");
        assert!(matches!(error, LogSinkError::Unknown { .. }), "{error:?}");
        let message = error.to_string();
        assert!(
            message.contains("stdout") && message.contains("file:<path>"),
            "要列出可接受值: {message}"
        );
    }
}

// ---------------------------------------------------------------------------
// 8) 打不开的日志文件 → 拒绝启动（启动期唯一的打开动作）
// ---------------------------------------------------------------------------

#[test]
fn log_sink_refuses_to_start_when_file_cannot_be_opened() {
    let dir = TempDir::new("sink-open");
    let missing = dir.file("no-such-dir").join("server.log");
    let sink = LogSink::File(missing.clone());
    let error = logging::open_sink(&sink).expect_err("父目录不存在时必须失败");
    let message = error.to_string();
    assert!(
        message.contains(&missing.display().to_string()),
        "消息要指出哪个文件打不开: {message}"
    );
    assert!(
        message.contains("拒绝启动"),
        "落盘失败必须在启动期暴露: {message}"
    );
}

// ---------------------------------------------------------------------------
// 9) file:<tmp> 下的 JSON 日志：审计字段真的落进文件，且是追加写
// ---------------------------------------------------------------------------

#[test]
fn file_sink_appends_json_audit_lines() {
    let dir = TempDir::new("sink-json");
    let path = dir.file("server.log");
    let sink = LogSink::File(path.clone());

    let output = logging::open_sink(&sink).expect("日志文件必须能打开");
    let subscriber = logging::subscriber_for(LogFormat::Json, output, EnvFilter::new("info"));
    tracing::subscriber::with_default(subscriber, || {
        tracing::warn!(
            audit = true,
            reason = "device_revoked",
            account_id = "acc_test",
            "设备已撤销（审计）"
        );
    });

    let raw = std::fs::read_to_string(&path).expect("日志必须已经写进文件");
    let line = raw
        .lines()
        .find(|line| !line.trim().is_empty())
        .expect("必须至少有一行日志");
    let parsed: Value = serde_json::from_str(line).expect("落盘内容必须是合法 JSON 行");
    assert_eq!(
        parsed["audit"], true,
        "审计字段不能因为换目标而丢失: {raw:?}"
    );
    assert_eq!(parsed["reason"], "device_revoked");
    assert_eq!(parsed["account_id"], "acc_test");
    assert_eq!(parsed["message"], "设备已撤销（审计）");

    // 再打开一次同一路径并写一条：必须是**追加**（重启不得抹掉已有审计记录）。
    let output = logging::open_sink(&sink).expect("再次打开");
    let subscriber = logging::subscriber_for(LogFormat::Json, output, EnvFilter::new("info"));
    tracing::subscriber::with_default(subscriber, || {
        tracing::info!("第二次启动的一条普通日志");
    });
    let raw = std::fs::read_to_string(&path).expect("读取追加后的日志");
    let lines: Vec<&str> = raw.lines().filter(|line| !line.trim().is_empty()).collect();
    assert_eq!(
        lines.len(),
        2,
        "append 不得截断已有日志（审计证据不能因重启丢失）: {raw:?}"
    );
}

// ---------------------------------------------------------------------------
// 10) 文本格式同样能落盘（REIN_LOG_SINK 与 REIN_LOG_FORMAT 正交）
// ---------------------------------------------------------------------------

#[test]
fn text_format_also_lands_in_the_file() {
    let dir = TempDir::new("sink-text");
    let path = dir.file("server.log");
    let sink = LogSink::File(path.clone());
    let output = logging::open_sink(&sink).expect("日志文件必须能打开");
    let subscriber = logging::subscriber_for(LogFormat::Text, output, EnvFilter::new("info"));
    tracing::subscriber::with_default(subscriber, || {
        tracing::info!(tls_mode = TlsMode::TerminatedByProxy.as_str(), "启动摘要");
    });
    let raw = std::fs::read_to_string(&path).expect("日志必须已经写进文件");
    assert!(
        raw.contains("启动摘要"),
        "text 格式也必须真的写进文件: {raw:?}"
    );
    assert!(
        serde_json::from_str::<Value>(raw.lines().next().unwrap_or_default()).is_err(),
        "text 格式不应是 JSON 行（两种格式必须仍是两套输出）: {raw:?}"
    );
}
