//! 日程写端点的子模块：submit

#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::revision::*;
#[allow(unused_imports)]
use super::*;

/// 已通过校验、等待定序的一次 upsert。
///
/// `item.revision` 此时是**占位值**（0）：真正的 revision 必须在持有写锁时按投影计算，
/// 否则两个并发请求会算出同一个「当前 revision」（见模块文档）。
#[derive(Debug)]
pub(crate) struct UpsertDraft {
    /// 账号 / 设备 / 服务端时刻（`submit` 只认这里的账号，不读载荷）。
    pub(crate) context: CommandContext,
    /// 固定为 `agenda:<当前账号>`：调用方无法写入别人的流。
    pub(crate) stream_id: StreamId,
    /// `idempotency-key` 派生的操作标识。
    pub(crate) op_id: OpId,
    /// 已校验的条目（`revision` 为占位值）。
    pub(crate) item: AgendaItem,
    /// 客户端是否显式给了 `item_id`。
    ///
    /// 只有显式给了才参与幂等重试的语义比较：省略时每次请求都会生成新 ID，重试不该因此
    /// 被当成「另一个请求」。
    pub(crate) item_id_supplied: bool,
    /// 客户端显式给了哪些字段（PATCH 合并用）。
    pub(crate) provided: ProvidedFields,
    /// 客户端是否显式给了 `source_entity_id`。
    ///
    /// 省略时它被推导成 `ent_<item_id>`；`item_id` 也是服务端生成的话，这个推导值每次重试
    /// 都不同。它同样不能参与幂等重试的语义比较，否则同一个幂等键的合法重发会被判成
    /// 「另一个请求」（DUPLICATE_OP）。
    pub(crate) source_entity_id_supplied: bool,
}

/// 已通过解析、等待定序的一次删除。
#[derive(Debug)]
pub(crate) struct DeleteDraft {
    /// 账号 / 设备 / 服务端时刻。
    pub(crate) context: CommandContext,
    /// 固定为 `agenda:<当前账号>`。
    pub(crate) stream_id: StreamId,
    /// `idempotency-key` 派生的操作标识。
    pub(crate) op_id: OpId,
    /// 要删除的条目（已规范化为 `ent_<uuid>` 的领域值）。
    pub(crate) item_id: EntityId,
}

/// 阻塞线程里得到的结果。
///
/// 不直接用 `Result<Ack, _>`：删除的「条目本来就不存在」既不是成功写入也不是错误，
/// 它必须有自己的出口（204），否则调用方只能在「假装写了」与「报错」之间二选一。
#[derive(Debug)]
pub(crate) enum BlockingOutcome {
    /// `submit` 返回的 ACK（可能是 Accepted / Duplicate / Rejected）。
    ///
    /// 装箱：`Ack` 内嵌整条权威事件，是整个枚举里最大的一支；其余分支只有一句错误文本，
    /// 不装箱会让每个 `BlockingOutcome` 值都占近 400 字节（clippy::large_enum_variant）。
    Ack(Box<Ack>),
    /// 删除时条目不在投影里：幂等成功，不写事件。
    Missing,
    /// 读不出当前投影（历史被裁剪 / 后端故障），无法计算 revision。
    Unavailable(String),
    /// 已校验的条目无法序列化（理论上不可达；真出现只能 500）。
    Encode(String),
    /// 幂等查询或 `submit` 本身失败（策略 / 幂等冲突 / 后端）。
    Rejected(CoreServerError),
    /// 合并后的领域校验不通过（空标题 / 非法区间 / 非法循环）。
    ///
    /// 单独一支是为了回到 400。走 `Rejected` 会被 `CoreServerError::from(DomainError)`
    /// 映射成 `INTERNAL_RETRYABLE`（500），而那会让客户端以为「重试就好」——
    /// 实际上请求本身是错的，重试永远失败。
    Invalid(String),
}

/// 在写锁内完成一次 upsert：幂等查询 → 计算 revision → `submit`。
///
/// # 为什么整个流程都在同一把锁里
///
/// 幂等查询、revision 计算与 `submit` 三者看到的状态必须一致。任意两段之间放锁都会出现
/// 「判定用的是旧状态、写入用的是新状态」：两个并发请求算出同一个 revision，或者幂等记录
/// 在查询与写入之间被别的请求写进去。锁由 [`std::sync::Mutex`] 串行化，代价是写路径吞吐
/// 受限——这与 `AppState::command` 的既有设计一致。
pub(crate) fn submit_upsert(state: &Arc<AppState>, draft: UpsertDraft) -> BlockingOutcome {
    let UpsertDraft {
        context,
        stream_id,
        op_id,
        item,
        item_id_supplied,
        source_entity_id_supplied,
        provided,
    } = draft;
    let mut service = state.command.lock().unwrap_or_else(PoisonError::into_inner);

    // PATCH 语义：更新时，请求里没给的字段保留旧值。
    //
    // 没有这一步，`POST /v1/agenda` 就是整体替换——改标题会清空备注、
    // 把 `source_plugin` 重置成缺省的「课表」，而且不报错。2026-12-11 之前
    // 四个调用点里有三个在制造这个问题。
    let item = if item_id_supplied {
        match service.ports().agenda_item(context.account_id, item.id) {
            Ok(Some(previous)) => {
                match serde_json::from_str::<AgendaItem>(&previous.payload_json) {
                    Ok(previous_item) => merge_upsert(previous_item, item, provided),
                    // 旧载荷解不开时不合并：宁可让这次写入覆盖，也不要基于坏数据拼接。
                    Err(_) => item,
                }
            }
            // 读不到旧值（新建竞态 / 后端故障）时退化成整体替换，由 validate 兜底。
            _ => item,
        }
    } else {
        item
    };
    // 合并之后再校验：新建时空标题/零区间会被拒，更新时由旧值补全后通过。
    // 这里不能用 —— 返回  而不是 。
    if let Err(error) = item.validate() {
        return BlockingOutcome::Invalid(domain_reason(error));
    }

    let stored = match IdempotencyStore::lookup(
        service.ports(),
        context.account_id,
        context.device_id,
        op_id,
    ) {
        Ok(stored) => stored,
        Err(error) => return BlockingOutcome::Rejected(error),
    };

    let mut submission = Submission {
        op_id,
        stream_id: stream_id.clone(),
        kind: AGENDA_ITEM_UPSERTED.to_owned(),
        // 条目 revision 写在载荷里；流级 `expected_revision` 是文档类流的乐观并发控制，
        // 日程流没有「整份文档」版本可言，传 `None` 才不会因为无关的其它条目而冲突。
        expected_revision: None,
        correlation_id: None,
        // 由下面按「首次 / 幂等重放」两种情形填入。
        payload: Value::Null,
    };

    if let Some(stored) = stored.as_ref() {
        // 幂等重试要拿回**首次**的 seq 与 revision，且不能再写一条事件。`submit` 用
        // `stream|kind|revision|payload` 的哈希判定「同一请求」，而载荷里含服务端算出的
        // `revision`——重试时重新算会得到不同的值，被当成「同 op 不同请求体」
        // （DUPLICATE_OP）。因此语义相同就原样复用首次载荷，让 `submit` 走
        // `AckStatus::Duplicate` 分支；语义不同则保留新载荷，由 `submit` 如实返回冲突，
        // 绝不把一次不同的写入伪装成「已写入」。
        submission.payload = if same_upsert_request(
            stored,
            context.account_id,
            &item,
            item_id_supplied,
            source_entity_id_supplied,
        ) {
            stored.payload.clone()
        } else {
            match serde_json::to_value(&item) {
                Ok(payload) => payload,
                Err(error) => return BlockingOutcome::Encode(error.to_string()),
            }
        };
        return submit_and_wrap(&mut service, &context, submission);
    }

    // 首次写入（该幂等键没有记录）：按当前投影算 revision。
    // 读失败时不能猜一个值——猜错会让客户端的乐观并发控制彻底失效，宁可 500 让它重试。
    let current = match item_revision(service.ports(), context.account_id, &stream_id, item.id) {
        Ok(current) => current,
        Err(detail) => return BlockingOutcome::Unavailable(detail),
    };
    let mut item = item;
    // `saturating_add`：历史里可能存在一个 `u64::MAX` 的 revision（例如插件直写），
    // 溢出不能让服务端在调试构建里 panic。
    item.revision = current.unwrap_or(0).saturating_add(1);
    // 落库的是**已校验类型重新序列化**的结果：客户端原文（未知字段、多余键）不进入事件流。
    submission.payload = match serde_json::to_value(&item) {
        Ok(payload) => payload,
        Err(error) => return BlockingOutcome::Encode(error.to_string()),
    };
    submit_and_wrap(&mut service, &context, submission)
}

/// 在写锁内完成一次删除：幂等查询 → 存在性检查 → `submit`。
pub(crate) fn submit_delete(state: &Arc<AppState>, draft: DeleteDraft) -> BlockingOutcome {
    let DeleteDraft {
        context,
        stream_id,
        op_id,
        item_id,
    } = draft;
    let mut service = state.command.lock().unwrap_or_else(PoisonError::into_inner);

    let stored = match IdempotencyStore::lookup(
        service.ports(),
        context.account_id,
        context.device_id,
        op_id,
    ) {
        Ok(stored) => stored,
        Err(error) => return BlockingOutcome::Rejected(error),
    };

    let mut submission = Submission {
        op_id,
        stream_id: stream_id.clone(),
        kind: AGENDA_ITEM_DELETED.to_owned(),
        expected_revision: None,
        correlation_id: None,
        // 与 `AgendaFold` / SQLite 投影的约定一致：删除载荷只有 `id`，且领域 serde 把
        // `EntityId` 写成裸 UUID。带前缀只出现在 HTTP 与帧的 ID 文本里。
        payload: json!({ "id": item_id.as_uuid().to_string() }),
    };

    if let Some(stored) = stored.as_ref() {
        // 同一个幂等键重发：语义相同就复用首次载荷（让 `submit` 回 Duplicate 与首次 seq），
        // 不同则交给 `submit` 报 DUPLICATE_OP。
        if same_delete_request(stored, context.account_id, &stream_id, item_id) {
            submission.payload = stored.payload.clone();
        }
        return submit_and_wrap(&mut service, &context, submission);
    }

    // 条目不存在 → 幂等 204，不写事件（见模块文档）。这里必须在**同一把锁**里查，
    // 否则两次并发删除会都以为对方还没删，各写一条删除事件（虽然后折叠仍幂等，
    // 但白占一个 seq 并扇出一条空事件）。
    match item_revision(service.ports(), context.account_id, &stream_id, item_id) {
        Ok(None) => return BlockingOutcome::Missing,
        Ok(Some(_)) => {}
        Err(detail) => return BlockingOutcome::Unavailable(detail),
    }
    submit_and_wrap(&mut service, &context, submission)
}

/// `submit` 的薄包装：把 `Result` 折进 [`BlockingOutcome`]。
pub(crate) fn submit_and_wrap(
    service: &mut CommandService<Backend>,
    context: &CommandContext,
    submission: Submission,
) -> BlockingOutcome {
    match service.submit(context, submission) {
        Ok(ack) => BlockingOutcome::Ack(Box::new(ack)),
        Err(error) => BlockingOutcome::Rejected(error),
    }
}
