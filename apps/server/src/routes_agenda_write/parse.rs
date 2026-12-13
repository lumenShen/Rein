//! 日程写端点的子模块：parse

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::submit::*;
#[allow(unused_imports)]
use super::*;

/// 校验通过、等待定序的 upsert。
#[derive(Debug)]
/// 客户端**显式提供**了哪些字段。
///
/// 写路径是 PATCH 语义：没给的字段保留旧值。没有这份记录就只能整体替换——
/// 那样改标题会清空备注、把来源重置成缺省值，而且不会报错（2026-12-11 发现）。
#[derive(Clone, Copy, Default)]
pub(crate) struct ProvidedFields {
    pub(crate) title: bool,
    pub(crate) status: bool,
    pub(crate) priority: bool,
    pub(crate) all_day: bool,
    pub(crate) action_route: bool,
    pub(crate) note: bool,
    pub(crate) source_plugin: bool,
    pub(crate) start_at_utc: bool,
    pub(crate) end_at_utc: bool,
    pub(crate) workout: bool,
    /// 详情插槽与用户注解。漏掉它们等于「改个标题就把教室、附件、打卡清空」。
    pub(crate) location: bool,
    pub(crate) attachments: bool,
    pub(crate) check_in: bool,
    pub(crate) detail: bool,
    pub(crate) sync_mode: bool,
    /// 重复规则与系列标识：没有它们，编辑只能是「取消重复」而不能是「换成每周三」。
    pub(crate) recurrence: bool,
    pub(crate) series_id: bool,
    /// 关联的另一条日程。原先漏了这一项：任何一次 upsert 都会把关联清掉。
    pub(crate) related_item_id: bool,
}

impl ProvidedFields {
    fn from_object(object: &serde_json::Map<String, serde_json::Value>) -> Self {
        Self {
            title: object.contains_key("title"),
            status: object.contains_key("status"),
            priority: object.contains_key("priority"),
            all_day: object.contains_key("all_day"),
            action_route: object.contains_key("action_route"),
            note: object.contains_key("note"),
            source_plugin: object.contains_key("source_plugin"),
            start_at_utc: object.contains_key("start_at_utc"),
            end_at_utc: object.contains_key("end_at_utc"),
            workout: object.contains_key("workout"),
            location: object.contains_key("location"),
            attachments: object.contains_key("attachments"),
            check_in: object.contains_key("check_in"),
            detail: object.contains_key("detail"),
            sync_mode: object.contains_key("sync_mode"),
            recurrence: object.contains_key("recurrence"),
            series_id: object.contains_key("series_id"),
            related_item_id: object.contains_key("related_item_id"),
        }
    }
}

pub(crate) struct ParsedUpsert {
    /// 领域对象（`revision` 仍是占位值 0）。
    pub(crate) item: AgendaItem,
    /// 客户端是否显式给了 `item_id`（见 [`UpsertDraft::item_id_supplied`]）。
    pub(crate) item_id_supplied: bool,
    /// 客户端是否显式给了 `source_entity_id`（见
    /// [`UpsertDraft::source_entity_id_supplied`]）。
    pub(crate) source_entity_id_supplied: bool,
    /// 客户端显式给了哪些字段（PATCH 合并用）。
    pub(crate) provided: ProvidedFields,
}

/// 解析并校验 `POST /v1/agenda` 的请求体。
///
/// # 字段
///
/// | 字段 | 必填 | 缺省 |
/// | --- | --- | --- |
/// | `title` | 是 | — |
/// | `start_at_utc` / `end_at_utc` | 是（UTC 毫秒） | — |
/// | `all_day` | 否 | `false` |
/// | `status` | 否 | `confirmed` |
/// | `priority` | 否 | `normal` |
/// | `source_plugin` | 否 | `rein.timetable` |
/// | `source_entity_id` | 否 | 派生自 `item_id`（HTTP 条目没有来源实体） |
/// | `series_id` | 否 | `null` |
/// | `time_zone` | 否 | `null`（IANA 名，如 `Asia/Shanghai`） |
/// | `recurrence` | 否 | `null` |
/// | `action_route` | 否 | `null` |
/// | `workout` | 否 | `null`（动作 → 组的结构化训练明细） |
/// | `item_id` | 否 | 服务端生成（`EntityId::new()`） |
///
/// `account_id` / `revision` / `id` 是**服务端权威字段**：显式出现即 400。静默覆盖它们
/// 会让调用方以为自己指定生效了，而实际写入的是另一个账号/另一个版本。
///
/// # 校验顺序
///
/// 1. 必填字段与形状（缺字段 / 类型不对 → 可读 400）；
/// 2. 组装完整的 [`AgendaItem`] 并 `serde_json::from_value`：这是与读侧**同一份**定义，
///    也是「写时挡住坏载荷」的实际闸门；
/// 3. 失败时由 [`diagnose_shape`] 归类成可读原因（不透传 serde 的英文报错）；
/// 4. serde 不会做的领域校验（`PluginId` / `TimeZoneId` 是 transparent over `String`）
///    与 `AgendaItem::validate`（空白标题、`start >= end`、`source_entity_id`、重复规则
///    与 `series_id` 的绑定等）。
///
/// 这里**不**实现业务规则（冲突检测、重复展开）：那些属于客户端/领域层的排程逻辑，
/// 在写入网关里做会让「能不能存」依赖当时别人的日程。
pub(crate) fn parse_upsert(body: &Value, account_id: AccountId) -> Result<ParsedUpsert, String> {
    let Some(object) = body.as_object() else {
        return Err("请求体必须是 JSON 对象".to_owned());
    };
    for (field, reason) in [
        (
            "account_id",
            "account_id 由服务端按认证账号填入，请求体不得指定",
        ),
        (
            "revision",
            "revision 由服务端按当前投影计算，请求体不得指定",
        ),
        (
            "id",
            "条目 ID 请用 item_id 字段（id 是事件载荷里的领域字段，不是请求字段）",
        ),
    ] {
        if object.contains_key(field) {
            return Err(reason.to_owned());
        }
    }

    let item_id = match optional(object, "item_id") {
        None => None,
        Some(Value::String(raw)) => Some(
            parse_entity_id(raw).ok_or_else(|| "item_id 必须是 ent_<uuid> 或裸 UUID".to_owned())?,
        ),
        Some(_) => return Err("item_id 必须是字符串或 null".to_owned()),
    };
    let item_id_supplied = item_id.is_some();
    let source_entity_id_supplied = optional(object, "source_entity_id").is_some();
    let item_id = item_id.unwrap_or_else(EntityId::new);

    // PATCH 语义：更新时这三个字段都可以省略，由 `merge_upsert` 用旧值补齐。
    // 新建（没有 `item_id`）时它们仍然必须有——那由合并后的 `validate` 拒绝空标题
    // 与非法区间来保证，而不是在解析阶段硬性 required。
    // **新建**（没有 `item_id`）时这三个字段仍然必填：没有旧值可以补。
    // 更新时才允许省略，由 `merge_upsert` 用旧值补齐。
    let title = if item_id_supplied {
        optional(object, "title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_owned()
    } else {
        required_string(object, "title")?
    };
    let start = if item_id_supplied {
        optional(object, "start_at_utc")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0)
    } else {
        required_i64(object, "start_at_utc")?
    };
    let end = if item_id_supplied {
        optional(object, "end_at_utc")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0)
    } else {
        required_i64(object, "end_at_utc")?
    };

    // 组装完整的领域载荷。`id` / `account_id` 用**裸 UUID**：领域类型的 serde 形状是
    // `#[serde(transparent)]` over `Uuid`，带前缀只会出现在 HTTP 响应与帧里。
    //
    // 重复规则与系列标识是**一对**：领域校验要求有 `recurrence` 就必须有 `series_id`。
    // 服务端**不**替调用方派生系列 ID——同一系列的多条 occurrence 必须共享同一个
    // `series_id`，服务端派生只能得到「每次写入一个系列」，等于把系列拆碎。
    let recurrence = optional(object, "recurrence")
        .cloned()
        .unwrap_or(Value::Null);
    let candidate = json!({
        "id": item_id.as_uuid().to_string(),
        "account_id": account_id.as_uuid().to_string(),
        "source_plugin": optional(object, "source_plugin")
            .cloned()
            .unwrap_or_else(|| json!(DEFAULT_SOURCE_PLUGIN)),
        // HTTP 条目没有来源实体；派生一个稳定值满足 `validate` 与投影唯一键，
        // 同一 `item_id` 重复写入因此不会与别的条目抢同一个键。
        "source_entity_id": optional(object, "source_entity_id")
            .cloned()
            .unwrap_or_else(|| json!(item_id.to_string())),
        "series_id": optional(object, "series_id").cloned().unwrap_or(Value::Null),
        "title": title,
        "start_at_utc": start,
        "end_at_utc": end,
        "time_zone": optional(object, "time_zone").cloned().unwrap_or(Value::Null),
        "all_day": optional(object, "all_day").cloned().unwrap_or(Value::Bool(false)),
        "recurrence": recurrence,
        "status": optional(object, "status").cloned().unwrap_or_else(|| json!(DEFAULT_STATUS)),
        "priority": optional(object, "priority").cloned().unwrap_or_else(|| json!(DEFAULT_PRIORITY)),
        "action_route": optional(object, "action_route").cloned().unwrap_or(Value::Null),
        // 更新是**整体替换**语义：不传 `note` 就会清空备注。
        // 三个更新路径（改标题 / 切状态 / 存备注）都必须带上它，
        // 否则「改个标题把备注弄丢了」。
        "note": optional(object, "note").cloned().unwrap_or(Value::Null),
        // 训练明细是结构化数据：不传时由 `merge_upsert` 保留旧值，否则「改个标题」会把
        // 动作清单清空——那是用户照着再练一遍的唯一依据。
        "workout": optional(object, "workout").cloned().unwrap_or(Value::Null),
        // 位置 / 附件 / 打卡 / 插件插槽 / 归属：与 `workout` 同一处理——缺省按「没有」
        // 解析，由 `merge_upsert` 决定要不要保留旧值。
        "location": optional(object, "location").cloned().unwrap_or(Value::Null),
        "attachments": optional(object, "attachments").cloned().unwrap_or_else(|| json!([])),
        "check_in": optional(object, "check_in").cloned().unwrap_or(Value::Null),
        "detail": optional(object, "detail").cloned().unwrap_or(Value::Null),
        "sync_mode": optional(object, "sync_mode").cloned().unwrap_or(Value::Null),
        // 关联的另一条日程。读侧给的是 `ent_<uuid>`，领域 serde 只认裸 UUID：
        // 两种写法都接受，否则「把 GET 读到的条目原样 POST 回去」会 400。
        "related_item_id": optional(object, "related_item_id")
            .and_then(Value::as_str)
            .and_then(parse_entity_id)
            .map_or(Value::Null, |id| json!(id.as_uuid().to_string())),
        // 占位：真正值在 `submit_upsert` 里按投影算，读侧只看最终落库的那一份。
        "revision": 0,
    });

    // 这就是修掉「一条坏载荷让整个账号日程永久 500」的那一步：任何写进事件的载荷都必须
    // 能按读侧同一份 serde 定义解析出来。
    let item: AgendaItem = serde_json::from_value(candidate.clone()).map_err(|error| {
        tracing::debug!(error = %error, "日程请求体无法反序列化成 AgendaItem");
        diagnose_shape(&candidate)
    })?;

    // `AgendaItem::validate` 不覆盖标题长度与 `interval_weeks == 0`（域类型可以反序列化
    // 出这两种值），在写入口补上：它们是「存进去之后读侧也解释不了/渲染不了」的数据。
    if item.title.chars().count() > MAX_AGENDA_TITLE_CHARS {
        return Err(format!("title 超过 {MAX_AGENDA_TITLE_CHARS} 字符上限"));
    }
    if let Some(rule) = &item.recurrence {
        if rule.interval_weeks == 0 {
            return Err("recurrence.interval_weeks 必须 ≥ 1".to_owned());
        }
        if rule.weekdays.is_empty() {
            return Err("recurrence.weekdays 不能为空".to_owned());
        }
    }
    // `PluginId` / `TimeZoneId` 的 serde 是 `#[serde(transparent)]` over `String`：
    // 反序列化**不做**领域校验（只有 `parse` 会）。写入口必须补上，否则
    // `source_plugin: "not a plugin"` 这类脏值会直接进事件流，投影键与展示都会拿到它。
    if PluginId::parse(item.source_plugin.as_str()).is_err() {
        return Err("source_plugin 必须是反向域名形式的插件 ID（形如 rein.timetable）".to_owned());
    }
    if let Some(zone) = &item.time_zone
        && TimeZoneId::parse(zone.as_str()).is_err()
    {
        return Err(format!(
            "time_zone 不是合法的 IANA 时区标识：{:?}",
            zone.as_str()
        ));
    }
    // 领域 `validate` 把「action_route 过长」复用成 `InvalidRecurrence`，直接把领域错误
    // 展开会得到「recurrence 非法：action_route 过长」这种把调用方引向错字段的 400。
    if let Some(route) = &item.action_route
        && route.len() > 512
    {
        return Err("action_route 不能超过 512 字节".to_owned());
    }

    Ok(ParsedUpsert {
        item,
        item_id_supplied,
        source_entity_id_supplied,
        provided: ProvidedFields::from_object(object),
    })
}

/// PATCH 合并：`provided` 里没有的字段取 `previous` 的值。
pub(crate) fn merge_upsert(
    previous: AgendaItem,
    mut next: AgendaItem,
    provided: ProvidedFields,
) -> AgendaItem {
    if !provided.title {
        next.title = previous.title;
    }
    if !provided.status {
        next.status = previous.status;
    }
    if !provided.priority {
        next.priority = previous.priority;
    }
    if !provided.all_day {
        next.all_day = previous.all_day;
    }
    if !provided.action_route {
        next.action_route = previous.action_route;
    }
    if !provided.note {
        next.note = previous.note;
    }
    // 训练明细不是客户端每次都会带回来的字段（改标题 / 拖时间都不会传），
    // 漏掉这一行等于「编辑一次就丢掉动作清单」。
    if !provided.workout {
        next.workout = previous.workout;
    }
    // 详情插槽与用户注解同理：改标题不该把教室、附件、打卡清空。
    if !provided.location {
        next.location = previous.location;
    }
    if !provided.attachments {
        next.attachments = previous.attachments;
    }
    if !provided.check_in {
        next.check_in = previous.check_in;
    }
    if !provided.detail {
        next.detail = previous.detail;
    }
    if !provided.sync_mode {
        next.sync_mode = previous.sync_mode;
    }
    if !provided.recurrence {
        next.recurrence = previous.recurrence;
    }
    if !provided.series_id {
        next.series_id = previous.series_id;
    }
    if !provided.related_item_id {
        next.related_item_id = previous.related_item_id;
    }
    if !provided.source_plugin {
        next.source_plugin = previous.source_plugin;
    }
    // 起止时间必须成对给：只给一端会让区间一端为新值、一端为 0，
    // 那是比「完全不给」更糟的状态。所以只有两端都显式提供时才采用新值。
    if !(provided.start_at_utc && provided.end_at_utc) {
        next.start_at_utc = previous.start_at_utc;
        next.end_at_utc = previous.end_at_utc;
    }
    next
}

/// 取一个「存在且不是 null」的字段。显式 `null` 与省略等价：客户端把 `GET` 里读到的
/// `null` 原样传回来，不该被当成「指定了一个空值」。
pub(crate) fn optional<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    object.get(key).filter(|value| !value.is_null())
}

/// 取字段并断言是 `&Value`（`diagnose_shape` 用；缺字段视作 `null`）。
pub(crate) fn field<'a>(object: &'a Map<String, Value>, key: &str) -> &'a Value {
    object.get(key).unwrap_or(&Value::Null)
}

/// 必填字符串字段。
pub(crate) fn required_string(object: &Map<String, Value>, key: &str) -> Result<String, String> {
    match optional(object, key) {
        Some(Value::String(text)) => Ok(text.clone()),
        Some(_) => Err(format!("{key} 必须是字符串")),
        None => Err(format!("缺少字符串字段 {key}")),
    }
}

/// 必填整数（UTC 毫秒）字段。
pub(crate) fn required_i64(object: &Map<String, Value>, key: &str) -> Result<i64, String> {
    match optional(object, key) {
        Some(Value::Number(number)) => number
            .as_i64()
            .ok_or_else(|| format!("{key} 必须是 UTC 毫秒整数（i64）")),
        Some(_) => Err(format!("{key} 必须是 UTC 毫秒整数（i64）")),
        None => Err(format!("缺少整数字段 {key}（UTC 毫秒）")),
    }
}

pub(crate) fn domain_reason(error: DomainError) -> String {
    match error {
        DomainError::EmptyTitle => "title 不能为空（去掉首尾空白后）".to_owned(),
        DomainError::InvalidTimeRange { start, end } => {
            format!("start_at_utc 必须早于 end_at_utc（收到 start={start}, end={end}）")
        }
        DomainError::InvalidId {
            kind: "source_entity",
            ..
        } => "source_entity_id 不能为空且不超过 200 字节".to_owned(),
        DomainError::InvalidId { kind, value } => format!("{kind} 标识非法：{value}"),
        DomainError::InvalidRecurrence(reason) => format!("recurrence 非法：{reason}"),
        DomainError::InvalidAgendaExtras(reason) => format!("日程扩展字段非法：{reason}"),
        DomainError::InvalidTimeZone(zone) => {
            format!("time_zone 不是合法的 IANA 时区标识：{zone:?}")
        }
        other => {
            tracing::warn!(error = %other, "日程条目未通过领域校验");
            "日程条目未通过领域校验".to_owned()
        }
    }
}

/// 反序列化失败时的**归类**：逐字段指出第一个能修的问题，而不是把 serde 的英文报错
/// 原样回给调用方（那对壳的开发者几乎没有可执行信息）。
///
/// 这里检查的是已经补齐默认值的候选载荷，所以每个字段都应该存在；不存在只可能是本函数
/// 与 [`parse_upsert`] 的默认值填法分叉了，此时落到最后的兜底原因。
pub(crate) fn diagnose_shape(value: &Value) -> String {
    let Some(object) = value.as_object() else {
        return "请求体必须是 JSON 对象".to_owned();
    };

    if !field(object, "title").is_string() {
        return "title 必须是字符串".to_owned();
    }
    for key in ["start_at_utc", "end_at_utc"] {
        if !field(object, key).is_i64() {
            return format!("{key} 必须是 UTC 毫秒整数（i64）");
        }
    }
    if !field(object, "all_day").is_boolean() {
        return "all_day 必须是布尔值（true / false）".to_owned();
    }
    match field(object, "status").as_str() {
        Some(status) if STATUS_VALUES.contains(&status) => {}
        Some(other) => {
            return format!(
                "status 只能是 {}（收到 {other:?}）",
                STATUS_VALUES.join(" / ")
            );
        }
        None => {
            return format!("status 必须是 {} 之一", STATUS_VALUES.join(" / "));
        }
    }
    match field(object, "priority").as_str() {
        Some(priority) if PRIORITY_VALUES.contains(&priority) => {}
        Some(other) => {
            return format!(
                "priority 只能是 {}（收到 {other:?}）",
                PRIORITY_VALUES.join(" / ")
            );
        }
        None => {
            return format!("priority 必须是 {} 之一", PRIORITY_VALUES.join(" / "));
        }
    }
    match field(object, "source_plugin").as_str() {
        Some(raw) if PluginId::parse(raw).is_ok() => {}
        Some(other) => {
            return format!(
                "source_plugin 必须是反向域名形式的插件 ID（形如 rein.timetable，收到 {other:?}）"
            );
        }
        None => return "source_plugin 必须是字符串（形如 rein.timetable）".to_owned(),
    }
    match field(object, "source_entity_id").as_str() {
        Some(raw) if !raw.trim().is_empty() && raw.len() <= 200 => {}
        Some(_) => return "source_entity_id 不能为空且不超过 200 字节".to_owned(),
        None => return "source_entity_id 必须是字符串".to_owned(),
    }
    if !field(object, "series_id").is_null() && !field(object, "series_id").is_string() {
        return "series_id 必须是字符串或 null".to_owned();
    }
    match field(object, "time_zone") {
        Value::Null => {}
        Value::String(raw) if TimeZoneId::parse(raw).is_ok() => {}
        Value::String(raw) => {
            return format!("time_zone 不是合法的 IANA 时区标识：{raw:?}");
        }
        _ => return "time_zone 必须是字符串或 null".to_owned(),
    }
    match field(object, "recurrence") {
        Value::Null => {}
        Value::Object(_) => {
            let Ok(rule) =
                serde_json::from_value::<RecurrenceRule>(field(object, "recurrence").clone())
            else {
                return "recurrence 结构非法：需要 { interval_weeks: ≥1, weekdays: [1..=7], until: <UTC 毫秒或 null> }"
                    .to_owned();
            };
            if rule.interval_weeks == 0 {
                return "recurrence.interval_weeks 必须 ≥ 1".to_owned();
            }
            if rule.weekdays.is_empty() {
                return "recurrence.weekdays 不能为空".to_owned();
            }
        }
        _ => return "recurrence 必须是对象或 null".to_owned(),
    }
    match field(object, "action_route") {
        Value::Null => {}
        Value::String(raw) if raw.len() <= 512 => {}
        Value::String(_) => return "action_route 不能超过 512 字节".to_owned(),
        _ => return "action_route 必须是字符串或 null".to_owned(),
    }
    match field(object, "workout") {
        Value::Null => {}
        Value::Object(_) => {
            if serde_json::from_value::<WorkoutDetail>(field(object, "workout").clone()).is_err() {
                return "workout 结构非法：需要 { exercises: [{ name, sets: [{ weight_kg, reps, warmup }] }] }"
                    .to_owned();
            }
        }
        _ => return "workout 必须是对象或 null".to_owned(),
    }
    match field(object, "location") {
        Value::Null => {}
        Value::String(raw) if raw.chars().count() <= MAX_LOCATION_CHARS => {}
        Value::String(_) => {
            return format!("location 不能超过 {MAX_LOCATION_CHARS} 字符");
        }
        _ => return "location 必须是字符串或 null".to_owned(),
    }
    match field(object, "attachments") {
        Value::Null => {}
        Value::Array(_) => {}
        _ => {
            return "attachments 必须是数组（元素为 { id, name, mime, size_bytes, uri }）"
                .to_owned();
        }
    }
    match field(object, "check_in") {
        Value::Null => {}
        Value::Object(_) => {
            if serde_json::from_value::<AgendaCheckIn>(field(object, "check_in").clone()).is_err() {
                return "check_in 结构非法：需要 { count: ≥0, need: 1..=999, last_completed_at: <UTC 毫秒或 null> }"
                    .to_owned();
            }
        }
        _ => return "check_in 必须是对象或 null".to_owned(),
    }
    match field(object, "detail") {
        Value::Null => {}
        Value::Object(_) => {
            if serde_json::from_value::<AgendaDetail>(field(object, "detail").clone()).is_err() {
                return "detail 结构非法：需要 { summary, fields: [{ key, label, value, tone }], links: [{ label, route }] }"
                    .to_owned();
            }
        }
        _ => return "detail 必须是对象或 null".to_owned(),
    }
    match field(object, "sync_mode") {
        Value::Null => {}
        Value::String(raw) if matches!(raw.as_str(), "local" | "shared" | "plugin") => {}
        Value::String(raw) => {
            return format!("sync_mode 只能是 local / shared / plugin（收到 {raw:?}）");
        }
        _ => return "sync_mode 必须是字符串或 null".to_owned(),
    }
    "请求体无法组装成合法的日程条目（字段类型或取值不符合 AgendaItem 结构）".to_owned()
}

/// 幂等记录是否与本次 upsert 语义相同。
///
/// 只比较**用户意图**字段：`id` / `source_entity_id` 只在客户端显式给了对应字段时才比
/// （省略时它们是服务端为首次请求推导出来的，重试时可能不同），`revision` 永远不比
/// （它是服务端算出来的）。比较通过后由调用方复用首次载荷，让 `submit` 的请求哈希命中，
/// 走 `AckStatus::Duplicate`。
///
/// 语义不同时返回 `false`：同一个幂等键配上另一份日程是协议错误，必须让 `submit` 返回
/// `DUPLICATE_OP`，而不是把旧条目再回一次 201。
pub(crate) fn same_upsert_request(
    stored: &StoredOp,
    account: AccountId,
    requested: &AgendaItem,
    item_id_supplied: bool,
    source_entity_id_supplied: bool,
) -> bool {
    if stored.kind != AGENDA_ITEM_UPSERTED || stored.stream_id != StreamId::agenda(account) {
        return false;
    }
    let Ok(stored_item) = serde_json::from_value::<AgendaItem>(stored.payload.clone()) else {
        // 幂等表里的载荷解析不出来（不该发生：写入前已校验）。不能把它当成「同一个请求」，
        // 让 `submit` 按哈希判定并如实报冲突。
        return false;
    };
    if stored_item.account_id != account {
        return false;
    }
    if item_id_supplied && stored_item.id != requested.id {
        return false;
    }
    // `source_entity_id` 省略时是服务端按 `item_id` 推导的；`item_id` 也省略时它每次
    // 重试都不同，因此只在客户端显式给了它时才比较。
    if source_entity_id_supplied && stored_item.source_entity_id != requested.source_entity_id {
        return false;
    }
    stored_item.title == requested.title
        && stored_item.start_at_utc == requested.start_at_utc
        && stored_item.end_at_utc == requested.end_at_utc
        && stored_item.all_day == requested.all_day
        && stored_item.status == requested.status
        && stored_item.priority == requested.priority
        && stored_item.source_plugin == requested.source_plugin
        && stored_item.series_id == requested.series_id
        && stored_item.time_zone == requested.time_zone
        && stored_item.recurrence == requested.recurrence
        && stored_item.action_route == requested.action_route
        && stored_item.note == requested.note
        && stored_item.location == requested.location
        && stored_item.attachments == requested.attachments
        && stored_item.check_in == requested.check_in
        && stored_item.detail == requested.detail
        && stored_item.sync_mode == requested.sync_mode
}

/// 幂等记录是否与本次删除语义相同（同账号、同流、同条目）。
pub(crate) fn same_delete_request(
    stored: &StoredOp,
    account: AccountId,
    stream: &StreamId,
    item_id: EntityId,
) -> bool {
    stored.kind == AGENDA_ITEM_DELETED
        && stored.stream_id == *stream
        && stored.stream_id == StreamId::agenda(account)
        && stored
            .payload
            .get("id")
            .and_then(Value::as_str)
            .and_then(parse_entity_id)
            == Some(item_id)
}

/// 解析 HTTP / 事件里的实体 ID。
///
/// 与 `routes_agenda` 的同名规则一致（也对应 `crates/storage-sqlite` 的 `parse_entity_id`）：
/// 领域 serde 把 `EntityId` 写成裸 UUID，而协议示例与 `GET` 使用带 `ent_` 前缀的文本。
/// 两种写法都接受，避免一个表示差异就让删除或更新永久失败。
pub(crate) fn parse_entity_id(raw: &str) -> Option<EntityId> {
    EntityId::parse(raw)
        .or_else(|_| EntityId::parse(&format!("{}{raw}", EntityId::PREFIX)))
        .ok()
}

/// 从 `idempotency-key` 请求头派生 [`OpId`]；缺省时生成一个新操作。
///
/// 存在但无法解析时返回 400，而不是悄悄生成新 op：静默忽略客户端给的幂等键会让它在重试
/// 时写出第二条事件，而错误还被藏在「成功」里（与消息端点同一理由）。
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

/// 为 HTTP 调用派生一个稳定的设备标识（幂等作用域）。
///
/// `AccountId` 与 `DeviceId` 共用 UUIDv7 文本形状，只是前缀不同。复用账号 UUID 作为设备
/// UUID 能保证：同一账号的所有 HTTP 请求共享同一个幂等作用域（与消息端点
/// `routes_messages::http_device` 的推导**必须一致**），不同账号之间仍然隔离；且不引入
/// 任何新依赖。它不是一台真实设备，只用于 `idempotent_ops` 的命名空间与事件里的
/// `actor_device_id`（HTTP 客户端没有设备身份，也不能自报一个）。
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
