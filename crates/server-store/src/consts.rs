//! `server-store` 子模块：consts

pub(crate) const RETAINED_FROM: u64 = 1;

/// 会话列表的默认页大小（请求未给 `limit` 时）。
///
/// 与 `REPLAY_PAGE_LIMIT` / 日程端点一致：侧栏一次显示几十条，200 足够覆盖首屏，
/// 又不会把“账号里有几万个会话”的情况变成一次巨型响应。
pub const DEFAULT_CONVERSATION_LIMIT: usize = 200;

/// 会话列表的硬上限（`limit=0` 也取这个值）。
///
/// 没有上限的 `limit` 会把一次 HTTP 请求变成 OOM；`0` 按上限处理，与消息/日程端点的
/// 读路径约定一致。
pub const MAX_CONVERSATION_LIMIT: usize = 500;
