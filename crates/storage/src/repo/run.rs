//! 存储仓储接口的子模块：run

#[allow(unused_imports)]
use super::sync::*;
#[allow(unused_imports)]
use super::*;

/// Run 状态的规范字符串。
///
/// [`RunView::status`] 用 `String` 而不是 `agent_core::RunStatus`：存储层在分层上位于
/// 应用服务之下，**不允许**依赖 `agent-core`（那会让本地存储跟着 Worker 的实现一起
/// 编译，Web/服务端实现也被迫引入模型侧类型）。代价是状态不再由类型系统保证，因此
/// 这里的字符串**必须**与 `agent_core::RunStatus::as_str` 逐一对应：
///
/// ```text
/// queued | running | completed | interrupted | failed | cancelled
/// ```
///
/// 两边一旦漂移，同一个 Run 在服务端 Worker 与客户端投影里会有两种状态名，
/// B 中途打开时就无法判断“还在生成”还是“已经结束”——这正是本模块最不能丢的语义。
pub mod run_state {
    /// 已创建，等待 Worker 领取。
    pub const QUEUED: &str = "queued";
    /// Worker 已领取并开始生成。
    pub const RUNNING: &str = "running";
    /// 正常完成。
    pub const COMPLETED: &str = "completed";
    /// 中断（模型断流、超时、Worker 崩溃），**保留**已生成文本。
    pub const INTERRUPTED: &str = "interrupted";
    /// 失败，无法继续。
    pub const FAILED: &str = "failed";
    /// 用户或调度取消。
    pub const CANCELLED: &str = "cancelled";

    /// 是否为终态。
    ///
    /// 终态不可逆：终态之后仍可能收到迟到的 `run.delta`（按 seq 权威照常应用文本），
    /// 但状态不得回到 [`RUNNING`]，否则客户端会把“已经结束但补发了尾巴”误判成
    /// “还在生成”，B 中途打开时会永远等一个不会再来的完成事件。
    #[must_use]
    pub fn is_terminal(status: &str) -> bool {
        matches!(status, COMPLETED | INTERRUPTED | FAILED | CANCELLED)
    }
}

/// AI Run 的本地投影。
///
/// 只保留渲染与续接所需的最小字段：状态、**已累积的可见文本**、最后应用的流序号与
/// 更新时间。工具调用中间态、token 用量等属于具体产品语义，不进这张表。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunView {
    /// Run 标识。
    pub run_id: RunId,
    /// 所属会话；同一个会话可以先后有多个 Run。
    pub conversation_id: ConversationId,
    /// 状态字符串，取值见 [`run_state`]（与 `agent_core::RunStatus::as_str` 一致）。
    pub status: String,
    /// 已累积的可见文本。
    ///
    /// B 中途打开会话时靠它续接：仅凭“正在流式”的状态无法补出前文，而 cursor 只能
    /// 保证“之后的事件不会丢”，补不出“已经流过去的部分”。因此文本必须随事件一起
    /// 持久化，不能只放在 UI 内存里。
    pub text: String,
    /// 本投影已应用的最后一条 `run:{run_id}` 流事件序号。
    pub last_seq: u64,
    /// 最后一次状态或文本变化的时刻。
    pub updated_at: Timestamp,
}

/// AI Run 投影仓储。
///
/// 写入方只有一条权威路径：[`EventStore::apply_event`] 投影 `run.*` 事件。本 trait 的
/// [`RunRepository::upsert_run`] 供“快照回填/迁移”这类显式写入口使用，**不参与**
/// 事件应用事务（事件应用必须自己保证与 cursor 同事务）。
pub trait RunRepository: Send + Sync {
    /// 覆盖写入一份 Run 投影。
    ///
    /// 只在明确知道完整状态时使用（快照回填、数据修复）。普通事件投影走
    /// [`EventStore::apply_event`]，否则会出现“文本写了但 cursor 没走”的撕裂状态。
    fn upsert_run(&mut self, account_id: AccountId, view: &RunView) -> Result<(), StorageError>;

    /// 读取单个 Run 投影；从未投影过时返回 `None`。
    fn get_run(
        &self,
        account_id: AccountId,
        run_id: RunId,
    ) -> Result<Option<RunView>, StorageError>;

    /// 列出某会话的全部 Run 投影，按 `updated_at` 升序（最近更新的在最后）。
    ///
    /// B 打开会话时用它渲染历史回答；升序是为了让调用方按“先来后到”追加。
    fn list_runs(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
    ) -> Result<Vec<RunView>, StorageError>;
}
