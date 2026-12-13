//! 审批台：把"需要用户点头"变成一次可等待、可撤销的握手。
//!
//! # 为什么用轮询而不是事件推送
//!
//! 事件是给"看得见的 UI"用的，而审批要的是**一次可靠的问答**。当前壳还没有审批卡，
//! 若把决策塞进事件流，客户端得先实现事件消费才能审批——顺序反了。
//!
//! 用 `GET /v1/runs/{id}/approvals` 拿待办、`POST …/{grant_id}` 交决定，任何 HTTP 客户端
//! 都能接；将来有了事件通道，再把 `approval.requested` 加进 `run:` 流即可，两者不冲突。
//!
//! # 超时会怎样
//!
//! 超时 = 用户没回答 ≠ 用户拒绝。区别体现在结果文本上：超时说"等待超时，这一步没有执行"，
//! 拒绝说"你拒绝了这一步"。混为一谈会让用户以为是系统故障。

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

/// 用户对一次审批请求的决定。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecision {
    /// 只这一次。
    Once,
    /// 以后这个工具都不问（写入账号级放行表）。
    Always,
    /// 拒绝。
    Deny,
}

impl ApprovalDecision {
    /// 解析线上的决定字符串。
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "once" => Some(Self::Once),
            "always" => Some(Self::Always),
            "deny" => Some(Self::Deny),
            _ => None,
        }
    }

    /// 稳定字符串。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Once => "once",
            Self::Always => "always",
            Self::Deny => "deny",
        }
    }
}

/// 一条待审批请求。
#[derive(Debug, Clone)]
pub struct PendingApproval {
    /// 请求 ID（同时用作签发的 `grant_id` 前缀）。
    pub request_id: String,
    /// 属于哪次 Run。
    pub run_id: String,
    /// 工具名。
    pub tool: String,
    /// 给人看的一句话。
    pub title: String,
    /// 风险等级（`read_only` / `writes_own_data` / `destructive`）。
    pub risk: &'static str,
    /// 用户已经给出的决定；`None` 表示还在等。
    pub decision: Option<ApprovalDecision>,
}

/// 审批台。
#[derive(Debug, Default)]
pub struct ApprovalDesk {
    /// `request_id → 请求`。用 `BTreeMap` 保证 `GET` 输出顺序稳定（便于测试与回放）。
    pending: Mutex<BTreeMap<String, PendingApproval>>,
}

impl ApprovalDesk {
    /// 空审批台。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 登记一条待审批请求。
    pub fn register(&self, approval: PendingApproval) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pending.insert(approval.request_id.clone(), approval);
    }

    /// 某次 Run 当前待办（只返回还没决定的）。
    #[must_use]
    pub fn pending_for(&self, run_id: &str) -> Vec<PendingApproval> {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pending
            .values()
            .filter(|item| item.run_id == run_id && item.decision.is_none())
            .cloned()
            .collect()
    }

    /// 记录用户的决定。返回是否命中一条存在的请求（幂等：同一请求重复决定返回 `false`）。
    pub fn decide(&self, request_id: &str, decision: ApprovalDecision) -> bool {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        match pending.get_mut(request_id) {
            Some(item) if item.decision.is_none() => {
                item.decision = Some(decision);
                true
            }
            _ => false,
        }
    }

    /// 读一次决定（不改动状态，供等待方轮询）。
    #[must_use]
    pub fn decision_of(&self, request_id: &str) -> Option<ApprovalDecision> {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pending.get(request_id).and_then(|item| item.decision)
    }

    /// 移除一条请求（Run 收尾时调用，避免表随运行时间增长）。
    pub fn forget(&self, request_id: &str) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pending.remove(request_id);
    }

    /// 清空某次 Run 的全部请求。
    pub fn forget_run(&self, run_id: &str) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pending.retain(|_, item| item.run_id != run_id);
    }

    /// 当前登记的请求总数（诊断用）。
    #[must_use]
    pub fn len(&self) -> usize {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pending.len()
    }

    /// 是否没有任何登记（与 `len` 配对，clippy::len_without_is_empty）。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// 等待一次审批的上限。
///
/// 给足两分钟：用户可能正在开会、正在看另一块屏。太短会逼出"手忙脚乱点同意"，
/// 那比多等一会儿更糟。超时后这一步按"未执行"收尾，Run 继续（模型会被告知没成功）。
pub const APPROVAL_TIMEOUT: Duration = Duration::from_secs(120);

/// 轮询间隔。150ms 足够跟手，又不会把 CPU 打满。
pub const APPROVAL_POLL: Duration = Duration::from_millis(150);

#[cfg(test)]
mod tests {
    use super::*;

    fn request(id: &str) -> PendingApproval {
        PendingApproval {
            request_id: id.to_owned(),
            run_id: "run_1".to_owned(),
            tool: "notes.save".to_owned(),
            title: "写一条笔记".to_owned(),
            risk: "writes_own_data",
            decision: None,
        }
    }

    #[test]
    fn decide_is_idempotent_and_reports_hits() {
        let desk = ApprovalDesk::new();
        desk.register(request("r1"));
        assert!(desk.decide("r1", ApprovalDecision::Once));
        assert!(!desk.decide("r1", ApprovalDecision::Deny), "第二次不该改写");
        assert_eq!(desk.decision_of("r1"), Some(ApprovalDecision::Once));
        assert!(!desk.decide("missing", ApprovalDecision::Once));
    }

    #[test]
    fn pending_for_only_lists_undecided_of_that_run() {
        let desk = ApprovalDesk::new();
        desk.register(request("r1"));
        desk.register(request("r2"));
        let mut other = request("r3");
        other.run_id = "run_2".to_owned();
        desk.register(other);

        assert_eq!(desk.pending_for("run_1").len(), 2);
        desk.decide("r1", ApprovalDecision::Always);
        assert_eq!(desk.pending_for("run_1").len(), 1, "已决定的要从待办里消失");
        assert_eq!(desk.pending_for("run_2").len(), 1);
    }

    #[test]
    fn forget_run_clears_everything_of_that_run() {
        let desk = ApprovalDesk::new();
        desk.register(request("r1"));
        desk.register(request("r2"));
        desk.forget_run("run_1");
        assert_eq!(desk.len(), 0);
        assert!(desk.pending_for("run_1").is_empty());
    }

    #[test]
    fn decision_strings_round_trip() {
        for decision in [
            ApprovalDecision::Once,
            ApprovalDecision::Always,
            ApprovalDecision::Deny,
        ] {
            assert_eq!(ApprovalDecision::parse(decision.as_str()), Some(decision));
        }
        assert_eq!(ApprovalDecision::parse("whatever"), None);
    }
}
