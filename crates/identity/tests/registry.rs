//! 设备注册表验收测试：账号隔离、排序稳定、撤销与淘汰。
//!
//! 跨账号相关断言是本文件的重点：错误码必须能让“别人的设备”和“不存在的设备”
//! 区分不出设备是否存在（前者一律 `AccountMismatch`）。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use rein_identity::{DeviceRecord, DeviceRegistry, IdentityError, Platform};

fn ts(millis: i64) -> Timestamp {
    Timestamp::from_millis(millis)
}

fn record(account: AccountId, device: DeviceId, last_seen: i64) -> DeviceRecord {
    DeviceRecord::new(
        device,
        account,
        Platform::Windows,
        "台式机",
        "2.0.0",
        1,
        ["agenda.read".to_owned()],
        ts(last_seen),
    )
    .expect("合法设备记录")
}

#[test]
fn duplicate_registration_is_rejected_without_mutation() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let device = DeviceId::new();

    let mut registry = DeviceRegistry::new();
    registry
        .register(record(account, device, 1_000))
        .expect("首次注册");

    // 同账号重复注册：明确报“已注册”，而不是静默覆盖（覆盖可能冲掉撤销状态）。
    let duplicate = registry.register(record(account, device, 5_000));
    assert!(
        matches!(duplicate, Err(IdentityError::AlreadyRegistered(ref id)) if id == &device.to_string())
    );
    assert_eq!(
        registry
            .get(account, device)
            .expect("原记录仍在")
            .last_seen_at,
        ts(1_000),
        "重复注册不得改写已有记录"
    );

    // 同 device_id 属于另一账号：必须报账号不匹配，且不能在别的账号下建记录。
    let stolen = registry.register(record(other_account, device, 5_000));
    assert_eq!(stolen, Err(IdentityError::AccountMismatch));
    assert_eq!(registry.device_count(other_account), 0);
    assert_eq!(registry.device_count(account), 1);
}

#[test]
fn cross_account_lookup_returns_account_mismatch() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let device = DeviceId::new();

    let mut registry = DeviceRegistry::new();
    registry
        .register(record(account, device, 1_000))
        .expect("注册");

    // 跨账号读：返回 AccountMismatch，而不是 UnknownDevice——后者会泄漏“该设备存在”。
    assert_eq!(
        registry.get(other_account, device).map(|_| ()),
        Err(IdentityError::AccountMismatch)
    );
    // 本账号内不存在的设备才是 UnknownDevice。
    let unknown = DeviceId::new();
    assert!(matches!(
        registry.get(account, unknown),
        Err(IdentityError::UnknownDevice(_))
    ));
    // 写操作同样按账号隔离，不能借撤销/心跳探测或影响别人的设备。
    assert_eq!(
        registry.revoke(other_account, device, ts(2_000)),
        Err(IdentityError::AccountMismatch)
    );
    assert_eq!(
        registry.touch(other_account, device, ts(2_000)),
        Err(IdentityError::AccountMismatch)
    );
    assert!(
        registry
            .get(account, device)
            .expect("设备仍在")
            .is_usable(ts(2_000))
    );
    assert_eq!(registry.list_for_account(other_account).len(), 0);
}

#[test]
fn list_is_sorted_by_device_id() {
    let account = AccountId::new();
    let mut registry = DeviceRegistry::new();
    let mut devices: Vec<DeviceId> = (0..5).map(|_| DeviceId::new()).collect();

    // 故意逆序注册，验证输出顺序来自排序而不是插入顺序。
    for device in devices.iter().rev() {
        registry
            .register(record(account, *device, 1_000))
            .expect("注册");
    }
    devices.sort_by_key(|device| device.to_string());

    let listed: Vec<String> = registry
        .list_for_account(account)
        .iter()
        .map(|record| record.device_id.to_string())
        .collect();
    let expected: Vec<String> = devices.iter().map(ToString::to_string).collect();
    assert_eq!(
        listed, expected,
        "list_for_account 必须按 device_id 字符串升序"
    );

    // 再调一次结果必须完全一致（稳定）。
    let again: Vec<String> = registry
        .list_for_account(account)
        .iter()
        .map(|record| record.device_id.to_string())
        .collect();
    assert_eq!(again, listed);
}

#[test]
fn revoke_all_except_keeps_named_devices() {
    let account = AccountId::new();
    let keep = DeviceId::new();
    let drop_a = DeviceId::new();
    let drop_b = DeviceId::new();

    let mut registry = DeviceRegistry::new();
    for device in [keep, drop_a, drop_b] {
        registry
            .register(record(account, device, 1_000))
            .expect("注册");
    }

    let revoked = registry.revoke_all_except(account, &[keep], ts(2_000));
    assert_eq!(revoked, 2, "只保留 keep，其余两台都应被撤销");
    assert!(
        registry
            .get(account, keep)
            .expect("保留设备")
            .is_usable(ts(2_000))
    );
    assert!(
        !registry
            .get(account, drop_a)
            .expect("被撤销设备")
            .is_usable(ts(2_000))
    );
    assert!(
        !registry
            .get(account, drop_b)
            .expect("被撤销设备")
            .is_usable(ts(2_000))
    );

    // 幂等：没有可撤销的设备时返回 0，也不改已有 revoked_at。
    assert_eq!(registry.revoke_all_except(account, &[keep], ts(9_000)), 0);
    assert_eq!(
        registry.get(account, drop_a).expect("设备仍在").revoked_at,
        Some(ts(2_000))
    );
}

#[test]
fn enforce_max_devices_evicts_least_recent() {
    let account = AccountId::new();
    let oldest = DeviceId::new();
    let middle = DeviceId::new();
    let newest = DeviceId::new();

    let mut registry = DeviceRegistry::new();
    registry
        .register(record(account, oldest, 1_000))
        .expect("注册");
    registry
        .register(record(account, middle, 2_000))
        .expect("注册");
    registry
        .register(record(account, newest, 3_000))
        .expect("注册");

    let evicted = registry
        .enforce_max_devices(account, 2, ts(4_000))
        .expect("max >= 1 合法");
    assert_eq!(evicted, vec![oldest], "应先淘汰最久未活跃的设备");
    assert!(
        registry
            .get(account, oldest)
            .expect("仍在表中")
            .is_revoked()
    );
    assert!(
        registry
            .get(account, middle)
            .expect("保留")
            .is_usable(ts(4_000))
    );
    assert!(
        registry
            .get(account, newest)
            .expect("最新设备")
            .is_usable(ts(4_000)),
        "最新活跃的设备不得被淘汰"
    );

    // 已撤销设备不占名额：再压到 1 时只剩 middle 与 newest 两台可用。
    let evicted = registry
        .enforce_max_devices(account, 1, ts(5_000))
        .expect("max 合法");
    assert_eq!(evicted, vec![middle]);
    assert!(
        registry
            .get(account, newest)
            .expect("最新设备")
            .is_usable(ts(5_000))
    );

    // 未超限时不做任何事。
    assert!(
        registry
            .enforce_max_devices(account, 2, ts(6_000))
            .expect("max 合法")
            .is_empty()
    );

    // max == 0 是策略错误，不能用“撤销全部设备”来代替拒绝。
    assert!(matches!(
        registry.enforce_max_devices(account, 0, ts(6_000)),
        Err(IdentityError::Invalid(_))
    ));
    assert!(
        registry
            .get(account, newest)
            .expect("设备仍在")
            .is_usable(ts(6_000))
    );
}

#[test]
fn enforce_max_devices_tie_breaks_on_device_id() {
    let account = AccountId::new();
    let mut registry = DeviceRegistry::new();
    let mut devices: Vec<DeviceId> = (0..3).map(|_| DeviceId::new()).collect();
    // 三台设备活跃时间完全相同，结果必须由 device_id 决定，不能依赖 HashMap 顺序。
    for device in &devices {
        registry
            .register(record(account, *device, 1_000))
            .expect("注册");
    }
    devices.sort_by_key(|device| device.to_string());

    let evicted = registry
        .enforce_max_devices(account, 2, ts(1_000))
        .expect("max 合法");
    assert_eq!(
        evicted,
        vec![devices[0]],
        "时间相同时淘汰 device_id 最小的那台"
    );
    assert!(
        registry
            .get(account, devices[2])
            .expect("最新")
            .is_usable(ts(1_000))
    );
}

#[test]
fn registry_touch_is_monotonic_and_scoped() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let mut registry = DeviceRegistry::new();
    registry
        .register(record(account, device, 1_000))
        .expect("注册");

    registry.touch(account, device, ts(3_000)).expect("心跳");
    assert_eq!(
        registry
            .get(account, device)
            .expect("设备仍在")
            .last_seen_at,
        ts(3_000)
    );
    // 更旧的时间被忽略。
    registry.touch(account, device, ts(500)).expect("心跳");
    assert_eq!(
        registry
            .get(account, device)
            .expect("设备仍在")
            .last_seen_at,
        ts(3_000)
    );
    // 不存在的设备返回 UnknownDevice。
    assert!(matches!(
        registry.touch(account, DeviceId::new(), ts(3_000)),
        Err(IdentityError::UnknownDevice(_))
    ));
}
