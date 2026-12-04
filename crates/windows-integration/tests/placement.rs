//! Windows 薄原生适配的纯模型测试：放置回收、能力目录与占位宿主（未调用 Win32）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_windows_integration::capabilities::{CAPABILITIES, CapabilityCatalog, CapabilityRisk};
use rein_windows_integration::error::WindowsError;
use rein_windows_integration::host::{
    DesktopHost, UNSUPPORTED_REASON, UnavailableDesktopHost, platform_supported,
};
use rein_windows_integration::window::{
    DisplayInfo, Rect, WindowMode, WindowPlacement, default_placement, recover_placement,
};

fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}

/// 构造一个底部保留 40 逻辑像素（模拟任务栏）的显示器。
fn display(id: &str, x: i32, width: u32, height: u32) -> DisplayInfo {
    DisplayInfo {
        display_id: id.to_owned(),
        bounds: rect(x, 0, width, height),
        work_area: rect(x, 0, width, height - 40),
        scale_factor: 1.0,
    }
}

fn primary() -> DisplayInfo {
    display("primary", 0, 1920, 1080)
}

fn secondary() -> DisplayInfo {
    display("secondary", 1920, 1280, 1024)
}

fn placement(display_id: Option<&str>, bounds: Rect, revision: u64) -> WindowPlacement {
    WindowPlacement {
        window_id: "main".to_owned(),
        route: "/agenda".to_owned(),
        display_id: display_id.map(str::to_owned),
        bounds,
        mode: WindowMode::Normal,
        plugin_id: None,
        revision,
    }
}

fn assert_within(inner: &Rect, outer: Rect) {
    assert!(inner.x >= outer.x, "左边界越界: {inner:?} vs {outer:?}");
    assert!(inner.y >= outer.y, "上边界越界: {inner:?} vs {outer:?}");
    assert!(
        i64::from(inner.x) + i64::from(inner.width) <= i64::from(outer.x) + i64::from(outer.width),
        "右边界越界: {inner:?} vs {outer:?}"
    );
    assert!(
        i64::from(inner.y) + i64::from(inner.height)
            <= i64::from(outer.y) + i64::from(outer.height),
        "下边界越界: {inner:?} vs {outer:?}"
    );
}

#[test]
fn recover_keeps_placement_when_display_is_present_and_visible() {
    let displays = [primary(), secondary()];
    let saved = placement(Some("secondary"), rect(2200, 100, 800, 600), 4);

    let recovered = recover_placement(&saved, &displays).expect("显示器存在时应原样返回");

    assert_eq!(
        recovered, saved,
        "bounds、display_id 与 revision 都不应被改写"
    );
    assert_eq!(recovered.display_id.as_deref(), Some("secondary"));
    assert_eq!(recovered.revision, 4);
}

#[test]
fn recover_moves_window_to_first_display_when_saved_display_disappeared() {
    let displays = [primary()];
    let saved = placement(Some("gone"), rect(5000, 3000, 800, 600), 3);

    let recovered = recover_placement(&saved, &displays).expect("应回收到首选显示器");

    assert_eq!(recovered.display_id.as_deref(), Some("primary"));
    assert_eq!(recovered.revision, 4, "改写放置必须递增 revision");
    assert_eq!(recovered.bounds, rect(560, 220, 800, 600));
    assert_within(&recovered.bounds, displays[0].work_area);
    assert_eq!(recovered.window_id, saved.window_id);
    assert_eq!(recovered.route, saved.route);
    assert_eq!(recovered.mode, saved.mode);
    assert_eq!(recovered.plugin_id, saved.plugin_id);
}

#[test]
fn recover_recenters_when_saved_bounds_are_offscreen_on_existing_display() {
    let displays = [primary(), secondary()];
    let saved = placement(Some("primary"), rect(-5000, -4000, 800, 600), 9);

    let recovered = recover_placement(&saved, &displays).expect("完全离屏时应回收");

    assert_eq!(recovered.display_id.as_deref(), Some("primary"));
    assert_eq!(recovered.bounds, rect(560, 220, 800, 600));
    assert_eq!(recovered.revision, 10);
}

#[test]
fn recover_reports_display_unavailable_when_no_displays() {
    let saved = placement(Some("primary"), rect(0, 0, 800, 600), 1);

    let error = recover_placement(&saved, &[]).unwrap_err();

    assert!(matches!(error, WindowsError::DisplayUnavailable(_)));
}

#[test]
fn recover_rejects_zero_sized_bounds() {
    let displays = [primary()];
    for bounds in [rect(100, 100, 0, 600), rect(100, 100, 800, 0)] {
        let saved = placement(Some("primary"), bounds, 2);

        let error = recover_placement(&saved, &displays).unwrap_err();

        assert!(matches!(error, WindowsError::InvalidPlacement(_)));
    }
}

#[test]
fn default_placement_centers_half_sized_window_on_first_display() {
    let displays = [primary(), secondary()];

    let created = default_placement("/agenda", &displays).expect("首选显示器存在");

    assert_eq!(created.window_id, "/agenda");
    assert_eq!(created.route, "/agenda");
    assert_eq!(created.display_id.as_deref(), Some("primary"));
    assert_eq!(created.bounds, rect(480, 260, 960, 520));
    assert_eq!(created.mode, WindowMode::Normal);
    assert_eq!(created.plugin_id, None);
    assert_eq!(created.revision, 1);
    assert_within(&created.bounds, displays[0].work_area);
}

#[test]
fn default_placement_enforces_minimum_size() {
    let small = display("primary", 0, 1000, 800);

    let created = default_placement("/timer", &[small]).expect("首选显示器存在");

    assert_eq!(created.bounds, rect(180, 140, 640, 480));
}

#[test]
fn default_placement_reports_display_unavailable_without_displays() {
    let error = default_placement("/agenda", &[]).unwrap_err();

    assert!(matches!(error, WindowsError::DisplayUnavailable(_)));
}

#[test]
fn capability_catalog_lookup_and_high_risk_are_consistent() {
    assert_eq!(CapabilityCatalog::all(), CAPABILITIES);
    assert!(CAPABILITIES.len() >= 5, "规范 5.5 的能力声明至少要全部登记");

    let expected = [
        ("windows.app.launch", CapabilityRisk::Write),
        ("windows.window.focus", CapabilityRisk::Write),
        ("windows.screen.capture", CapabilityRisk::SensitiveRead),
        ("windows.input.text", CapabilityRisk::HighRiskWrite),
        ("windows.hotkey.register", CapabilityRisk::Write),
    ];
    for (id, risk) in expected {
        let capability = CapabilityCatalog::lookup(id).expect("内置能力应可查到");
        assert_eq!(capability.risk, risk, "{id} 的风险等级不符");
        assert_eq!(capability.version, 1);
    }

    assert!(CapabilityCatalog::lookup("windows.unknown").is_none());

    let high_risk = CapabilityCatalog::high_risk();
    let ids: Vec<&str> = high_risk.iter().map(|capability| capability.id).collect();
    assert_eq!(ids, vec!["windows.input.text"]);
    assert!(
        high_risk
            .iter()
            .all(|capability| capability.risk == CapabilityRisk::HighRiskWrite)
    );
}

#[test]
fn unavailable_host_reports_unsupported() {
    let mut host = UnavailableDesktopHost;
    let saved = placement(None, rect(0, 0, 800, 600), 1);

    assert_eq!(
        host.list_displays().unwrap_err(),
        WindowsError::Unsupported(UNSUPPORTED_REASON)
    );
    assert_eq!(
        host.apply_placement(&saved).unwrap_err(),
        WindowsError::Unsupported(UNSUPPORTED_REASON)
    );
    assert_eq!(
        host.register_hotkey("CTRL+ALT+R").unwrap_err(),
        WindowsError::Unsupported(UNSUPPORTED_REASON)
    );

    assert_eq!(platform_supported(), cfg!(windows));
}
