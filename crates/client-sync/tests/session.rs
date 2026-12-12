//! 连接状态机的集成测试（规范 4.3 / 4.5）。
//!
//! 只通过公开接口观察：阶段、订阅集合、重连延迟与恢复帧；
//! 状态机不做 I/O，因此这些用例不需要 socket 或时钟替身。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_client_sync::{SyncError, SyncPhase, SyncSession};
use rein_domain::ids::StreamId;
use rein_protocol::{ChannelKind, PROTOCOL_VERSION, StreamCursor, Subscription};

const BASE_MS: u64 = 500;
const MAX_MS: u64 = 30_000;

fn subscription(channel: &str, cursor: Option<u64>) -> Subscription {
    Subscription {
        channel: StreamId::parse(channel).unwrap(),
        kind: ChannelKind::Log,
        cursor,
        revision: None,
    }
}

fn cursor(channel: &str, cursor: u64) -> StreamCursor {
    StreamCursor {
        stream_id: StreamId::parse(channel).unwrap(),
        cursor,
    }
}

#[test]
fn happy_path_walks_every_phase_in_order() {
    let mut session = SyncSession::new();
    assert_eq!(session.phase(), SyncPhase::Disconnected);

    session.begin_connect().unwrap();
    assert_eq!(session.phase(), SyncPhase::Connecting);

    session.on_socket_open().unwrap();
    assert_eq!(session.phase(), SyncPhase::Handshaking);

    session.on_welcome().unwrap();
    assert_eq!(session.phase(), SyncPhase::Subscribing);

    session.on_subscriptions_ready().unwrap();
    assert_eq!(session.phase(), SyncPhase::Ready);
    assert_eq!(SyncPhase::Ready.as_str(), "ready");
    assert_eq!(SyncPhase::Ready.to_string(), "ready");
}

#[test]
fn illegal_transition_reports_from_and_keeps_state() {
    let mut session = SyncSession::new();
    // 未握手就收到 Welcome：状态不变、错误说明 from/to。
    let error = session.on_welcome().unwrap_err();
    assert_eq!(
        error,
        SyncError::InvalidTransition {
            from: "disconnected",
            to: "subscribing",
        }
    );
    assert_eq!(session.phase(), SyncPhase::Disconnected);

    // 重复发起连接同样非法：已有连接在推进中。
    session.begin_connect().unwrap();
    assert_eq!(
        session.begin_connect().unwrap_err(),
        SyncError::InvalidTransition {
            from: "connecting",
            to: "connecting",
        }
    );
    assert_eq!(session.phase(), SyncPhase::Connecting);
}

#[test]
fn failure_backs_off_within_bounds_and_ready_resets_attempt() {
    let mut session = SyncSession::new();
    session.begin_connect().unwrap();

    for (index, entropy) in [0_u64, 1, 499, 500, 999, u64::MAX].into_iter().enumerate() {
        let delay = session.on_failure(entropy);
        assert_eq!(session.phase(), SyncPhase::Backoff);
        assert_eq!(session.attempt(), u32::try_from(index).unwrap() + 1);
        assert!(
            (BASE_MS..=MAX_MS).contains(&delay),
            "退避延迟必须在 [{BASE_MS}, {MAX_MS}] 内，实际 {delay}"
        );
    }

    // 退避后重连成功：attempt 与退避器都回到基准档。
    session.begin_connect().unwrap();
    session.on_socket_open().unwrap();
    session.on_welcome().unwrap();
    session.on_subscriptions_ready().unwrap();
    assert_eq!(session.phase(), SyncPhase::Ready);
    assert_eq!(session.attempt(), 0);

    // 归零后第一次失败重新从基准档开始（entropy=0 时抖动被下界夹回 base）。
    assert_eq!(session.on_failure(0), BASE_MS);
}

#[test]
fn resume_frame_defaults_missing_cursor_to_zero() {
    let mut session = SyncSession::new();
    session.set_subscriptions(vec![
        subscription("agenda:acc_one", None),
        subscription("timer:main", Some(7)),
    ]);

    let frame = session.resume_frame();
    assert_eq!(frame.v, PROTOCOL_VERSION);
    assert_eq!(
        frame.cursors,
        vec![cursor("agenda:acc_one", 0), cursor("timer:main", 7)]
    );
    assert_eq!(session.subscriptions().len(), 2);
}

#[test]
fn close_is_terminal_and_blocks_reconnect() {
    let mut session = SyncSession::new();
    session.begin_connect().unwrap();
    session.close();
    assert_eq!(session.phase(), SyncPhase::Closed);

    assert_eq!(
        session.begin_connect().unwrap_err(),
        SyncError::InvalidTransition {
            from: "closed",
            to: "connecting",
        }
    );
    // 关闭后不再安排重连。
    assert_eq!(session.on_failure(999), 0);
    assert_eq!(session.phase(), SyncPhase::Closed);
    // 重复关闭是幂等的。
    session.close();
    assert_eq!(session.phase(), SyncPhase::Closed);
}

#[test]
fn resync_required_returns_to_subscribing_and_keeps_subscriptions() {
    let mut session = SyncSession::new();
    session.set_subscriptions(vec![subscription("timer:main", Some(3))]);
    session.begin_connect().unwrap();
    session.on_socket_open().unwrap();
    session.on_welcome().unwrap();
    session.on_subscriptions_ready().unwrap();

    session.on_resync_required().unwrap();
    assert_eq!(session.phase(), SyncPhase::Subscribing);
    assert_eq!(session.subscriptions().len(), 1);
    assert_eq!(
        session.resume_frame().cursors,
        vec![cursor("timer:main", 3)]
    );

    // 重新订阅就绪后仍是同一个 Ready 状态。
    session.on_subscriptions_ready().unwrap();
    assert_eq!(session.phase(), SyncPhase::Ready);

    session.close();
    assert_eq!(
        session.on_resync_required().unwrap_err(),
        SyncError::InvalidTransition {
            from: "closed",
            to: "subscribing",
        }
    );
}

#[test]
fn resync_required_ready_state_stays_subscribing_and_keeps_backoff() {
    use rein_protocol::ReadyState;

    let mut session = SyncSession::new();
    session.begin_connect().unwrap();
    session.on_socket_open().unwrap();
    session.on_welcome().unwrap();

    // 服务端连发 resync_required + subscription_ready(state=resync_required)。
    session.on_resync_required().unwrap();
    session
        .on_subscriptions_ready_with_state(ReadyState::ResyncRequired)
        .unwrap();

    assert_eq!(
        session.phase(),
        SyncPhase::Subscribing,
        "要求重新同步时不能落回 Ready，否则接线层会以为已经追上"
    );

    // 显式 ready 才进入实时模式。
    session
        .on_subscriptions_ready_with_state(ReadyState::Ready)
        .unwrap();
    assert_eq!(session.phase(), SyncPhase::Ready);
}
