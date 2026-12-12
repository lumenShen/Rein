//! 设备快照验收测试：导出稳定、加载门槛、逐条安装与冲突处理。
//!
//! 重点覆盖“重启后设备身份不丢”必须具备的三件事：
//! 1. 导出结果字节稳定（同一注册表两次导出必须完全一致，否则文件每次都“假变化”）；
//! 2. 未知版本的快照必须被拒绝（否则会被当成空表回写，抹掉全部撤销记录）；
//! 3. 安装逐条进行：一条坏记录/一次跨账号夺号不能拖垮整表，也不能悄悄改归属。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use rein_identity::{
    DeviceRecord, DeviceRegistry, DeviceSnapshot, IdentityError, MAX_PROTOCOL, MIN_PROTOCOL,
    Platform, SNAPSHOT_VERSION,
};

fn ts(millis: i64) -> Timestamp {
    Timestamp::from_millis(millis)
}

fn record(account: AccountId, device: DeviceId, name: &str, last_seen: i64) -> DeviceRecord {
    DeviceRecord::new(
        device,
        account,
        Platform::Windows,
        name,
        "2.0.0",
        MIN_PROTOCOL,
        ["agenda.read".to_owned()],
        ts(last_seen),
    )
    .expect("合法设备记录")
}

fn snapshot_of(devices: Vec<DeviceRecord>) -> DeviceSnapshot {
    DeviceSnapshot {
        version: SNAPSHOT_VERSION,
        devices,
    }
}

#[test]
fn empty_registry_exports_minimal_json() {
    let account = AccountId::new();
    let registry = DeviceRegistry::new();

    let snapshot = DeviceSnapshot::from_registry(&registry, account);
    assert_eq!(snapshot.version, SNAPSHOT_VERSION, "导出必须写入当前版本号");
    assert!(snapshot.devices.is_empty());

    let json = snapshot.to_json_string(false).expect("空快照可序列化");
    assert_eq!(json, r#"{"version":1,"devices":[]}"#);
}

#[test]
fn export_then_load_preserves_every_field() {
    let account = AccountId::new();
    let desktop = record(account, DeviceId::new(), "台式机", 1_000);
    let mut phone = DeviceRecord::new(
        DeviceId::new(),
        account,
        Platform::Android,
        "手机",
        "1.4.2",
        MIN_PROTOCOL,
        ["agenda.read", "timer.control"],
        ts(2_000),
    )
    .expect("合法设备记录");
    phone.revoke(ts(3_000)).expect("撤销不失败");

    let mut registry = DeviceRegistry::new();
    registry.register(desktop.clone()).expect("注册");
    registry.register(phone.clone()).expect("注册");

    let snapshot = DeviceSnapshot::from_registry(&registry, account);
    let json = snapshot.to_json_string(false).expect("序列化");
    let loaded = DeviceSnapshot::from_json_str(&json).expect("回读");

    assert_eq!(loaded.version, SNAPSHOT_VERSION);
    assert_eq!(loaded, snapshot, "往返后整条记录必须完全相等");
    assert_eq!(loaded.devices.len(), 2);

    let loaded_phone = loaded
        .devices
        .iter()
        .find(|device| device.device_id == phone.device_id)
        .expect("手机记录仍在快照里");
    assert_eq!(loaded_phone.account_id, account);
    assert_eq!(loaded_phone.platform, Platform::Android);
    assert_eq!(loaded_phone.device_name, "手机");
    assert_eq!(loaded_phone.app_version, "1.4.2");
    assert_eq!(loaded_phone.protocol_version, MIN_PROTOCOL);
    assert_eq!(loaded_phone.capability_version, phone.capability_version);
    assert_eq!(loaded_phone.last_seen_at, ts(2_000));
    assert_eq!(loaded_phone.revoked_at, Some(ts(3_000)));
    assert_eq!(
        loaded_phone
            .capabilities
            .iter()
            .cloned()
            .collect::<Vec<_>>(),
        vec!["agenda.read".to_owned(), "timer.control".to_owned()],
        "能力集合必须升序保留"
    );
}

#[test]
fn export_is_byte_stable_regardless_of_insertion_order() {
    let account = AccountId::new();
    let devices: Vec<DeviceId> = (0..4).map(|_| DeviceId::new()).collect();

    let mut forward = DeviceRegistry::new();
    for (index, device) in devices.iter().enumerate() {
        // 让两台设备的 last_seen 相同，覆盖“同时间按 device_id 打破平局”的路径。
        let last_seen = if index < 2 { 1_000 } else { 2_000 };
        forward
            .register(record(account, *device, "设备", last_seen))
            .expect("注册");
    }
    let mut reversed = DeviceRegistry::new();
    for (index, device) in devices.iter().enumerate().rev() {
        let last_seen = if index < 2 { 1_000 } else { 2_000 };
        reversed
            .register(record(account, *device, "设备", last_seen))
            .expect("注册");
    }

    let first = DeviceSnapshot::from_registry(&forward, account)
        .to_json_string(false)
        .expect("序列化");
    let second = DeviceSnapshot::from_registry(&forward, account)
        .to_json_string(false)
        .expect("序列化");
    assert_eq!(first, second, "同一注册表两次导出必须字节相同");

    let other_order = DeviceSnapshot::from_registry(&reversed, account)
        .to_json_string(false)
        .expect("序列化");
    assert_eq!(
        first, other_order,
        "导出顺序由排序契约决定，不得依赖插入顺序"
    );

    // 同 last_seen 的两台必须按 device_id 字符串升序排列。
    let older: Vec<String> = DeviceSnapshot::from_registry(&forward, account)
        .devices
        .iter()
        .filter(|device| device.last_seen_at == ts(1_000))
        .map(|device| device.device_id.to_string())
        .collect();
    let mut expected = older.clone();
    expected.sort();
    assert_eq!(older, expected);
}

#[test]
fn export_covers_only_requested_account() {
    let mine = AccountId::new();
    let other = AccountId::new();
    let mine_device = DeviceId::new();
    let other_device = DeviceId::new();

    let mut registry = DeviceRegistry::new();
    registry
        .register(record(mine, mine_device, "我的设备", 1_000))
        .expect("注册");
    registry
        .register(record(other, other_device, "别人的设备", 1_000))
        .expect("注册");

    let snapshot = DeviceSnapshot::from_registry(&registry, mine);
    assert_eq!(snapshot.devices.len(), 1, "只导出目标账号的设备");
    assert_eq!(snapshot.devices[0].device_id, mine_device);
    assert_eq!(snapshot.devices[0].account_id, mine);

    let empty = DeviceSnapshot::from_registry(&registry, AccountId::new());
    assert!(empty.devices.is_empty());
}

#[test]
fn unknown_version_is_rejected_not_silently_emptied() {
    assert_eq!(
        DeviceSnapshot::from_json_str(r#"{"version":2,"devices":[]}"#)
            .map(|snapshot| snapshot.version),
        Err(IdentityError::UnsupportedSnapshotVersion {
            found: 2,
            expected: SNAPSHOT_VERSION,
        })
    );

    // 未来版本的设备字段当前代码不认识，但必须先报“版本不认识”，
    // 而不是把错误归到某条设备记录上（那会让人误以为是数据损坏）。
    assert_eq!(
        DeviceSnapshot::from_json_str(r#"{"version":9,"devices":[{"future_field":true}]}"#)
            .map(|snapshot| snapshot.version),
        Err(IdentityError::UnsupportedSnapshotVersion {
            found: 9,
            expected: SNAPSHOT_VERSION,
        })
    );

    // 超出 u32 的版本号记为 u32::MAX，绝不截断成看似支持的 1。
    assert_eq!(
        DeviceSnapshot::from_json_str(r#"{"version":4294967297,"devices":[]}"#)
            .map(|snapshot| snapshot.version),
        Err(IdentityError::UnsupportedSnapshotVersion {
            found: u32::MAX,
            expected: SNAPSHOT_VERSION,
        })
    );
}

#[test]
fn malformed_json_and_missing_version_are_diagnosable() {
    assert!(
        matches!(
            DeviceSnapshot::from_json_str("{not json"),
            Err(IdentityError::Invalid(ref message)) if message.contains("JSON")
        ),
        "非法 JSON 必须给出可读的 Invalid"
    );
    assert!(
        matches!(
            DeviceSnapshot::from_json_str(r#"{"devices":[]}"#),
            Err(IdentityError::Invalid(ref message)) if message.contains("version")
        ),
        "缺少 version 不能被当成空表加载"
    );
    assert!(
        matches!(
            DeviceSnapshot::from_json_str(r#"{"version":"1","devices":[]}"#),
            Err(IdentityError::Invalid(ref message)) if message.contains("version")
        ),
        "非数字 version 必须拒绝"
    );
    assert!(
        matches!(
            DeviceSnapshot::from_json_str(r#"{"version":1,"devices":"nope"}"#),
            Err(IdentityError::Invalid(ref message)) if message.contains("结构")
        ),
        "结构错误要指向快照结构本身"
    );
}

#[test]
fn install_into_empty_registry_installs_everything() {
    let account = AccountId::new();
    let devices: Vec<DeviceRecord> = (0_i64..3)
        .map(|offset| record(account, DeviceId::new(), "设备", 1_000 + offset))
        .collect();
    let snapshot = snapshot_of(devices.clone());

    let mut registry = DeviceRegistry::new();
    let report = snapshot
        .install_into(&mut registry)
        .expect("安装不整体失败");

    assert_eq!(report.installed, 3);
    assert_eq!(report.skipped_account_mismatch, 0);
    assert_eq!(report.skipped_invalid, 0);
    assert_eq!(report.skipped(), 0);
    assert_eq!(registry.device_count(account), 3);
    for device in &devices {
        let stored = registry
            .get(account, device.device_id)
            .expect("安装后的设备可读");
        assert_eq!(stored, device);
    }
}

#[test]
fn install_is_idempotent() {
    let account = AccountId::new();
    let devices: Vec<DeviceRecord> = (0_i64..3)
        .map(|offset| record(account, DeviceId::new(), "设备", 1_000 + offset))
        .collect();
    let snapshot = snapshot_of(devices);
    let mut registry = DeviceRegistry::new();

    let first = snapshot.install_into(&mut registry).expect("首次安装");
    assert_eq!(first.installed, 3);

    let second = snapshot.install_into(&mut registry).expect("重复安装");
    assert_eq!(
        second.installed, 3,
        "已存在且内容相同的记录仍计为安装成功（幂等）"
    );
    assert_eq!(second.skipped(), 0);
    assert_eq!(registry.device_count(account), 3, "不得产生重复记录");
    assert_eq!(registry.list_for_account(account).len(), 3);
}

#[test]
fn snapshot_overwrites_revocation_state() {
    let account = AccountId::new();
    let device = record(account, DeviceId::new(), "台式机", 1_000);

    let mut registry = DeviceRegistry::new();
    registry.register(device.clone()).expect("注册");
    assert!(
        registry
            .get(account, device.device_id)
            .expect("注册后可见")
            .is_usable(ts(2_000))
    );

    let mut revoked = device.clone();
    revoked.revoke(ts(9_000)).expect("撤销不失败");
    let snapshot = snapshot_of(vec![revoked]);

    let report = snapshot
        .install_into(&mut registry)
        .expect("安装不整体失败");
    assert_eq!(report.installed, 1);

    let stored = registry.get(account, device.device_id).expect("仍在表中");
    assert!(
        stored.is_revoked(),
        "撤销必须从快照生效，不能被内存状态复活"
    );
    assert_eq!(stored.revoked_at, Some(ts(9_000)));
}

#[test]
fn cross_account_conflict_is_skipped_without_takeover() {
    let owner = AccountId::new();
    let intruder = AccountId::new();
    let device_id = DeviceId::new();

    let mut registry = DeviceRegistry::new();
    registry
        .register(record(owner, device_id, "原设备", 1_000))
        .expect("注册");

    let snapshot = snapshot_of(vec![record(intruder, device_id, "抢号", 2_000)]);
    let report = snapshot
        .install_into(&mut registry)
        .expect("安装不整体失败");

    assert_eq!(report.installed, 0);
    assert_eq!(report.skipped_account_mismatch, 1);
    assert_eq!(registry.device_count(intruder), 0, "不得为冲突账号建立记录");

    let stored = registry.get(owner, device_id).expect("原归属仍在");
    assert_eq!(stored.account_id, owner);
    assert_eq!(stored.device_name, "原设备");
    assert_eq!(stored.last_seen_at, ts(1_000), "冲突时不得改动原记录");
    assert_eq!(
        registry.get(intruder, device_id).map(|_| ()),
        Err(IdentityError::AccountMismatch)
    );
}

#[test]
fn invalid_records_are_skipped_but_others_install() {
    let account = AccountId::new();
    let good = record(account, DeviceId::new(), "好的设备", 1_000);

    let mut blank_name = record(account, DeviceId::new(), "占位", 1_000);
    blank_name.device_name = "   ".to_owned();

    let mut bad_protocol = record(account, DeviceId::new(), "坏协议", 1_000);
    bad_protocol.protocol_version = MAX_PROTOCOL + 1;

    let mut negative_time = record(account, DeviceId::new(), "坏时间", 1_000);
    negative_time.last_seen_at = ts(-1);

    let mut capability_version_zero = record(account, DeviceId::new(), "坏能力版本", 1_000);
    capability_version_zero.capability_version = 0;

    let mut blank_capability = record(account, DeviceId::new(), "坏能力名", 1_000);
    blank_capability.capabilities = ["   ".to_owned()].into_iter().collect();

    let snapshot = snapshot_of(vec![
        good.clone(),
        blank_name,
        bad_protocol,
        negative_time,
        capability_version_zero,
        blank_capability,
    ]);
    let mut registry = DeviceRegistry::new();
    let report = snapshot
        .install_into(&mut registry)
        .expect("安装不整体失败");

    assert_eq!(report.installed, 1, "只有合法记录被安装");
    assert_eq!(report.skipped_invalid, 5, "坏记录逐条计入 skipped_invalid");
    assert_eq!(registry.device_count(account), 1);
    assert_eq!(
        registry.get(account, good.device_id).expect("好记录已安装"),
        &good
    );
}

#[test]
fn duplicate_device_id_keeps_first_record() {
    let account = AccountId::new();
    let device_id = DeviceId::new();

    let first = record(account, device_id, "第一条", 1_000);
    let mut second = record(account, device_id, "第二条", 2_000);
    second.revoke(ts(3_000)).expect("撤销不失败");

    // 把“未撤销”的第一条放在前面、把“已撤销”的第二条放在后面：反向也不行，
    // 否则快照顺序就能决定撤销状态。
    let snapshot = snapshot_of(vec![first.clone(), second]);
    let mut registry = DeviceRegistry::new();
    let report = snapshot
        .install_into(&mut registry)
        .expect("安装不整体失败");

    assert_eq!(report.installed, 1);
    assert_eq!(report.skipped_invalid, 1, "重复 ID 的后续记录必须被跳过");

    let stored = registry.get(account, device_id).expect("第一条已安装");
    assert_eq!(stored.device_name, "第一条", "必须保留第一条而不是最后一条");
    assert_eq!(stored.last_seen_at, ts(1_000));
    assert!(!stored.is_revoked());
}

#[test]
fn duplicate_after_invalid_first_keeps_nothing() {
    let account = AccountId::new();
    let device_id = DeviceId::new();

    let mut broken = record(account, device_id, "第一条但非法", 1_000);
    broken.device_name = String::new();
    let valid_but_second = record(account, device_id, "第二条但合法", 2_000);

    let snapshot = snapshot_of(vec![broken, valid_but_second]);
    let mut registry = DeviceRegistry::new();
    let report = snapshot
        .install_into(&mut registry)
        .expect("安装不整体失败");

    assert_eq!(report.installed, 0);
    assert_eq!(
        report.skipped_invalid, 2,
        "第一条非法已经占位，后续同 ID 记录不得趁虚而入"
    );
    assert_eq!(registry.device_count(account), 0);
}

#[test]
fn pretty_output_round_trips() {
    let account = AccountId::new();
    let mut registry = DeviceRegistry::new();
    registry
        .register(record(account, DeviceId::new(), "台式机", 1_000))
        .expect("注册");

    let snapshot = DeviceSnapshot::from_registry(&registry, account);
    let compact = snapshot.to_json_string(false).expect("紧凑序列化");
    let pretty = snapshot.to_json_string(true).expect("缩进序列化");
    assert!(pretty.contains('\n'), "pretty 输出应带换行");
    assert_ne!(compact, pretty);

    assert_eq!(
        DeviceSnapshot::from_json_str(&pretty).expect("回读缩进形式"),
        snapshot
    );
    assert_eq!(
        DeviceSnapshot::from_json_str(&compact).expect("回读紧凑形式"),
        snapshot
    );
}

#[test]
fn install_reports_are_additive_over_snapshot_length() {
    let account = AccountId::new();
    let owner = AccountId::new();
    let shared = DeviceId::new();

    let mut registry = DeviceRegistry::new();
    registry
        .register(record(owner, shared, "原设备", 1_000))
        .expect("注册");

    let snapshot = snapshot_of(vec![
        record(account, DeviceId::new(), "新设备", 1_000),
        record(account, shared, "冲突设备", 1_000),
    ]);
    let report = snapshot
        .install_into(&mut registry)
        .expect("安装不整体失败");

    assert_eq!(report.installed, 1);
    assert_eq!(report.skipped_account_mismatch, 1);
    assert_eq!(report.skipped_invalid, 0);
    assert_eq!(
        report.installed + report.skipped(),
        snapshot.devices.len(),
        "每条记录必须恰好被归类一次"
    );
}
