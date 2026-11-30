use gpui_component::{
    Disableable as _, Icon, Selectable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::Input,
    scroll::ScrollableElement as _,
    switch::Switch,
    tab::{Tab, TabBar},
};
use gpui_kit::assets::IconName;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, AppContext as _, Context, InteractiveElement as _, IntoElement, ParentElement as _,
    Styled as _, Window, div, px, rgb,
};

use super::ledger::{
    empty, input_text, muted, page_value, reload, section_title, set_ui, text_input, ui_bool,
    ui_text, ui_value,
};
use crate::app::ReinApp;
use crate::route::Route;
use crate::ui;

pub fn render(
    route: Route,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let data = page_value(app, route);
    if data.is_null() {
        let loading = app.error.is_none();
        let mut page = div().flex().flex_col().gap_4().child(
            ui::page_header(
                route,
                if loading { "正在读取" } else { "读取失败" },
                app.palette,
                None,
                None,
            ),
        ).child(empty(
            route.icon(),
            if loading { "正在读取设置…" } else { "读不到这一页的数据" },
            app.error.as_deref().unwrap_or("正在加载本机偏好与连接状态"),
            app.palette,
        ));
        if !loading {
            page = page.child(
                Button::new(format!("retry-{}", route.path()))
                    .secondary()
                    .label("重试")
                    .on_click(cx.listener(|this, _, _, cx| this.refresh_route_data(cx))),
            );
        }
        return page.into_any_element();
    }
    match route {
        Route::Settings => render_root(route, app, &data, window, cx),
        Route::SettingsApps => render_apps(route, app, &data, window, cx),
        Route::SettingsAppsExternal => render_external(route, app, &data, window, cx),
        Route::SettingsAppearance => render_appearance(route, app, &data, cx),
        Route::SettingsFeatures => render_features(route, app, &data, cx),
        Route::SettingsFloat => render_float(route, app, &data, cx),
        Route::SettingsSync => render_sync(route, app, &data, window, cx),
        Route::SettingsHealth => render_health(route, app, &data, cx),
        Route::SettingsUpdate => render_update(route, app, &data, window, cx),
        Route::SettingsPerf => render_perf(route, app, &data, cx),
        _ => render_root(route, app, &data, window, cx),
    }
}

fn header(
    route: Route,
    subtitle: &str,
    app: &mut ReinApp,
    cx: &mut Context<ReinApp>,
    action: Option<AnyElement>,
) -> gpui_kit::Div {
    let back = route.back().then(|| ui::back_button(app, cx));
    ui::page_header(route, subtitle, app.palette, back, action)
}

fn render_root(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let feature_summary = format!(
        "已开启 {}/{} 个模块 · 关闭不会删除数据",
        data["featureEnabled"].as_u64().unwrap_or(0),
        data["featureTotal"].as_u64().unwrap_or(0)
    );
    let float = &data["float"];
    let float_hint = if float["supported"].as_bool() != Some(true) {
        "本机不支持 · 仍用程序内浮条"
    } else if float["enabled"].as_bool() != Some(true) {
        "已关闭 · 只在程序内显示"
    } else if float["permitted"].as_bool() != Some(true) {
        "未授权「在其他应用上显示」"
    } else {
        "已开启 · 离开应用时出现"
    };
    let update_hint = data["update"]["check"]["latestVersion"]
        .as_str()
        .map(|version| format!("发现新版本 v{version}"))
        .unwrap_or_else(|| format!("当前 v{}", data["currentVersion"].as_str().unwrap_or("—")));
    let sync_enabled = data["features"].as_array().is_some_and(|features| {
        features.iter().any(|feature| {
            feature["id"].as_str() == Some("sync") && feature["enabled"].as_bool() == Some(true)
        })
    });
    let mut page = div()
        .flex()
        .flex_col()
        .gap_6()
        .child(header(route, "", app, cx, None));
    let groups = [
        (
            "能力与连接",
            vec![
                (
                    "连接应用",
                    "安卓、Windows 的数据与操作",
                    IconName::Link,
                    Some(Route::SettingsApps),
                ),
                (
                    "设备",
                    "端到端加密同步，服务器不存内容",
                    IconName::MonitorSmartphone,
                    Some(Route::SettingsSync),
                ),
                (
                    "打开或关闭功能",
                    feature_summary.as_str(),
                    IconName::ToggleLeft,
                    Some(Route::SettingsFeatures),
                ),
                (
                    "全局浮窗",
                    float_hint,
                    IconName::Pin,
                    Some(Route::SettingsFloat),
                ),
            ],
        ),
        (
            "通用",
            vec![
                (
                    "外观与性能",
                    "画质与动效档位",
                    IconName::Palette,
                    Some(Route::SettingsAppearance),
                ),
                (
                    "清除软件数据",
                    "四档由浅到深，先列清单再确认",
                    IconName::Trash,
                    None,
                ),
            ],
        ),
        (
            "关于",
            vec![(
                "软件更新",
                update_hint.as_str(),
                IconName::RefreshCw,
                Some(Route::SettingsUpdate),
            )],
        ),
    ];
    for (title, rows) in groups {
        page = page.child(ui::group_title(title, palette));
        let mut card = ui::card(palette).gap_0().p_0();
        for (index, (row_title, subtitle, icon, destination)) in rows.into_iter().enumerate() {
            if row_title == "设备" && !sync_enabled {
                continue;
            }
            if index > 0 {
                card = card.child(ui::divider(palette));
            }
            let row = ui::settings_row(row_title, subtitle, icon, palette);
            let destination = destination;
            card = card.child(
                Button::new(format!("settings-{row_title}"))
                    .ghost()
                    .w_full()
                    .child(row)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(destination) = destination {
                            this.navigate(destination, cx);
                        } else {
                            set_ui(route, "clear_open", serde_json::json!(true));
                            cx.notify();
                        }
                    })),
            );
        }
        page = page.child(card);
    }
    if ui_bool(route, "clear_open") {
        page = page.child(render_clear(route, app, data, cx));
    }
    page.into_any_element()
}

fn render_clear(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let scopes = [
        ("cache", "缓存文件", "更新安装包与嵌入模型，都可重新获得"),
        ("ai", "AI 数据", "聊天、长期记忆、用量统计与语音纪要"),
        (
            "business",
            "业务与健康数据",
            "饮食、训练、待办、记账、身体、方案与校园",
        ),
        ("factory", "恢复出厂", "整库与数据目录清空，完成后需要重启"),
    ];
    let selected = ui_text(route, "clear_scope");
    let selected = if selected.is_empty() {
        "cache".to_string()
    } else {
        selected
    };
    let mut card = ui::card(palette)
        .gap_3()
        .child(section_title("清除软件数据"));
    for (key, title, hint) in scopes {
        card = card.child(
            Button::new(format!("clear-scope-{key}"))
                .w_full()
                .selected(key == selected)
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(title)
                        .child(muted(hint, palette)),
                )
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_ui(route, "clear_scope", serde_json::Value::String(key.into()));
                    set_ui(route, "clear_confirm", serde_json::json!(false));
                    cx.notify();
                })),
        );
    }
    let preview = data["clear"].as_array().and_then(|items| {
        items
            .iter()
            .find(|item| item["scope"].as_str() == Some(selected.as_str()))
            .cloned()
    });
    if let Some(preview) = preview {
        card = card.child(ui::divider(palette));
        for item in preview["items"].as_array().into_iter().flatten() {
            card = card.child(
                div()
                    .flex()
                    .justify_between()
                    .child(item["label"].as_str().unwrap_or("").to_string())
                    .child(muted(
                        if let Some(count) = item["count"].as_i64() {
                            format!("{count} 条")
                        } else {
                            format!("{} KB", item["bytes"].as_u64().unwrap_or(0) / 1024)
                        },
                        palette,
                    )),
            );
        }
    }
    if ui_bool(route, "clear_confirm") {
        let store = app.store.clone();
        let date = app.date.clone();
        let scope = selected.clone();
        card = card.child(
            Button::new("clear-confirm")
                .danger()
                .w_full()
                .label("确认清除，无法恢复")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let store = store.clone();
                    let date = date.clone();
                    let scope = scope.clone();
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move { store.settings_clear_data(scope, date) })
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            match result {
                                Ok(data) => {
                                    this.page_data.insert(route, data);
                                    set_ui(route, "clear_open", serde_json::json!(false));
                                }
                                Err(error) => this.error = Some(error.to_string()),
                            }
                            cx.notify();
                        });
                    })
                    .detach();
                })),
        );
    } else {
        card = card.child(
            Button::new("clear-ask")
                .danger()
                .label("继续…")
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_ui(route, "clear_confirm", serde_json::json!(true));
                    cx.notify();
                })),
        );
    }
    card.child(
        Button::new("clear-cancel")
            .label("取消")
            .on_click(cx.listener(move |_, _, _, cx| {
                set_ui(route, "clear_open", serde_json::json!(false));
                cx.notify();
            })),
    )
}

fn render_apps(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let platform = data["platform"].as_str().unwrap_or("windows");
    let tab = ui_text(route, "platform");
    let tab = if tab.is_empty() {
        platform.to_string()
    } else {
        tab
    };
    let tabs = TabBar::new("settings-apps-platform")
        .pill()
        .selected_index(platform_index(&tab))
        .children(
            ["Windows", "Android", "Mac", "Linux", "iOS"]
                .into_iter()
                .enumerate()
                .map(|(index, label)| Tab::new().label(label)),
        )
        .on_click(cx.listener(move |_, index, _, cx| {
            set_ui(
                route,
                "platform",
                serde_json::Value::String(match *index {
                    0 => "windows".to_string(),
                    1 => "android".to_string(),
                    2 => "mac".to_string(),
                    3 => "linux".to_string(),
                    _ => "ios".to_string(),
                }),
            );
            set_ui(route, "app", serde_json::Value::Null);
            cx.notify();
        }));
    let search = text_input(app, route, "app_search", "搜索应用", window, cx);
    let query = ui_text(route, "app_search").trim().to_lowercase();
    let apps = data["connectedApps"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(
            route,
            "连接服务与数据，让 Rein 更好地帮助你",
            app,
            cx,
            None,
        ))
        .child(tabs)
        .child(Input::new(&search).prefix(IconName::Search));
    let content_platform = if tab == "ios" { "ios" } else { tab.as_str() };
    let title = if content_platform == platform {
        format!("当前 {} 可用", platform_label(content_platform))
    } else {
        format!("{} · 仅参考", platform_label(content_platform))
    };
    page = page.child(ui::group_title(&title, palette));
    if content_platform == "ios" {
        page = page.child(ui::card(palette).child(muted("iOS 尚未支持连接本机应用：当前版本没有 iOS 构建目标，健康、日历、提醒等入口都不会出现在这里。", palette)));
    }
    let filtered = apps
        .iter()
        .filter(|app| {
            let id = app["id"].as_str().unwrap_or("");
            app["platform"].as_str() == Some(content_platform)
                && (query.is_empty()
                    || id.to_lowercase().contains(&query)
                    || app_title(id).to_lowercase().contains(&query)
                    || app_subtitle(id).to_lowercase().contains(&query)
                    || app["reason"]
                        .as_str()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains(&query))
        })
        .cloned()
        .collect::<Vec<_>>();
    if content_platform == "android" {
        let health_app = serde_json::json!({ "id": "health" });
        page = page.child(app_row(
            route,
            &health_app,
            "health",
            "健康数据",
            "手环 / 运动 App 的记录，经 Health Connect 读写",
            IconName::HeartPulse,
            "仅安卓",
            palette,
            cx,
        ));
    }
    for app_item in &filtered {
        let id = app_item["id"].as_str().unwrap_or("");
        let label = connected_label(&app_item);
        let title = app_title(id);
        let subtitle = app_subtitle(id);
        let icon = app_icon(id);
        page = page.child(app_row(
            route, &app_item, id, title, subtitle, icon, label, palette, cx,
        ));
    }
    if filtered.is_empty() && content_platform != "ios" && query.is_empty() {
        page = page.child(empty(
            IconName::Link,
            "没有匹配的应用",
            "当前平台没有可连接的应用",
            palette,
        ));
    }
    page = page.child(
        ui::card(palette).child(
            Button::new("settings-external")
                .ghost()
                .w_full()
                .child(ui::settings_row(
                    "外部访问",
                    "让外部程序读取数据、触发操作 · 桌面端可读写日程、番茄钟与运动",
                    IconName::Globe,
                    palette,
                ))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.navigate(Route::SettingsAppsExternal, cx)
                })),
        ),
    );
    page = page.child(muted(
        "连接后，AI 只在你允许的应用与权限范围内工作；写操作会逐次确认，并写入本地审计。",
        palette,
    ));
    if let Some(selected_app) = apps
        .iter()
        .find(|app| Some(app["id"].as_str().unwrap_or("")) == ui_value(route, "app").as_str())
    {
        page = page.child(render_connected_details(route, app, selected_app, cx));
    }
    page.into_any_element()
}

fn app_row(
    route: Route,
    app: &serde_json::Value,
    id: &str,
    title: &str,
    subtitle: &str,
    icon: IconName,
    label: &str,
    palette: crate::theme::ReinPalette,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let id_owned = id.to_string();
    ui::card(palette).p_0().child(
        Button::new(format!("settings-app-{id}"))
            .ghost()
            .w_full()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_3()
                    .p_3()
                    .child(
                        div()
                            .w(px(34.))
                            .h(px(34.))
                            .rounded_md()
                            .bg(rgb(palette.surface_secondary))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(Icon::new(icon)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(title.to_string())
                            .child(muted(subtitle, palette)),
                    )
                    .child(ui::badge(
                        label,
                        palette.surface_secondary,
                        palette.foreground,
                    ))
                    .child(Icon::new(IconName::ChevronRight)),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                if id_owned == "health" {
                    this.navigate(Route::SettingsHealth, cx);
                } else {
                    set_ui(route, "app", serde_json::Value::String(id_owned.clone()));
                    cx.notify();
                }
            })),
    )
}

fn render_connected_details(
    route: Route,
    app: &ReinApp,
    status: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let id = status["id"].as_str().unwrap_or("").to_string();
    let enabled = status["enabled"].as_bool().unwrap_or(false);
    let ai = status["aiEnabled"].as_bool().unwrap_or(false);
    let write = status["writeAllowed"].as_bool().unwrap_or(false);
    let mut card = ui::card(palette)
        .gap_3()
        .child(section_title(app_title(&id)));
    if let Some(reason) = status["reason"].as_str() {
        card = card.child(muted(reason, palette));
    }
    let id_enabled = id.clone();
    let id_ai = id.clone();
    let id_write = id.clone();
    card = card.child(
        Switch::new("connected-enabled")
            .label("允许连接")
            .checked(enabled)
            .on_change(cx.listener(move |this, checked, _, cx| {
                let current_ai = this
                    .page_data
                    .get(&route)
                    .and_then(|data| data["connectedApps"].as_array())
                    .and_then(|apps| {
                        apps.iter()
                            .find(|app| app["id"].as_str() == Some(id_enabled.as_str()))
                    })
                    .and_then(|app| app["aiEnabled"].as_bool())
                    .unwrap_or(false);
                let current_write = this
                    .page_data
                    .get(&route)
                    .and_then(|data| data["connectedApps"].as_array())
                    .and_then(|apps| {
                        apps.iter()
                            .find(|app| app["id"].as_str() == Some(id_enabled.as_str()))
                    })
                    .and_then(|app| app["writeAllowed"].as_bool())
                    .unwrap_or(false);
                let store = this.store.clone();
                let date = this.date.clone();
                let id = id_enabled.clone();
                let enabled = *checked;
                cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move {
                            store.settings_set_connected(
                                id,
                                enabled,
                                current_ai,
                                current_write,
                                date,
                            )
                        })
                        .await;
                    let _ = this.update(cx, |this, cx| {
                        match result {
                            Ok(data) => {
                                this.page_data.insert(route, data);
                            }
                            Err(error) => this.error = Some(error.to_string()),
                        }
                        cx.notify();
                    });
                })
                .detach();
            })),
    );
    card = card.child(
        Switch::new("connected-ai")
            .label("允许 AI 使用")
            .checked(ai)
            .disabled(!enabled)
            .on_change(cx.listener(move |this, checked, _, cx| {
                let current = this
                    .page_data
                    .get(&route)
                    .and_then(|data| data["connectedApps"].as_array())
                    .and_then(|apps| {
                        apps.iter()
                            .find(|app| app["id"].as_str() == Some(id_ai.as_str()))
                    })
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                let store = this.store.clone();
                let date = this.date.clone();
                let id = id_ai.clone();
                let enabled = current["enabled"].as_bool().unwrap_or(false);
                let write = current["writeAllowed"].as_bool().unwrap_or(false);
                let ai = *checked;
                cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move {
                            store.settings_set_connected(id, enabled, ai, write, date)
                        })
                        .await;
                    let _ = this.update(cx, |this, cx| {
                        match result {
                            Ok(data) => {
                                this.page_data.insert(route, data);
                            }
                            Err(error) => this.error = Some(error.to_string()),
                        }
                        cx.notify();
                    });
                })
                .detach();
            })),
    );
    card = card.child(
        Switch::new("connected-write")
            .label("允许写入")
            .checked(write)
            .disabled(!enabled)
            .on_change(cx.listener(move |this, checked, _, cx| {
                let current = this
                    .page_data
                    .get(&route)
                    .and_then(|data| data["connectedApps"].as_array())
                    .and_then(|apps| {
                        apps.iter()
                            .find(|app| app["id"].as_str() == Some(id_write.as_str()))
                    })
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                let store = this.store.clone();
                let date = this.date.clone();
                let id = id_write.clone();
                let enabled = current["enabled"].as_bool().unwrap_or(false);
                let ai = current["aiEnabled"].as_bool().unwrap_or(false);
                let write = *checked;
                cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move {
                            store.settings_set_connected(id, enabled, ai, write, date)
                        })
                        .await;
                    let _ = this.update(cx, |this, cx| {
                        match result {
                            Ok(data) => {
                                this.page_data.insert(route, data);
                            }
                            Err(error) => this.error = Some(error.to_string()),
                        }
                        cx.notify();
                    });
                })
                .detach();
            })),
    );
    card
}

fn render_external(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let gateway = &data["gateway"];
    let enabled = gateway["enabled"].as_bool().unwrap_or(false);
    let bind = gateway["bindMode"].as_str().unwrap_or("local");
    let mut page = div().flex().flex_col().gap_4().child(header(
        route,
        "对外服务网关 · 授权与审计",
        app,
        cx,
        None,
    ));
    page = page.child(ui::card(palette).gap_3().child(section_title("本机网关")).child(muted("外部访问让本机的其它程序通过网关读写 Rein 的数据。默认关闭，不监听任何端口；每个程序第一次连上来都要你当面批准。", palette)).child(div().flex().flex_wrap().gap_2().child(ui::badge("允许本次会话", palette.primary, palette.primary)).child(ui::badge("始终允许", palette.success, palette.success)).child(ui::badge("忽略", palette.surface_secondary, palette.foreground)).child(ui::badge("拒绝", palette.danger, palette.danger))));
    let mut card = ui::card(palette)
        .gap_3()
        .child(section_title("对外服务"))
        .child(
            Switch::new("gateway-enabled")
                .label("开启对外服务")
                .checked(enabled)
                .on_change(cx.listener(move |this, checked, _, cx| {
                    let store = this.store.clone();
                    let date = this.date.clone();
                    let enabled = *checked;
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move {
                                store.settings_gateway(date, Some(enabled), None, None, None, None)
                            })
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            match result {
                                Ok(data) => {
                                    this.page_data.insert(route, data);
                                    this.load_shell_state(cx);
                                }
                                Err(error) => this.error = Some(error.to_string()),
                            }
                            cx.notify();
                        });
                    })
                    .detach();
                })),
        );
    card = card.child(muted(
        format!(
            "端口：{}",
            gateway["port"]
                .as_u64()
                .map(|port| port.to_string())
                .unwrap_or_else(|| "未监听".into())
        ),
        palette,
    ));
    let tabs = TabBar::new("gateway-bind")
        .segmented()
        .selected_index(if bind == "lan" { 1 } else { 0 })
        .children([Tab::new().label("仅本机"), Tab::new().label("局域网")])
        .on_click(cx.listener(move |this, index, _, cx| {
            let mode = if *index == 1 { "lan" } else { "local" };
            let store = this.store.clone();
            let date = this.date.clone();
            let mode = mode.to_string();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move {
                        store.settings_gateway(date, None, Some(mode), None, None, None)
                    })
                    .await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(data) => {
                            this.page_data.insert(route, data);
                        }
                        Err(error) => this.error = Some(error.to_string()),
                    }
                    cx.notify();
                });
            })
            .detach();
        }));
    card = card.child(tabs).child(muted("「仅本机」只绑 127.0.0.1：这台电脑上的程序才连得上；网页（带着 Origin 的浏览器连接）在握手阶段就被拒掉。", palette));
    if bind == "lan" {
        card = card.child(div().text_color(rgb(palette.danger)).child("局域网模式把这个端口开给了同网段的设备。同一个 WiFi 里的其它设备都能扫到它，拿到配对令牌就能读写你授权过的数据；用完切回「仅本机」。"));
    }
    if let Some(token) = gateway["pairToken"].as_str() {
        card = card
            .child(section_title("配对令牌"))
            .child(div().font_family("monospace").child(token.to_string()))
            .child(muted("外部程序第一次连接时必须带上它。别外传。", palette));
    }
    page = page.child(card);
    page = page.child(ui::group_title("已授权的程序", palette));
    let clients = gateway["clients"].as_array().cloned().unwrap_or_default();
    if clients.is_empty() {
        page = page.child(empty(
            IconName::Globe,
            "还没有程序接入",
            "外部程序连上来、你在弹窗里点了「允许」之后，会出现在这里",
            palette,
        ));
    }
    for client in clients {
        let id = client["clientId"].as_str().unwrap_or("").to_string();
        let mut row = ui::card(palette).child(
            div()
                .flex()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .child(client["name"].as_str().unwrap_or("未命名程序").to_string())
                        .child(muted(
                            client["scopes"]
                                .as_array()
                                .map(|scopes| {
                                    scopes
                                        .iter()
                                        .filter_map(|scope| scope.as_str())
                                        .collect::<Vec<_>>()
                                        .join("、")
                                })
                                .unwrap_or_default(),
                            palette,
                        )),
                )
                .child(
                    Button::new(format!("gateway-revoke-{id}"))
                        .label("撤销")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let store = this.store.clone();
                            let date = this.date.clone();
                            let id = id.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move {
                                        store.settings_gateway(
                                            date,
                                            None,
                                            None,
                                            None,
                                            None,
                                            Some(id),
                                        )
                                    })
                                    .await;
                                let _ = this.update(cx, |this, cx| {
                                    match result {
                                        Ok(data) => {
                                            this.page_data.insert(route, data);
                                        }
                                        Err(error) => this.error = Some(error.to_string()),
                                    }
                                    cx.notify();
                                });
                            })
                            .detach();
                        })),
                ),
        );
        page = page.child(row);
    }
    let origin = text_input(app, route, "origin", "允许的网页来源（Origin）", window, cx);
    page = page.child(
        ui::card(palette)
            .gap_2()
            .child(section_title("允许的网页来源"))
            .child(Input::new(&origin))
            .child(
                Button::new("gateway-add-origin")
                    .label("添加")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let value = input_text(&origin, cx);
                        let mut origins = this
                            .page_data
                            .get(&route)
                            .and_then(|data| data["gateway"]["allowedOrigins"].as_array())
                            .map(|origins| {
                                origins
                                    .iter()
                                    .filter_map(|origin| origin.as_str().map(str::to_string))
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        if !value.trim().is_empty() && !origins.contains(&value) {
                            origins.push(value);
                        }
                        let store = this.store.clone();
                        let date = this.date.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move {
                                    store.settings_gateway(
                                        date,
                                        None,
                                        None,
                                        None,
                                        Some(origins),
                                        None,
                                    )
                                })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(data) => {
                                        this.page_data.insert(route, data);
                                    }
                                    Err(error) => this.error = Some(error.to_string()),
                                }
                                cx.notify();
                            });
                        })
                        .detach();
                    })),
            ),
    );
    for origin in gateway["allowedOrigins"].as_array().into_iter().flatten() {
        page = page.child(muted(origin.as_str().unwrap_or(""), palette));
    }
    page = page.child(ui::group_title("最近访问", palette));
    for audit in gateway["audit"].as_array().into_iter().flatten().take(20) {
        page = page.child(muted(
            format!(
                "{} · {} · {}",
                audit["at"].as_str().unwrap_or(""),
                audit["method"].as_str().unwrap_or(""),
                audit["decision"].as_str().unwrap_or("")
            ),
            palette,
        ));
    }
    page.child(muted("只有桌面端支持绑定端口与局域网访问。", palette))
        .into_any_element()
}

fn render_appearance(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let perf = data["appearance"]["perf"].as_str().unwrap_or("high");
    let motion = data["appearance"]["motion"].as_str().unwrap_or("default");
    let theme_mode = data["appearance"]["theme"].as_str().unwrap_or("system");
    let theme_index = match theme_mode {
        "light" => 1,
        "dark" => 2,
        _ => 0,
    };
    let theme_tabs = TabBar::new("appearance-theme")
        .segmented()
        .selected_index(theme_index)
        .children([
            Tab::new().label("跟随系统"),
            Tab::new().label("浅色"),
            Tab::new().label("深色"),
        ])
        .on_click(cx.listener(move |this, index, _, cx| {
            let mode = match *index {
                1 => "light",
                2 => "dark",
                _ => "system",
            };
            this.set_theme_mode(mode, cx);
            if let Some(data) = this.page_data.get_mut(&route) {
                data["appearance"]["theme"] = serde_json::json!(mode);
            }
            cx.notify();
        }));
    let perf_index = ["low", "high", "ultra", "extreme"]
        .iter()
        .position(|mode| *mode == perf)
        .unwrap_or(1);
    let motion_index = ["off", "default", "rich"]
        .iter()
        .position(|mode| *mode == motion)
        .unwrap_or(1);
    let perf_tabs = TabBar::new("appearance-perf")
        .segmented()
        .selected_index(perf_index)
        .children([
            Tab::new().label("流畅"),
            Tab::new().label("高画质"),
            Tab::new().label("超高"),
            Tab::new().label("极致"),
        ])
        .on_click(cx.listener(move |this, index, _, cx| {
            let mode: &str = ["low", "high", "ultra", "extreme"][*index];
            let current_motion = this
                .page_data
                .get(&route)
                .and_then(|data| data["appearance"]["motion"].as_str())
                .unwrap_or("default")
                .to_string();
            let store = this.store.clone();
            let date = this.date.clone();
            let mode = mode.to_string();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move {
                        store.settings_set_appearance(mode, current_motion, date)
                    })
                    .await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(data) => {
                            this.page_data.insert(route, data);
                        }
                        Err(error) => this.error = Some(error.to_string()),
                    }
                    cx.notify();
                });
            })
            .detach();
        }));
    let motion_tabs = TabBar::new("appearance-motion")
        .segmented()
        .selected_index(motion_index)
        .children([
            Tab::new().label("关闭"),
            Tab::new().label("默认"),
            Tab::new().label("丰富"),
        ])
        .on_click(cx.listener(move |this, index, _, cx| {
            let mode: &str = match *index {
                0 => "off",
                1 => "default",
                _ => "rich",
            };
            let current_perf = this
                .page_data
                .get(&route)
                .and_then(|data| data["appearance"]["perf"].as_str())
                .unwrap_or("high")
                .to_string();
            let store = this.store.clone();
            let date = this.date.clone();
            let mode = mode.to_string();
            crate::theme::apply_motion(&mode, cx);
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move {
                        store.settings_set_appearance(current_perf, mode, date)
                    })
                    .await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(data) => {
                            this.page_data.insert(route, data);
                            this.load_shell_state(cx);
                        }
                        Err(error) => this.error = Some(error.to_string()),
                    }
                    cx.notify();
                });
            })
            .detach();
        }));
    let perf_hint = match perf {
        "low" => "始终流畅",
        "extreme" | "ultra" => "已铺全局玻璃（本机不支持折射）",
        _ => "高画质 · 全局玻璃（无折射）",
    };
    let motion_hint = if motion == "off" {
        "不做补间".to_string()
    } else if perf == "low" && motion == "rich" {
        "画质选「流畅」时退回默认".to_string()
    } else {
        format!(
            "当前{}",
            match motion {
                "off" => "关闭",
                "rich" => "丰富",
                _ => "默认",
            }
        )
    };
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, "", app, cx, None));
    let theme_hint = match theme_mode {
        "light" => "浅色模式 · Ctrl+Shift+L 快速切换",
        "dark" => "深色模式 · Ctrl+Shift+L 快速切换",
        _ => "跟随系统外观 · Ctrl+Shift+L 快速切换",
    };
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(section_title("外观主题"))
                    .child(muted(theme_hint, palette)),
            )
            .child(theme_tabs),
    );
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(section_title("画质"))
                    .child(muted(perf_hint, palette)),
            )
            .child(perf_tabs)
            .child(muted(
                "四档都是手动档，不会自己切；卡顿就手动切到「流畅」。",
                palette,
            ))
            .child(ui::divider(palette))
            .child(
                Button::new("appearance-preview")
                    .ghost()
                    .w_full()
                    .child(ui::settings_row(
                        "液态玻璃预览",
                        "看这一档的按钮与底部栏长什么样，也可就地切档",
                        IconName::Sparkles,
                        palette,
                    ))
                    .on_click(
                        cx.listener(move |this, _, _, cx| this.navigate(Route::SettingsPerf, cx)),
                    ),
            ),
    );
    page = page.child(ui::card(palette).gap_3().child(div().flex().items_center().justify_between().child(section_title("动效")).child(muted(motion_hint, palette))).child(motion_tabs).child(muted("画质管玻璃与性能，动效管界面反馈；「流畅」会停用液态动效，系统减弱动效时全部按「关闭」执行。", palette)));
    page.into_any_element()
}

fn render_features(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let features = data["features"].as_array().cloned().unwrap_or_default();
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, "", app, cx, None));
    let mut card = ui::card(palette).gap_0().p_3();
    for (index, feature) in features.iter().enumerate() {
        let id = feature["id"].as_str().unwrap_or("").to_string();
        let enabled = feature["enabled"].as_bool().unwrap_or(false);
        let parent = feature["parent"].as_str().unwrap_or("");
        let parent_enabled = parent.is_empty()
            || features
                .iter()
                .find(|feature| feature["id"].as_str() == Some(parent))
                .map(|feature| feature["enabled"].as_bool().unwrap_or(false))
                .unwrap_or(false);
        if index > 0 {
            card = card.child(ui::divider(palette));
        }
        let mut row = div().flex().items_center().gap_3().p_3();
        if !parent.is_empty() {
            row = row
                .ml(px(32.))
                .border_l_1()
                .border_color(rgb(palette.border).alpha(palette.border_alpha));
        }
        row = row
            .child(
                div()
                    .w(px(36.))
                    .h(px(36.))
                    .rounded_md()
                    .bg(rgb(palette.surface_secondary))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(Icon::new(feature_icon(&id))),
            )
            .child(
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(feature["name"].as_str().unwrap_or("").to_string())
                            .child(if parent.is_empty() {
                                div()
                            } else {
                                ui::badge(
                                    "子模块",
                                    palette.surface_secondary,
                                    palette.muted_foreground,
                                )
                            }),
                    )
                    .child(muted(feature["desc"].as_str().unwrap_or(""), palette))
                    .child(if !parent_enabled {
                        ui::badge("父模块关闭时不可用", palette.warning, palette.warning)
                    } else {
                        div()
                    }),
            )
            .child(
                Switch::new(format!("feature-{id}"))
                    .label(format!("{} 开关", feature["name"].as_str().unwrap_or("")))
                    .checked(enabled)
                    .disabled(!parent_enabled)
                    .on_change(cx.listener(move |this, checked, _, cx| {
                        let store = this.store.clone();
                        let date = this.date.clone();
                        let id = id.clone();
                        let enabled = *checked;
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move {
                                    store.settings_set_feature(id, enabled, date)
                                })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(data) => {
                                        this.page_data.insert(route, data);
                                    }
                                    Err(error) => this.error = Some(error.to_string()),
                                }
                                cx.notify();
                            });
                        })
                        .detach();
                    })),
            );
        card = card.child(row);
    }
    page = page.child(card).child(ui::badge("关闭只隐藏入口，数据保留", palette.surface_secondary, palette.foreground)).child(muted("子模块默认关闭，开启后它才真正开始工作（含后台任务）；重新开启父模块会恢复之前开启的子模块。", palette));
    page.into_any_element()
}

fn render_float(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let enabled = data["float"]["enabled"].as_bool().unwrap_or(true);
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, "", app, cx, None));
    page = page.child(ui::card(palette).gap_3().child(section_title("全局浮窗")).child(muted("离开应用后，正在进行的专注与训练会浮在其他应用之上；一回到应用就收起，只剩程序内浮条。", palette)).child(Switch::new("float-enabled").label("把进行中的会话浮在最上层").checked(enabled).on_change(cx.listener(move |this, checked, _, cx| {
        let store = this.store.clone(); let date = this.date.clone(); let enabled = *checked;
        cx.spawn(async move |this, cx| { let result = cx.background_spawn(async move { store.settings_set_float(enabled, date) }).await; let _ = this.update(cx, |this, cx| { match result { Ok(data) => { this.page_data.insert(route, data); }, Err(error) => this.error = Some(error.to_string()) } cx.notify(); }); }).detach();
    }))).child(muted("关闭后只在程序内显示浮条（现在的行为）。", palette)));
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(
                div()
                    .flex()
                    .justify_between()
                    .child(section_title("使用步骤"))
                    .child(muted("无需授权", palette)),
            )
            .child(muted(
                "桌面端不需要系统授权；打开开关，按下面四步就能看到浮窗。",
                palette,
            )),
    );
    let steps = [
        ("打开上面的开关", "桌面端不需要额外授权；开关是唯一的总闸。"),
        (
            "开始一次专注或训练",
            "没有进行中的会话时，浮窗不会出现 —— 它只负责把正在跑的东西留在视野里。",
        ),
        (
            "最小化 Rein 或切到别的窗口",
            "浮窗会出现在屏幕右下角，置顶显示，也不占任务栏。",
        ),
        (
            "回到 Rein",
            "浮窗立即收起，由程序内浮条接着显示；两处永远不会同时出现。",
        ),
    ];
    for (index, (title, hint)) in steps.into_iter().enumerate() {
        page = page.child(
            ui::card(palette).child(
                div()
                    .flex()
                    .gap_3()
                    .child(
                        div()
                            .w(px(24.))
                            .h(px(24.))
                            .rounded_full()
                            .bg(rgb(palette.surface_secondary))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child((index + 1).to_string()),
                    )
                    .child(
                        div()
                            .flex_1()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(title)
                            .child(muted(hint, palette)),
                    ),
            ),
        );
    }
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(section_title("出现与收起"))
            .child(info_line(
                IconName::Timer,
                "只在会话进行中",
                "专注或训练结束后立即消失，空闲时不占屏幕。",
                palette,
            ))
            .child(info_line(
                IconName::Monitor,
                "离开应用才出现",
                "桌面失焦 / 最小化、手机切到别的 App 时出现；回到 Rein 就收起。",
                palette,
            ))
            .child(info_line(
                IconName::Pin,
                "和程序内浮条同一份",
                "暂停 / 继续 / 结束的文案与动作完全一致，不会两处同时出现。",
                palette,
            )),
    );
    page.into_any_element()
}

fn render_sync(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let status = &data["sync"];
    let settings = &data["syncSettings"];
    let auto = settings["auto"].as_bool().unwrap_or(true);
    let interval = settings["intervalMin"].as_i64().unwrap_or(15);
    let peers = status["peers"].as_array().cloned().unwrap_or_default();
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, "", app, cx, None));
    let mut local = ui::card(palette).gap_3().child(section_title("本机"));
    local = local
        .child(info_line(
            IconName::Smartphone,
            status["deviceName"].as_str().unwrap_or("—"),
            "这台设备在同步里的名字",
            palette,
        ))
        .child(info_line(
            IconName::ScanFace,
            status["fingerprint"].as_str().unwrap_or("—"),
            &format!(
                "公钥指纹 · 设备号 {}",
                status["deviceShort"].as_str().unwrap_or("—")
            ),
            palette,
        ))
        .child(info_line(
            IconName::Package,
            &format!(
                "本机共 {} 条记录在同步里",
                status["objects"].as_i64().unwrap_or(0)
            ),
            "",
            palette,
        ));
    local = local.child(
        Switch::new("sync-auto")
            .label("启动时自动同步")
            .checked(auto)
            .on_change(cx.listener(move |this, checked, _, cx| {
                let current_interval = this
                    .page_data
                    .get(&route)
                    .and_then(|data| data["syncSettings"]["intervalMin"].as_i64())
                    .unwrap_or(15);
                let store = this.store.clone();
                let date = this.date.clone();
                let auto = *checked;
                cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move {
                            store.settings_sync_settings(auto, current_interval, None, date)
                        })
                        .await;
                    let _ = this.update(cx, |this, cx| {
                        match result {
                            Ok(data) => {
                                this.page_data.insert(route, data);
                            }
                            Err(error) => this.error = Some(error.to_string()),
                        }
                        cx.notify();
                    });
                })
                .detach();
            })),
    );
    local =
        local.child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(muted("自动同步间隔", palette))
                .child(Button::new("sync-interval-minus").label("-").on_click(
                    cx.listener(move |this, _, _, cx| change_interval(this, route, -6, cx)),
                ))
                .child(muted(format!("{interval} 分钟"), palette))
                .child(Button::new("sync-interval-plus").label("+").on_click(
                    cx.listener(move |this, _, _, cx| change_interval(this, route, 6, cx)),
                )),
        );
    page = page
        .child(local)
        .child(ui::group_title("已配对设备", palette));
    if peers.is_empty() {
        page = page.child(empty(
            IconName::Link2,
            "还没有配对的设备",
            "两台设备都装 Rein、都指向同一台在线服务，然后下面开一串码互相认一下即可",
            palette,
        ));
    }
    for peer in &peers {
        page = page.child(ui::card(palette).child(info_line(
            IconName::Link2,
            peer["name"].as_str().unwrap_or("未命名设备"),
            &format!(
                    "{} · 上次 {}",
                    peer["short"].as_str().unwrap_or(""),
                    peer["lastSeen"]
                        .as_i64()
                        .map(|_| "已同步".to_string())
                        .unwrap_or_else(|| "从未".into())
                ),
            palette,
        )));
    }
    if !peers.is_empty() {
        page = page.child(
            Button::new("sync-run")
                .primary()
                .label("立即同步")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let store = this.store.clone();
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move { store.settings_sync_run() })
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            match result {
                                Ok(_) => {
                                    this.error = None;
                                    reload(this, route, cx);
                                }
                                Err(error) => this.error = Some("同步没成功，请稍后重试".into()),
                            }
                            cx.notify();
                        });
                    })
                    .detach();
                })),
        );
    }
    let mut add = ui::card(palette)
        .gap_3()
        .child(section_title("加一台设备"))
        .child(info_line(
            IconName::KeyRound,
            "在这台开同步码",
            "念给另一台，5 分钟内有效、用过即废",
            palette,
        ));
    let offer = ui_text(route, "offer");
    add = add.child(
        Button::new("sync-pair-start")
            .label("开码")
            .on_click(cx.listener(move |this, _, _, cx| {
                let store = this.store.clone();
                cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move { store.settings_pair_start() })
                        .await;
                    let _ = this.update(cx, |this, cx| {
                        match result {
                            Ok(value) => {
                                set_ui(
                                    route,
                                    "offer",
                                    serde_json::Value::String(
                                        value["code"].as_str().unwrap_or("").into(),
                                    ),
                                );
                                this.error = None;
                            }
                            Err(error) => this.error = Some("开码失败，请重试".into()),
                        }
                        cx.notify();
                    });
                })
                .detach();
            })),
    );
    if !offer.is_empty() {
        add = add
            .child(
                div()
                    .p_4()
                    .rounded_md()
                    .bg(rgb(palette.surface_secondary))
                    .text_size(px(24.))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .child(offer),
            )
            .child(
                Button::new("sync-pair-poll")
                    .label("检查配对")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let store = this.store.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move { store.settings_pair_poll() })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(value) => {
                                        if value["pending"].as_bool() != Some(true) {
                                            set_ui(
                                                route,
                                                "offer",
                                                serde_json::Value::String(String::new()),
                                            );
                                            reload(this, route, cx);
                                        }
                                    }
                                    Err(_) => this.error = Some("配对连接中断，请重新开码".into()),
                                }
                                cx.notify();
                            });
                        })
                        .detach();
                    })),
            );
    }
    add = add.child(muted(
        "或者反过来 —— 在另一台上开码，把码输到这里：",
        palette,
    ));
    let claim = text_input(app, route, "claim", "ABCD2345", window, cx);
    add = add.child(
        div().flex().gap_2().child(Input::new(&claim)).child(
            Button::new("sync-claim")
                .label("确认")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let code = input_text(&claim, cx);
                    let store = this.store.clone();
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move { store.settings_pair_claim(code) })
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            match result {
                                Ok(_) => {
                                    reload(this, route, cx);
                                }
                                Err(_) => this.error = Some("配对失败，请重试".into()),
                            }
                            cx.notify();
                        });
                    })
                    .detach();
                })),
        ),
    );
    page = page
        .child(add)
        .child(muted("两端指纹一致，才说明没有被中间人插入。", palette));
    page.into_any_element()
}

fn render_health(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, "", app, cx, None));
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(section_title("数据源"))
            .child(info_line(
                IconName::HeartPulse,
                "Health Connect",
                "系统健康数据中转站 · 手机厂商的运动 App 都在往这里写",
                palette,
            ))
            .child(ui::badge(
                "不可用",
                palette.surface_secondary,
                palette.muted_foreground,
            ))
            .child(muted(
                "桌面端没有 Health Connect，这个功能只在 Android 手机上可用",
                palette,
            )),
    );
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(section_title("同步"))
            .child(info_line(
                IconName::RefreshCw,
                "从未同步",
                &format!(
                    "累计已导入 {} 条 · 累计已回写 {} 条",
                    data["health"]["importedCount"].as_i64().unwrap_or(0),
                    data["health"]["exportedCount"].as_i64().unwrap_or(0)
                ),
                palette,
            ))
            .child(
                Switch::new("health-push")
                    .label("把 Rein 的运动回写出去")
                    .checked(data["health"]["pushEnabled"].as_bool().unwrap_or(false))
                    .disabled(true),
            )
            .child(muted(
                "关闭时只读不写；打开后本机补录/课程/跑步也会出现在其他健康 App 里",
                palette,
            ))
            .child(muted(
                "同步起始日期：自动 · 还没有导入记录，将读取全部历史",
                palette,
            )),
    );
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(section_title("健康数据"))
            .child(muted(
                "在 Android 手机上接入 Health Connect 后，这里会显示读到的每日数据",
                palette,
            )),
    );
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(section_title("本机第三方运动记录"))
            .child(muted(
                "接入 Health Connect 后，这里会列出从手机同步进来的运动记录",
                palette,
            )),
    );
    page = page.child(
        ui::card(palette)
            .gap_3()
            .child(section_title("同步规则"))
            .child(ui::badge(
                "手机导入以 Health Connect 为准",
                palette.surface_secondary,
                palette.foreground,
            ))
            .child(ui::badge(
                "本机记录以 Rein 为准",
                palette.surface_secondary,
                palette.foreground,
            )),
    );
    page.into_any_element()
}

fn render_update(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let update = &data["update"];
    let settings = &update["settings"];
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, "", app, cx, None));
    let version_info = div()
        .flex()
        .flex_col()
        .gap_1()
        .child(
            div()
                .text_size(px(28.))
                .font_weight(gpui_kit::FontWeight::BOLD)
                .child(format!(
                    "v{}",
                    update["currentVersion"].as_str().unwrap_or("—")
                )),
        )
        .child(muted(
            platform_label(update["platform"].as_str().unwrap_or("")),
            palette,
        ));
    let check_button = Button::new("update-check")
        .primary()
        .icon(IconName::RefreshCw)
        .label("检查更新")
        .on_click(cx.listener(move |this, _, _, cx| {
            let store = this.store.clone();
            let date = this.date.clone();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move { store.settings_check_update(date) })
                    .await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(data) => {
                            this.page_data.insert(route, data);
                            this.error = None;
                        }
                        Err(error) => this.error = Some(error.to_string()),
                    }
                    cx.notify();
                });
            })
            .detach();
        }));
    let mut version = ui::card(palette).gap_3().child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .child(version_info)
            .child(check_button),
    );
    if let Some(check) = update["check"].as_object() {
        version = version.child(muted(
            format!("{} 检查", check["checkedAt"].as_str().unwrap_or("")),
            palette,
        ));
        if check["available"].as_bool() == Some(true) {
            version = version
                .child(section_title(&format!(
                    "可更新到 v{}",
                    check["latestVersion"].as_str().unwrap_or("")
                )))
                .child(muted(
                    format!(
                        "{} · {}",
                        check["sourceName"].as_str().unwrap_or(""),
                        check["sizeBytes"]
                            .as_u64()
                            .map(|bytes| format!("{bytes} bytes"))
                            .unwrap_or_else(|| "未知大小".into())
                    ),
                    palette,
                ));
            if let Some(notes) = check["notes"].as_str() {
                version = version.child(
                    div()
                        .p_3()
                        .rounded_md()
                        .bg(rgb(palette.surface_secondary))
                        .child(notes.to_string()),
                );
            }
        }
    }
    if update["installSupported"].as_bool() != Some(true) {
        version = version.child(muted(update["installHint"].as_str().unwrap_or(""), palette));
    }
    page = page.child(version);
    let mut sources = ui::card(palette).gap_3().child(section_title("更新源"));
    for source in settings["sources"].as_array().into_iter().flatten() {
        let id = source["id"].as_str().unwrap_or("").to_string();
        let enabled = source["enabled"].as_bool().unwrap_or(true);
        let mut row = div()
            .flex()
            .items_center()
            .gap_3()
            .p_2()
            .child(
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(source["name"].as_str().unwrap_or("").to_string())
                    .child(muted(
                        source["url"].as_str().unwrap_or("").to_string(),
                        palette,
                    )),
            )
            .child(
                Switch::new(format!("update-source-{id}"))
                    .label(format!("{} 开关", source["name"].as_str().unwrap_or("")))
                    .checked(enabled)
                    .on_change(cx.listener(move |this, checked, _, cx| {
                        let mut sources = this
                            .page_data
                            .get(&route)
                            .and_then(|data| data["update"]["settings"]["sources"].as_array())
                            .cloned()
                            .unwrap_or_default();
                        if let Some(source) = sources
                            .iter_mut()
                            .find(|source| source["id"].as_str() == Some(id.as_str()))
                        {
                            source["enabled"] = serde_json::json!(checked);
                        }
                        let store = this.store.clone();
                        let date = this.date.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move {
                                    store.settings_update_patch(
                                        serde_json::json!({ "sources": sources }),
                                        date,
                                    )
                                })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(data) => {
                                        this.page_data.insert(route, data);
                                    }
                                    Err(error) => this.error = Some(error.to_string()),
                                }
                                cx.notify();
                            });
                        })
                        .detach();
                    })),
            );
        sources = sources.child(row);
    }
    page = page.child(sources);
    let auto = settings["autoCheck"].as_bool().unwrap_or(true);
    let mut setcard = ui::card(palette)
        .gap_3()
        .child(section_title("更新设置"))
        .child(
            Switch::new("update-auto")
                .label("自动检查更新")
                .checked(auto)
                .on_change(cx.listener(move |this, checked, _, cx| {
                    let store = this.store.clone();
                    let date = this.date.clone();
                    let auto = *checked;
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move {
                                store.settings_update_patch(
                                    serde_json::json!({ "autoCheck": auto }),
                                    date,
                                )
                            })
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            match result {
                                Ok(data) => {
                                    this.page_data.insert(route, data);
                                    this.load_shell_state(cx);
                                }
                                Err(error) => this.error = Some(error.to_string()),
                            }
                            cx.notify();
                        });
                    })
                    .detach();
                })),
        );
    setcard = setcard.child(
        div()
            .flex()
            .items_center()
            .gap_2()
            .child(muted("检查间隔", palette))
            .child(Button::new("update-interval-minus").label("-").on_click(
                cx.listener(move |this, _, _, cx| change_update_interval(this, route, -6, cx)),
            ))
            .child(muted(
                format!(
                    "{} 小时",
                    settings["checkIntervalHours"].as_i64().unwrap_or(12)
                ),
                palette,
            ))
            .child(Button::new("update-interval-plus").label("+").on_click(
                cx.listener(move |this, _, _, cx| change_update_interval(this, route, 6, cx)),
            )),
    );
    let channel = settings["channel"].as_str().unwrap_or("stable");
    setcard = setcard.child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .child(muted("更新通道", palette))
            .child(
                TabBar::new("update-channel")
                    .segmented()
                    .selected_index(if channel == "beta" { 1 } else { 0 })
                    .children([Tab::new().label("稳定版"), Tab::new().label("测试版")])
                    .on_click(cx.listener(move |this, index, _, cx| {
                        let store = this.store.clone();
                        let date = this.date.clone();
                        let channel = if *index == 1 { "beta" } else { "stable" };
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move {
                                    store.settings_update_patch(
                                        serde_json::json!({ "channel": channel }),
                                        date,
                                    )
                                })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(data) => {
                                        this.page_data.insert(route, data);
                                    }
                                    Err(error) => this.error = Some(error.to_string()),
                                }
                                cx.notify();
                            });
                        })
                        .detach();
                    })),
            ),
    );
    setcard = setcard.child(
        Switch::new("update-http")
            .label("允许明文 http 源")
            .checked(settings["allowHttp"].as_bool().unwrap_or(true))
            .on_change(cx.listener(move |this, checked, _, cx| {
                let store = this.store.clone();
                let date = this.date.clone();
                let allowed = *checked;
                cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move {
                            store.settings_update_patch(
                                serde_json::json!({ "allowHttp": allowed }),
                                date,
                            )
                        })
                        .await;
                    let _ = this.update(cx, |this, cx| {
                        match result {
                            Ok(data) => {
                                this.page_data.insert(route, data);
                            }
                            Err(error) => this.error = Some(error.to_string()),
                        }
                        cx.notify();
                    });
                })
                .detach();
            })),
    );
    page = page.child(setcard);
    let mut online = ui::card(palette).gap_3().child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .child(section_title("Rein 在线服务"))
            .child(
                Button::new("online-probe")
                    .label("重新探测")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let store = this.store.clone();
                        let date = this.date.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move { store.settings_probe_online(date) })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(data) => {
                                        this.page_data.insert(route, data);
                                    }
                                    Err(error) => this.error = Some(error.to_string()),
                                }
                                cx.notify();
                            });
                        })
                        .detach();
                    })),
            ),
    );
    if let Some(status) = data["online"].as_object() {
        online = online
            .child(muted(status["baseUrl"].as_str().unwrap_or(""), palette))
            .child(ui::badge(
                if status["reachable"].as_bool() == Some(true) {
                    "在线"
                } else {
                    "不可达"
                },
                if status["reachable"].as_bool() == Some(true) {
                    palette.success
                } else {
                    palette.danger
                },
                if status["reachable"].as_bool() == Some(true) {
                    palette.success
                } else {
                    palette.danger
                },
            ))
            .child(muted(
                format!(
                    "当前发布版本：{}",
                    status["currentRelease"].as_str().unwrap_or("尚无发布")
                ),
                palette,
            ));
    } else {
        online = online.child(muted("正在探测…", palette));
    }
    page = page
        .child(online)
        .child(muted("安装包与更新清单均验签。", palette));
    let _ = window;
    page.into_any_element()
}

fn render_perf(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let perf = data["appearance"]["perf"].as_str().unwrap_or("high");
    let motion = data["appearance"]["motion"].as_str().unwrap_or("default");
    let state = match perf {
        "low" => "流畅档：玻璃退化为不透明底色，不做折射",
        "high" => "高画质 · 全局玻璃（毛玻璃，无折射）",
        _ => "本机内核不支持折射：折射退化为普通毛玻璃，全局玻璃照旧",
    };
    let active = ui_text(route, "perf_tab");
    let active = if active.is_empty() {
        "sports".to_string()
    } else {
        active
    };
    let parts = div()
        .flex()
        .items_center()
        .gap_3()
        .child(
            Button::new("perf-icon-sample")
                .icon(IconName::Plus)
                .w(px(54.))
                .h(px(54.)),
        )
        .child(
            Button::new("perf-button-sample")
                .icon(IconName::Sparkles)
                .label("开始训练")
                .h(px(54.))
                .px_6(),
        );
    let tabs = ["主页", "运动", "我", "AI"]
        .into_iter()
        .enumerate()
        .map(|(index, label)| {
            let id = ["home", "sports", "me", "ai"][index];
            let selected = active == id;
            let id = id.to_string();
            Button::new(format!("perf-tab-{id}"))
                .selected(selected)
                .label(label)
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_ui(route, "perf_tab", serde_json::Value::String(id.clone()));
                    cx.notify();
                }))
        })
        .collect::<Vec<_>>();
    let bench = div()
        .flex()
        .flex_col()
        .gap_6()
        .p_6()
        .rounded_xl()
        .bg(rgb(0x111318))
        .child(div().text_color(rgb(0xf5f5f7)).child(state))
        .child(parts)
        .child(div().flex().gap_2().children(tabs));
    let perf_tabs = TabBar::new("perf-mode")
        .segmented()
        .selected_index(
            ["low", "high", "ultra", "extreme"]
                .iter()
                .position(|mode| *mode == perf)
                .unwrap_or(1),
        )
        .children([
            Tab::new().label("流畅"),
            Tab::new().label("高画质"),
            Tab::new().label("超高"),
            Tab::new().label("极致"),
        ])
        .on_click(cx.listener(move |this, index, _, cx| {
            let mode: &str = ["low", "high", "ultra", "extreme"][*index];
            let motion = this
                .page_data
                .get(&route)
                .and_then(|data| data["appearance"]["motion"].as_str())
                .unwrap_or("default")
                .to_string();
            let store = this.store.clone();
            let date = this.date.clone();
            let mode = mode.to_string();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(
                        async move { store.settings_set_appearance(mode, motion, date) },
                    )
                    .await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(data) => {
                            this.page_data.insert(route, data);
                        }
                        Err(error) => this.error = Some(error.to_string()),
                    }
                    cx.notify();
                });
            })
            .detach();
        }));
    let motion_tabs = TabBar::new("perf-motion")
        .segmented()
        .selected_index(
            ["off", "default", "rich"]
                .iter()
                .position(|mode| *mode == motion)
                .unwrap_or(1),
        )
        .children([
            Tab::new().label("关闭"),
            Tab::new().label("默认"),
            Tab::new().label("丰富"),
        ])
        .on_click(cx.listener(move |this, index, _, cx| {
            let mode: &str = match *index {
                0 => "off",
                1 => "default",
                _ => "rich",
            };
            let perf = this
                .page_data
                .get(&route)
                .and_then(|data| data["appearance"]["perf"].as_str())
                .unwrap_or("high")
                .to_string();
            let store = this.store.clone();
            let date = this.date.clone();
            let mode = mode.to_string();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(
                        async move { store.settings_set_appearance(perf, mode, date) },
                    )
                    .await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(data) => {
                            this.page_data.insert(route, data);
                        }
                        Err(error) => this.error = Some(error.to_string()),
                    }
                    cx.notify();
                });
            })
            .detach();
        }));
    let page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, "", app, cx, None))
        .child(bench)
        .child(
            ui::card(palette).child(
                Button::new("perf-back")
                    .ghost()
                    .w_full()
                    .child(ui::settings_row(
                        "液态玻璃参数调节",
                        "折射位移 · 边缘厚度 · 底色浓度…共 9 项，拖动即时生效",
                        IconName::SlidersHorizontal,
                        palette,
                    ))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.navigate(Route::SettingsAppearance, cx)
                    })),
            ),
        )
        .child(
            div()
                .flex()
                .gap_4()
                .child(
                    ui::card(palette)
                        .flex_1()
                        .gap_3()
                        .child(section_title("档位"))
                        .child(perf_tabs)
                        .child(muted(
                            "台上三件的尺寸：54 × 54 正圆按钮 · 156 × 54 胶囊按钮 · 58 底栏高",
                            palette,
                        )),
                )
                .child(
                    ui::card(palette)
                        .flex_1()
                        .gap_3()
                        .child(section_title("动效"))
                        .child(motion_tabs)
                        .child(muted(
                            "动效与画质互不影响：画质管玻璃，动效管界面反馈。",
                            palette,
                        )),
                ),
        );
    page.into_any_element()
}

fn info_line(
    icon: IconName,
    title: &str,
    subtitle: &str,
    palette: crate::theme::ReinPalette,
) -> gpui_kit::Div {
    div()
        .flex()
        .items_center()
        .gap_3()
        .p_2()
        .child(
            div()
                .w(px(34.))
                .h(px(34.))
                .rounded_md()
                .bg(rgb(palette.surface_secondary))
                .flex()
                .items_center()
                .justify_center()
                .child(Icon::new(icon)),
        )
        .child(
            div()
                .flex_1()
                .flex()
                .flex_col()
                .gap_1()
                .child(title.to_string())
                .child(if subtitle.is_empty() {
                    div()
                } else {
                    muted(subtitle, palette)
                }),
        )
}

fn change_interval(app: &mut ReinApp, route: Route, delta: i64, cx: &mut Context<ReinApp>) {
    let current = app
        .page_data
        .get(&route)
        .and_then(|data| data["syncSettings"]["intervalMin"].as_i64())
        .unwrap_or(15);
    let next = (current + delta).clamp(1, 1440);
    let auto = app
        .page_data
        .get(&route)
        .and_then(|data| data["syncSettings"]["auto"].as_bool())
        .unwrap_or(true);
    let store = app.store.clone();
    let date = app.date.clone();
    cx.spawn(async move |this, cx| {
        let result = cx
            .background_spawn(async move { store.settings_sync_settings(auto, next, None, date) })
            .await;
        let _ = this.update(cx, |this, cx| {
            match result {
                Ok(data) => {
                    this.page_data.insert(route, data);
                }
                Err(error) => this.error = Some(error.to_string()),
            }
            cx.notify();
        });
    })
    .detach();
}

fn change_update_interval(app: &mut ReinApp, route: Route, delta: i64, cx: &mut Context<ReinApp>) {
    let current = app
        .page_data
        .get(&route)
        .and_then(|data| data["update"]["settings"]["checkIntervalHours"].as_i64())
        .unwrap_or(12);
    let next = (current + delta).clamp(1, 168);
    let store = app.store.clone();
    let date = app.date.clone();
    cx.spawn(async move |this, cx| {
        let result = cx
            .background_spawn(async move {
                store.settings_update_patch(serde_json::json!({ "checkIntervalHours": next }), date)
            })
            .await;
        let _ = this.update(cx, |this, cx| {
            match result {
                Ok(data) => {
                    this.page_data.insert(route, data);
                }
                Err(error) => this.error = Some(error.to_string()),
            }
            cx.notify();
        });
    })
    .detach();
}

fn connected_label(app: &serde_json::Value) -> &'static str {
    if app["availability"].as_str() == Some("unknown") {
        return "检测中";
    }
    match app["availability"].as_str() {
        Some("unsupported") => return "不支持",
        Some("unavailable") => return "不可用",
        _ => {}
    }
    if app["connected"].as_bool() == Some(true) {
        return if app["aiEnabled"].as_bool() == Some(true) {
            "已连接 · AI"
        } else {
            "已连接"
        };
    }
    if app["enabled"].as_bool() != Some(true) {
        return "连接";
    }
    "去授权"
}

fn app_title(id: &str) -> &'static str {
    match id {
        "alarm" => "闹钟和计时器",
        "usage" => "安卓使用时间",
        "calendar" => "安卓日历",
        "contacts" => "通讯录",
        "filesystem" => "安卓文件系统",
        "location" => "安卓位置",
        "notification" => "通知",
        "sms" => "短信",
        "win-desktop" => "Windows 桌面",
        "win-documents" => "Windows 文稿",
        "win-downloads" => "Windows 下载",
        "win-local" => "Windows 本地文件",
        "win-terminal" => "Windows 命令行",
        "mac-desktop" => "Mac 桌面",
        "mac-terminal" => "Mac 命令行",
        "linux-desktop" => "Linux 桌面",
        "linux-documents" => "Linux 文稿",
        _ => "连接应用",
    }
}

fn app_subtitle(id: &str) -> &'static str {
    match id {
        "alarm" => "设置闹钟，开始倒计时",
        "usage" => "分析时间花在哪些应用上",
        "calendar" => "查询日程，安排时间",
        "contacts" => "找到联系人和联系方式",
        "filesystem" => "查找手机文件，梳理内容",
        "location" => "获取当前位置，作为参考",
        "notification" => "查看通知，梳理重要信息",
        "sms" => "从短信中找到所需信息",
        "win-desktop" => "查找桌面文件，梳理内容",
        "win-documents" => "查找文档，读懂其中内容",
        "win-downloads" => "查找下载文件，提取重点",
        "win-local" => "阅读授权文件，梳理内容",
        "win-terminal" => "运行命令和脚本，处理任务",
        "mac-desktop" => "查找桌面文件，梳理内容",
        "mac-terminal" => "运行命令和脚本，处理任务",
        "linux-desktop" => "查找桌面文件，梳理内容",
        "linux-documents" => "查找文档，读懂其中内容",
        _ => "",
    }
}

fn app_icon(id: &str) -> IconName {
    match id {
        "alarm" => IconName::AlarmClock,
        "usage" => IconName::Smartphone,
        "calendar" => IconName::CalendarDays,
        "contacts" => IconName::Contact,
        "filesystem" | "win-local" => IconName::FolderOpen,
        "location" => IconName::MapPin,
        "notification" => IconName::Bell,
        "sms" => IconName::MessageSquare,
        "win-desktop" | "mac-desktop" | "linux-desktop" => IconName::Monitor,
        "win-documents" | "linux-documents" => IconName::FileText,
        "win-downloads" => IconName::Download,
        "win-terminal" | "mac-terminal" => IconName::Terminal,
        _ => IconName::Link,
    }
}

fn feature_icon(id: &str) -> IconName {
    match id {
        "nutrition" => IconName::Utensils,
        "ledger" => IconName::Wallet,
        "focus" => IconName::Timer,
        "voice" => IconName::Mic,
        "record" => IconName::AudioLines,
        "sync" => IconName::MonitorSmartphone,
        "sports" => IconName::Dumbbell,
        "campus" => IconName::CalendarDays,
        "campus-grab" => IconName::Zap,
        "program" => IconName::Target,
        _ => IconName::Settings,
    }
}

fn platform_label(platform: &str) -> String {
    let mut parts = platform.split('-');
    let os = match parts.next().unwrap_or("") {
        "windows" => "Windows",
        "android" => "Android",
        "darwin" => "macOS",
        "linux" => "Linux",
        "ios" => "iOS",
        other => other,
    };
    let arch = match parts.next().unwrap_or("") {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "armv7" => "armv7",
        "i686" => "x86",
        "" => "",
        other => other,
    };
    if arch.is_empty() {
        os.to_string()
    } else {
        format!("{os} · {arch}")
    }
}

fn platform_index(platform: &str) -> usize {
    match platform {
        "android" => 1,
        "mac" => 2,
        "linux" => 3,
        "ios" => 4,
        _ => 0,
    }
}
