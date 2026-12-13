//! 番茄钟端点的子模块：consts

#[allow(unused_imports)]
use super::*;

/// 非法状态迁移的错误码。
///
/// 协议的错误码表里没有「番茄钟迁移非法」，而 `crates/**` 不在本端点的改动范围里，
/// 因此这里用一个**本端点自述**的扩展码字面量：它只出现在 `POST /v1/timer` 的 409 响应体，
/// 不进入协议帧，也不参与 `ErrorCode::is_retryable_default` 的重试判定。
/// 语义与 `REVISION_CONFLICT` 一类「别重试同一请求」的错误相同：改状态之后重发才有意义。
pub(crate) const TIMER_INVALID_TRANSITION: &str = "TIMER_INVALID_TRANSITION";

/// 命令名清单，用于 400 的可读提示（与 [`TimerCommand::name`] 的取值一致，外加 `complete`）。
pub(crate) const COMMAND_NAMES: [&str; 9] = [
    "start",
    "pause",
    "resume",
    "reset",
    "skip",
    "complete",
    "update_config",
    "start_count_up",
    "start_plan",
];

/// 番茄钟写进日程流时使用的来源插件（合法反向域名，见 [`PluginId::parse`]）。
///
/// 不是 `rein.timetable` / `rein.agenda` 之类已有来源：日程页按来源着色与打标签，
/// 「这条是我专注出来的」必须能一眼区分，混进课表来源会让两个概念都失真。
///
/// 定义在 `rein_domain::focus` 而不是本文件：读侧（壳的今日记录、专注统计）与写侧
/// 必须认同一个字符串，两边各写一份 `"rein.focus"` 迟早会漂。
pub(crate) use rein_domain::focus::FOCUS_SOURCE_PLUGIN;

/// 一段专注至少持续多久才值得写进历史。
///
/// 误点「开始专注」再立刻「跳过」不该在日程里留下一条「专注 1 分钟」：那不是记录，
/// 是噪声。1 秒是可观察的最低限度（短于它连一次真实的注意力投入都谈不上）。
///
/// 与 [`FOCUS_SOURCE_PLUGIN`] 同理，来自领域层：读侧也要用同一个门槛判断
/// 「这条记录是不是噪声」。
pub(crate) use rein_domain::focus::MIN_RECORDED_FOCUS_MS;
