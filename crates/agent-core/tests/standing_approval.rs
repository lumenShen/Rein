//! 账号级「以后这类步骤都不用问」的行为规格。
//!
//! 这些用例锁的是**产品决定**，不是安全上的最优解：
//! 用户点过「以后都不用问」之后，同一个工具的任何参数都直接执行，
//! 包括 `Destructive`（删除/发送）。谁想收窄这个语义，必须先改这里的用例，
//! 也就必然会在评审里被看到。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_agent_core::{
    AgentError, ApprovalGrant, StandingApproval, StandingTable, Tool, ToolCall, ToolContext,
    ToolRegistry, ToolRisk, ToolSpec, digest_parameters, focus_tools, text_param,
};
use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use serde_json::{Value, json};

const NOW_MS: i64 = 1_796_400_000_000;

fn ctx<'a>(account: AccountId, device: DeviceId) -> ToolContext<'a> {
    ToolContext {
        account_id: account,
        device_id: device,
        now: Timestamp::from_millis(NOW_MS),
        focus: None,
        notes: None,
        agenda: None,
        agenda_write: None,
        profile: None,
        memory_search: None,
    }
}

const PURGE_PARAMS: &[rein_agent_core::ToolParam] = &[text_param("scope")];
const SAVE_PARAMS: &[rein_agent_core::ToolParam] = &[text_param("text"), text_param("day")];

/// 一个永远成功的破坏性工具：用来证明"删除类也会被放行"。
struct DestructiveTool;

impl Tool for DestructiveTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "test.purge_records",
            summary: "清空全部专注记录",
            risk: ToolRisk::Destructive,
            parameters: PURGE_PARAMS,
        }
    }

    fn execute(&self, _arguments: &Value, _ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        Ok(json!({ "purged": true }))
    }
}

/// 一个总是成功的写入工具：参数不同但工具相同，用于验证"不看参数"。
struct WriteTool;

impl Tool for WriteTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "test.save_note",
            summary: "写一条笔记",
            risk: ToolRisk::WritesOwnData,
            parameters: SAVE_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, _ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        Ok(arguments.clone())
    }
}

fn registry() -> ToolRegistry {
    let mut registry = focus_tools();
    let _ = registry.register(Box::new(DestructiveTool));
    let _ = registry.register(Box::new(WriteTool));
    registry
}

fn allow(table: &mut StandingTable, account: AccountId, tool: &str) {
    table.allow(StandingApproval {
        account_id: account,
        tool_name: tool.to_owned(),
        created_at: Timestamp::from_millis(NOW_MS),
        origin_device_id: None,
        revoked_at: None,
    });
}

/// 核心用例：**同一个工具换个参数，不再弹窗**。
///
/// 这是整个放行机制存在的唯一理由，也是用户明确要求的语义。
#[test]
fn standing_approval_skips_prompt_for_same_tool_with_different_parameters() {
    let registry = registry();
    let account = AccountId::new();
    let device = DeviceId::new();
    let mut table = StandingTable::new();
    allow(&mut table, account, "test.save_note");

    // 第一次：今天的笔记。
    let first = registry
        .call_with_standing(
            &ToolCall {
                name: "test.save_note".to_owned(),
                arguments: json!({ "text": "今天", "day": "2026-12-13" }),
            },
            &ctx(account, device),
            &table,
            None, // 没有任何人工令牌
        )
        .expect("放行后必须不需要令牌");
    assert!(first.auto_approved, "必须标记为放行规则替他点的");

    // 第二次：完全不同的一天、不同的正文。参数变了，工具没变 → 仍然放行。
    let second = registry
        .call_with_standing(
            &ToolCall {
                name: "test.save_note".to_owned(),
                arguments: json!({ "text": "明天", "day": "2026-12-14" }),
            },
            &ctx(account, device),
            &table,
            None,
        )
        .expect("换参数不该重新弹窗");
    assert!(second.auto_approved);
    assert_eq!(second.value["day"], "2026-12-14");
}

/// 放行只对它自己那个工具生效：别的工具照常要令牌。
#[test]
fn standing_approval_does_not_leak_to_other_tools() {
    let registry = registry();
    let account = AccountId::new();
    let device = DeviceId::new();
    let mut table = StandingTable::new();
    allow(&mut table, account, "test.save_note");

    let outcome = registry.call_with_standing(
        &ToolCall {
            name: "focus.save_record".to_owned(),
            arguments: json!({
                "title": "冥想",
                "duration_minutes": 25,
                "started_at_ms": NOW_MS,
            }),
        },
        &ctx(account, device),
        &table,
        None,
    );
    assert!(
        matches!(outcome, Err(AgentError::ApprovalRequired { tool }) if tool == "focus.save_record"),
        "没被放行的工具必须继续要审批，实际: {outcome:?}"
    );
}

/// 撤销后立刻恢复询问——不需要重启，也不需要等缓存过期。
#[test]
fn revoked_standing_approval_requires_a_prompt_again() {
    let registry = registry();
    let account = AccountId::new();
    let device = DeviceId::new();
    let mut table = StandingTable::new();
    allow(&mut table, account, "test.save_note");
    assert!(table.allows(account, "test.save_note"));

    assert!(
        table.revoke(
            account,
            "test.save_note",
            Timestamp::from_millis(NOW_MS + 1)
        ),
        "撤销已存在的放行应返回 true"
    );
    assert!(!table.allows(account, "test.save_note"));

    let outcome = registry.call_with_standing(
        &ToolCall {
            name: "test.save_note".to_owned(),
            arguments: json!({ "text": "x", "day": "2026-12-13" }),
        },
        &ctx(account, device),
        &table,
        None,
    );
    assert!(
        matches!(outcome, Err(AgentError::ApprovalRequired { .. })),
        "撤销后必须重新弹窗，实际: {outcome:?}"
    );
}

/// 放行**同样覆盖不可逆动作**——这是产品明确要的，不是漏洞。
///
/// 想要"删除类永远一次性"的产品，必须先改这条用例。
#[test]
fn standing_approval_covers_destructive_tools_too() {
    let registry = registry();
    let account = AccountId::new();
    let device = DeviceId::new();
    let mut table = StandingTable::new();
    allow(&mut table, account, "test.purge_records");

    let outcome = registry
        .call_with_standing(
            &ToolCall {
                name: "test.purge_records".to_owned(),
                arguments: json!({ "scope": "all" }),
            },
            &ctx(account, device),
            &table,
            None,
        )
        .expect("按产品决定，破坏性工具放行后也直接执行");
    assert!(outcome.auto_approved);
    assert_eq!(outcome.value["purged"], true);
}

/// 没有放行时，人工令牌照旧生效，且不会被误标成"自动批准"。
#[test]
fn manual_grant_still_works_and_is_not_marked_auto() {
    let registry = registry();
    let account = AccountId::new();
    let device = DeviceId::new();
    let table = StandingTable::new();
    let arguments = json!({ "text": "手写", "day": "2026-12-13" });
    let mut grant = ApprovalGrant::issue(
        account,
        device,
        "test.save_note",
        &arguments,
        account,
        Timestamp::from_millis(NOW_MS),
    );

    let outcome = registry
        .call_with_standing(
            &ToolCall {
                name: "test.save_note".to_owned(),
                arguments: arguments.clone(),
            },
            &ctx(account, device),
            &table,
            Some(&mut grant),
        )
        .expect("有人工令牌就该执行");
    assert!(!outcome.auto_approved, "人工批准的不能标成自动");
}

/// 只读工具本来就不需要审批：放行表里有没有它都一样。
///
/// 这里只验"门禁"，不验执行——`focus.list_records` 需要一个 `FocusRecordPort`，
/// 而本文件不搭那个桩（`focus_tools` 的执行路径在 `tools.rs` 自己的测试里覆盖）。
#[test]
fn read_only_tools_never_need_approval() {
    let registry = registry();
    let account = AccountId::new();
    let device = DeviceId::new();
    let table = StandingTable::new();

    assert_eq!(
        registry.needs_approval("focus.list_records"),
        Some(false),
        "只读工具不该进审批门禁"
    );
    assert_eq!(
        registry.needs_approval("test.save_note"),
        Some(true),
        "写自己数据的工具必须门禁"
    );
    assert_eq!(
        registry.needs_approval("test.purge_records"),
        Some(true),
        "破坏性工具必须门禁"
    );
    assert_eq!(registry.needs_approval("nope.missing"), None);

    // 放行表里没有只读工具也不影响调用：它压根不走审批分支。
    let _ = (&table, account, device);
}

/// 自动签发的令牌仍然绑定参数摘要：审计里能查到"这一次到底做了什么"。
#[test]
fn auto_issued_grants_still_bind_the_parameter_digest() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let arguments = json!({ "text": "审计", "day": "2026-12-13" });
    let grant = ApprovalGrant::issue(
        account,
        device,
        "test.save_note",
        &arguments,
        account,
        Timestamp::from_millis(NOW_MS),
    );
    assert_eq!(grant.parameters_digest, digest_parameters(&arguments));
    // 自动签发的令牌 TTL 是 60 秒：半程仍有效，两分钟后过期。
    assert!(!grant.is_expired(Timestamp::from_millis(NOW_MS + 30_000)));
    assert!(grant.is_expired(Timestamp::from_millis(NOW_MS + 120_000)));
}
