//! 连接票据与能力协商验收测试。
//!
//! 覆盖：round-trip、换密钥失败、逐字段篡改、过期边界、撤销立即失效、
//! 跨账号票据拒绝、能力协商 diff 与 welcome 载荷。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use rein_identity::session::MAX_TICKET_ID_CHARS;
use rein_identity::{
    CapabilityNegotiation, DeviceRecord, DeviceRegistry, IdentityError, Platform, SessionTicket,
    TicketIssuer, VerifiedSession,
};

const SECRET: [u8; 32] = [7u8; 32];
const OTHER_SECRET: [u8; 32] = [9u8; 32];
const TTL_MS: i64 = 60_000;

fn ts(millis: i64) -> Timestamp {
    Timestamp::from_millis(millis)
}

fn issuer(ttl_ms: i64) -> TicketIssuer {
    TicketIssuer::new(SECRET, ttl_ms).expect("测试用密钥与 TTL 合法")
}

fn device_record(
    account: AccountId,
    device: DeviceId,
    capabilities: &[&str],
    now: Timestamp,
) -> DeviceRecord {
    DeviceRecord::new(
        device,
        account,
        Platform::Android,
        "手机",
        "2.0.0",
        1,
        capabilities
            .iter()
            .map(|capability| (*capability).to_owned()),
        now,
    )
    .expect("合法设备记录")
}

fn registry_with(account: AccountId, device: DeviceId) -> DeviceRegistry {
    let mut registry = DeviceRegistry::new();
    registry
        .register(device_record(account, device, &["agenda.read"], ts(1_000)))
        .expect("注册设备");
    registry
}

/// 把签名最后一个字符换成另一个合法十六进制字符，保持长度与字符集不变。
fn flip_last_hex(signature: &str) -> String {
    let mut chars: Vec<char> = signature.chars().collect();
    let last = chars.pop().expect("签名非空");
    chars.push(if last == '0' { '1' } else { '0' });
    chars.into_iter().collect()
}

#[test]
fn ticket_round_trip_verifies() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let issuer = issuer(TTL_MS);

    let ticket = issuer
        .issue(account, device, "tkt_1", ts(1_000))
        .expect("签发");
    assert_eq!(ticket.issued_at, ts(1_000));
    assert_eq!(
        ticket.expires_at,
        ts(1_000 + TTL_MS),
        "过期时间 = 签发 + TTL"
    );
    assert_eq!(ticket.signature.len(), 64, "SHA-256 十六进制固定 64 字符");
    assert!(
        ticket
            .signature
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
        "签名必须是小写十六进制"
    );

    let registry = registry_with(account, device);
    let verified = issuer
        .verify(&ticket, &registry, ts(1_000))
        .expect("验签通过");
    assert_eq!(verified.account_id, account);
    assert_eq!(verified.device_id, device);
    assert_eq!(verified.ticket_id, "tkt_1");

    // 到期前一刻仍然有效。
    assert!(
        issuer
            .verify(&ticket, &registry, ts(1_000 + TTL_MS - 1))
            .is_ok()
    );
}

#[test]
fn different_secret_cannot_verify() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let registry = registry_with(account, device);

    let ticket = issuer(TTL_MS)
        .issue(account, device, "tkt_1", ts(1_000))
        .expect("签发");
    let foreign = TicketIssuer::new(OTHER_SECRET, TTL_MS).expect("另一个密钥");

    // 换一个密钥就等于换了一个“签名域”，票据必须验不过。
    assert_eq!(
        foreign.verify(&ticket, &registry, ts(1_000)),
        Err(IdentityError::TicketInvalid)
    );
}

#[test]
fn tampering_any_field_invalidates_ticket() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let issuer = issuer(TTL_MS);
    let registry = registry_with(account, device);
    let ticket = issuer
        .issue(account, device, "tkt_1", ts(1_000))
        .expect("签发");

    let mut cases: Vec<(&str, SessionTicket)> = Vec::new();
    let mut changed = ticket.clone();
    changed.account_id = AccountId::new();
    cases.push(("account_id", changed));
    let mut changed = ticket.clone();
    changed.device_id = DeviceId::new();
    cases.push(("device_id", changed));
    let mut changed = ticket.clone();
    changed.ticket_id = "tkt_2".to_owned();
    cases.push(("ticket_id", changed));
    let mut changed = ticket.clone();
    changed.issued_at = ts(1_001);
    cases.push(("issued_at", changed));
    let mut changed = ticket.clone();
    changed.expires_at = ts(1_000 + TTL_MS + 1);
    cases.push(("expires_at", changed));
    let mut changed = ticket.clone();
    changed.signature = flip_last_hex(&ticket.signature);
    cases.push(("signature", changed));

    for (field, case) in cases {
        assert_eq!(
            issuer.verify(&case, &registry, ts(1_000)),
            Err(IdentityError::TicketInvalid),
            "篡改 {field} 必须验签失败"
        );
    }
}

#[test]
fn expired_ticket_is_rejected_at_boundary() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let issuer = issuer(TTL_MS);
    let registry = registry_with(account, device);
    let ticket = issuer
        .issue(account, device, "tkt_1", ts(1_000))
        .expect("签发");

    // 到期时刻本身不可再用（now >= expires_at）。
    assert_eq!(
        issuer.verify(&ticket, &registry, ts(1_000 + TTL_MS)),
        Err(IdentityError::TicketExpired)
    );
    assert_eq!(
        issuer.verify(&ticket, &registry, ts(1_000 + TTL_MS + 1)),
        Err(IdentityError::TicketExpired)
    );
}

#[test]
fn revoked_device_invalidates_ticket_immediately() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let issuer = issuer(TTL_MS);
    let mut registry = registry_with(account, device);
    let ticket = issuer
        .issue(account, device, "tkt_1", ts(1_000))
        .expect("签发");

    assert!(issuer.verify(&ticket, &registry, ts(2_000)).is_ok());
    registry
        .revoke(account, device, ts(2_000))
        .expect("撤销设备");

    // 不能等票据自然到期：撤销后同一时刻、同一票据立刻失效。
    match issuer.verify(&ticket, &registry, ts(2_000)) {
        Err(IdentityError::DeviceRevoked(id)) => assert_eq!(id, device.to_string()),
        other => panic!("撤销后必须返回 DeviceRevoked，实际 {other:?}"),
    }
    // 到期前仍然是被撤销，而不是别的错误。
    assert!(matches!(
        issuer.verify(&ticket, &registry, ts(1_000 + TTL_MS - 1)),
        Err(IdentityError::DeviceRevoked(_))
    ));
}

#[test]
fn cross_account_and_unknown_device_tickets_are_rejected() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let device = DeviceId::new();
    let issuer = issuer(TTL_MS);
    let registry = registry_with(account, device);

    // 票据账号是 B，但设备属于 A：验签通过后必须在注册表这步被拒。
    let cross = issuer
        .issue(other_account, device, "tkt_cross", ts(1_000))
        .expect("签发");
    assert_eq!(
        issuer.verify(&cross, &registry, ts(1_000)),
        Err(IdentityError::AccountMismatch)
    );

    // 设备根本没注册过：UnknownDevice。
    let ghost = issuer
        .issue(account, DeviceId::new(), "tkt_ghost", ts(1_000))
        .expect("签发");
    assert!(matches!(
        issuer.verify(&ghost, &registry, ts(1_000)),
        Err(IdentityError::UnknownDevice(_))
    ));
}

#[test]
fn issuer_rejects_bad_configuration_and_ticket_ids() {
    assert!(matches!(
        TicketIssuer::new([0u8; 32], TTL_MS),
        Err(IdentityError::Invalid(_))
    ));
    assert!(matches!(
        TicketIssuer::new(SECRET, 0),
        Err(IdentityError::Invalid(_))
    ));
    assert!(matches!(
        TicketIssuer::new(SECRET, -1),
        Err(IdentityError::Invalid(_))
    ));

    let issuer = issuer(TTL_MS);
    assert_eq!(issuer.ttl_ms(), TTL_MS);
    let account = AccountId::new();
    let device = DeviceId::new();
    for ticket_id in [
        String::new(),
        "   ".to_owned(),
        "t".repeat(MAX_TICKET_ID_CHARS + 1),
    ] {
        assert!(
            matches!(
                issuer.issue(account, device, ticket_id.clone(), ts(0)),
                Err(IdentityError::Invalid(_))
            ),
            "ticket_id {ticket_id:?} 应被拒绝"
        );
    }
    assert!(
        issuer
            .issue(account, device, "t".repeat(MAX_TICKET_ID_CHARS), ts(0))
            .is_ok()
    );
}

#[test]
fn expiry_saturates_instead_of_overflowing() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let issuer = issuer(1_000);

    let ticket = issuer
        .issue(account, device, "tkt_max", Timestamp::from_millis(i64::MAX))
        .expect("签发");
    assert_eq!(
        ticket.expires_at.as_millis(),
        i64::MAX,
        "溢出必须饱和到上限"
    );
    let registry = registry_with(account, device);
    // 饱和后立即到期，而不是回绕成“有效期很长”。
    assert_eq!(
        issuer.verify(&ticket, &registry, Timestamp::from_millis(i64::MAX)),
        Err(IdentityError::TicketExpired)
    );
}

#[test]
fn capability_negotiation_reports_first_and_stale_versions() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let issuer = issuer(TTL_MS);
    let mut record = device_record(account, device, &["b", "a"], ts(1_000));
    assert_eq!(record.capability_version, 1);

    // 版本一致：无需下发。
    assert_eq!(
        issuer.negotiate(&record, 1),
        CapabilityNegotiation {
            version: 1,
            delta: None
        }
    );

    // 首次协商（known == 0）：added 为全部能力，升序。
    let first = issuer.negotiate(&record, 0);
    assert_eq!(first.version, 1);
    let delta = first.delta.expect("首次协商必须下发能力");
    assert!(delta.changed);
    assert_eq!(delta.added, vec!["a".to_owned(), "b".to_owned()]);
    assert!(delta.removed.is_empty());

    // 版本落后：约定“全量替换”，服务端没有历史快照算不出真正的差集。
    record
        .update_capabilities(["a", "c"], ts(2_000))
        .expect("更新能力");
    let stale = issuer.negotiate(&record, 1);
    assert_eq!(stale.version, 2);
    let delta = stale.delta.expect("版本不同必须下发");
    assert_eq!(delta.added, vec!["a".to_owned(), "c".to_owned()]);
    assert!(delta.removed.is_empty(), "无历史快照时 removed 为空");
    assert_eq!(stale.version, delta.version);

    // 完全没有能力的设备停在版本 0，known == 0 与之一致，因此不视为差异。
    let empty = device_record(account, DeviceId::new(), &[], ts(1_000));
    assert_eq!(empty.capability_version, 0);
    assert_eq!(issuer.negotiate(&empty, 0).delta, None);
}

#[test]
fn welcome_payload_matches_protocol_fields() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let session_device = device_record(account, device, &["agenda.read"], ts(1_000));
    let verified = VerifiedSession {
        account_id: account,
        device_id: device,
        ticket_id: "tkt_1".to_owned(),
    };

    let payload = verified
        .to_welcome(&session_device, "sess_1", ts(5_000), 1, 15_000)
        .expect("构造 welcome");
    assert_eq!(payload["type"], serde_json::json!("welcome"));
    assert_eq!(payload["v"], serde_json::json!(1));
    assert_eq!(payload["session_id"], serde_json::json!("sess_1"));
    assert_eq!(
        payload["account_id"],
        serde_json::json!(account.to_string())
    );
    assert_eq!(payload["device_id"], serde_json::json!(device.to_string()));
    assert_eq!(payload["server_ts"], serde_json::json!(5_000));
    assert_eq!(payload["capability_version"], serde_json::json!(1));
    assert_eq!(payload["protocol_version"], serde_json::json!(1));
    assert_eq!(payload["heartbeat_interval_ms"], serde_json::json!(15_000));

    // 设备不属于该会话：直接拒绝，不能把别人的能力版本下发出去。
    let foreign = device_record(AccountId::new(), device, &["agenda.read"], ts(1_000));
    assert_eq!(
        verified.to_welcome(&foreign, "sess_1", ts(5_000), 1, 15_000),
        Err(IdentityError::AccountMismatch)
    );
    let sibling = device_record(account, DeviceId::new(), &[], ts(1_000));
    assert!(matches!(
        verified.to_welcome(&sibling, "sess_1", ts(5_000), 1, 15_000),
        Err(IdentityError::Invalid(_))
    ));
    // 空 session_id 不能下发给客户端。
    assert!(matches!(
        verified.to_welcome(&session_device, " ", ts(5_000), 1, 15_000),
        Err(IdentityError::Invalid(_))
    ));
}
