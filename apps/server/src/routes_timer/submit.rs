//! 番茄钟端点的子模块：submit

#[allow(unused_imports)]
use super::focus::*;
#[allow(unused_imports)]
use super::fold::*;
#[allow(unused_imports)]
use super::*;

/// 已通过校验、等待定序的一次番茄钟命令。
#[derive(Debug)]
pub(crate) struct TimerDraft {
    /// 账号来自已认证请求，绝不从请求体读取。
    pub(crate) account_id: AccountId,
    /// 合成的 HTTP 设备（幂等作用域 + 事件里的 `actor_device_id` / `updated_by`）。
    pub(crate) device_id: DeviceId,
    /// `idempotency-key` 派生的操作标识。
    pub(crate) op_id: OpId,
    /// 已校验的语义命令（`update_config` 的配置也已通过 `TimerConfig::validate`）。
    pub(crate) command: TimerCommand,
    /// 请求里的命令名（`skip` / `complete` 语义相同，但 `complete` 在 `idle` 下要被拒绝）。
    pub(crate) name: &'static str,
}

/// 阻塞线程里得到的结果。
///
/// 不直接用 `Result<Ack, _>`：非法迁移（409）、非法配置（400）与折叠失败（409/500）
/// 必须各有自己的出口，否则调用方只能在「假装成功」与「500」之间二选一。
#[derive(Debug)]
pub(crate) enum TimerOutcome {
    /// `submit` 返回的 ACK（可能是 Accepted / Duplicate / Rejected）。
    ///
    /// 装箱：`TimerAck` 内嵌整条权威事件与可选的日程事件，是枚举里最大的一支；其余分支
    /// 只有一句错误文本，不装箱会让每个值都占近 400 字节（clippy::large_enum_variant）。
    Ack(Box<TimerAck>),
    /// 领域规则拒绝：非法迁移（409）或配置非法（400）。
    Domain(DomainError),
    /// 读不出当前状态（裁剪 / 后端故障），无法应用命令。
    FoldFailed(TimerFoldFailure),
    /// 已校验的快照无法序列化（理论上不可达；真出现只能 500）。
    Encode(String),
    /// 幂等查询或 `submit` 本身失败（策略 / 幂等冲突 / 后端）。
    Rejected(CoreServerError),
}

/// 一次番茄钟写入的权威结果，外加它顺带产生的专注记录。
#[derive(Debug)]
pub(crate) struct TimerAck {
    /// `timer.changed` 的 ACK（`Duplicate` 时是**首次**的权威事件）。
    pub(crate) ack: Ack,
    /// 本次命令结束时追加到 `agenda:<账号>` 的 `rein.focus` 事件。
    ///
    /// `None` 有三种情况：结束的不是专注段、段太短不值得记录、日程写入失败（已记 error
    /// 日志）。扇出与计数只看这里——`ack.event` 属于 `timer:main`，两者不能混。
    pub(crate) focus_event: Option<EventEnvelope>,
}

/// 在写锁内完成一次命令：幂等查询 → 折叠当前状态 → 应用 → `submit` → 写专注记录。
///
/// # 为什么整个流程都在同一把锁里
///
/// 「当前状态」与「写入的新状态」必须是同一个时刻的视图，否则两个并发 `start` 会都读到
/// `idle`、各自算出同一个 `revision` 并各写一条 `timer.changed`（见模块文档）。
/// 锁由 [`std::sync::Mutex`] 串行化，代价是写路径吞吐受限——这与
/// [`AppState::command`] 的既有设计一致（日程写端点、WS 命令分支同样如此）。
///
/// 专注记录也在同一把锁内追加：它必须与「结束这个专注段」的状态迁移原子地成对出现，
/// 否则两次并发 `complete` 可能各写一条记录（第二次读到的是旧状态）。
///
/// `now` 在**锁内**取：等锁的时间不该算进用户的专注时长里。
pub(crate) fn submit_timer(state: &Arc<AppState>, draft: TimerDraft) -> TimerOutcome {
    let TimerDraft {
        account_id,
        device_id,
        op_id,
        command,
        name,
    } = draft;
    let stream = StreamId::timer();
    let mut service = state.command.lock().unwrap_or_else(PoisonError::into_inner);
    let now = Timestamp::system_now();
    let context = CommandContext {
        account_id,
        device_id,
        // 事件 `server_ts` 用服务端时刻：客户端时间只用于展示，排序只认 `seq`。
        received_at: now,
    };

    let mut submission = Submission {
        op_id,
        stream_id: stream.clone(),
        kind: TIMER_CHANGED.to_owned(),
        // 见模块文档：HTTP 客户端不提交文档，冲突判定由「当前状态 + 命令」完成。
        expected_revision: None,
        correlation_id: None,
        // 由下面按「首次 / 幂等重放」两种情形填入。
        payload: Value::Null,
    };

    // 幂等重试要拿回**首次**的 seq 与状态，且不能再写一条事件。`submit` 用
    // `stream|kind|revision|payload` 的哈希判定「同一请求」，而载荷里含服务端算出的
    // 锚点与 revision——重试时重新折叠会得到不同的值，被当成「同 op 不同请求体」
    // （DUPLICATE_OP）。因此同一个键就原样复用首次载荷，让 `submit` 走
    // `AckStatus::Duplicate` 分支。
    //
    // 重放**不补写**专注记录：`Duplicate` 说明首次提交已经写过了（记录与状态迁移在同一
    // 把锁内完成），再写一次只会多一条。真正的补偿不在这里——见模块文档。
    let stored = match IdempotencyStore::lookup(service.ports(), account_id, device_id, op_id) {
        Ok(stored) => stored,
        Err(error) => return TimerOutcome::Rejected(error),
    };
    if let Some(stored) = stored {
        if stored.kind != TIMER_CHANGED || stored.stream_id != stream {
            // 同一个操作键在别的流/别的种类上用过：这不是本端点的一次重放。
            // 如实报 DUPLICATE_OP，绝不把别人的结果冒充成本次的结果。
            return TimerOutcome::Rejected(CoreServerError::IdempotencyConflict { op_id });
        }
        submission.payload = stored.payload.clone();
        let outcome = submit_and_wrap(&mut service, &context, submission);
        return finish_timer_ack(&mut service, &context, outcome, None);
    }

    // 首次写入：先折叠当前状态。折叠与随后的 `submit` 在同一把锁内，因此这里读到的
    // 就是写入时的状态（见模块文档）。
    let current = match fold_timer_stream(service.ports(), account_id) {
        Ok(FoldedTimer { doc, .. }) => doc.unwrap_or_else(|| TimerDoc::new(device_id)),
        Err(failure) => return TimerOutcome::FoldFailed(failure),
    };
    // `complete` 与 `skip` 同义，但 `idle` 下没有可完成的阶段（`skip` 在那里是「开始专注」）。
    // 把它当「开始专注」执行会让一个名为 complete 的请求悄悄开始一段专注，与请求的字面
    // 意思相反，因此这里显式拒绝。
    if name == "complete" && current.status == TimerStatus::Idle {
        return TimerOutcome::Domain(DomainError::InvalidTimerTransition {
            from: current.status.as_str(),
            command: name,
        });
    }
    // **应用之前**算出被结束的专注段：应用之后 `mode` / `started_at_server_ms` 已经是下一段。
    let ended_focus = ending_focus_segment(&current, &command, now);
    let mut doc = current;
    // 领域校验先于任何写入：非法迁移不得占 `seq`、不得写事件、不得进幂等表。
    // `apply` 成功时 `revision` 自增，失败时文档不变。
    if let Err(error) = doc.apply(&command, now, device_id) {
        return TimerOutcome::Domain(error);
    }
    // 落库的是**已校验类型重新序列化**的结果：客户端原文不进入事件流，载荷形状因此
    // 始终与读侧（本端点的折叠、客户端 SQLite 投影）能解析的那一份一致。
    submission.payload = match serde_json::to_value(&doc) {
        Ok(payload) => payload,
        Err(error) => return TimerOutcome::Encode(error.to_string()),
    };
    let outcome = submit_and_wrap(&mut service, &context, submission);
    finish_timer_ack(&mut service, &context, outcome, ended_focus.as_ref())
}

/// 番茄钟事件被接受时追加专注记录，并把两条事件一起交给调用方扇出。
///
/// 只在 `Accepted` 分支写：`Duplicate` 已经写过，`Rejected` 什么都没发生。
/// 日程写入失败不影响本次响应的状态（理由见模块文档），只记 `error` 审计日志。
pub(crate) fn finish_timer_ack(
    service: &mut CommandService<Backend>,
    context: &CommandContext,
    outcome: TimerOutcome,
    ended_focus: Option<&FocusSegment>,
) -> TimerOutcome {
    let TimerOutcome::Ack(ack) = outcome else {
        return outcome;
    };
    let TimerAck { ack, .. } = *ack;
    let focus_event = match (ack.status, ended_focus) {
        (AckStatus::Accepted, Some(segment)) => append_focus_record(service, context, segment),
        _ => None,
    };
    TimerOutcome::Ack(Box::new(TimerAck { ack, focus_event }))
}

/// `submit` 的薄包装：把 `Result` 折进 [`TimerOutcome`]。
pub(crate) fn submit_and_wrap(
    service: &mut CommandService<Backend>,
    context: &CommandContext,
    submission: Submission,
) -> TimerOutcome {
    match service.submit(context, submission) {
        Ok(ack) => TimerOutcome::Ack(Box::new(TimerAck {
            ack,
            focus_event: None,
        })),
        Err(error) => TimerOutcome::Rejected(error),
    }
}
