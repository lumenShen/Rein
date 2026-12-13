//! 日程读取端口：给 AI 一个"看得见用户日历"的入口。
//!
//! # 为什么复用 `routes_agenda::fold_stream` 而不是再写一遍
//!
//! "事件流怎么变成一个日程列表"这件事已经有唯一实现（含坏载荷计数与高水位快照）。
//! 工具再写一份，两边迟早对不上——而「AI 说的安排和界面上的安排不一致」是最难解释的 bug。
//!
//! # 为什么读失败要报错，而不是返回空列表
//!
//! 返回空列表会让模型对用户说"你今天没有任何安排"——把一次读取失败伪装成事实。
//! 工具宁可失败，让模型如实说"我没查到"，也不要替用户编一个空日历。

use std::sync::Arc;

use rein_agent_core::{AgendaEntry, AgendaPort, AgentError};
use rein_domain::ids::{AccountId, StreamId};

use crate::AppState;
use crate::routes_agenda::{FoldFailure, fold_stream};
use crate::routes_agenda_write::{BlockingOutcome, UpsertDraft, parse_upsert, submit_upsert};

/// 基于事件折叠的只读日程端口。
pub(crate) struct ProjectionAgendaPort {
    state: Arc<AppState>,
}

impl ProjectionAgendaPort {
    pub(crate) fn new(state: Arc<AppState>) -> Self {
        Self { state }
    }
}

impl AgendaPort for ProjectionAgendaPort {
    fn list_between(
        &self,
        account_id: AccountId,
        from_ms: i64,
        to_ms: i64,
    ) -> Result<Vec<AgendaEntry>, AgentError> {
        let stream = StreamId::agenda(account_id);
        let (fold, _cursor) = fold_stream(&self.state, account_id, &stream).map_err(|error| {
            match error {
                FoldFailure::Backend(reason) => AgentError::ModelFailed {
                    reason: format!("读取日程失败：{reason}"),
                },
                // 补发窗口不足：这不是"没有安排"，而是"读不全"。必须如实说。
                FoldFailure::Resync { reason: _, cursor } => AgentError::ModelFailed {
                    reason: format!("日程补发窗口不足（cursor={cursor}），无法给出可靠的当天安排"),
                },
                FoldFailure::Corrupt(detail) => AgentError::ModelFailed {
                    reason: format!("日程载荷损坏：{detail}"),
                },
            }
        })?;

        let mut entries: Vec<AgendaEntry> = fold
            .items
            .into_values()
            .map(|folded| folded.item)
            .filter(|item| {
                // 与区间有交集即算当天（跨天事项两天都出现，这是对的）。
                item.start_at_utc.as_millis() < to_ms && item.end_at_utc.as_millis() > from_ms
            })
            .map(|item| AgendaEntry {
                title: item.title,
                start_ms: item.start_at_utc.as_millis(),
                end_ms: item.end_at_utc.as_millis(),
                all_day: item.all_day,
                status: serde_json::to_value(&item.status)
                    .ok()
                    .and_then(|value| value.as_str().map(str::to_owned))
                    .unwrap_or_else(|| "unknown".to_owned()),
            })
            .collect();
        entries.sort_by_key(|entry| entry.start_ms);
        Ok(entries)
    }
}

impl rein_agent_core::AgendaWritePort for ProjectionAgendaPort {
    fn add_item(
        &self,
        account_id: AccountId,
        title: &str,
        start_ms: i64,
        end_ms: i64,
    ) -> Result<String, AgentError> {
        // 走与 `POST /v1/agenda` **完全相同**的解析与提交通路：
        // 工具写进去的条目必须和用户手写的一模一样（revision、幂等、事件载荷都一致）。
        // 自己拼 `AgendaItem` 会随着领域字段演进而悄悄漂移——那是很难发现的 bug。
        let body = serde_json::json!({
            "title": title,
            "start_at_utc": start_ms,
            "end_at_utc": end_ms,
        });
        let parsed = crate::routes_agenda_write::parse_upsert(&body, account_id)
            .map_err(|reason| AgentError::InvalidQuery(leak(&reason)))?;
        let item_id = parsed.item.id.to_string();

        let draft = UpsertDraft {
            context: rein_server_core::command::CommandContext {
                account_id,
                device_id: rein_domain::ids::DeviceId::new(),
                received_at: rein_domain::time::Timestamp::system_now(),
            },
            stream_id: StreamId::agenda(account_id),
            op_id: rein_domain::ids::OpId::new(),
            item: parsed.item,
            item_id_supplied: parsed.item_id_supplied,
            source_entity_id_supplied: parsed.source_entity_id_supplied,
            provided: parsed.provided,
        };

        match submit_upsert(&self.state, draft) {
            BlockingOutcome::Ack(_) => Ok(item_id),
            BlockingOutcome::Missing => Err(AgentError::ModelFailed {
                reason: "提交后没有读到条目".to_owned(),
            }),
            BlockingOutcome::Unavailable(reason) => Err(AgentError::ModelFailed {
                reason: format!("日程暂不可写：{reason}"),
            }),
            BlockingOutcome::Encode(reason) => Err(AgentError::ModelFailed {
                reason: format!("条目无法序列化：{reason}"),
            }),
            // 领域校验不过（空标题、非法区间）：这是**参数问题**，属于模型能自己纠正的错，
            // 所以映射成 `InvalidQuery` 而不是"服务端故障"。
            BlockingOutcome::Invalid(reason) => Err(AgentError::InvalidQuery(leak(&reason))),
            BlockingOutcome::Rejected(error) => Err(AgentError::ModelFailed {
                reason: format!("日程写入被拒绝：{error}"),
            }),
        }
    }
}

/// `parse_upsert` 的错误是 `String`，而 `InvalidQuery` 要 `&'static str`。
///
/// 这里把消息泄漏成静态字符串：一次进程里错误的种类很少，泄漏量可以忽略，
/// 而丢掉原始信息（比如"start_at_utc 必须是整数"）会让模型无法自我纠正。
fn leak(reason: &str) -> &'static str {
    Box::leak(reason.to_owned().into_boxed_str())
}
