//! 番茄钟端点的子模块：parse

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::submit::*;
#[allow(unused_imports)]
use super::*;

/// 已解析的命令与它在请求里的名字。
///
/// 名字单独留着是因为 `complete` 与 `skip` 映射到同一条领域命令，但前者在 `idle` 下
/// 必须被拒绝（见模块文档）。保留请求原文让 409 的 `from/command` 说的是用户真正发的
/// 那条命令，而不是被别名替换后的 `skip`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedCommand {
    /// 已校验的领域命令。
    pub(crate) command: TimerCommand,
    /// 请求里的命令名（`COMMAND_NAMES` 之一）。
    pub(crate) name: &'static str,
}

/// 解析并校验 `POST /v1/timer` 的请求体。
///
/// # 字段
///
/// | 字段 | 必填 | 说明 |
/// | --- | --- | --- |
/// | `command` | 是 | `start` / `pause` / `resume` / `reset` / `skip` / `complete` / `update_config` / `start_count_up` / `start_plan` |
/// | `config` | 仅 `update_config` | `{ focus_ms, short_break_ms, long_break_ms, cycles_before_long_break }` |
/// | `rounds` | 仅 `start_plan` | `[{ focus_ms, break_after_ms, long_break }]`（1..=24 颗） |
///
/// `complete` 是 `skip` 的同义词：领域层没有「完成」这一支，是否完成由实际 elapsed 决定
/// （见模块文档）。两条命令的唯一区别是 `idle` 下 `complete` 返回 409，而 `skip` 是
/// 「开始专注」。
///
/// `config` 出现在别的命令上时返回 400，而不是静默忽略：调用方显然在表达「改配置」，
/// 静默丢弃会让界面显示新时长、服务端仍按旧时长计时，而两边都「看起来成功」。
/// 服务端权威字段（`revision` / `status` / 锚点）不接受客户端指定——它们由
/// [`TimerDoc::apply`] 按服务端时刻算出。
pub(crate) fn parse_command(body: &Value) -> Result<ParsedCommand, String> {
    let Some(object) = body.as_object() else {
        return Err(format!(
            "请求体必须是 JSON 对象：{{ \"command\": \"{}\" }}",
            COMMAND_NAMES.join("\" | \"")
        ));
    };
    let Some(raw) = object.get("command").and_then(Value::as_str) else {
        return Err(format!(
            "缺少字符串字段 command（可选值：{}）",
            COMMAND_NAMES.join(" / ")
        ));
    };
    // 显式 `null` 与省略等价（客户端把 `GET` 里读到的 `null` 原样传回来时不该被当成
    // 「指定了一个空配置」）。
    let config_present = object.get("config").is_some_and(|value| !value.is_null());

    let command = match raw {
        "start" => TimerCommand::Start,
        "pause" => TimerCommand::Pause,
        "resume" => TimerCommand::Resume,
        "reset" => TimerCommand::Reset,
        "skip" => TimerCommand::Skip,
        // 同义词（见函数文档）：走同一条迁移，差异只在 `submit_timer` 的前置条件。
        "complete" => TimerCommand::Skip,
        "update_config" => {
            let Some(config) = object.get("config").filter(|value| !value.is_null()) else {
                return Err(
                    "update_config 必须带 config 对象：{ focus_ms, short_break_ms, long_break_ms, cycles_before_long_break }"
                        .to_owned(),
                );
            };
            // 与读侧使用同一份领域 serde 定义；未知字段被忽略，缺字段/类型不符给出可读原因。
            let config: TimerConfig = serde_json::from_value(config.clone()).map_err(|error| {
                format!(
                    "config 结构非法（需要 focus_ms / short_break_ms / long_break_ms / cycles_before_long_break 四个整数字段）: {error}"
                )
            })?;
            // 领域校验先于任何写入：1s..=4h 与 1..=12 的边界只有 `TimerConfig::validate` 一处定义。
            config.validate().map_err(timer_config_reason)?;
            TimerCommand::UpdateConfig(config)
        }
        // 正计时：不倒数，由用户主动结束（领域层的 `StartCountUp`）。
        "start_count_up" => TimerCommand::StartCountUp,
        // 按计划起跑：颗列表由 `GET /v1/timer/plan` 算出后带回来。
        // 服务端再校验一遍（空、>24 颗、时长越界都在 `validate_plan` 里拒绝）——
        // 计划是客户端传回来的，不能假设它守规矩。
        "start_plan" => {
            let Some(rounds) = object.get("rounds").filter(|value| !value.is_null()) else {
                return Err(
                    "start_plan 必须带 rounds 数组：[{ focus_ms, break_after_ms, long_break }]"
                        .to_owned(),
                );
            };
            let rounds: Vec<rein_domain::focus::FocusRound> =
                serde_json::from_value(rounds.clone()).map_err(|error| {
                    format!(
                        "rounds 结构非法（需要 focus_ms / break_after_ms / long_break）：{error}"
                    )
                })?;
            // 空/越界先在这里给出可读的 400，领域层再兜一次底。
            if rounds.is_empty() {
                return Err("start_plan 的 rounds 至少要有一颗".to_owned());
            }
            TimerCommand::StartPlan(rounds)
        }
        other => {
            return Err(format!(
                "未知命令 {other:?}（可选值：{}）",
                COMMAND_NAMES.join(" / ")
            ));
        }
    };

    // `config` 只在 `update_config` 上有意义（见函数文档）：静默丢弃会让界面显示新时长、
    // 服务端仍按旧时长计时，而两边都「看起来成功」。
    if raw != "update_config" && config_present {
        return Err("config 只在 command=update_config 时接受".to_owned());
    }
    // 走到这里的 `raw` 必然与 `COMMAND_NAMES` 的一项相等（上面的 `other` 分支已拒绝其它值），
    // 但 `raw` 是请求体里的 `&str`，生命周期不属于 `'static`：用查表把名字提成静态字面量。
    let name = COMMAND_NAMES
        .iter()
        .copied()
        .find(|candidate| *candidate == raw)
        .ok_or_else(|| format!("未知命令 {raw:?}（可选值：{}）", COMMAND_NAMES.join(" / ")))?;
    Ok(ParsedCommand { command, name })
}

/// 把配置校验错误翻成可执行的中文 400 原因。
pub(crate) fn timer_config_reason(error: DomainError) -> String {
    match error {
        DomainError::InvalidTimerConfig(reason) => format!(
            "config 非法：{reason}（focus_ms / short_break_ms / long_break_ms 必须是 1000..=14400000 的毫秒数，cycles_before_long_break 必须是 1..=12）"
        ),
        other => format!("config 非法：{other}"),
    }
}

/// 从 `idempotency-key` 请求头派生 [`OpId`]；缺省时生成一个新操作。
///
/// 存在但无法解析时返回 400，而不是悄悄生成新 op：静默忽略客户端给的幂等键会让它在重试
/// 时写出第二条事件，而错误还被藏在「成功」里（与消息端点、日程写端点同一理由）。
pub(crate) fn op_id_from_headers(headers: &HeaderMap) -> Result<OpId, Response> {
    match headers.get(IDEMPOTENCY_KEY_HEADER) {
        None => Ok(OpId::new()),
        Some(value) => {
            let Ok(raw) = value.to_str() else {
                return Err(invalid_request(
                    "请求头 idempotency-key 不是合法的 UTF-8 文本",
                ));
            };
            OpId::parse(raw).map_err(|_| {
                invalid_request("请求头 idempotency-key 不是合法的 op_id（形如 op_<uuid>）")
            })
        }
    }
}

/// 为 HTTP 调用派生一个稳定的设备标识（幂等作用域与事件里的 actor）。
///
/// `AccountId` 与 `DeviceId` 共用 UUIDv7 文本形状，只是前缀不同。复用账号 UUID 作为设备
/// UUID 能保证：同一账号的所有 HTTP 请求共享同一个幂等作用域（与
/// `routes_messages::http_device`、`routes_agenda_write::http_device` 的推导**必须一致**，
/// 否则同一个 `idempotency-key` 在消息、日程与番茄钟之间会看到三个不同的命名空间），
/// 不同账号之间仍然隔离；且不引入任何新依赖。它不是一台真实设备，只用于
/// `idempotent_ops` 的命名空间与事件里的 `actor_device_id` / `updated_by`
/// （HTTP 客户端没有设备身份，也不能自报一个）。
///
/// 两个失败分支理论上不可达（`AccountId::to_string()` 永远产出 `acc_<uuid>`）；真的走到时
/// 只记 `error` 并退回随机设备，不 panic——服务端不能因为一个标识派生失败而丢掉整条写路径。
pub(crate) fn http_device(account: AccountId) -> DeviceId {
    let account_text = account.to_string();
    let Some(uuid) = account_text.strip_prefix("acc_") else {
        tracing::error!(
            account = %account,
            "账号文本缺少 acc_ 前缀，无法派生 HTTP 设备标识"
        );
        return DeviceId::new();
    };
    match DeviceId::parse(&format!("dev_{uuid}")) {
        Ok(device) => device,
        Err(error) => {
            tracing::error!(
                account = %account,
                error = %error,
                "派生 HTTP 设备标识失败"
            );
            DeviceId::new()
        }
    }
}
