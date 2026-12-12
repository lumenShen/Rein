//! 账号数据导出端点（`GET /v1/export`）。
//!
//! # 它解决什么问题
//!
//! `docs/release-readiness.md` 的 L3-7「隐私与合规」写着「无数据导出/删除」。本端点把
//! **导出**这一半变成可验证的实现：任意账号都能取回自己流上的**原始事件**（不是折叠后的
//! 投影），不需要运维去翻数据库、读日志或人工导表。**删除**仍然没有做，理由见文末的
//! 「不做的部分」。
//!
//! # 为什么要枚举「已知的流」，而不是「所有流」
//!
//! 服务端没有流枚举接口（见 `rein-server-store` 与 [`crate::routes_conversations_list`] 的
//! 模块文档）：`events` 只按 `(account_id, stream_id, seq)` 建索引，`SELECT DISTINCT
//! stream_id` 是全表扫描；而且**空会话在事件表里根本没有行**，扫描还会漏掉它。因此导出只
//! 遍历协议里固定存在、或能从权威索引枚举出来的流：
//!
//! 1. `agenda:<account_id>`：日程（[`StreamId::agenda`]），账号来自 [`AccountAuth`]，
//!    调用方无法用任何参数换成别人的账号；
//! 2. `timer:main`：番茄钟（[`StreamId::timer`]），流 id 固定；
//! 3. 每个会话的 `conv:<id>`：会话 id 来自 `Backend::list_conversations`（**唯一**的会话
//!    枚举来源，与侧栏 `GET /v1/conversations` 同一张索引表，不是从事件表反推）。
//!
//! 「流不存在」不是错误：一个账号可能从没用过番茄钟，空流导出的就是零条事件。这也是
//! [`StreamId::agenda`] 与 [`StreamId::timer`] 即使为空也出现在 header 的 `streams` 里的原因
//! ——它们描述的是「这次导出覆盖了哪些流」，不是「哪些流有数据」。
//!
//! # 为什么是 NDJSON，而不是一个大 JSON 数组
//!
//! 一次导出可能包含几万条事件（用了一年的账号）。一个大数组意味着：服务端要先把所有行拼成
//! 一份文档再发（多一层编码与缓冲），客户端要等整个响应结束才能解析第一行，传输中断时整份
//! 数据都不可用。NDJSON（每行一个独立 JSON 对象）让两边都能按行处理：
//!
//! - 服务端逐页读取、逐行追加，不需要构造嵌套数组；
//! - 客户端可以边收边落盘、`jq -c` 逐行过滤、`wc -l` 计数；
//! - 中断时已收到的行仍然是一份可读的事件序列，而**缺少 footer 本身就是「这份导出不完整」
//!   的可检测信号**（见下文的 409 与 footer 说明）。
//!
//! 行有三种：`header`（首行，自述账号/时间/格式/流数）、`event`（每条事件一行）、`footer`
//! （末行，报告实际导出的条数）。`format` 取 [`EXPORT_FORMAT`]，将来格式不兼容时换版本号，
//! 而不是让调用方猜。
//!
//! # 为什么先固定每条流的高水位
//!
//! 导出期间允许有新的写入。如果边读边追「当前高水位」，导出可能永远追不上（写入比读快），
//! `footer` 的 `events` 也没有确定含义。因此开始时先记下每条流的 `last_seq` 作为**目标高水位**，
//! 之后只读到那个序号为止：这次导出因此是一份「到某一时刻为止」的、有明确边界的快照，
//! 分页循环也一定终止。读取过程中后端若返回越过目标的事件（一页可能跨过边界），按 `seq`
//! 截断，绝不把目标之后的事件混进同一份导出。
//!
//! # 一致性：best-effort，不是跨流的全局快照
//!
//! 本端点**没有**实现跨流的全局快照（那需要存储层提供多流一致读或全局事务，`crates/**` 不在
//! 本批次范围内）。实际保证是：
//!
//! - **单条流内部**：导出的是 `1..=target` 的**连续完整前缀**（`replay_page` 逐条校验
//!   `seq == 前一条 + 1`，一旦有洞就返回 `SnapshotRequired`，见下一条）；
//! - **跨流之间**：每条流的高水位是在同一次后端借用里按流读出的，技术上「几乎同时」，
//!   但若期间有写入，不同流的 target 可能对应不同瞬间；事件之间也不承诺跨流因果顺序
//!   （这本来就是写入时点决定的）。
//!
//! 也就是说：请把这份导出当作 best-effort 的一致性视图，不要当作数据库事务导出。
//! 同一账号连续导出两次可能得到不同的边界，这是设计上接受的。
//!
//! # 为什么裁剪时宁可 409，也不给残份备份
//!
//! 若某条流的历史已被保留窗口裁剪（或中段有空洞），`replay_page` 从 `seq = 0` 就会返回
//! `SnapshotRequired`。此时导出**必须失败**，而不是跳过缺失的开头继续往后读：
//!
//! - 一份缺了开头事件的备份**看起来是完整的**（有 header、有 footer、每行都合法），却无法
//!   被任何人用来重建状态——按 `seq` 逐条应用的客户端会在缺口处判 Gap，之后的每条事件都
//!   建立在错误前提上；
//! - 导出最常见的用途是「取回数据后删掉源数据」。静默残缺会让用户以为自己有一份完整备份，
//!   而这份备份在真正需要时才发现不可用——那比直接失败糟糕得多。
//!
//! 因此任何一条流读不完整，整个请求就以 409 `RESYNC_REQUIRED` 失败，响应体里用 `stream`
//! 指明是哪条流导不出、`reason` 说明原因（`trimmed` / `window_exceeded` / `unknown_stream`，
//! 与其他读端点同一组取值）、`cursor` 提供服务端高水位。导出是**全有或全无**：一条流失败，
//! 不会留下「其它流已经导了一半」的响应体——错误路径在写出任何字节之前返回。
//!
//! # 分页与内存
//!
//! 每条流用 `replay_page` 从 `seq = 0` 逐页读到目标高水位，每页 [`REPLAY_PAGE_LIMIT`] 条：
//! 任何时刻只有**一页事件**（≤ 200 条）被解码，读完即丢，不会把整条流读进内存再序列化。
//!
//! 需要说清楚的限制：响应体本身仍然是一次性发出的 `String`——本仓库的分层允许依赖表里没有
//! `futures-core` / `http-body`，而 axum 的流式 body（`Body::from_stream`）与自定义
//! `http_body::Body` 都需要其中之一，本批次不引入新依赖。因此**已序列化的 NDJSON 文本**
//! （约等于导出体积）会在响应发出前驻留内存。这是已知限制，不是「一致性」上的取舍；将来若要
//! 真正流式输出，正确的做法是在分层允许表里加 `http-body`，并实现一个由分页驱动的
//! `poll_frame`，而不是把整条流的事件先读出来。
//!
//! # `payload` 原样输出
//!
//! 导出是「取回原始数据」，不是「取回投影」：事件载荷按写入时的 JSON 原样输出，不做折叠、
//! 不按 `kind` 过滤、不裁剪字段。过滤会制造一份「看起来完整、实际少了东西」的备份，与上面
//! 拒绝残份备份的理由完全一致。`agenda:` 与 `timer:main` 上的事件种类本来就被命令策略
//! 限定，`conv:` 上则可能混有消息以外的事件（例如 `run.*`），它们同样属于这个账号。
//!
//! # 不做的部分（明确边界）
//!
//! - **不在本模块做** `DELETE /v1/account`。删除是不可逆操作，需要二次确认、幂等键、
//!   审计与保留期策略（还要决定派生表、设备、票据怎么处理）。它已作为**独立端点**
//!   落在 `routes_account_delete.rs`——两者共用同一套账号校验，但删除从不复用导出的
//!   请求路径：把它和导出塞进同一个端点是拿用户数据冒险。
//! - **不做**导出加密/压缩：先给出可读的明文格式（审计与排障都需要能直接看），加密与压缩
//!   由调用方按自己的威胁模型决定（例如在传输层做 TLS、在客户端落盘时加密）。

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::http::header::CONTENT_TYPE;
use axum::response::{IntoResponse, Response};
use rein_domain::ids::{AccountId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::ErrorCode;
use rein_protocol::EventEnvelope;
use serde_json::json;

use crate::backend::BackendError;
use crate::routes_conv::AccountAuth;
use crate::{AppState, REPLAY_PAGE_LIMIT, ReplayGap, ReplayResult};

/// 导出格式版本（`header.format` 的取值）。
///
/// 行结构（字段名、事件行的字段集合）任何不兼容的改动都必须换版本号：调用方据此决定
/// 用哪套解析器，而不是靠「先试一下」猜。
const EXPORT_FORMAT: &str = "rein-export-v1";

/// 导出一次最多枚举的会话数。
///
/// 会话索引没有游标分页（`Backend::list_conversations` 只接受 `limit`），500 是
/// [`rein_server_store::MAX_CONVERSATION_LIMIT`] 的上限。达到上限时 header 会带
/// `conversations_truncated: true`——宁可自述「可能没导全」，也不让调用方以为会话已经全部
/// 包含在内（与「拒绝残份备份」同一立场）。
const MAX_EXPORT_CONVERSATIONS: usize = 500;

/// NDJSON 的 `Content-Type`。
///
/// 带 `charset=utf-8`：行里是中文标题、消息正文等原始 UTF-8 文本，明确声明编码比让调用方
/// 按启发式猜安全。
const NDJSON_CONTENT_TYPE: &str = "application/x-ndjson; charset=utf-8";

/// `GET /v1/export`：把当前账号的全部事件按 NDJSON 导出。
///
/// 端点**不接受任何参数**：账号只来自 [`AccountAuth`]（票据或开发头），`?account=` 之类的
/// 查询串会被完全忽略——否则任何能连到端口的人都能导走别人的数据。
///
/// 响应：
/// - 200 + `application/x-ndjson`：首行 `header`、中间每条事件一行、末行 `footer`；
///   空账号也会输出 header + footer（`events: 0`）；
/// - 409 `RESYNC_REQUIRED`：某条流的历史已不可完整读取（裁剪/空洞），响应体指明 `stream`；
/// - 500 `INTERNAL_RETRYABLE`：存储故障（细节只进日志）。
pub(crate) async fn export_account(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let plan = match plan_streams(&state, account_id) {
        Ok(plan) => plan,
        Err(failure) => return plan_failure_response(account_id, failure),
    };

    // 导出体积由账号历史决定，先按计划里的流数预留一个合理起点，避免频繁扩容。
    let mut body = String::with_capacity(512 + plan.streams.len() * 128);
    let header = match header_line(account_id, plan.streams.len(), plan.conversations_truncated) {
        Ok(line) => line,
        Err(error) => {
            return internal_error(account_id, None, &format!("序列化导出头失败: {error}"));
        }
    };
    body.push_str(&header);

    let mut exported = 0u64;
    for stream in &plan.streams {
        if let Err(failure) = append_stream(&state, account_id, stream, &mut body, &mut exported) {
            // 全有或全无：这里响应体还没发出去，错误可以如实变成 409/500，
            // 绝不会留下一份「导了一半」的 NDJSON。
            return export_failure_response(account_id, failure);
        }
    }

    body.push_str(&footer_line(exported));

    tracing::info!(
        account = %account_id,
        streams = plan.streams.len(),
        events = exported,
        bytes = body.len(),
        conversations_truncated = plan.conversations_truncated,
        "账号数据已导出"
    );
    (StatusCode::OK, [(CONTENT_TYPE, NDJSON_CONTENT_TYPE)], body).into_response()
}

/// 一条流的导出计划：要读哪条流、读到哪个序号为止。
#[derive(Debug, Clone)]
struct StreamPlan {
    /// 流 ID（`agenda:<acc>` / `timer:main` / `conv:<id>`）。
    stream: StreamId,
    /// 开始导出时该流的高水位；只读到这个序号（含）为止。
    target: u64,
}

/// 一次导出的完整计划。
#[derive(Debug)]
struct ExportPlan {
    /// 按导出顺序排列的流（日程 → 番茄钟 → 各会话）。
    streams: Vec<StreamPlan>,
    /// 会话枚举是否撞上了 [`MAX_EXPORT_CONVERSATIONS`]（可能还有会话没被导出）。
    conversations_truncated: bool,
}

/// 收集流清单并固定每条流的目标高水位。
///
/// 所有读取都在**同一次**后端借用里完成：会话清单与各流高水位来自同一个后端实例，不会出现
/// 「按旧清单读新后端」的错位。目标高水位一经确定就不再更新（见模块文档）。
fn plan_streams(state: &AppState, account_id: AccountId) -> Result<ExportPlan, PlanFailure> {
    state.with_ports(|ports| {
        let conversations = ports
            .list_conversations(account_id, MAX_EXPORT_CONVERSATIONS)
            .map_err(PlanFailure::Conversations)?;
        let conversations_truncated = conversations.len() >= MAX_EXPORT_CONVERSATIONS;

        let mut streams = Vec::with_capacity(conversations.len() + 2);
        // 顺序即导出顺序：日程、番茄钟固定在前，会话按最近活动倒序（与侧栏一致）。
        // 顺序本身不是契约，但固定顺序让同一账号的两次导出可以直接 `diff`。
        for stream in [StreamId::agenda(account_id), StreamId::timer()] {
            let target =
                ports
                    .last_seq(account_id, &stream)
                    .map_err(|error| PlanFailure::HighWater {
                        stream: stream.clone(),
                        error,
                    })?;
            streams.push(StreamPlan { stream, target });
        }
        for summary in &conversations {
            let stream = StreamId::conversation(summary.conversation_id);
            let target =
                ports
                    .last_seq(account_id, &stream)
                    .map_err(|error| PlanFailure::HighWater {
                        stream: stream.clone(),
                        error,
                    })?;
            streams.push(StreamPlan { stream, target });
        }
        Ok(ExportPlan {
            streams,
            conversations_truncated,
        })
    })
}

/// 把一条流从 `seq = 0` 分页读到目标高水位，逐行追加到 `body`。
///
/// # 不变式
///
/// - 只输出 `seq <= target` 的事件：一页可能跨过目标高水位（导出期间有写入），越界的部分
///   直接丢弃，不混进这次导出；
/// - 任何一页返回 `SnapshotRequired` 立即中止：宁可整份导出失败，也不给缺头的备份；
/// - `cursor` 必须前进，否则按内部错误中止（后端不该返回这种页，真遇到时不能把请求挂死）。
fn append_stream(
    state: &AppState,
    account_id: AccountId,
    plan: &StreamPlan,
    body: &mut String,
    exported: &mut u64,
) -> Result<(), ExportFailure> {
    let mut after = 0u64;
    while after < plan.target {
        let outcome = state.with_ports(|ports| {
            ports.replay_page(account_id, &plan.stream, after, REPLAY_PAGE_LIMIT)
        });
        let page = match outcome {
            Ok(ReplayResult::Events(page)) => page,
            Ok(ReplayResult::SnapshotRequired { cursor, reason }) => {
                return Err(ExportFailure::Resync {
                    stream: plan.stream.clone(),
                    cursor,
                    reason,
                });
            }
            Err(error) => {
                return Err(ExportFailure::Backend(format!(
                    "读取 {} 的事件失败: {error}",
                    plan.stream
                )));
            }
        };
        if page.events.is_empty() {
            // 高水位说还有事件，补发却是空的：保留窗口与页边界不一致。绝不能把
            // 「只导出了一部分」的结果当成完整备份返回。
            return Err(ExportFailure::Backend(format!(
                "流 {} 在 seq {after} 之后没有可补发事件，但高水位是 {}",
                plan.stream, plan.target
            )));
        }

        let mut reached = after;
        for event in &page.events {
            if event.seq > plan.target {
                // 目标之后的事件属于下一次导出（见模块文档：高水位先固定）。
                break;
            }
            body.push_str(&event_line(&plan.stream, event).map_err(|error| {
                ExportFailure::Backend(format!(
                    "序列化流 {} 的 seq {} 失败: {error}",
                    plan.stream, event.seq
                ))
            })?);
            *exported = exported.saturating_add(1);
            reached = event.seq;
        }
        if reached <= after {
            return Err(ExportFailure::Backend(format!(
                "流 {} 的补发 cursor 未前进（after={after}, 目标={}）",
                plan.stream, plan.target
            )));
        }
        after = reached;
    }
    Ok(())
}

/// 首行：`{"kind":"header","account_id":...,"exported_at":...,"format":...,"streams":...}`。
///
/// 字段顺序与模块文档里的示例一致：JSON 语义上与顺序无关，但把行形状固定下来，
/// 抓包、日志与 `head -1` 里看到的就永远是同一副样子（而不是随序列化器的实现变化）。
///
/// `streams` 是本次覆盖的流数（含空流）；`conversations_truncated` 只在真的撞上会话枚举
/// 上限时出现——它是向后兼容的附加字段，但能让调用方知道这份导出可能少了会话。
fn header_line(
    account_id: AccountId,
    streams: usize,
    conversations_truncated: bool,
) -> Result<String, serde_json::Error> {
    let mut line = String::from("{\"kind\":\"header\",\"account_id\":");
    // 账号与格式都交给 `serde_json` 编码：这里的拼接只负责字段顺序，不手工转义任何文本。
    line.push_str(&serde_json::to_string(&account_id.to_string())?);
    line.push_str(",\"exported_at\":");
    line.push_str(&Timestamp::system_now().as_millis().to_string());
    line.push_str(",\"format\":");
    line.push_str(&serde_json::to_string(EXPORT_FORMAT)?);
    line.push_str(",\"streams\":");
    line.push_str(&streams.to_string());
    if conversations_truncated {
        line.push_str(",\"conversations_truncated\":true");
    }
    line.push_str("}\n");
    Ok(line)
}

/// 事件行：一条事件一行。
///
/// 字段是**导出契约**的一部分：`stream_id` 是这条事件属于哪条流，`seq` 是它在流内的序号，
/// `type` 是事件种类（协议里的 `kind` 名），`server_ts` 是服务端收下的毫秒时间，`payload`
/// 是原始载荷。不带 `account_id` / `channel`：它们由 header 与 `stream_id` 唯一确定，回显
/// 只会让调用方以为它们可能不同。
fn event_line(stream: &StreamId, event: &EventEnvelope) -> Result<String, serde_json::Error> {
    let mut line = String::with_capacity(160);
    line.push_str("{\"kind\":\"event\",\"stream_id\":");
    line.push_str(&serde_json::to_string(stream.as_str())?);
    line.push_str(",\"seq\":");
    line.push_str(&event.seq.to_string());
    line.push_str(",\"type\":");
    line.push_str(&serde_json::to_string(event.kind.as_str())?);
    line.push_str(",\"server_ts\":");
    line.push_str(&event.server_ts.as_millis().to_string());
    line.push_str(",\"payload\":");
    // 载荷原样输出：只做 JSON 编码（转义/数字规范化交给 serde_json），不改字段、不裁剪。
    line.push_str(&serde_json::to_string(&event.payload)?);
    line.push_str("}\n");
    Ok(line)
}

/// 末行：`{"kind":"footer","events":N,"cursor":N}`。
///
/// `events` 是实际写出的 `event` 行数，`cursor` 是同一个数（每条事件一个序号，两者相等；
/// 保留两个字段是为了与协议里「cursor 表示读到哪」的用词对齐）。footer 也是完整性标记：
/// 缺了它就是传输中断，调用方应丢弃这份导出而不是把半份数据当备份。
fn footer_line(events: u64) -> String {
    let mut line = String::from("{\"kind\":\"footer\",\"events\":");
    line.push_str(&events.to_string());
    line.push_str(",\"cursor\":");
    line.push_str(&events.to_string());
    line.push_str("}\n");
    line
}

/// 收集导出计划时的失败。
#[derive(Debug)]
enum PlanFailure {
    /// 会话索引读不出来（不能猜一个空的清单：那会导出一份没有会话的「完整」备份）。
    Conversations(BackendError),
    /// 某条流的高水位读不出来。
    HighWater {
        /// 读不出高水位的流。
        stream: StreamId,
        /// 后端错误。
        error: BackendError,
    },
}

/// 读取某条流时的失败。
#[derive(Debug)]
enum ExportFailure {
    /// 历史不可完整读取（裁剪 / 空洞）：整份导出失败，要求重新同步。
    Resync {
        /// 导不出的流。
        stream: StreamId,
        /// 服务端高水位（或请求位置，取决于 `reason`）。
        cursor: u64,
        /// 为什么不可读取。
        reason: ReplayGap,
    },
    /// 后端/序列化故障：细节只进日志。
    Backend(String),
}

/// 计划阶段的失败 → 响应。
fn plan_failure_response(account_id: AccountId, failure: PlanFailure) -> Response {
    match failure {
        PlanFailure::Conversations(error) => {
            internal_error(account_id, None, &format!("读取会话列表失败: {error}"))
        }
        PlanFailure::HighWater { stream, error } => internal_error(
            account_id,
            Some(&stream),
            &format!("读取流高水位失败: {error}"),
        ),
    }
}

/// 读取阶段的失败 → 响应。
fn export_failure_response(account_id: AccountId, failure: ExportFailure) -> Response {
    match failure {
        ExportFailure::Resync {
            stream,
            cursor,
            reason,
        } => {
            tracing::warn!(
                account = %account_id,
                stream = %stream,
                cursor,
                reason = %reason,
                "导出遇到不可完整读取的历史，拒绝给出残缺备份"
            );
            (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": ErrorCode::ResyncRequired.as_str(),
                    "message": "该账号的部分历史已超出可完整读取的窗口，无法导出一份不缺头的备份",
                    "reason": gap_reason(reason),
                    "stream": stream.as_str(),
                    "cursor": cursor,
                })),
            )
                .into_response()
        }
        ExportFailure::Backend(detail) => internal_error(account_id, None, &detail),
    }
}

/// 500：服务端内部故障（细节只进日志）。
fn internal_error(account_id: AccountId, stream: Option<&StreamId>, detail: &str) -> Response {
    tracing::error!(
        account = %account_id,
        stream = stream.map(StreamId::as_str).unwrap_or(""),
        detail = %detail,
        "导出失败"
    );
    // 响应体只回错误码与一句可读的原因：`detail` 可能包含存储路径或 SQL 信息，只进日志。
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({
            "error": ErrorCode::InternalRetryable.as_str(),
            "message": "导出失败，请稍后重试",
        })),
    )
        .into_response()
}

/// 补发失败原因的线上名，与 [`ReplayGap`] 的 `Display` 一致。
///
/// 显式枚举而不是 `to_string()`：这些字符串是对外诊断契约，新增变体时编译器会提醒回来
/// 决定线上名（与消息端点、日程端点、`GET /v1/runs` 保持同一组取值）。
const fn gap_reason(reason: ReplayGap) -> &'static str {
    match reason {
        ReplayGap::WindowExceeded => "window_exceeded",
        ReplayGap::Trimmed => "trimmed",
        ReplayGap::UnknownStream => "unknown_stream",
    }
}
