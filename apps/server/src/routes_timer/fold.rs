//! 番茄钟端点的子模块：fold

#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::response::*;
#[allow(unused_imports)]
use super::*;

/// 折叠路径：把 `timer:main` 从 `seq = 0` 折叠成当前状态（投影不可用时的唯一答案）。
pub(crate) fn fold_timer_response(state: &Arc<AppState>, account_id: AccountId) -> Response {
    // 整个折叠在**一次**借用里完成：`last_seq` 与逐页补发看到的是同一份后端状态，
    // 折叠期间新追加的事件不属于本次快照，`cursor` 与状态因此描述同一个时刻。
    let folded = state.with_ports(|ports| fold_timer_stream(ports, account_id));
    // 服务端时刻在折叠之后取：它要回答「这份状态在**返回时**还剩多久」。
    let now = Timestamp::system_now();
    match folded {
        Ok(FoldedTimer {
            doc,
            cursor,
            corrupt,
        }) => {
            // 空流 = 空闲：一个还没用过番茄钟的账号，idle 就是正确状态（见模块文档）。
            let doc = doc.unwrap_or_else(|| TimerDoc::new(http_device(account_id)));
            (
                StatusCode::OK,
                Json(timer_view(&doc, now, cursor, corrupt, "fold")),
            )
                .into_response()
        }
        Err(failure) => fold_failure_response(account_id, failure),
    }
}

/// 解码投影里的番茄钟快照；失败返回可读原因（调用方回退折叠）。
///
/// 投影行是写入时「已校验类型重新序列化」的结果，理论上必然可解码；这里仍然显式处理，
/// 因为一张解不开的派生表不该把一次读请求变成 500（权威事件还在流里）。
pub(crate) fn decode_projected_timer(
    view: TimerProjectionView,
) -> Result<(Option<TimerDoc>, u64), String> {
    let Some(row) = view.doc else {
        return Ok((None, view.cursor));
    };
    let doc: TimerDoc = serde_json::from_str(&row.payload_json)
        .map_err(|error| format!("timer_projection.payload_json 无法解析: {error}"))?;
    // 与折叠路径同一条校验：`doc_id` 对不上说明这份快照属于别的文档/写串了流。
    if doc.doc_id != StreamId::timer() {
        return Err(format!(
            "timer_projection.doc_id {} 不是 {}",
            doc.doc_id,
            StreamId::timer()
        ));
    }
    Ok((Some(doc), view.cursor))
}

/// 折叠后的番茄钟状态：没有事件时为 `None`（调用方按空闲文档处理）。
#[derive(Debug)]
pub(crate) struct FoldedTimer {
    /// 最新一条 `timer.changed` 的完整快照；空流为 `None`。
    pub(crate) doc: Option<TimerDoc>,
    /// 本次折叠覆盖到的流高水位。
    pub(crate) cursor: u64,
    /// 已知 kind 但载荷无法解码的事件数。
    ///
    /// 与日程读端点同一策略：跳过坏事件、计数并在响应里报告，而不是 500
    /// （一条坏载荷会让番茄钟**永久**读不出来）或静默跳过（状态会停在旧版本而无从察觉）。
    pub(crate) corrupt: usize,
}

/// 折叠失败的原因。
#[derive(Debug)]
pub(crate) enum TimerFoldFailure {
    /// 后端/存储错误：细节只进日志，对外是 500。
    Backend(String),
    /// 已知 kind 的载荷无法解码：数据损坏，不能返回残缺状态。
    Corrupt(String),
    /// 增量不可用：调用方必须重新同步（409）。
    Resync {
        /// 服务端高水位（或请求位置，取决于 `reason`）。
        cursor: u64,
        /// 为什么不能补发。
        reason: ReplayGap,
    },
}

/// 把 `timer:main` 从 `seq = 0` 折叠成当前 [`TimerDoc`]。
///
/// # 折叠规则
///
/// - `timer.changed` → 载荷是**操作后的完整快照**，后一条整份覆盖前一条（与 SQLite 投影
///   `apply_timer_changed` 一致：事件按 `seq` 严格有序，不做字段合并，也不做 revision 回退
///   保护——权威流里的旧事件本来就不该出现在新事件之后）；
/// - 其它 kind → 跳过，但 `cursor` 照常前进（停在最后一条「认识」的事件上会让增量读取
///   永不前进）；
/// - 已知 kind 但载荷解不出 [`TimerDoc`]（或 `doc_id` 不是 `timer:main`）→ **跳过并计数**，
///   从 [`FoldedTimer::corrupt`] 报告给调用方。既不 500（一条坏载荷会让番茄钟永久读不出来），
///   也不静默（状态会停在旧版本而无从察觉）。载荷 `doc_id` 对不上说明数据被写串了流，同样跳过。
///
/// # 为什么先固定高水位再分页
///
/// 折叠期间新追加的事件不属于本次快照；否则 `cursor` 与状态会描述两个不同的时刻，
/// 调用方拿 `cursor` 继续增量读取时会看到「cursor 之前的事件已经影响过状态」的撕裂。
pub(crate) fn fold_timer_stream(
    ports: &Backend,
    account: AccountId,
) -> Result<FoldedTimer, TimerFoldFailure> {
    // 被跳过的坏事件计数：既不 500 也不静默（理由见 `FoldedTimer::corrupt`）。
    let mut corrupt = 0usize;
    let stream = StreamId::timer();
    let target = ports
        .last_seq(account, &stream)
        .map_err(|error| TimerFoldFailure::Backend(format!("读取番茄钟高水位失败: {error}")))?;

    let mut doc: Option<TimerDoc> = None;
    let mut after = 0u64;
    while after < target {
        let outcome = ports
            .replay_page(account, &stream, after, REPLAY_PAGE_LIMIT)
            .map_err(|error| TimerFoldFailure::Backend(format!("读取番茄钟事件失败: {error}")))?;
        let page = match outcome {
            ReplayResult::Events(page) => page,
            ReplayResult::SnapshotRequired { cursor, reason } => {
                return Err(TimerFoldFailure::Resync { cursor, reason });
            }
        };
        if page.events.is_empty() {
            // 高水位说还有事件，补发却是空的：窗口与页边界不一致。绝不能把
            // 「只折叠了一部分」的结果当成完整状态返回。
            return Err(TimerFoldFailure::Backend(format!(
                "番茄钟流在 seq {after} 之后没有可补发事件，但高水位是 {target}"
            )));
        }
        for event in &page.events {
            // 未知 kind（或不属于番茄钟投影的已知 kind）：跳过，cursor 由整页推进。
            if event.kind.as_str() != TIMER_CHANGED {
                continue;
            }
            match decode_timer_doc(event) {
                Ok(decoded) => doc = Some(decoded),
                Err(TimerFoldFailure::Corrupt(detail)) => {
                    corrupt += 1;
                    tracing::warn!(seq = event.seq, %detail, "跳过无法解码的 timer.changed");
                }
                Err(other) => return Err(other),
            }
        }
        if page.cursor <= after {
            // `cursor` 不前进会让循环永不结束。后端不该返回这种页；
            // 真遇到时按内部错误上报，而不是把请求挂死。
            return Err(TimerFoldFailure::Backend(format!(
                "番茄钟补发 cursor 未前进（after={after}, cursor={}）",
                page.cursor
            )));
        }
        after = page.cursor;
    }
    Ok(FoldedTimer {
        doc,
        cursor: target,
        corrupt,
    })
}

/// 把一条 `timer.changed` 的载荷解码成 [`TimerDoc`]。
///
/// 两种形状都接受（与 `crates/storage-sqlite` 的 `parse_timer_payload` 同规则）：
/// 裸快照（客户端 outbox 与本端点的写法）与 `{ "doc": ... }` 包装（便于同帧携带命令
/// 之类的元信息）。载荷里的 `doc_id` 必须就是 `timer:main`：对不上说明这份快照属于
/// 别的文档或写错了流，应用它会把本账号唯一的番茄钟文档污染成别人的状态。
pub(crate) fn decode_timer_doc(event: &EventEnvelope) -> Result<TimerDoc, TimerFoldFailure> {
    let doc = match serde_json::from_value::<TimerDoc>(event.payload.clone()) {
        Ok(doc) => doc,
        Err(bare_error) => {
            // 裸快照解不出来时才试包装形状：包装里的 `doc` 才是快照本体。
            let Some(inner) = event.payload.get("doc") else {
                return Err(TimerFoldFailure::Corrupt(format!(
                    "timer.changed 载荷不是合法的番茄钟快照（seq {}）: {bare_error}",
                    event.seq
                )));
            };
            serde_json::from_value::<TimerDoc>(inner.clone()).map_err(|wrapped_error| {
                TimerFoldFailure::Corrupt(format!(
                    "timer.changed 载荷不是合法的番茄钟快照（seq {}）: {bare_error} / doc: {wrapped_error}",
                    event.seq
                ))
            })?
        }
    };
    if doc.doc_id != StreamId::timer() {
        return Err(TimerFoldFailure::Corrupt(format!(
            "timer.changed 载荷 doc_id {} 不是 {}",
            doc.doc_id,
            StreamId::timer()
        )));
    }
    Ok(doc)
}

/// 把当前状态渲染成 `GET /v1/timer` 的响应体。
///
/// `remaining_ms` 与 `server_now_ms` 一起返回：前者是服务端按自己的时钟算出的权威剩余
/// 时间，后者让客户端能把两者对齐后本地平滑倒计时（不需要信任客户端的墙钟）。
///
/// `source` 是**内部诊断字段**（`projection` / `fold`），说明这次读走的是哪条路径；
/// 两条路径的状态完全等价，调用方不得依赖它做业务分支（见模块文档）。
pub(crate) fn timer_view(
    doc: &TimerDoc,
    now: Timestamp,
    cursor: u64,
    corrupt: usize,
    source: &'static str,
) -> Value {
    json!({
        "revision": doc.revision,
        "status": doc.status.as_str(),
        "mode": doc.mode.as_str(),
        "config": config_view(&doc.config),
        "cycle_index": doc.cycle_index,
        "started_at_server_ms": doc.started_at_server_ms.map(Timestamp::as_millis),
        "ends_at_server_ms": doc.ends_at_server_ms.map(Timestamp::as_millis),
        "remaining_ms": doc.remaining_ms(now),
        // 正计时的读数（非正计时为 null）：与 `remaining_ms` 互斥，
        // 壳按 `mode` 决定该显示哪一个。
        "elapsed_ms": doc.elapsed_ms(now),
        // 正在执行的计划（颗列表 + 当前第几颗）；没有计划为 null。
        "plan": doc.plan.as_ref(),
        "server_now_ms": now.as_millis(),
        // 规范化成 `dev_<uuid>`：领域 serde 里 `DeviceId` 是裸 UUID，响应里带前缀才与
        // 其它 HTTP 端点（日程、设备）的 ID 形状一致。
        "updated_by": doc.updated_by.to_string(),
        "cursor": cursor,
        // 被跳过的坏事件数，恒出现：隐藏它会让「没有坏数据」与「服务端不支持」无法区分。
        // 投影路径恒为 0：坏载荷在写入投影时就被跳过，而「最后一条事件没进投影」会触发
        // 高水位回退（折叠会如实计数）。
        "corrupt_events": corrupt,
        // 内部诊断字段（不属于协议契约），见函数文档。
        "source": source,
    })
}

/// 阶段配置的 JSON 形状（显式逐字段，而不是 `serde_json::to_value`：
/// 这里的字段是固定的四个整数，不需要一条可能失败的序列化路径）。
pub(crate) fn config_view(config: &TimerConfig) -> Value {
    json!({
        "focus_ms": config.focus_ms,
        "short_break_ms": config.short_break_ms,
        "long_break_ms": config.long_break_ms,
        "cycles_before_long_break": config.cycles_before_long_break,
    })
}

/// 折叠失败 → HTTP 响应（读、写两个端点共用）。
pub(crate) fn fold_failure_response(account_id: AccountId, failure: TimerFoldFailure) -> Response {
    match failure {
        TimerFoldFailure::Resync { cursor, reason } => {
            tracing::warn!(
                account = %account_id,
                cursor,
                reason = %reason,
                "番茄钟历史已超出可增量读取的窗口，要求重新同步"
            );
            resync_response(cursor, reason)
        }
        TimerFoldFailure::Backend(detail) => {
            tracing::error!(
                account = %account_id,
                detail = %detail,
                "折叠番茄钟流失败"
            );
            internal_error("读取番茄钟失败，请稍后重试")
        }
        TimerFoldFailure::Corrupt(detail) => {
            tracing::error!(
                account = %account_id,
                detail = %detail,
                "番茄钟事件载荷损坏，无法返回完整状态"
            );
            internal_error("服务端番茄钟载荷损坏，无法返回完整状态")
        }
    }
}

/// 409：历史已不可增量读取（裁剪 / 空洞），调用方必须重新同步。
///
/// 与 `GET /v1/agenda`、`GET /v1/runs/{run_id}` 使用同一个错误码与同一组 `reason` 取值，
/// 客户端只写一套分支。
pub(crate) fn resync_response(cursor: u64, reason: ReplayGap) -> Response {
    (
        StatusCode::CONFLICT,
        Json(json!({
            "error": ErrorCode::ResyncRequired.as_str(),
            "message": "该账号的番茄钟历史已超出可增量读取的窗口，不能返回残缺状态",
            "reason": gap_reason(reason),
            "stream": StreamId::timer().to_string(),
            "cursor": cursor,
        })),
    )
        .into_response()
}

/// 补发失败原因的线上名，与 [`ReplayGap`] 的 `Display` 一致。
///
/// 显式枚举而不是 `to_string()`：这些字符串是对外诊断契约，新增变体时编译器会提醒
/// 回来决定线上名（与日程、消息、Run 端点保持同一组取值）。
pub(crate) const fn gap_reason(reason: ReplayGap) -> &'static str {
    match reason {
        ReplayGap::WindowExceeded => "window_exceeded",
        ReplayGap::Trimmed => "trimmed",
        ReplayGap::UnknownStream => "unknown_stream",
    }
}
