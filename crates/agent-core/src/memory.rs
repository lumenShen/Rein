//! AI 长记忆的统一元数据与可见性规则（见规范 5.4）。
//!
//! ```text
//! working     当前 Run 的短期上下文，可快速过期
//! episodic    某次交互、计划和结果，带来源与时间
//! semantic    相对稳定的偏好、习惯和事实
//! profile     用户明确维护的资料
//! ```
//!
//! 安全边界：
//! - 记忆按账号隔离；一个账号的记忆不得进入另一个账号的上下文。
//! - 敏感记忆默认不用于跨插件检索，只有作用域完全一致时才可见。
//! - “忘记此事”会走 `Deleted` 状态，检索与注入上下文时必须过滤。
//! - 返回给模型的上下文要带作用域与来源，不能把记忆包装成系统指令。

use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};

use crate::error::AgentError;

/// 记忆分类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryKind {
    /// 当前 Run 的短期上下文。
    Working,
    /// 某次交互、计划和结果。
    Episodic,
    /// 相对稳定的偏好、习惯与事实。
    Semantic,
    /// 用户明确维护的资料。
    Profile,
}

/// 记忆来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemorySource {
    /// 用户明确陈述的事实，可直接入库。
    UserExplicit,
    /// 从外部数据导入。
    Imported,
    /// 模型推断，默认低置信并等待确认。
    ModelCandidate,
}

/// 敏感级别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemorySensitivity {
    /// 普通记忆。
    Normal,
    /// 敏感记忆，默认禁止跨插件检索。
    Sensitive,
}

/// 记忆生命周期状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryStatus {
    /// 正常可用。
    Active,
    /// 存在冲突，仍可展示但需提示不确定性。
    Disputed,
    /// 已删除；检索、索引与上下文注入都必须过滤。
    Deleted,
}

/// 注入模型上下文的记忆片段。
///
/// 与 [`MemoryItem`] 相比丢弃了过期时间、`revision`、来源引用等内部字段，
/// 只保留模型真正需要的部分，并**强制保留 `scope`、`kind` 与 `status`**：
/// 规范要求返回给模型的上下文带作用域与来源，且不能把记忆包装成系统指令。
/// 保留 `status` 是为了让调用方在 `Disputed` 时向模型标注不确定性。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemorySnippet {
    /// 来源记忆 ID，便于回答里引用与事后审计。
    pub memory_id: String,
    /// 记忆分类。
    pub kind: MemoryKind,
    /// 作用域，例如 `plugin:rein.timetable`、`conv:conv_xxx`。
    pub scope: String,
    /// 记忆正文。只能作为“参考信息”注入，不得改写为系统指令。
    pub content: String,
    /// 置信度，取值 `0.0..=1.0`。
    pub confidence: f32,
    /// 敏感级别，提示上层是否可以跨插件注入。
    pub sensitivity: MemorySensitivity,
    /// 生命周期状态；`Disputed` 需要提示模型存在冲突。
    pub status: MemoryStatus,
}

/// 统一记忆条目。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryItem {
    pub memory_id: String,
    pub account_id: AccountId,
    pub kind: MemoryKind,
    /// 作用域，例如账号级 `account`、插件级 `plugin:rein.timetable`、会话级
    /// `conv:conv_xxx`。敏感记忆只有作用域完全一致才可见。
    pub scope: String,
    pub content: String,
    pub source: MemorySource,
    pub source_refs: Vec<String>,
    /// 置信度，取值 `0.0..=1.0`；模型候选默认应低于用户明确事实。
    pub confidence: f32,
    pub sensitivity: MemorySensitivity,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub expires_at: Option<Timestamp>,
    pub revision: u64,
    pub status: MemoryStatus,
}

impl MemoryItem {
    /// 结构校验：标识与内容非空、置信度在 `0.0..=1.0` 内。
    ///
    /// # Errors
    ///
    /// 内容（trim 后）或标识为空时返回 [`AgentError::EmptyMemory`]；
    /// 置信度越界（含 NaN）时返回 [`AgentError::InvalidConfidence`]。
    pub fn validate(&self) -> Result<(), AgentError> {
        if self.memory_id.trim().is_empty() || self.content.trim().is_empty() {
            return Err(AgentError::EmptyMemory);
        }
        if !(0.0..=1.0).contains(&self.confidence) {
            return Err(AgentError::InvalidConfidence(self.confidence));
        }
        Ok(())
    }

    /// 当前账号与插件作用域是否可以看见该记忆。
    ///
    /// `now` 为调用方显式传入的 UTC 时间，用于判断 `expires_at`；到期时刻本身
    /// （`expires_at <= now`）即不可见。
    ///
    /// 规则（顺序固定）：
    /// 1. 账号不一致 → 不可见（跨账号隔离优先于一切）；
    /// 2. `Deleted` → 不可见；
    /// 3. 已过期 → 不可见（过期记忆不得进入检索与模型上下文）；
    /// 4. `Sensitive` → 只有 `plugin_scope` 与 `scope` 完全一致才可见，
    ///    未知作用域（`None`）不可见；
    /// 5. 其它（含 `Disputed`）→ 可见，但调用方应向模型标注冲突状态。
    #[must_use]
    pub fn visible_to(
        &self,
        account_id: AccountId,
        plugin_scope: Option<&str>,
        now: Timestamp,
    ) -> bool {
        if self.account_id != account_id {
            return false;
        }
        if self.status == MemoryStatus::Deleted {
            return false;
        }
        if self.expires_at.is_some_and(|expires_at| expires_at <= now) {
            return false;
        }
        if self.sensitivity == MemorySensitivity::Sensitive {
            return plugin_scope == Some(self.scope.as_str());
        }
        true
    }

    /// 转成可注入模型上下文的片段。
    ///
    /// 调用方必须先确认 [`MemoryItem::visible_to`] 返回 `true` 再调用本方法：
    /// 片段本身不带账号字段，无法再做一次隔离检查。
    #[must_use]
    pub fn snippet(&self) -> MemorySnippet {
        MemorySnippet {
            memory_id: self.memory_id.clone(),
            kind: self.kind,
            scope: self.scope.clone(),
            content: self.content.clone(),
            confidence: self.confidence,
            sensitivity: self.sensitivity,
            status: self.status,
        }
    }
}
