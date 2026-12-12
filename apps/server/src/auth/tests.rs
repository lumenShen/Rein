//! 认证模块的单元测试（原内联在 auth.rs 末尾，现独立成文件）。

use super::*;

#[test]
fn auth_mode_parses_only_known_values() {
    assert_eq!(AuthMode::parse("").unwrap(), AuthMode::InsecureDev);
    assert_eq!(
        AuthMode::parse("insecure-dev").unwrap(),
        AuthMode::InsecureDev
    );
    assert_eq!(AuthMode::parse(" ticket ").unwrap(), AuthMode::Ticket);
    assert!(matches!(
        AuthMode::parse("Ticket"),
        Err(AuthError::UnknownMode(_))
    ));
}

#[test]
fn secret_must_be_64_hex_chars() {
    assert_eq!(
        SecretSetting::from_raw(Some(&"ab".repeat(32))).secret(),
        Some([0xab; 32])
    );
    assert!(matches!(
        parse_secret_hex("abc"),
        Err(ref reason) if reason.contains("偶数")
    ));
    assert!(parse_secret_hex(&"zz".repeat(32)).is_err());
    // 32 位十六进制（16 字节）不够长。
    assert!(parse_secret_hex(&"ab".repeat(16)).is_err());
    // 三态必须可区分：没设置 ≠ 设置了但格式错，启动提示要给不同的改正动作。
    assert_eq!(SecretSetting::from_raw(None), SecretSetting::Missing);
    assert!(matches!(
        SecretSetting::from_raw(Some("nope")),
        SecretSetting::Invalid(_)
    ));
}

#[test]
fn hex_decoder_round_trips_and_rejects_garbage() {
    assert_eq!(decode_hex("00ff10").unwrap(), vec![0x00, 0xff, 0x10]);
    assert!(decode_hex("abc").is_err());
    assert!(decode_hex("zz").is_err());
}

#[test]
fn insecure_dev_state_cannot_verify_tickets() {
    let state = AuthState::insecure_dev();
    assert_eq!(state.mode, AuthMode::InsecureDev);
    assert!(matches!(
        state.verify_ticket("00", Timestamp::UNIX_EPOCH),
        Err(AuthError::TicketModeRequired)
    ));
}

/// `insecure-dev` + 非回环绑定 = 无认证服务对外可达，必须在启动门槛上拒绝。
#[test]
fn insecure_dev_bind_is_limited_to_loopback() {
    let wildcard: SocketAddr = "0.0.0.0:0".parse().expect("合法地址");
    assert!(
        matches!(
            bind_is_allowed(AuthMode::InsecureDev, &wildcard),
            Err(AuthError::InsecureBind { addr }) if addr == wildcard
        ),
        "insecure-dev 绑定 0.0.0.0 必须被拒绝"
    );

    let loopback: SocketAddr = "127.0.0.1:0".parse().expect("合法地址");
    assert!(
        bind_is_allowed(AuthMode::InsecureDev, &loopback).is_ok(),
        "insecure-dev 绑定回环是本机开发的默认用法"
    );

    // IPv6 回环与整段 127.0.0.0/8 都算本机；`::` 则是“所有 IPv6 地址”，必须拒绝。
    for (raw, allowed) in [
        ("[::1]:8080", true),
        ("127.0.0.5:8080", true),
        ("[::]:8080", false),
        ("192.168.1.10:8080", false),
    ] {
        let addr: SocketAddr = raw.parse().expect("合法地址");
        assert_eq!(
            bind_is_allowed(AuthMode::InsecureDev, &addr).is_ok(),
            allowed,
            "{raw} 的回环判定不符合预期"
        );
    }
}

/// `ticket` 模式有真实认证，绑定范围由部署方决定。
#[test]
fn ticket_mode_may_bind_any_address() {
    for raw in ["0.0.0.0:0", "[::]:8080", "10.0.0.7:8443"] {
        let addr: SocketAddr = raw.parse().expect("合法地址");
        assert!(
            bind_is_allowed(AuthMode::Ticket, &addr).is_ok(),
            "ticket 模式不应被绑定地址限制（{raw}）"
        );
    }
}

/// 覆盖开关只放行“非回环 insecure-dev”，并且必须让调用方知道要告警。
#[test]
fn insecure_bind_override_requires_explicit_switch() {
    let wildcard: SocketAddr = "0.0.0.0:8080".parse().expect("合法地址");
    assert!(
        bind_allowance(ReleaseEnv::Dev, AuthMode::InsecureDev, &wildcard, false).is_err(),
        "默认不允许覆盖"
    );
    assert!(
        matches!(
            bind_allowance(ReleaseEnv::Dev, AuthMode::InsecureDev, &wildcard, true),
            Ok(BindAllowance::InsecureOverride(addr)) if addr == wildcard
        ),
        "显式覆盖时放行，但调用方必须打印警告"
    );

    let loopback: SocketAddr = "127.0.0.1:0".parse().expect("合法地址");
    assert_eq!(
        bind_allowance(ReleaseEnv::Dev, AuthMode::InsecureDev, &loopback, true)
            .expect("回环地址始终允许"),
        BindAllowance::Safe,
        "本来就安全的组合不应被标成“已覆盖”而多打警告"
    );
    assert_eq!(
        bind_allowance(ReleaseEnv::Dev, AuthMode::Ticket, &wildcard, false)
            .expect("ticket 模式不受限"),
        BindAllowance::Safe
    );
}

/// 生产下覆盖开关不生效：同一个 `true` 换到 `Production` 必须回到拒绝。
#[test]
fn production_never_honours_insecure_bind_override() {
    let wildcard: SocketAddr = "0.0.0.0:8080".parse().expect("合法地址");
    assert!(
        matches!(
            bind_allowance(
                ReleaseEnv::Production,
                AuthMode::InsecureDev,
                &wildcard,
                true
            ),
            Err(AuthError::InsecureBind { .. })
        ),
        "REIN_ALLOW_INSECURE_BIND=1 不能在生产环境放行 insecure-dev 的非回环绑定"
    );
}

/// `REIN_ENV` 只接受两个取值，且显式空串也算错误（不能静默当成 dev）。
#[test]
fn release_env_parses_only_dev_and_production() {
    assert_eq!(ReleaseEnv::parse("dev").expect("dev 合法"), ReleaseEnv::Dev);
    assert_eq!(
        ReleaseEnv::parse(" production ").expect("production 合法"),
        ReleaseEnv::Production
    );
    for raw in ["", "prod", "Production", "DEV", "staging"] {
        assert!(
            matches!(
                ReleaseEnv::parse(raw),
                Err(AuthError::UnknownReleaseEnv(value)) if value == raw.trim()
            ),
            "{raw:?} 必须被拒绝：静默回落 dev 会把生产部署降级成开发环境"
        );
    }
}

/// 发布不变式是纯函数：同一份输入必须得到同一份结论（不读环境变量）。
#[test]
fn production_violations_are_pure_and_exhaustive() {
    let clean = ReleaseConfig {
        env: ReleaseEnv::Production,
        auth_mode: AuthMode::Ticket,
        secret: SecretSetting::from_raw(Some(&"cd".repeat(32))),
        device_autoregister: false,
        allow_insecure_bind: false,
        devices_file: DevicesFileSetting::File(std::path::PathBuf::from("devices.json")),
    };
    assert!(
        production_violations(&clean).is_empty(),
        "合法的生产配置不应有任何违规项"
    );

    let broken = ReleaseConfig {
        env: ReleaseEnv::Production,
        auth_mode: AuthMode::InsecureDev,
        secret: SecretSetting::Missing,
        device_autoregister: true,
        allow_insecure_bind: true,
        devices_file: DevicesFileSetting::Missing,
    };
    let violations = production_violations(&broken);
    assert_eq!(
        violations.len(),
        5,
        "五项不变式应一次全部列出，而不是只报第一条: {violations:?}"
    );
    assert!(
        violations.contains(&ProductionViolation::DevicesFileMissing),
        "生产缺少 REIN_DEVICES_FILE 必须是一条独立的违规项: {violations:?}"
    );

    // dev 下同样的取值没有任何违规：这些规则只约束“声明了要发布”的配置。
    let dev_same = ReleaseConfig {
        env: ReleaseEnv::Dev,
        ..broken.clone()
    };
    assert!(production_violations(&dev_same).is_empty());
}

/// 生产状态下不允许“没有票据也能用”的防御性判定。
#[test]
fn production_state_reports_misconfiguration_for_insecure_dev() {
    assert!(!AuthState::insecure_dev().is_misconfigured_for_release());
    assert!(
        AuthState::insecure_dev()
            .with_env(ReleaseEnv::Production)
            .is_misconfigured_for_release()
    );
    let issuer = TicketIssuer::new([7u8; 32], TICKET_TTL_MS).expect("测试密钥可用");
    assert!(
        !AuthState::ticket(issuer, false)
            .with_env(ReleaseEnv::Production)
            .is_misconfigured_for_release(),
        "生产 + ticket 是唯一合法的发布组合"
    );
}

#[test]
fn allow_insecure_bind_parses_only_zero_and_one() {
    assert!(!parse_allow_insecure_bind(None).expect("未设置是合法输入"));
    assert!(!parse_allow_insecure_bind(Some("")).expect("空值等于未设置"));
    assert!(!parse_allow_insecure_bind(Some("0")).expect("0 是合法输入"));
    assert!(parse_allow_insecure_bind(Some(" 1 ")).expect("1 是合法输入"));
    assert!(
        matches!(
            parse_allow_insecure_bind(Some("true")),
            Err(AuthError::Env { name, .. }) if name == ENV_ALLOW_INSECURE_BIND
        ),
        "拼写错误必须报错，不能猜一个默认值"
    );
}
