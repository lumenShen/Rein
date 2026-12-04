//! 智能体核心集成测试：Run 状态机、审批令牌与长记忆可见性。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_agent_core::AgentError;
use rein_agent_core::approval::{ApprovalGrant, digest_parameters};
use rein_agent_core::memory::{
    MemoryItem, MemoryKind, MemorySensitivity, MemorySource, MemoryStatus,
};
use rein_agent_core::run::{RunRecord, RunStatus};
use rein_domain::ids::{AccountId, ConversationId, DeviceId, RunId};
use rein_domain::time::Timestamp;
use serde_json::{Value, json};

fn at(millis: i64) -> Timestamp {
    Timestamp::from_millis(millis)
}

fn new_run() -> RunRecord {
    RunRecord::new(RunId::new(), ConversationId::new(), at(1_000))
}

fn new_grant(account: AccountId, device: DeviceId, now: Timestamp) -> ApprovalGrant {
    ApprovalGrant {
        grant_id: "grant_1".to_owned(),
        account_id: account,
        device_id: device,
        action_hash: "windows.app.launch".to_owned(),
        parameters_digest: digest_parameters(&json!({ "app": "notepad" })),
        approved_by: account,
        expires_at: now.checked_add_millis(60_000).expect("时间戳不应溢出"),
        used_at: None,
    }
}

fn memory_for(account: AccountId) -> MemoryItem {
    MemoryItem {
        memory_id: "mem_1".to_owned(),
        account_id: account,
        kind: MemoryKind::Semantic,
        scope: "plugin:rein.timetable".to_owned(),
        content: "每周三第 3-4 节上数据结构".to_owned(),
        source: MemorySource::UserExplicit,
        source_refs: vec!["msg_1".to_owned()],
        confidence: 0.9,
        sensitivity: MemorySensitivity::Normal,
        created_at: at(1_767_546_000_000),
        updated_at: at(1_767_546_000_000),
        expires_at: None,
        revision: 1,
        status: MemoryStatus::Active,
    }
}

#[test]
fn run_moves_through_full_path_and_keeps_timestamps() {
    let mut run = new_run();
    assert_eq!(run.status, RunStatus::Queued);
    assert_eq!(run.attempt, 1);
    assert!(run.started_at.is_none());
    assert!(run.ended_at.is_none());
    assert!(!run.is_terminal());

    run.transition(RunStatus::Running, at(2_000)).unwrap();
    assert_eq!(run.status, RunStatus::Running);
    assert_eq!(run.started_at, Some(at(2_000)));
    assert!(run.ended_at.is_none());

    run.transition(RunStatus::Completed, at(3_000)).unwrap();
    assert_eq!(run.status, RunStatus::Completed);
    assert_eq!(run.started_at, Some(at(2_000)));
    assert_eq!(run.ended_at, Some(at(3_000)));
    assert!(run.is_terminal());
    assert!(run.error.is_none());
}

#[test]
fn run_terminal_is_immutable_but_idempotent() {
    let mut run = new_run();
    run.transition(RunStatus::Running, at(2_000)).unwrap();
    run.transition(RunStatus::Completed, at(3_000)).unwrap();

    for next in [
        RunStatus::Running,
        RunStatus::Failed,
        RunStatus::Interrupted,
        RunStatus::Cancelled,
    ] {
        assert_eq!(
            run.transition(next, at(4_000)),
            Err(AgentError::TerminalImmutable {
                status: "completed"
            })
        );
    }
    assert_eq!(run.status, RunStatus::Completed);
    assert_eq!(run.ended_at, Some(at(3_000)), "终态时间戳不能被覆盖");

    // 同一终态重复写入是幂等成功，不改变已有时间戳。
    run.transition(RunStatus::Completed, at(5_000)).unwrap();
    assert_eq!(run.ended_at, Some(at(3_000)));
}

#[test]
fn run_rejects_invalid_transitions() {
    let mut run = new_run();
    assert_eq!(
        run.transition(RunStatus::Completed, at(2_000)),
        Err(AgentError::InvalidTransition {
            from: "queued",
            to: "completed"
        })
    );
    assert_eq!(
        run.transition(RunStatus::Interrupted, at(2_000)),
        Err(AgentError::InvalidTransition {
            from: "queued",
            to: "interrupted"
        })
    );

    run.transition(RunStatus::Running, at(2_000)).unwrap();
    for next in [RunStatus::Queued, RunStatus::Running] {
        assert_eq!(
            run.transition(next, at(3_000)),
            Err(AgentError::InvalidTransition {
                from: "running",
                to: next.as_str()
            })
        );
    }

    // 已有的 started_at 在进入 running 时保留（例如进程恢复后回填）。
    let mut recovered = new_run();
    recovered.started_at = Some(at(1_500));
    recovered.transition(RunStatus::Running, at(2_000)).unwrap();
    assert_eq!(recovered.started_at, Some(at(1_500)));
}

#[test]
fn run_failure_interrupt_and_cancel_paths() {
    // queued → failed 使用便捷方法，error 由 fail 写入。
    let mut failed = new_run();
    failed.fail("模型供应商不可用", at(2_000)).unwrap();
    assert_eq!(failed.status, RunStatus::Failed);
    assert!(failed.started_at.is_none());
    assert_eq!(failed.ended_at, Some(at(2_000)));
    assert_eq!(failed.error.as_deref(), Some("模型供应商不可用"));
    // 重复失败保持幂等，不覆盖首次错误。
    failed.fail("另一个错误", at(3_000)).unwrap();
    assert_eq!(failed.error.as_deref(), Some("模型供应商不可用"));
    assert_eq!(failed.ended_at, Some(at(2_000)));

    // running → interrupted：error 由调用方设置，不得伪装成完成。
    let mut interrupted = new_run();
    interrupted
        .transition(RunStatus::Running, at(2_000))
        .unwrap();
    interrupted
        .transition(RunStatus::Interrupted, at(3_000))
        .unwrap();
    interrupted.error = Some("模型断流".to_owned());
    assert_eq!(interrupted.status, RunStatus::Interrupted);
    assert_eq!(interrupted.ended_at, Some(at(3_000)));
    assert_eq!(interrupted.error.as_deref(), Some("模型断流"));
    // failed 不能改成 interrupted 或 completed。
    assert_eq!(
        failed.transition(RunStatus::Interrupted, at(3_000)),
        Err(AgentError::TerminalImmutable { status: "failed" })
    );

    // 取消在 queued 与 running 都允许，且重复取消幂等。
    let mut cancelled = new_run();
    cancelled
        .transition(RunStatus::Cancelled, at(2_000))
        .unwrap();
    cancelled
        .transition(RunStatus::Cancelled, at(3_000))
        .unwrap();
    assert_eq!(cancelled.status, RunStatus::Cancelled);
    assert_eq!(cancelled.ended_at, Some(at(2_000)));

    let mut cancelled_running = new_run();
    cancelled_running
        .transition(RunStatus::Running, at(2_000))
        .unwrap();
    cancelled_running
        .transition(RunStatus::Cancelled, at(3_000))
        .unwrap();
    assert_eq!(cancelled_running.status, RunStatus::Cancelled);
}

#[test]
fn run_status_serializes_as_snake_case() {
    let cases = [
        (RunStatus::Queued, "queued"),
        (RunStatus::Running, "running"),
        (RunStatus::Completed, "completed"),
        (RunStatus::Failed, "failed"),
        (RunStatus::Interrupted, "interrupted"),
        (RunStatus::Cancelled, "cancelled"),
    ];
    for (status, text) in cases {
        assert_eq!(status.as_str(), text);
        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            format!("\"{text}\"")
        );
        assert_eq!(
            serde_json::from_str::<RunStatus>(&format!("\"{text}\"")).unwrap(),
            status
        );
    }
    assert!(!RunStatus::Queued.is_terminal());
    assert!(!RunStatus::Running.is_terminal());
    for status in [
        RunStatus::Completed,
        RunStatus::Failed,
        RunStatus::Interrupted,
        RunStatus::Cancelled,
    ] {
        assert!(status.is_terminal());
    }
}

#[test]
fn approval_verifies_all_bindings() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let device = DeviceId::new();
    let other_device = DeviceId::new();
    let now = at(1_000_000);
    let grant = new_grant(account, device, now);
    let digest = grant.parameters_digest.clone();

    assert!(!grant.is_expired(now));
    assert!(grant.is_expired(grant.expires_at), "到期时刻即不可用");
    grant
        .verify(account, now, device, "windows.app.launch", &digest)
        .unwrap();

    // 账号不符：令牌属于账号 A，不能拿到账号 B 执行。
    assert_eq!(
        grant.verify(other_account, now, device, "windows.app.launch", &digest),
        Err(AgentError::ApprovalAccountMismatch)
    );
    assert_eq!(
        grant.verify(
            other_account,
            grant.expires_at,
            other_device,
            "shell.exec",
            "bad"
        ),
        Err(AgentError::ApprovalAccountMismatch),
        "账号检查优先于过期/设备/动作/摘要"
    );

    // 过期
    assert_eq!(
        grant.verify(
            account,
            grant.expires_at,
            device,
            "windows.app.launch",
            &digest
        ),
        Err(AgentError::ApprovalExpired)
    );

    // 已用
    let mut used = grant.clone();
    used.used_at = Some(now);
    assert_eq!(
        used.verify(account, now, device, "windows.app.launch", &digest),
        Err(AgentError::ApprovalAlreadyUsed)
    );

    // 设备不符：允许“在这台设备打开记事本”不能扩展到另一台设备。
    assert_eq!(
        grant.verify(account, now, other_device, "windows.app.launch", &digest),
        Err(AgentError::ApprovalDeviceMismatch)
    );

    // 动作不符：不能把打开记事本扩展成任意 shell。
    assert_eq!(
        grant.verify(account, now, device, "shell.exec", &digest),
        Err(AgentError::ApprovalActionMismatch)
    );

    // 摘要不符：同名动作不同参数同样拒绝。
    let other_digest = digest_parameters(&json!({ "app": "cmd" }));
    assert_eq!(
        grant.verify(account, now, device, "windows.app.launch", &other_digest),
        Err(AgentError::ApprovalDigestMismatch)
    );
}

#[test]
fn approval_is_bound_to_account() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let device = DeviceId::new();
    let now = at(1_000_000);
    let mut grant = new_grant(account, device, now);
    let digest = grant.parameters_digest.clone();

    // 账号不符拒绝，且校验失败不得消耗令牌。
    assert_eq!(
        grant.consume(other_account, now, device, "windows.app.launch", &digest),
        Err(AgentError::ApprovalAccountMismatch)
    );
    assert!(grant.used_at.is_none(), "账号不符时不得消耗令牌");

    // 同账号正常通过；消费后二次使用失败。
    grant
        .consume(account, now, device, "windows.app.launch", &digest)
        .unwrap();
    assert_eq!(grant.used_at, Some(now));
    assert_eq!(
        grant.consume(account, now, device, "windows.app.launch", &digest),
        Err(AgentError::ApprovalAlreadyUsed)
    );
}

#[test]
fn approval_consume_is_one_shot() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let other_device = DeviceId::new();
    let now = at(1_000_000);
    let mut grant = new_grant(account, device, now);
    let digest = grant.parameters_digest.clone();

    grant
        .consume(account, now, device, "windows.app.launch", &digest)
        .unwrap();
    assert_eq!(grant.used_at, Some(now));
    assert_eq!(
        grant.consume(account, now, device, "windows.app.launch", &digest),
        Err(AgentError::ApprovalAlreadyUsed)
    );

    // 校验失败不会消耗令牌。
    let mut mismatched = new_grant(account, device, now);
    assert_eq!(
        mismatched.consume(account, now, other_device, "windows.app.launch", &digest),
        Err(AgentError::ApprovalDeviceMismatch)
    );
    assert!(mismatched.used_at.is_none());
}

#[test]
fn parameter_digest_is_stable_and_order_independent() {
    let ordered: Value = serde_json::from_str(r#"{"a":1,"b":2}"#).unwrap();
    let reversed: Value = serde_json::from_str(r#"{"b":2,"a":1}"#).unwrap();
    let digest = digest_parameters(&ordered);
    assert_eq!(digest.len(), 64, "SHA-256 十六进制摘要为 64 位");
    assert!(digest.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert_eq!(
        digest, "43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777",
        "摘要应对规范编码的紧凑 JSON 计算 SHA-256"
    );
    assert_eq!(
        digest,
        digest_parameters(&reversed),
        "对象键顺序不应影响摘要"
    );
    assert_ne!(digest, digest_parameters(&json!({ "a": 1, "b": 3 })));

    // 嵌套对象同样按键排序；数组保持顺序。
    let nested: Value = serde_json::from_str(r#"{"outer":{"z":[1,2],"a":"x"},"n":null}"#).unwrap();
    let sorted: Value = serde_json::from_str(r#"{"n":null,"outer":{"a":"x","z":[1,2]}}"#).unwrap();
    assert_eq!(digest_parameters(&nested), digest_parameters(&sorted));
    assert_ne!(
        digest_parameters(&json!([1, 2])),
        digest_parameters(&json!([2, 1])),
        "数组顺序是参数语义的一部分"
    );

    // 字符串转义与 Unicode 不影响稳定性。
    let text = "a\"b\\c\n中文";
    assert_eq!(
        digest_parameters(&json!({ "s": text })),
        digest_parameters(&json!({ "s": text }))
    );
    assert_ne!(
        digest_parameters(&json!({ "s": text })),
        digest_parameters(&json!({ "s": "other" }))
    );
}

#[test]
fn memory_validate_rejects_empty_content_and_bad_confidence() {
    let account = AccountId::new();
    let mut item = memory_for(account);
    item.validate().unwrap();

    item.content = "   ".to_owned();
    assert_eq!(item.validate(), Err(AgentError::EmptyMemory));
    item.content = "有效内容".to_owned();
    item.memory_id = String::new();
    assert_eq!(item.validate(), Err(AgentError::EmptyMemory));
    item.memory_id = "mem_1".to_owned();

    item.confidence = 1.5;
    assert_eq!(item.validate(), Err(AgentError::InvalidConfidence(1.5)));
    item.confidence = -0.1;
    assert_eq!(item.validate(), Err(AgentError::InvalidConfidence(-0.1)));
    item.confidence = f32::NAN;
    assert!(matches!(
        item.validate(),
        Err(AgentError::InvalidConfidence(value)) if value.is_nan()
    ));

    item.confidence = 0.0;
    item.validate().unwrap();
    item.confidence = 1.0;
    item.validate().unwrap();
}

#[test]
fn memory_is_isolated_by_account_scope_and_status() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let now = at(1_767_546_000_000);
    let item = memory_for(account);
    let scope = item.scope.clone();

    assert!(item.visible_to(account, None, now));
    assert!(item.visible_to(account, Some(scope.as_str()), now));
    assert!(
        !item.visible_to(other_account, Some(scope.as_str()), now),
        "跨账号必须不可见"
    );

    // 敏感记忆默认不跨插件检索，只有作用域完全一致才可见。
    let mut sensitive = item.clone();
    sensitive.sensitivity = MemorySensitivity::Sensitive;
    assert!(!sensitive.visible_to(account, None, now));
    assert!(!sensitive.visible_to(account, Some("plugin:rein.fitness"), now));
    assert!(sensitive.visible_to(account, Some(scope.as_str()), now));
    assert!(!sensitive.visible_to(other_account, Some(scope.as_str()), now));

    // 删除后任何作用域都不可见。
    let mut deleted = item.clone();
    deleted.status = MemoryStatus::Deleted;
    assert!(!deleted.visible_to(account, None, now));
    assert!(!deleted.visible_to(account, Some(scope.as_str()), now));

    // 冲突记忆仍可展示，由调用方提示不确定性。
    let mut disputed = item.clone();
    disputed.status = MemoryStatus::Disputed;
    assert!(disputed.visible_to(account, None, now));
}

#[test]
fn memory_expiry_filters_visibility() {
    let account = AccountId::new();
    let now = at(1_767_546_000_000);
    let mut item = memory_for(account);
    item.kind = MemoryKind::Working;

    // 未设置过期时间：长期可见。
    assert!(item.visible_to(account, None, now));

    // 未过期：可见（到期时刻前一毫秒仍可用）。
    item.expires_at = Some(at(now.as_millis() + 60_000));
    assert!(item.visible_to(account, None, now));
    assert!(item.visible_to(account, None, at(now.as_millis() + 59_999)));

    // 到期时刻本身与之后：不可见，即使账号与作用域都匹配。
    let expires_at = item.expires_at.expect("测试已设置过期时间");
    assert!(!item.visible_to(account, None, expires_at));
    assert!(!item.visible_to(account, Some(item.scope.as_str()), expires_at));
    assert!(!item.visible_to(account, None, at(now.as_millis() + 60_001)));
}

#[test]
fn memory_enums_serialize_as_snake_case() {
    for (kind, text) in [
        (MemoryKind::Working, "working"),
        (MemoryKind::Episodic, "episodic"),
        (MemoryKind::Semantic, "semantic"),
        (MemoryKind::Profile, "profile"),
    ] {
        assert_eq!(serde_json::to_string(&kind).unwrap(), format!("\"{text}\""));
    }
    for (source, text) in [
        (MemorySource::UserExplicit, "user_explicit"),
        (MemorySource::Imported, "imported"),
        (MemorySource::ModelCandidate, "model_candidate"),
    ] {
        assert_eq!(
            serde_json::to_string(&source).unwrap(),
            format!("\"{text}\"")
        );
    }
    for (sensitivity, text) in [
        (MemorySensitivity::Normal, "normal"),
        (MemorySensitivity::Sensitive, "sensitive"),
    ] {
        assert_eq!(
            serde_json::to_string(&sensitivity).unwrap(),
            format!("\"{text}\"")
        );
    }
    for (status, text) in [
        (MemoryStatus::Active, "active"),
        (MemoryStatus::Disputed, "disputed"),
        (MemoryStatus::Deleted, "deleted"),
    ] {
        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            format!("\"{text}\"")
        );
    }
}
