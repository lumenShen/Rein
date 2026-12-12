//! 设备记录验收测试：字段校验、能力版本、活跃时间与撤销。
//!
//! 测试里允许 `unwrap` / `expect`（失败即测试失败），生产代码不允许。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use rein_identity::device::{
    MAX_APP_VERSION_CHARS, MAX_CAPABILITY_CHARS, MAX_DEVICE_NAME_CHARS, MAX_PROTOCOL, MIN_PROTOCOL,
};
use rein_identity::{DeviceRecord, IdentityError, Platform};

fn ts(millis: i64) -> Timestamp {
    Timestamp::from_millis(millis)
}

fn record_with(
    account: AccountId,
    device: DeviceId,
    capabilities: &[&str],
    now: Timestamp,
) -> DeviceRecord {
    DeviceRecord::new(
        device,
        account,
        Platform::Windows,
        "台式机",
        "2.0.0",
        MIN_PROTOCOL,
        capabilities
            .iter()
            .map(|capability| (*capability).to_owned()),
        now,
    )
    .expect("合法字段应通过校验")
}

#[test]
fn rejects_invalid_device_fields() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let now = ts(1_000);

    // 空、纯空白设备名：UI 与日志里等于“没有名字”，必须拒绝。
    for name in ["", "   ", "\t\n"] {
        let result = DeviceRecord::new(
            device,
            account,
            Platform::Windows,
            name,
            "2.0.0",
            MIN_PROTOCOL,
            Vec::<String>::new(),
            now,
        );
        assert!(
            matches!(result, Err(IdentityError::Invalid(_))),
            "设备名 {name:?} 应被拒绝"
        );
    }

    // 超长设备名（按字符计，不是字节）。
    let long_name = "设".repeat(MAX_DEVICE_NAME_CHARS + 1);
    assert!(matches!(
        DeviceRecord::new(
            device,
            account,
            Platform::Windows,
            long_name,
            "2.0.0",
            MIN_PROTOCOL,
            Vec::<String>::new(),
            now,
        ),
        Err(IdentityError::Invalid(_))
    ));

    // 应用版本空 / 超长。
    for version in [
        "".to_owned(),
        " ".to_owned(),
        "9".repeat(MAX_APP_VERSION_CHARS + 1),
    ] {
        assert!(
            matches!(
                DeviceRecord::new(
                    device,
                    account,
                    Platform::Android,
                    "手机",
                    version.as_str(),
                    MIN_PROTOCOL,
                    Vec::<String>::new(),
                    now,
                ),
                Err(IdentityError::Invalid(_))
            ),
            "应用版本 {version:?} 应被拒绝"
        );
    }

    // 协议版本必须落在窗口内（当前是 1..=1）。
    for protocol in [0u16, MIN_PROTOCOL.saturating_sub(1), MAX_PROTOCOL + 1] {
        assert!(
            matches!(
                DeviceRecord::new(
                    device,
                    account,
                    Platform::Web,
                    "浏览器",
                    "2.0.0",
                    protocol,
                    Vec::<String>::new(),
                    now,
                ),
                Err(IdentityError::UnsupportedProtocol(rejected)) if rejected == protocol
            ),
            "协议版本 {protocol} 应被拒绝"
        );
    }

    // 能力名空 / 超长。
    for capability in [
        "".to_owned(),
        "  ".to_owned(),
        "x".repeat(MAX_CAPABILITY_CHARS + 1),
    ] {
        assert!(
            matches!(
                DeviceRecord::new(
                    device,
                    account,
                    Platform::Windows,
                    "台式机",
                    "2.0.0",
                    MIN_PROTOCOL,
                    [capability.clone()],
                    now,
                ),
                Err(IdentityError::InvalidCapability(bad)) if bad == capability
            ),
            "能力 {capability:?} 应被拒绝"
        );
    }
}

#[test]
fn deduplicates_capabilities_and_starts_versioned() {
    let record = record_with(
        AccountId::new(),
        DeviceId::new(),
        &["agenda.read", "agenda.read", "timer.start"],
        ts(1_000),
    );
    assert_eq!(record.capabilities.len(), 2, "重复能力应去重");
    assert_eq!(
        record.capability_version, 1,
        "声明了能力就不能停在版本 0（0 表示首次协商）"
    );

    let empty = record_with(AccountId::new(), DeviceId::new(), &[], ts(1_000));
    assert_eq!(empty.capability_version, 0, "无能力的设备版本为 0");
}

#[test]
fn capability_version_only_bumps_on_content_change() {
    let mut record = record_with(
        AccountId::new(),
        DeviceId::new(),
        &["agenda.read", "timer.start"],
        ts(1_000),
    );
    assert_eq!(record.capability_version, 1);

    // 重复上报同一份能力：版本不变，也不产生增删。
    let same = record
        .update_capabilities(["timer.start", "agenda.read"], ts(2_000))
        .expect("合法能力");
    assert!(!same.changed);
    assert_eq!(same.version, 1);
    assert!(same.added.is_empty() && same.removed.is_empty());
    assert_eq!(record.last_seen_at, ts(2_000), "上报能力也算活跃");

    // 新增一项：版本 +1，added 只含新增。
    let added = record
        .update_capabilities(["timer.start", "agenda.read", "ai.run"], ts(3_000))
        .expect("合法能力");
    assert!(added.changed);
    assert_eq!(added.version, 2);
    assert_eq!(added.added, vec!["ai.run".to_owned()]);
    assert!(added.removed.is_empty());

    // 移除若干项：版本再 +1，removed 升序。
    let removed = record
        .update_capabilities(["agenda.read"], ts(4_000))
        .expect("合法能力");
    assert!(removed.changed);
    assert_eq!(removed.version, 3);
    assert!(removed.added.is_empty());
    assert_eq!(
        removed.removed,
        vec!["ai.run".to_owned(), "timer.start".to_owned()],
        "移除列表必须稳定升序"
    );
    assert_eq!(record.capabilities.len(), 1);
}

#[test]
fn touch_never_rewinds_last_seen() {
    let mut record = record_with(AccountId::new(), DeviceId::new(), &[], ts(5_000));
    record.touch(ts(9_000));
    assert_eq!(record.last_seen_at, ts(9_000));

    // 时钟回拨或多实例时间更旧时，不能覆盖已有的更晚活跃时间。
    record.touch(ts(1_000));
    assert_eq!(record.last_seen_at, ts(9_000));
    record.touch(ts(9_000));
    assert_eq!(record.last_seen_at, ts(9_000), "相同时间不算前进");
}

#[test]
fn revoke_is_idempotent_and_takes_effect_immediately() {
    let mut record = record_with(AccountId::new(), DeviceId::new(), &[], ts(1_000));
    assert!(record.is_usable(ts(1_000)));
    assert!(!record.is_revoked());

    record.revoke(ts(2_000)).expect("首次撤销");
    assert!(!record.is_usable(ts(2_000)), "撤销必须立刻生效");
    assert_eq!(record.revoked_at, Some(ts(2_000)));

    // 重复撤销保留首次时刻，审计记录的才是真正生效时间。
    record.revoke(ts(9_000)).expect("重复撤销应幂等");
    assert_eq!(record.revoked_at, Some(ts(2_000)));
}

#[test]
fn platform_serializes_as_snake_case() {
    assert_eq!(Platform::Windows.as_str(), "windows");
    assert_eq!(Platform::Android.as_str(), "android");
    assert_eq!(Platform::Web.as_str(), "web");
    assert_eq!(Platform::Web.to_string(), "web");

    assert_eq!(
        serde_json::to_value(Platform::Windows).expect("平台可序列化"),
        serde_json::json!("windows")
    );
    let parsed: Platform = serde_json::from_str("\"android\"").expect("平台可反序列化");
    assert_eq!(parsed, Platform::Android);
    assert!(serde_json::from_str::<Platform>("\"Windows\"").is_err());

    // 设备记录整体可序列化。注意 ID 的 serde 形式是**不带前缀**的 UUID 文本
    // （`rein-domain` 用 `#[serde(transparent)]`），线上帧里的 `acc_…` / `dev_…`
    // 由协议层的 serde 适配器提供；两者不能混为一谈，`Display` 才是带前缀的形式。
    let account = AccountId::new();
    let device = DeviceId::new();
    let record = record_with(account, device, &["ai.run"], ts(1_000));
    let value = serde_json::to_value(&record).expect("设备记录可序列化");
    assert_eq!(value["platform"], serde_json::json!("windows"));
    assert_eq!(value["capability_version"], serde_json::json!(1));
    assert_eq!(
        value["account_id"].as_str().expect("ID 序列化为字符串"),
        account.as_uuid().to_string()
    );
    assert_eq!(
        value["device_id"].as_str().expect("ID 序列化为字符串"),
        device.as_uuid().to_string()
    );
    assert_eq!(device.to_string(), format!("dev_{}", device.as_uuid()));
}
