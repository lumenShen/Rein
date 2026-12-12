//! 日程写端点的子模块：revision

#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::*;

/// 读当前投影里某个条目的 revision；`None` 表示该条目当前不存在。
///
/// # 两条路径
///
/// 1. **投影**（SQLite 后端，O(log n)）：`agenda_projection` 的 `(account_id, item_id)`
///    主键直接给出 `revision`。前提是投影追平了流高水位——落后时同一条目可能已经被
///    更新过而我们看不到，算出的 revision 会倒退，客户端的乐观并发控制随之失效。
/// 2. **折叠**（内存后端，或投影落后/损坏）：逐页 `replay_page` 只看
///    `agenda.item_upserted` / `agenda.item_deleted`。这是本端点在投影表之前的行为，
///    也是投影不可信时唯一正确的答案。
///
/// 两条路径对同一段历史必须给出同一个 `Option<revision>`：投影是折叠结果的物化，
/// 任何差异都意味着投影实现与折叠规则分叉了。
///
/// # 坏载荷怎么处理
///
/// 折叠路径里，历史 upsert 如果解析不出 [`AgendaItem`]（本端点出现之前写进去的坏数据），
/// 就无法把它的 `id` 与本次请求对上——跳过它并记一条 warn。本端点自己写不出这种事件
/// （写入前已校验），因此这只影响「历史遗留坏数据」；读侧会如实对坏数据报 500，
/// 那里的语义不由这里替它决定。投影路径的同类问题在写入投影时就已经跳过（见
/// `rein_server_store::projection`），效果相同：跳过、不影响其它条目。
///
/// # 错误
///
/// 高水位读不到、历史被裁剪/中段空洞、补发页不前进时返回可读原因：此时**算不出**
/// revision，调用方必须失败而不是猜一个值。
pub(crate) fn item_revision(
    ports: &Backend,
    account: AccountId,
    stream: &StreamId,
    item_id: EntityId,
) -> Result<Option<u64>, String> {
    // 先走投影。`Unsupported`（内存后端）与 `Stale`（落后）都必须回退折叠：
    // 后者已经有 warn 日志（见 `Backend::agenda_item_revision`），这里不重复记。
    match ports
        .agenda_item_revision(account, item_id)
        .map_err(|error| format!("读取日程投影失败: {error}"))?
    {
        ProjectionView::Ready(Some((revision, seq))) => {
            tracing::debug!(
                account = %account,
                item_id = %item_id,
                revision,
                seq,
                "按投影计算日程条目 revision"
            );
            return Ok(Some(revision));
        }
        ProjectionView::Ready(None) => return Ok(None),
        ProjectionView::Unsupported | ProjectionView::Stale => {}
    }
    fold_item_revision(ports, account, stream, item_id)
}

/// 折叠路径：把整条流重放一遍，取该条目的当前 revision。
pub(crate) fn fold_item_revision(
    ports: &Backend,
    account: AccountId,
    stream: &StreamId,
    item_id: EntityId,
) -> Result<Option<u64>, String> {
    // 先固定快照目标：扫描期间新追加的事件不属于本次计算，与读侧 `fold_stream` 同理。
    let target = ports
        .last_seq(account, stream)
        .map_err(|error| format!("读取日程高水位失败: {error}"))?;
    let mut revision: Option<u64> = None;
    let mut after = 0u64;
    while after < target {
        let outcome = ports
            .replay_page(account, stream, after, REPLAY_PAGE_LIMIT)
            .map_err(|error| format!("读取日程事件失败: {error}"))?;
        let page = match outcome {
            ReplayResult::Events(page) => page,
            ReplayResult::SnapshotRequired { reason, .. } => {
                return Err(format!(
                    "日程历史不可增量读取（{reason}），无法确定条目 revision"
                ));
            }
        };
        if page.events.is_empty() {
            // 高水位说还有事件，补发却是空的：窗口与页边界不一致，不能拿部分结果算 revision。
            return Err(format!(
                "日程流在 seq {after} 之后没有可补发事件，但高水位是 {target}"
            ));
        }
        for event in &page.events {
            match event.kind.as_str() {
                AGENDA_ITEM_UPSERTED => {
                    match serde_json::from_value::<AgendaItem>(event.payload.clone()) {
                        Ok(item) if item.id == item_id => revision = Some(item.revision),
                        // 别的条目：与本次请求无关。
                        Ok(_) => {}
                        Err(error) => {
                            tracing::warn!(
                                account = %account,
                                seq = event.seq,
                                error = %error,
                                "日程历史里的 upsert 载荷无法解析，跳过（本端点不再产生这种事件）"
                            );
                        }
                    }
                }
                AGENDA_ITEM_DELETED => {
                    // 删除会让条目「不存在」；两种 id 写法都认（与读侧 parse_entity_id 一致）。
                    let deleted = event
                        .payload
                        .get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|raw| parse_entity_id(raw).is_some_and(|id| id == item_id));
                    if deleted {
                        revision = None;
                    }
                }
                // 未知 kind 不属于日程投影：跳过。
                _ => {}
            }
        }
        if page.cursor <= after {
            // 不前进会让循环永不结束；后端不该返回这种页，真遇到按内部错误上报。
            return Err(format!(
                "日程补发 cursor 未前进（after={after}, cursor={}）",
                page.cursor
            ));
        }
        after = page.cursor;
    }
    Ok(revision)
}
