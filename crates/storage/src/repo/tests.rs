//! 仓储接口的单元测试（原内联在 repo.rs 末尾，现独立成文件）。

use super::*;

#[test]
fn pending_op_state_serializes_as_snake_case() {
    let cases = [
        (PendingOpState::Pending, "\"pending\""),
        (PendingOpState::Sending, "\"sending\""),
        (PendingOpState::Accepted, "\"accepted\""),
        (PendingOpState::Rejected, "\"rejected\""),
    ];
    for (state, expected) in cases {
        assert_eq!(serde_json::to_string(&state).unwrap(), expected);
        assert_eq!(
            serde_json::from_str::<PendingOpState>(expected).unwrap(),
            state
        );
    }
}

#[test]
fn pending_op_round_trips_through_json() {
    let op = PendingOp {
        account_id: AccountId::new(),
        op_id: OpId::new(),
        stream_id: StreamId::timer(),
        kind: "timer.start".to_owned(),
        expected_revision: Some(3),
        correlation_id: Some("run_01".to_owned()),
        payload: serde_json::json!({ "expected_revision": 3 }),
        state: PendingOpState::Sending,
        created_at: Timestamp::from_millis(1_796_340_000_000),
        retry_count: 2,
        last_error: Some("timeout".to_owned()),
    };
    let json = serde_json::to_string(&op).unwrap();
    let back: PendingOp = serde_json::from_str(&json).unwrap();
    assert_eq!(back, op);
}

#[test]
fn apply_outcome_distinguishes_duplicate_and_gap() {
    assert_ne!(
        ApplyOutcome::Applied { cursor: 3 },
        ApplyOutcome::Duplicate { cursor: 3 }
    );
    assert_eq!(
        ApplyOutcome::Gap { cursor: 1, got: 3 },
        ApplyOutcome::Gap { cursor: 1, got: 3 }
    );
}

#[test]
fn message_role_round_trips_and_rejects_unknown_values() {
    for (role, text) in [
        (MessageRole::User, "user"),
        (MessageRole::Assistant, "assistant"),
        (MessageRole::System, "system"),
    ] {
        assert_eq!(role.as_str(), text);
        assert_eq!(MessageRole::parse(text).unwrap(), role);
        assert_eq!(serde_json::to_string(&role).unwrap(), format!("\"{text}\""));
    }

    // 未知角色必须失败：静默映射成 user 会把系统提示当成用户输入，污染后续上下文。
    assert!(matches!(
        MessageRole::parse("robot"),
        Err(StorageError::Corrupt(_))
    ));
    assert!(matches!(
        MessageRole::parse(""),
        Err(StorageError::Corrupt(_))
    ));
}
