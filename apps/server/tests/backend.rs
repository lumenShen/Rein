//! 写路径后端的装配测试：内存 ↔ SQLite 的等价性、重启后的状态保持与启动配置门槛。
//!
//! 这些用例存在的理由（也是它们与 `http.rs` 的分工）：
//!
//! - `http.rs` 固定的是**网关行为**（帧、ACK、补发、扇出），默认后端是内存；
//! - 这里固定的是**装配层**：同一组命令打到两种后端必须得到同一套 `(cursor, has_more,
//!   事件字段)`；SQLite 后端在**进程重启**之后必须还能回答同样的 `seq`、幂等结果、
//!   revision 与会话归属；`production` 不允许选中“重启即丢”的后端。
//!
//! “重启”用「把 `Arc<AppState>` 丢掉、再对同一个数据库文件新建一个 `AppState`」表达：
//! 连接、内存状态与进程内会话全部丢弃，只剩文件里的内容——这正是进程崩溃重启后
//! 服务端能看到的东西。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{
    AckStatus, ChannelKind, ClientFrame, Command, ErrorCode, Hello, ServerFrame, Subscribe,
    Subscription,
};
use rein_server::auth::ProductionViolation;
use rein_server::store_config::{
    ServerStoreConfig, ServerStoreConfigError, server_store_violations,
};
use rein_server::{
    AppState, AuthState, ReleaseEnv, ReplayGap, ReplayPage, ReplayResult, WriteRateLimit, app,
    handle_client_frame, new_session, shared_state,
};
use serde_json::{Value, json};
use tower::ServiceExt;

fn now() -> Timestamp {
    Timestamp::from_millis(1_796_400_000_000)
}

/// 测试用临时目录；`Drop` 时整棵删除（SQLite 的 `-wal` / `-shm` 也一并清掉）。
///
/// 不引第三方 tempfile：只需要“同一进程内唯一 + 结束时清理”，`process::id` 加自增序号
/// 已经足够，而且路径会写进断言消息，出问题时能直接看到是哪一个。
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = format!(
            "rein-server-store-test-{tag}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&path).expect("创建临时目录");
        Self { path }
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

/// 用 SQLite 后端构造共享状态（等价于 `REIN_SERVER_STORE=sqlite:<dir>/store.db` 的启动路径）。
fn sqlite_state(dir: &TempDir) -> Arc<AppState> {
    let config = ServerStoreConfig::Sqlite { path: dir.db() };
    let backend = config.open_backend().expect("打开并迁移 SQLite 后端");
    Arc::new(AppState::with_backend(
        AuthState::insecure_dev(),
        WriteRateLimit::standard(),
        backend,
    ))
}

fn hello_frame(account: AccountId, device: DeviceId) -> Hello {
    Hello {
        v: 1,
        device_id: device,
        client_version: "0.1.0-store-test".to_owned(),
        protocol_version: 1,
        requested_account_id: account,
        known_capability_version: 7,
    }
}

/// 已完成 `hello` 的会话（与 `http.rs` 的同名辅助一致）。
async fn bound_session(
    state: &Arc<AppState>,
    account: AccountId,
    device: DeviceId,
) -> rein_server::Session {
    let hello = hello_frame(account, device);
    let mut session = new_session(state, None, &hello).expect("insecure-dev 模式必然建立会话");
    let frames = handle_client_frame(state, &mut session, ClientFrame::Hello(hello), now()).await;
    assert!(
        matches!(frames.as_slice(), [ServerFrame::Welcome(_)]),
        "hello 必须建立会话，实际: {frames:?}"
    );
    session
}

/// 显式指定 `op_id` 与 `expected_revision` 的命令帧：跨后端对照需要同一份“客户端意图”。
fn command_frame(
    stream: &StreamId,
    kind: &str,
    op_id: OpId,
    expected_revision: Option<u64>,
    payload: Value,
) -> ClientFrame {
    ClientFrame::Command(Command {
        v: 1,
        op_id,
        stream_id: stream.clone(),
        kind: kind.to_owned(),
        expected_revision,
        correlation_id: None,
        payload,
    })
}

/// 提交一条命令并返回唯一的 ACK 帧（非 ACK 帧视为测试失败）。
async fn submit(
    state: &Arc<AppState>,
    session: &mut rein_server::Session,
    frame: ClientFrame,
) -> rein_protocol::Ack {
    let frames = handle_client_frame(state, session, frame, now()).await;
    match frames.as_slice() {
        [ServerFrame::Ack(ack)] => ack.clone(),
        other => panic!("命令必须只返回 ACK，实际: {other:?}"),
    }
}

async fn get_json(state: Arc<AppState>, uri: &str) -> (StatusCode, Value) {
    let response = app(state)
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

/// `POST /v1/conversations`（`insecure-dev`：账号来自 `x-rein-account`）。
async fn create_conversation(state: &Arc<AppState>, account: AccountId) -> String {
    let response = app(Arc::clone(state))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/conversations")
                .header("content-type", "application/json")
                .header("x-rein-account", account.to_string())
                .body(Body::from(json!({ "title": "重启用例" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CREATED, "建会话必须成功");
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    body["conversation_id"]
        .as_str()
        .expect("响应必须带 conversation_id")
        .to_owned()
}

fn replay_of(
    state: &Arc<AppState>,
    account: AccountId,
    stream: &StreamId,
    after_seq: u64,
    limit: usize,
) -> ReplayResult {
    state
        .with_backend_mut(|backend| backend.replay_page(account, stream, after_seq, limit))
        .expect("补发不应失败")
}

/// 1) 默认配置是 `memory`，`/v1/protocol` 如实自述。
#[tokio::test]
async fn default_config_is_memory_and_protocol_reports_it() {
    assert_eq!(
        ServerStoreConfig::parse(None).expect("未设置是合法默认"),
        ServerStoreConfig::Memory
    );
    assert_eq!(
        ServerStoreConfig::parse(Some("")).expect("空串按默认处理"),
        ServerStoreConfig::Memory
    );
    assert_eq!(
        ServerStoreConfig::parse(Some(" memory ")).expect("两侧空白被忽略"),
        ServerStoreConfig::Memory
    );

    let (status, body) = get_json(shared_state(), "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["server_store"], "memory");
    assert_eq!(body["features"]["persistence"], "in-memory");
}

/// 2) `sqlite:<path>` 启动后，`/v1/protocol` 自述 `sqlite`，摘要取自真实配置。
#[tokio::test]
async fn sqlite_config_is_reported_by_protocol() {
    let dir = TempDir::new("protocol");
    let config = ServerStoreConfig::Sqlite { path: dir.db() };
    assert!(config.is_persistent());
    let summary = config.summary();
    assert!(
        summary.starts_with("sqlite:") && summary.ends_with("store.db"),
        "启动摘要必须带真实路径: {summary}"
    );

    let state = sqlite_state(&dir);
    assert_eq!(state.server_store(), "sqlite");
    let (status, body) = get_json(Arc::clone(&state), "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["server_store"], "sqlite");
    assert_eq!(
        body["features"]["persistence"], "sqlite",
        "自述必须反映真实后端，不能不说或说错"
    );
}

/// 3) 跨进程重启：序号与补发内容都从文件里恢复。
#[tokio::test]
async fn sqlite_keeps_last_seq_and_replay_across_restart() {
    let dir = TempDir::new("restart");
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::agenda(account);
    let op_ids: Vec<OpId> = (0..2).map(|_| OpId::new()).collect();

    {
        let state = sqlite_state(&dir);
        let mut writer = bound_session(&state, account, device).await;
        for (index, op_id) in op_ids.iter().enumerate() {
            let ack = submit(
                &state,
                &mut writer,
                command_frame(
                    &stream,
                    "agenda.item_upserted",
                    *op_id,
                    None,
                    json!({ "n": index, "title": "restart" }),
                ),
            )
            .await;
            assert_eq!(ack.status, AckStatus::Accepted);
            assert_eq!(ack.seq, Some(index as u64 + 1));
        }
        let last_seq = state
            .with_backend_mut(|backend| backend.last_seq(account, &stream))
            .expect("读高水位");
        assert_eq!(last_seq, 2);
    } // <- 这里丢掉整个 `AppState`：连接、会话与进程内状态全部消失，只剩文件。

    let state = sqlite_state(&dir);
    let last_seq = state
        .with_backend_mut(|backend| backend.last_seq(account, &stream))
        .expect("重启后读高水位");
    assert_eq!(last_seq, 2, "重启后序号必须从文件恢复，而不是从 0 重来");

    match replay_of(&state, account, &stream, 0, 10) {
        ReplayResult::Events(ReplayPage {
            events,
            cursor,
            has_more,
        }) => {
            assert_eq!(cursor, 2);
            assert!(!has_more);
            let seqs: Vec<u64> = events.iter().map(|event| event.seq).collect();
            assert_eq!(seqs, vec![1, 2], "补发必须按 seq 连续");
            assert_eq!(events[0].payload["n"], 0);
            assert_eq!(events[1].payload["n"], 1);
        }
        other => panic!("重启后应能增量补发，实际: {other:?}"),
    }
}

/// 4) 同一组命令分别打到内存与 SQLite：补发结果的每个字段必须相等。
///
/// 这是“同一 seq 不能有两种形状”的护栏：只要一边改了 `cursor` / `has_more` 的推导，
/// 或把“未知流的空增量”与“未知流快照要求”混成一个，这里立刻失败。
#[tokio::test]
async fn memory_and_sqlite_replay_pages_match_field_by_field() {
    let dir = TempDir::new("compare");
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::agenda(account);
    let op_ids: Vec<OpId> = (0..3).map(|_| OpId::new()).collect();

    let memory = shared_state();
    let sqlite = sqlite_state(&dir);

    for state in [&memory, &sqlite] {
        let mut writer = bound_session(state, account, device).await;
        for (index, op_id) in op_ids.iter().enumerate() {
            let ack = submit(
                state,
                &mut writer,
                command_frame(
                    &stream,
                    "agenda.item_upserted",
                    *op_id,
                    None,
                    json!({ "n": index, "title": "compare" }),
                ),
            )
            .await;
            assert_eq!(ack.status, AckStatus::Accepted);
        }
    }

    // 已建立的流：从 0 开始、追平、中间页、被单页截断、以及 cursor 超过高水位。
    for (after, limit) in [(0u64, 1usize), (0, 10), (1, 10), (2, 10), (3, 10), (9, 10)] {
        let from_memory = replay_of(&memory, account, &stream, after, limit);
        let from_sqlite = replay_of(&sqlite, account, &stream, after, limit);
        assert_eq!(
            from_memory, from_sqlite,
            "after={after} limit={limit}：两种后端的补发结果必须逐字段相等"
        );
    }

    // 分页边界必须两边一致：limit=1 时 cursor 只前进一格且 has_more 为真。
    match replay_of(&memory, account, &stream, 0, 1) {
        ReplayResult::Events(page) => {
            assert_eq!(page.cursor, 1);
            assert!(page.has_more, "还有两条未补发");
        }
        other => panic!("应返回一页增量，实际: {other:?}"),
    }

    // 未知流：cursor 0 是“空增量”，cursor > 0 才是“本地状态不可信”。
    // 两种后端必须给出**同一个**判别，否则“空增量”与“未知流”会被混成一个。
    let unknown = StreamId::agenda(AccountId::new());
    for after in [0u64, 3] {
        let from_memory = replay_of(&memory, account, &unknown, after, 10);
        let from_sqlite = replay_of(&sqlite, account, &unknown, after, 10);
        assert_eq!(from_memory, from_sqlite, "未知流 after={after} 必须一致");
    }
    match replay_of(&sqlite, account, &unknown, 0, 10) {
        ReplayResult::Events(page) => {
            assert!(page.events.is_empty());
            assert_eq!(page.cursor, 0);
            assert!(!page.has_more);
        }
        other => panic!("未知流 + cursor 0 必须是空增量，实际: {other:?}"),
    }
    match replay_of(&sqlite, account, &unknown, 3, 10) {
        ReplayResult::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 0);
            assert_eq!(reason, ReplayGap::UnknownStream);
        }
        other => panic!("未知流 + cursor>0 必须要求快照，实际: {other:?}"),
    }

    // cursor 超过高水位：两边都必须要求重新同步，并回服务端高水位。
    match replay_of(&sqlite, account, &stream, 9, 10) {
        ReplayResult::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 3, "回的是服务端高水位");
            assert_eq!(reason, ReplayGap::WindowExceeded);
        }
        other => panic!("cursor 越过高水位必须要求快照，实际: {other:?}"),
    }
}

/// 5) SQLite 模式下幂等命中跨重启：重发同一 `op_id` 返回 `Duplicate` 与首次 seq。
#[tokio::test]
async fn sqlite_idempotency_hit_survives_restart() {
    let dir = TempDir::new("idempotent");
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::agenda(account);
    let op_id = OpId::new();
    let payload = json!({ "title": "幂等跨重启" });

    let first_seq = {
        let state = sqlite_state(&dir);
        let mut writer = bound_session(&state, account, device).await;
        let ack = submit(
            &state,
            &mut writer,
            command_frame(
                &stream,
                "agenda.item_upserted",
                op_id,
                None,
                payload.clone(),
            ),
        )
        .await;
        assert_eq!(ack.status, AckStatus::Accepted);
        ack.seq.expect("首次接受必须带 seq")
    };
    assert_eq!(first_seq, 1);

    // 重启后重发**完全相同**的命令（同一 op_id、同一载荷、同一 expected_revision）。
    let state = sqlite_state(&dir);
    let mut writer = bound_session(&state, account, device).await;
    let ack = submit(
        &state,
        &mut writer,
        command_frame(
            &stream,
            "agenda.item_upserted",
            op_id,
            None,
            payload.clone(),
        ),
    )
    .await;
    assert_eq!(
        ack.status,
        AckStatus::Duplicate,
        "重启后同一 op_id 必须命中首次记录，而不是再执行一次"
    );
    assert_eq!(ack.seq, Some(first_seq), "重复 ACK 必须回首次 seq");
    assert!(
        ack.event.is_some(),
        "重复 ACK 必须带首次权威事件（ACK 丢包后靠它恢复本地状态）"
    );
    // 没有新占号：高水位仍是 1。
    assert_eq!(
        state
            .with_backend_mut(|backend| backend.last_seq(account, &stream))
            .expect("读高水位"),
        1
    );

    // 同一 op_id 换载荷是协议错误，不是“再执行一次”。
    let frames = handle_client_frame(
        &state,
        &mut writer,
        command_frame(
            &stream,
            "agenda.item_upserted",
            op_id,
            None,
            json!({ "title": "改过的载荷" }),
        ),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Error(error)] => assert_eq!(error.code, ErrorCode::DuplicateOp),
        other => panic!("同 op_id 异载荷必须报 DUPLICATE_OP，实际: {other:?}"),
    }
}

/// 6) SQLite 模式下 revision 跨重启保持：`expected_revision` 仍按已存 revision 校验。
#[tokio::test]
async fn sqlite_revision_survives_restart() {
    let dir = TempDir::new("revision");
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::agenda(account);

    {
        let state = sqlite_state(&dir);
        let mut writer = bound_session(&state, account, device).await;
        for revision in 1..=2u64 {
            let ack = submit(
                &state,
                &mut writer,
                command_frame(
                    &stream,
                    "agenda.item_upserted",
                    OpId::new(),
                    Some(revision - 1),
                    json!({ "n": revision }),
                ),
            )
            .await;
            assert_eq!(ack.status, AckStatus::Accepted);
            // ACK 里的 `revision` 是“读取到的当前 revision + 1”；首次写入时流还没有
            // revision 记录，因此是 `None`（与内存后端一致，`CommandService` 的语义）。
            let expected = (revision > 1).then_some(revision);
            assert_eq!(
                ack.revision, expected,
                "第 {revision} 次写入的 ACK revision"
            );
        }
    }

    let state = sqlite_state(&dir);
    assert_eq!(
        state
            .with_backend_mut(|backend| backend.current_revision(account, &stream))
            .expect("读 revision"),
        Some(2),
        "重启后 revision 必须从文件恢复"
    );

    let mut writer = bound_session(&state, account, device).await;
    // 用过期 revision 提交：必须冲突（而不是被当成首次写入放行）。
    let frames = handle_client_frame(
        &state,
        &mut writer,
        command_frame(
            &stream,
            "agenda.item_upserted",
            OpId::new(),
            Some(1),
            json!({ "n": 3 }),
        ),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Error(error)] => assert_eq!(error.code, ErrorCode::RevisionConflict),
        other => panic!("过期 expected_revision 必须冲突，实际: {other:?}"),
    }

    // 用已存 revision 提交：接受，并推进到 3。
    let ack = submit(
        &state,
        &mut writer,
        command_frame(
            &stream,
            "agenda.item_upserted",
            OpId::new(),
            Some(2),
            json!({ "n": 3 }),
        ),
    )
    .await;
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.revision, Some(3));
}

/// 7) SQLite 模式下会话归属跨重启：同账号写 `conv:` 仍被接受，别账号仍被拒。
#[tokio::test]
async fn sqlite_conversation_ownership_survives_restart() {
    let dir = TempDir::new("ownership");
    let owner = AccountId::new();
    let other = AccountId::new();
    let device = DeviceId::new();

    let conversation = {
        let state = sqlite_state(&dir);
        let raw = create_conversation(&state, owner).await;
        let conversation = rein_domain::ids::ConversationId::parse(&raw).expect("合法会话 ID");
        assert_eq!(
            state.with_backend_mut(|backend| backend.conversation_owner(conversation)),
            Some(owner)
        );
        conversation
    }; // <- 丢掉进程：归属只剩数据库里的那一行。

    let state = sqlite_state(&dir);
    assert_eq!(
        state.with_backend_mut(|backend| backend.conversation_owner(conversation)),
        Some(owner),
        "重启后归属必须从 conversations 表恢复"
    );

    let stream = StreamId::conversation(conversation);
    let mut writer = bound_session(&state, owner, device).await;
    let ack = submit(
        &state,
        &mut writer,
        command_frame(
            &stream,
            "message.created",
            OpId::new(),
            None,
            json!({ "text": "重启后仍可写" }),
        ),
    )
    .await;
    assert_eq!(
        ack.status,
        AckStatus::Accepted,
        "同一账号重启后写 conv: 必须仍被接受"
    );
    assert_eq!(ack.seq, Some(1));

    // 另一个账号仍然被拒：归属没有因为重启而“变成无主”。
    let mut foreign = bound_session(&state, other, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut foreign,
        command_frame(
            &stream,
            "message.created",
            OpId::new(),
            None,
            json!({ "text": "串号" }),
        ),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Error(error)] => assert_eq!(error.code, ErrorCode::AccountMismatch),
        other => panic!("重启后跨账号写仍必须拒绝，实际: {other:?}"),
    }
}

/// 8) `production` + `memory` → 拒绝启动（纯函数，不读环境变量）。
#[tokio::test]
async fn production_rejects_non_persistent_store() {
    let memory = ServerStoreConfig::parse(Some("memory")).expect("memory 合法");
    let violations = server_store_violations(ReleaseEnv::Production, &memory);
    assert_eq!(violations.len(), 1);
    assert!(
        matches!(
            &violations[0],
            ProductionViolation::ServerStoreNotPersistent { actual } if actual == "memory"
        ),
        "必须报 ServerStoreNotPersistent，实际: {violations:?}"
    );

    let error = memory
        .validate_for_env(ReleaseEnv::Production)
        .expect_err("production + memory 必须拒绝启动");
    assert!(matches!(error, ServerStoreConfigError::Production(_)));
    assert!(
        error.to_string().contains("sqlite:<path>"),
        "拒绝消息必须给出改正动作: {error}"
    );

    // dev 不受影响：本机开发用内存后端是刻意的。
    assert!(memory.validate_for_env(ReleaseEnv::Dev).is_ok());
    assert!(
        server_store_violations(ReleaseEnv::Dev, &memory).is_empty(),
        "dev 下不应有任何发布不变式"
    );

    // 默认（未设置）同样不能在 production 下通过。
    assert!(
        ServerStoreConfig::parse(None)
            .expect("默认值合法")
            .validate_for_env(ReleaseEnv::Production)
            .is_err()
    );

    // sqlite 是唯一允许的发布形态。
    let sqlite = ServerStoreConfig::parse(Some("sqlite:rein.db")).expect("sqlite 合法");
    assert!(sqlite.validate_for_env(ReleaseEnv::Production).is_ok());
    assert!(server_store_violations(ReleaseEnv::Production, &sqlite).is_empty());
}

/// 9) `sqlite:` 后为空 → 拒绝启动（不回落内存、也不打开临时库）。
#[tokio::test]
async fn sqlite_with_empty_path_is_rejected() {
    for raw in ["sqlite:", "sqlite:   "] {
        let error = ServerStoreConfig::parse(Some(raw)).expect_err("空路径必须被拒绝");
        assert_eq!(error, ServerStoreConfigError::EmptyPath, "raw={raw:?}");
        assert!(
            error.to_string().contains("sqlite:"),
            "拒绝消息必须指出是哪个变量写错了: {error}"
        );
    }
}

/// 10) 未知前缀 → 拒绝启动并列出可接受值。
#[tokio::test]
async fn unknown_store_scheme_is_rejected_with_acceptable_values() {
    let error = ServerStoreConfig::parse(Some("postgres://localhost/rein"))
        .expect_err("未知前缀必须被拒绝");
    match &error {
        ServerStoreConfigError::UnknownScheme { raw } => {
            assert_eq!(raw, "postgres://localhost/rein");
        }
        other => panic!("应报 UnknownScheme，实际: {other:?}"),
    }
    let message = error.to_string();
    assert!(message.contains("memory"), "必须列出 memory: {message}");
    assert!(
        message.contains("sqlite:<path>"),
        "必须列出 sqlite:<path>: {message}"
    );
    // 不做静默降级：`memory` 是被拒绝的前缀，不会被当成默认值。
    assert!(ServerStoreConfig::parse(Some("Memory")).is_err());
}

/// 11) SQLite 的 outbox 是真实可消费的：入队、计数、取出后计数归零。
#[tokio::test]
async fn sqlite_outbox_drains_written_events() {
    let dir = TempDir::new("outbox");
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let state = sqlite_state(&dir);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    for index in 0..2 {
        let ack = submit(
            &state,
            &mut writer,
            command_frame(
                &stream,
                "agenda.item_upserted",
                OpId::new(),
                None,
                json!({ "n": index }),
            ),
        )
        .await;
        assert_eq!(ack.status, AckStatus::Accepted);
    }

    let pending = state
        .with_backend_mut(|backend| backend.outbox_len())
        .expect("读 outbox 长度");
    assert_eq!(pending, 2, "两条已接受的事件都必须入队");

    let drained = state
        .with_backend_mut(|backend| backend.drain_outbox(10))
        .expect("取出 outbox");
    assert_eq!(drained.len(), 2);
    assert_eq!(drained[0].seq, 1);
    assert_eq!(drained[1].seq, 2);
    assert_eq!(
        state
            .with_backend_mut(|backend| backend.outbox_len())
            .expect("读 outbox 长度"),
        0,
        "取出后计数必须归零（不能重复投递）"
    );
}

/// 12) SQLite 后端没有快照表：`snapshot_for` 恒为 `None`（fail closed），
/// 而 `trim_stream` / `record_snapshot` 显式报“不支持”，绝不假装成功。
#[tokio::test]
async fn sqlite_reports_missing_maintenance_capabilities_instead_of_pretending() {
    let dir = TempDir::new("capabilities");
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let state = sqlite_state(&dir);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    let ack = submit(
        &state,
        &mut writer,
        command_frame(
            &stream,
            "agenda.item_upserted",
            OpId::new(),
            None,
            json!({ "title": "x" }),
        ),
    )
    .await;
    assert_eq!(ack.status, AckStatus::Accepted);

    let snapshot = state
        .with_backend_mut(|backend| backend.snapshot_for(account, &stream))
        .expect("查询快照不会失败");
    assert!(
        snapshot.is_none(),
        "SQLite 后端没有快照表，必须如实返回 None"
    );

    let retained = state
        .with_backend_mut(|backend| backend.retained_from_seq(account, &stream))
        .expect("读保留水位");
    assert_eq!(retained, 1, "未实现裁剪时 retained_from 恒为 1");

    let trim = state.with_backend_mut(|backend| {
        backend.trim_stream(
            account,
            &stream,
            rein_server_sync::RetentionPolicy::new(1, 86_400_000),
            now(),
        )
    });
    assert!(trim.is_err(), "未实现裁剪必须报错，不能返回 Ok(0)");

    let record = state.with_backend_mut(|backend| {
        backend.record_snapshot(rein_server_sync::StreamSnapshot::new(
            account,
            stream.clone(),
            1,
            json!({ "status": "idle" }),
            now(),
        ))
    });
    assert!(record.is_err(), "没有快照表时写快照必须报错");
}

/// 13) SQLite 模式下订阅补发走的是同一套网关路径：落后 cursor 收到全部事件 + ready。
#[tokio::test]
async fn sqlite_subscription_replays_history_after_restart() {
    let dir = TempDir::new("subscribe");
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let device = DeviceId::new();

    {
        let state = sqlite_state(&dir);
        let mut writer = bound_session(&state, account, device).await;
        for index in 0..2 {
            submit(
                &state,
                &mut writer,
                command_frame(
                    &stream,
                    "agenda.item_upserted",
                    OpId::new(),
                    None,
                    json!({ "n": index }),
                ),
            )
            .await;
        }
    }

    let state = sqlite_state(&dir);
    let mut reader = bound_session(&state, account, device).await;
    let frames = handle_client_frame(
        &state,
        &mut reader,
        ClientFrame::Subscribe(Subscribe {
            v: 1,
            request_id: "sub_sqlite".to_owned(),
            subscriptions: vec![Subscription {
                channel: stream.clone(),
                kind: ChannelKind::Log,
                cursor: Some(0),
                revision: None,
            }],
        }),
        now(),
    )
    .await;
    match frames.as_slice() {
        [
            ServerFrame::Event(first),
            ServerFrame::Event(second),
            ServerFrame::SubscriptionReady(ready),
        ] => {
            assert_eq!(first.seq, 1);
            assert_eq!(second.seq, 2);
            assert_eq!(
                ready.cursor, 2,
                "ready 必须携带补发到的位置（重启后不能是 0）"
            );
            assert_eq!(
                ready.state,
                rein_protocol::ReadyState::Ready,
                "补齐历史后必须回 ready"
            );
        }
        other => panic!("重启后订阅应先补发历史再 ready，实际: {other:?}"),
    }
}
