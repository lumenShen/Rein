use std::path::PathBuf;

use chrono::{Datelike, Timelike};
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
    Styled as _, Window, div, img, px, rgb,
};

use super::ledger::{
    empty, input_text, muted, page_value, section_title, set_ui, text_input,
    text_input_with_default, ui_bool, ui_text, ui_value,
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
            if loading { "正在读取课表…" } else { "读不到这一页的数据" },
            app.error.as_deref().unwrap_or("正在加载课程、时段与教务配置"),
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
        Route::CampusSchedule => render_schedule(route, app, &data, window, cx),
        Route::CampusSettings => render_settings(route, app, &data, window, cx),
        Route::CampusProgram => render_program(route, app, &data, window, cx),
        Route::CampusCourseSelect => render_course_select(route, app, &data, window, cx),
        Route::CampusGrabTasks => render_grab_tasks(route, app, &data, cx),
        _ => render_schedule(route, app, &data, window, cx),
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

fn render_schedule(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let account = &data["account"];
    if account.is_null() {
        let action = Button::new("campus-configure")
            .primary()
            .label("去配置")
            .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::CampusSettings, cx)))
            .into_any_element();
        return div()
            .flex()
            .flex_col()
            .gap_6()
            .child(header(
                route,
                "绑定学校教务系统后自动同步课表",
                app,
                cx,
                Some(action),
            ))
            .child(empty(
                IconName::CalendarOff,
                "还没有课表数据",
                "绑定学校教务系统后，课表会自动同步到这里，并写进时间线",
                palette,
            ))
            .into_any_element();
    }
    let semester = &data["schedule"]["semester"];
    let subtitle = semester["name"]
        .as_str()
        .map(|name| match semester["currentWeek"].as_i64() {
            Some(week) => format!("{name} · 第{week}周"),
            None => name.to_string(),
        })
        .unwrap_or_default();
    let view = ui_text(route, "view");
    let view = if view.is_empty() {
        "week".to_string()
    } else {
        view
    };
    let view_index = match view.as_str() {
        "day" => 0,
        "month" => 2,
        _ => 1,
    };
    let anchor = ui_text(route, "anchor");
    let anchor = if anchor.is_empty() {
        app.date.clone()
    } else {
        anchor
    };
    let period = period_label(&view, &anchor);
    let tabs = TabBar::new("campus-view")
        .segmented()
        .selected_index(view_index)
        .children([
            Tab::new().label("日"),
            Tab::new().label("周"),
            Tab::new().label("月"),
        ])
        .on_click(cx.listener(move |_, index, _, cx| {
            set_ui(
                route,
                "view",
                serde_json::Value::String(match *index {
                    0 => "day".to_string(),
                    1 => "week".to_string(),
                    _ => "month".to_string(),
                }),
            );
            cx.notify();
        }));
    let previous_view = view.clone();
    let previous_anchor = anchor.clone();
    let next_view = view.clone();
    let next_anchor = anchor.clone();
    let nav = div()
        .flex()
        .items_center()
        .gap_1()
        .child(
            Button::new("campus-prev")
                .ghost()
                .small()
                .icon(IconName::ChevronLeft)
                .on_click(cx.listener(move |this, _, _, cx| {
                    step_period(this, route, &previous_view, &previous_anchor, -1, cx)
                })),
        )
        .child(
            Button::new("campus-period")
                .small()
                .label(period)
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_ui(
                        route,
                        "anchor",
                        serde_json::Value::String(this.date.clone()),
                    );
                    cx.notify();
                })),
        )
        .child(
            Button::new("campus-next")
                .ghost()
                .small()
                .icon(IconName::ChevronRight)
                .on_click(cx.listener(move |this, _, _, cx| {
                    step_period(this, route, &next_view, &next_anchor, 1, cx)
                })),
        );
    let sync = Button::new("campus-sync")
        .ghost()
        .small()
        .icon(IconName::RefreshCw)
        .label("同步课程")
        .on_click(cx.listener(move |this, _, _, cx| {
            let store = this.store.clone();
            let date = this.date.clone();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move { store.campus_sync(date) })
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
    let configure = Button::new("campus-settings")
        .ghost()
        .small()
        .icon(IconName::Settings2)
        .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::CampusSettings, cx)));
    let action = div()
        .flex()
        .gap_2()
        .child(sync)
        .child(configure)
        .into_any_element();
    let mut page =
        div()
            .flex()
            .flex_col()
            .gap_4()
            .child(header(route, &subtitle, app, cx, Some(action)));
    let entries = data["schedule"]["entries"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if entries.is_empty() {
        let covers = semester
            .as_object()
            .is_some_and(|semester| semester.contains_key("startDate"));
        let in_term = anchor.as_str() >= semester["startDate"].as_str().unwrap_or("")
            && anchor.as_str() <= semester["endDate"].as_str().unwrap_or("9999");
        let (title, hint) = if !covers || !in_term {
            (
                "不在本学期内",
                format!(
                    "当前学期：{}",
                    semester["name"].as_str().unwrap_or("未设置")
                ),
            )
        } else if data["schedule"]["courses"]
            .as_array()
            .is_none_or(Vec::is_empty)
        {
            (
                "本学期还没有课表",
                "教务那边还没排课，或者同步没跑完 —— 去配置页重新同步一次".to_string(),
            )
        } else {
            ("这段时间没有课", "换个日期看看，或者回本周".to_string())
        };
        page = page
            .child(empty(IconName::CalendarX2, title, hint, palette))
            .child(
                Button::new("campus-today")
                    .label("回到今天")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_ui(
                            route,
                            "anchor",
                            serde_json::Value::String(this.date.clone()),
                        );
                        cx.notify();
                    })),
            );
    } else {
        page = page.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(tabs)
                .child(nav),
        );
        page = page.child(match view.as_str() {
            "day" => render_day(route, app, &entries, &anchor, cx).into_any_element(),
            "month" => render_month(route, app, &entries, &anchor, cx).into_any_element(),
            _ => render_week(route, app, data, &entries, &anchor, cx),
        });
    }
    let capabilities = &data["systems"];
    let has_program = account["systemKind"]
        .as_str()
        .and_then(|kind| {
            capabilities
                .as_array()
                .and_then(|systems| systems.iter().find(|system| system["kind"] == kind))
        })
        .map(|system| system["capabilities"]["program"].as_bool().unwrap_or(false))
        .unwrap_or(true);
    let has_select = account["systemKind"]
        .as_str()
        .and_then(|kind| {
            capabilities
                .as_array()
                .and_then(|systems| systems.iter().find(|system| system["kind"] == kind))
        })
        .map(|system| {
            system["capabilities"]["courseSelect"]
                .as_bool()
                .unwrap_or(false)
        })
        .unwrap_or(true);
    let grab_enabled = data["grab"]["enabled"].as_bool().unwrap_or(false);
    if has_program || (grab_enabled && has_select) {
        let mut links = div().flex().gap_3();
        if grab_enabled && has_select {
            links = links.child(
                ui::card(palette).flex_1().child(
                    Button::new("campus-open-select")
                        .ghost()
                        .w_full()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_3()
                                .child(Icon::new(IconName::Zap))
                                .child(
                                    div()
                                        .flex_1()
                                        .child("选课 · 抢课")
                                        .child(muted("排好任务单，到点自动抢", palette)),
                                )
                                .child(Icon::new(IconName::ChevronRight)),
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.navigate(Route::CampusCourseSelect, cx)
                        })),
                ),
            );
        }
        if has_program {
            links = links.child(
                ui::card(palette).flex_1().child(
                    Button::new("campus-open-program")
                        .ghost()
                        .w_full()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_3()
                                .child(Icon::new(IconName::GraduationCap))
                                .child(
                                    div()
                                        .flex_1()
                                        .child("培养方案与学分")
                                        .child(muted("学分完成度、课程清单", palette)),
                                )
                                .child(Icon::new(IconName::ChevronRight)),
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.navigate(Route::CampusProgram, cx)
                        })),
                ),
            );
        }
        page = page.child(links);
    }
    if let Some(detail) = selected_detail(data, route) {
        page = page.child(render_course_detail(app, &detail));
    }
    page.into_any_element()
}

fn render_day(
    route: Route,
    app: &ReinApp,
    entries: &[serde_json::Value],
    anchor: &str,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let day = entries
        .iter()
        .filter(|entry| entry["date"].as_str() == Some(anchor))
        .cloned()
        .collect::<Vec<_>>();
    if day.is_empty() {
        return empty(
            IconName::CalendarOff,
            "这天没有课",
            "好好休息，或者去看看别的日期",
            palette,
        );
    }
    let mut list = div().flex().flex_col().gap_2();
    let selected_date = anchor.to_string();
    for entry in day {
        let session = &entry["session"];
        let id = session["id"].as_i64().unwrap_or(0);
        let holiday = entry["holiday"].as_str().unwrap_or("");
        let teachers = session["teachers"]
            .as_array()
            .map(|teachers| {
                teachers
                    .iter()
                    .filter_map(|teacher| teacher.as_str())
                    .collect::<Vec<_>>()
                    .join("、")
            })
            .unwrap_or_default();
        let body = div()
            .flex()
            .gap_4()
            .child(
                div()
                    .w(px(64.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap_1()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(session["startTime"].as_str().unwrap_or("").to_string()),
                    )
                    .child(div().h(px(24.)).w_1().bg(rgb(palette.campus)))
                    .child(muted(session["endTime"].as_str().unwrap_or(""), palette)),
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
                            .child(if holiday.is_empty() {
                                div()
                            } else {
                                ui::badge(
                                    if holiday == "off" { "假" } else { "调" },
                                    palette.warning,
                                    palette.warning,
                                )
                            })
                            .child(
                                div()
                                    .text_size(px(16.))
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(
                                        session["courseName"].as_str().unwrap_or("").to_string(),
                                    ),
                            ),
                    )
                    .child(muted(
                        format!("{} · {}", session["room"].as_str().unwrap_or(""), teachers),
                        palette,
                    ))
                    .child(muted(
                        format!(
                            "第 {} 周 · {} 学分 · {}",
                            session["weeksStr"].as_str().unwrap_or(""),
                            session["credits"].as_f64().unwrap_or(0.0),
                            session["courseType"].as_str().unwrap_or("")
                        ),
                        palette,
                    )),
            );
        let date = selected_date.clone();
        list = list.child(
            Button::new(format!("campus-day-{id}-{anchor}"))
                .ghost()
                .w_full()
                .child(ui::card(palette).w_full().child(body))
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_ui(
                        route,
                        "detail",
                        serde_json::json!({ "id": id, "date": date }),
                    );
                    cx.notify();
                })),
        );
    }
    list
}

fn render_week(
    route: Route,
    app: &ReinApp,
    data: &serde_json::Value,
    entries: &[serde_json::Value],
    anchor: &str,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::AnyElement {
    let palette = app.palette;
    let days = week_dates(anchor);
    let mut grid = div().flex().flex_col().gap_1();
    let mut head = div()
        .flex()
        .gap_1()
        .child(div().w(px(88.)).flex_none().child(muted("时间", palette)));
    for (index, day) in days.iter().enumerate() {
        head = head.child(
            div()
                .flex_1()
                .p_2()
                .rounded_md()
                .bg(if *day == app.date {
                    rgb(palette.primary).alpha(0.10)
                } else {
                    rgb(palette.surface)
                })
                .flex()
                .flex_col()
                .items_center()
                .gap_1()
                .child(
                    div()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child(format!(
                            "周{}",
                            "一二三四五六日".chars().nth(index).unwrap_or('一')
                        )),
                )
                .child(muted(day.get(5..).unwrap_or(""), palette)),
        );
    }
    grid = grid.child(head);
    let slots = data["schedule"]["timeSlots"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    for slot in slots {
        let mut row = div().flex().gap_1().child(
            div()
                .w(px(88.))
                .flex_none()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .child(
                    div()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child(slot["startTime"].as_str().unwrap_or("").to_string()),
                )
                .child(muted(
                    format!(
                        "第{}-{}节",
                        slot["startUnit"].as_i64().unwrap_or(0),
                        slot["endUnit"].as_i64().unwrap_or(0)
                    ),
                    palette,
                )),
        );
        for day in &days {
            let matches = entries
                .iter()
                .filter(|entry| {
                    entry["date"].as_str() == Some(day.as_str())
                        && entry["session"]["startUnit"].as_i64().unwrap_or(0)
                            >= slot["startUnit"].as_i64().unwrap_or(0)
                        && entry["session"]["startUnit"].as_i64().unwrap_or(0)
                            <= slot["endUnit"].as_i64().unwrap_or(0)
                })
                .cloned()
                .collect::<Vec<_>>();
            let mut cell = div()
                .flex_1()
                .min_h(px(64.))
                .p_1()
                .rounded_md()
                .border_1()
                .border_color(rgb(palette.border).alpha(palette.border_alpha))
                .bg(if *day == app.date {
                    rgb(palette.primary).alpha(0.04)
                } else {
                    rgb(palette.surface)
                })
                .flex()
                .flex_col()
                .gap_1();
            for entry in matches {
                let session = &entry["session"];
                let id = session["id"].as_i64().unwrap_or(0);
                let date = day.clone();
                cell = cell.child(
                    Button::new(format!("campus-week-{id}-{date}"))
                        .small()
                        .w_full()
                        .label(session["courseName"].as_str().unwrap_or(""))
                        .on_click(cx.listener(move |_, _, _, cx| {
                            set_ui(
                                route,
                                "detail",
                                serde_json::json!({ "id": id, "date": date }),
                            );
                            cx.notify();
                        })),
                );
            }
            row = row.child(cell);
        }
        grid = grid.child(row);
    }
    grid.overflow_x_scrollbar().into_any_element()
}

fn render_month(
    route: Route,
    app: &ReinApp,
    entries: &[serde_json::Value],
    anchor: &str,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let Ok(date) = chrono::NaiveDate::parse_from_str(anchor, "%Y-%m-%d") else {
        return empty(IconName::CalendarX2, "日期不正确", "请回到今天", palette);
    };
    let first = date.with_day(1).unwrap_or(date);
    let offset = first.weekday().num_days_from_monday() as i64;
    let grid_start = first - chrono::Duration::days(offset);
    let mut cells = div().grid().grid_cols(7).gap_1();
    for index in 0..42 {
        let day = grid_start + chrono::Duration::days(index);
        let key = day.format("%Y-%m-%d").to_string();
        let in_month = day.month() == date.month();
        let day_entries = entries
            .iter()
            .filter(|entry| entry["date"].as_str() == Some(key.as_str()))
            .cloned()
            .collect::<Vec<_>>();
        let mut cell = div()
            .min_h(px(92.))
            .p_2()
            .rounded_md()
            .border_1()
            .border_color(rgb(palette.border).alpha(palette.border_alpha))
            .bg(if key == app.date {
                rgb(palette.primary).alpha(0.08)
            } else {
                rgb(palette.surface)
            })
            .flex()
            .flex_col()
            .gap_1();
        if in_month {
            cell = cell.child(
                div()
                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                    .child(day.day().to_string()),
            );
            for entry in day_entries.iter().take(2) {
                let session = &entry["session"];
                cell = cell.child(
                    div()
                        .px_1()
                        .py_0p5()
                        .rounded_sm()
                        .bg(rgb(palette.surface_secondary))
                        .text_size(px(10.))
                        .child(format!(
                            "{}{}",
                            entry["holiday"]
                                .as_str()
                                .map(|holiday| if holiday == "off" { "假 " } else { "调 " })
                                .unwrap_or(""),
                            session["courseName"].as_str().unwrap_or("")
                        )),
                );
            }
            if day_entries.len() > 2 {
                cell = cell.child(muted(format!("+{}", day_entries.len() - 2), palette));
            }
            let selected_date = key.clone();
            cell = cell.child(
                Button::new(format!("campus-month-{key}"))
                    .ghost()
                    .w_full()
                    .label("查看")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        set_ui(
                            route,
                            "anchor",
                            serde_json::Value::String(selected_date.clone()),
                        );
                        set_ui(route, "view", serde_json::Value::String("day".into()));
                        cx.notify();
                    })),
            );
        }
        cells = cells.child(cell);
    }
    ui::card(palette).child(cells)
}

fn render_course_detail(app: &ReinApp, entry: &serde_json::Value) -> gpui_kit::Div {
    let session = &entry["session"];
    let palette = app.palette;
    ui::card(palette)
        .gap_2()
        .child(section_title(
            session["courseName"].as_str().unwrap_or("课程详情"),
        ))
        .child(muted(
            format!(
                "{} · {}",
                session["room"].as_str().unwrap_or(""),
                session["building"].as_str().unwrap_or(""),
            ),
            palette,
        ))
        .child(muted(
            format!(
                "教师：{}",
                session["teachers"]
                    .as_array()
                    .map(|teachers| teachers
                        .iter()
                        .filter_map(|teacher| teacher.as_str())
                        .collect::<Vec<_>>()
                        .join("、"))
                    .unwrap_or_default()
            ),
            palette,
        ))
        .child(muted(
            format!(
                "周{} 第{}-{}节 · {}–{} · 第 {} 周",
                "一二三四五六日"
                    .chars()
                    .nth((session["weekday"].as_i64().unwrap_or(1) - 1) as usize)
                    .unwrap_or('一'),
                session["startUnit"].as_i64().unwrap_or(0),
                session["endUnit"].as_i64().unwrap_or(0),
                session["startTime"].as_str().unwrap_or(""),
                session["endTime"].as_str().unwrap_or(""),
                session["weeksStr"].as_str().unwrap_or("")
            ),
            palette,
        ))
        .child(muted(
            format!(
                "课程代码：{} · 学分：{} · 类型：{}",
                session["courseCode"].as_str().unwrap_or("—"),
                session["credits"].as_f64().unwrap_or(0.0),
                session["courseType"].as_str().unwrap_or("—")
            ),
            palette,
        ))
}

fn selected_detail(data: &serde_json::Value, route: Route) -> Option<serde_json::Value> {
    let selection = ui_value(route, "detail");
    let id = selection.get("id")?.as_i64()?;
    let date = selection.get("date")?.as_str()?;
    data["schedule"]["entries"]
        .as_array()?
        .iter()
        .find(|entry| {
            entry["session"]["id"].as_i64() == Some(id) && entry["date"].as_str() == Some(date)
        })
        .cloned()
}

fn render_settings(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let account = &data["account"];
    let systems = data["systems"].as_array().cloned().unwrap_or_default();
    let picked = ui_value(route, "system").as_i64().unwrap_or(0) as usize;
    let system = systems
        .get(picked)
        .cloned()
        .or_else(|| systems.first().cloned())
        .unwrap_or(serde_json::Value::Null);
    let mut page = div().flex().flex_col().gap_4().child(header(
        route,
        "绑定学校教务系统后自动同步课表",
        app,
        cx,
        None,
    ));
    let mut system_card = ui::card(palette).gap_3().child(section_title("学校系统"));
    for (index, item) in systems.iter().enumerate() {
        let selected = index == picked;
        system_card = system_card.child(
            Button::new(format!("campus-system-{index}"))
                .w_full()
                .selected(selected)
                .label(item["name"].as_str().unwrap_or(""))
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_ui(route, "system", serde_json::json!(index));
                    set_ui(route, "captcha", serde_json::Value::Null);
                    cx.notify();
                })),
        );
    }
    let base = text_input(
        app,
        route,
        "base_url",
        &system["defaultBaseUrl"].as_str().unwrap_or("https://"),
        window,
        cx,
    );
    system_card = system_card
        .child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(muted("服务地址", palette))
                .child(Input::new(&base)),
        )
        .child(muted(system["baseUrlHint"].as_str().unwrap_or(""), palette));
    page = page.child(system_card);

    let logged_in = account["loggedIn"].as_bool().unwrap_or(false);
    let mut login_card = ui::card(palette).gap_3().child(section_title(if logged_in {
        "已登录"
    } else {
        "登录教务系统"
    }));
    if !account.is_null() {
        login_card = login_card.child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(
                    div()
                        .text_size(px(16.))
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child(
                            account["studentName"]
                                .as_str()
                                .or(account["loginName"].as_str())
                                .unwrap_or("")
                                .to_string(),
                        ),
                )
                .child(muted(
                    format!(
                        "{} · {} · {}",
                        account["studentCode"].as_str().unwrap_or(""),
                        account["department"].as_str().unwrap_or(""),
                        account["major"].as_str().unwrap_or("")
                    ),
                    palette,
                ))
                .child(muted(
                    format!(
                        "行政班 {} · {} 级",
                        account["adminclass"].as_str().unwrap_or("—"),
                        account["grade"].as_str().unwrap_or("—")
                    ),
                    palette,
                )),
        );
    }
    if !logged_in {
        let login_default = account["loginName"].as_str().unwrap_or("");
        let name =
            text_input_with_default(app, route, "login_name", "学号", login_default, window, cx);
        let password = text_input(app, route, "password", "教务系统密码", window, cx);
        let captcha = text_input(app, route, "captcha_code", "图中字符", window, cx);
        login_card = login_card
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(muted("学号", palette))
                    .child(Input::new(&name)),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(muted("密码", palette))
                    .child(Input::new(&password)),
            )
            .child(muted(
                "密码区分大小写，结尾的符号也要原样输入（不会被自动去除）。",
                palette,
            ));
        let save_password =
            ui_bool(route, "save_password") || ui_value(route, "save_password").is_null();
        login_card = login_card.child(
            Switch::new("campus-save-password")
                .label("保存密码（会话过期后可自动重登）")
                .checked(save_password)
                .on_change(cx.listener(move |_, checked, _, cx| {
                    set_ui(route, "save_password", serde_json::json!(checked));
                    cx.notify();
                })),
        );
        if system["loginStrategy"].as_str() == Some("zfsoft-login-rsa")
            || ui_value(route, "captcha").is_object()
        {
            let captcha_path = ui_value(route, "captcha")["path"]
                .as_str()
                .unwrap_or("")
                .to_string();
            let captcha_system = system.clone();
            let captcha_base = base.clone();
            let captcha_name = name.clone();
            let mut captcha_row = div()
                .flex()
                .items_center()
                .gap_2()
                .child(Input::new(&captcha));
            if !captcha_path.is_empty() {
                captcha_row = captcha_row.child(
                    img(PathBuf::from(captcha_path))
                        .w(px(96.))
                        .h(px(44.))
                        .rounded_md(),
                );
            }
            login_card = login_card.child(captcha_row).child(
                Button::new("campus-captcha")
                    .label("刷新验证码")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let kind = captcha_system["kind"].as_str().unwrap_or("").to_string();
                        let base = input_text(&captcha_base, cx);
                        let name = input_text(&captcha_name, cx);
                        let store = this.store.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(
                                    async move { store.campus_captcha(kind, base, name) },
                                )
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(value) => {
                                        set_ui(route, "captcha", value);
                                        this.error = None;
                                    }
                                    Err(error) => this.error = Some(error.to_string()),
                                }
                                cx.notify();
                            });
                        })
                        .detach();
                    })),
            );
        }
        let store = app.store.clone();
        let kind = system["kind"].as_str().unwrap_or("").to_string();
        let default_base = system["defaultBaseUrl"].as_str().unwrap_or("").to_string();
        login_card = login_card.child(
            Button::new("campus-login")
                .primary()
                .w_full()
                .label("登录")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let base = input_text(&base, cx);
                    let base = if base.trim().is_empty() {
                        default_base.clone()
                    } else {
                        base
                    };
                    let name = input_text(&name, cx);
                    let password = input_text(&password, cx);
                    let captcha = input_text(&captcha, cx);
                    let save = save_password;
                    let store = store.clone();
                    let kind = kind.clone();
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move {
                                store.campus_login(kind, base, name, password, captcha, save)
                            })
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            match result {
                                Ok(value) => {
                                    this.page_data.insert(route, value);
                                    this.error = None;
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
        let sync_store = app.store.clone();
        let sync_date = app.date.clone();
        login_card = login_card.child(
            div()
                .flex()
                .gap_2()
                .child(
                    Button::new("campus-resync")
                        .label("重新同步")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let store = sync_store.clone();
                            let date = sync_date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move { store.campus_sync(date) })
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
                        })),
                )
                .child(
                    Button::new("campus-logout")
                        .label("退出登录")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let store = this.store.clone();
                            let date = this.date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move { store.campus_logout(date) })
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
    }
    page = page.child(login_card);

    if !account.is_null() {
        let mut sync_card = ui::card(palette).gap_3().child(section_title("课表同步"));
        for semester in data["semesters"].as_array().into_iter().flatten() {
            let id = semester["id"].as_i64().unwrap_or(0);
            sync_card = sync_card.child(
                Button::new(format!("campus-semester-{id}"))
                    .w_full()
                    .selected(semester["isCurrent"].as_bool().unwrap_or(false))
                    .label(format!(
                        "{} · {} ~ {} · {} 周",
                        semester["name"].as_str().unwrap_or("选择学期"),
                        semester["startDate"].as_str().unwrap_or(""),
                        semester["endDate"].as_str().unwrap_or(""),
                        semester["totalWeeks"].as_i64().unwrap_or(0)
                    ))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let store = this.store.clone();
                        let date = this.date.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(
                                    async move { store.campus_set_semester(id, date) },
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
                    })),
            );
        }
        sync_card = sync_card
            .child(muted(
                format!(
                    "上次同步：{}",
                    account["lastSyncAt"].as_str().unwrap_or("还没有同步过")
                ),
                palette,
            ))
            .child(muted(
                "同步会把课表写进时间线（过去一周 + 未来五周）。已打勾的历史日程不会被覆盖。",
                palette,
            ));
        page = page.child(sync_card);

        let mut holiday_card = ui::card(palette)
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(section_title("官方调休映射"))
                    .child(
                        Switch::new("campus-holiday")
                            .label("根据官方调休数据进行映射")
                            .checked(data["holiday"]["enabled"].as_bool().unwrap_or(true))
                            .on_change(cx.listener(move |this, checked, _, cx| {
                                let overrides = serde_json::to_string(
                                    &this
                                        .page_data
                                        .get(&route)
                                        .map(|data| data["holiday"]["overrides"].clone())
                                        .unwrap_or(serde_json::json!({})),
                                )
                                .unwrap_or_else(|_| "{}".into());
                                let store = this.store.clone();
                                let date = this.date.clone();
                                let enabled = *checked;
                                cx.spawn(async move |this, cx| {
                                    let result = cx
                                        .background_spawn(async move {
                                            store.campus_set_holiday(enabled, overrides, date)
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
            )
            .child(ui::badge(
                "放假标「假」、补班标「调」",
                palette.campus,
                palette.campus,
            ));
        for (date, weekday) in data["holiday"]["makeups"].as_object().into_iter().flatten() {
            holiday_card = holiday_card.child(muted(
                format!("{date} → {}", weekday_label(weekday.as_i64().unwrap_or(0))),
                palette,
            ));
        }
        page = page.child(holiday_card);

        let audit = data["audit"].as_array().cloned().unwrap_or_default();
        let mut audit_card = ui::card(palette)
            .gap_2()
            .child(section_title("AI 操作记录"))
            .child(muted(
                "AI 排查抢课问题时，对教务做过的每一步都记在这里。",
                palette,
            ));
        if audit.is_empty() {
            audit_card = audit_card.child(muted("还没有记录。", palette));
        } else {
            for action in audit.iter().take(100) {
                audit_card = audit_card.child(
                    div()
                        .flex()
                        .gap_2()
                        .child(muted(action["at"].as_str().unwrap_or(""), palette))
                        .child(ui::badge(
                            action["kind"].as_str().unwrap_or(""),
                            palette.surface_tertiary,
                            palette.foreground,
                        ))
                        .child(
                            div()
                                .flex_1()
                                .text_color(if action["status"] == "error" {
                                    rgb(palette.danger)
                                } else {
                                    rgb(palette.foreground)
                                })
                                .child(action["summary"].as_str().unwrap_or("").to_string()),
                        ),
                );
            }
        }
        page = page.child(audit_card);
        let mut danger = ui::card(palette).gap_3().child(section_title("账号管理")).child(muted("退出登录只清除会话，课表与已生成的时间线会保留为只读快照；删除账号则会连同课表与派生日程一起清除。", palette));
        if ui_bool(route, "delete_confirm") {
            danger = danger.child(
                Button::new("campus-delete-confirm")
                    .danger()
                    .label("确认删除账号与课表日程")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let store = this.store.clone();
                        let date = this.date.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move { store.campus_delete_account(date) })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                match result {
                                    Ok(data) => {
                                        this.page_data.insert(route, data);
                                        set_ui(route, "delete_confirm", serde_json::json!(false));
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
            danger = danger.child(
                Button::new("campus-delete")
                    .danger()
                    .label("删除账号")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        set_ui(route, "delete_confirm", serde_json::json!(true));
                        cx.notify();
                    })),
            );
        }
        page = page.child(danger);
    }
    page.into_any_element()
}

fn render_program(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let refresh = Button::new("campus-program-refresh")
        .ghost()
        .small()
        .icon(IconName::RefreshCw)
        .label("刷新培养方案")
        .on_click(cx.listener(move |this, _, _, cx| {
            let store = this.store.clone();
            let date = this.date.clone();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move { store.campus_refresh_program(date) })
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
        }))
        .into_any_element();
    let mut page = div().flex().flex_col().gap_4().child(header(
        route,
        data["program"]["programInfos"][0]["nameZh"]
            .as_str()
            .unwrap_or(""),
        app,
        cx,
        Some(refresh),
    ));
    if data["account"].is_null() {
        return page
            .child(empty(
                IconName::BookOpen,
                "还没有绑定教务系统账号",
                "检查课表配置里的登录状态后重试",
                palette,
            ))
            .child(
                Button::new("campus-program-bind")
                    .primary()
                    .label("去绑定教务账号")
                    .on_click(
                        cx.listener(move |this, _, _, cx| this.navigate(Route::CampusSettings, cx)),
                    ),
            )
            .into_any_element();
    }
    if data["program"].is_null() {
        return page
            .child(empty(
                IconName::BookOpen,
                "教务系统未返回培养方案",
                "检查课表配置里的登录状态后重试",
                palette,
            ))
            .into_any_element();
    }
    let info = &data["program"]["programInfos"][0];
    let earned = data["account"]["totalCredits"].as_f64();
    let required = info["creditDistrTable"]["sumCredit"].as_f64();
    let mut profile = ui::card(palette).gap_3().child(section_title("档案"));
    for (label, value) in [
        ("年级", info["grade"].as_str().unwrap_or("—")),
        ("学历", info["education"]["nameZh"].as_str().unwrap_or("—")),
        ("院系", info["department"]["nameZh"].as_str().unwrap_or("—")),
        ("专业", info["major"]["nameZh"].as_str().unwrap_or("—")),
        (
            "培养类型",
            info["cultivateType"]["nameZh"].as_str().unwrap_or("—"),
        ),
    ] {
        profile = profile.child(
            div()
                .flex()
                .gap_3()
                .child(muted(label, palette))
                .child(value.to_string()),
        );
    }
    let courses = info["courseList"].as_array().cloned().unwrap_or_default();
    profile = profile.child(muted(format!("课程门数：{}", courses.len()), palette));
    if let (Some(got), Some(need)) = (earned, required) {
        profile = profile
            .child(section_title("学分进度"))
            .child(ui::progress(
                (got / need.max(1.0)) as f32,
                palette.primary,
                palette,
            ))
            .child(muted(format!("已修 {got} / 要求 {need} 学分",), palette));
    }
    page = page.child(profile);
    let mut credits = Vec::new();
    flatten_credits(&info["creditDistrTable"], 0, &mut credits);
    if !credits.is_empty() {
        let mut card = ui::card(palette)
            .gap_2()
            .child(section_title("学分分布"))
            .child(muted(
                "按教务的模块层级逐级列出，不做跨层求和，避免重复计入学分。",
                palette,
            ));
        for (name, depth, stats) in credits {
            card = card.child(
                div()
                    .flex()
                    .gap_2()
                    .pl(px(depth as f32 * 16.))
                    .child(div().flex_1().child(name))
                    .child(muted(stats, palette)),
            );
        }
        page = page.child(card);
    }
    let keyword = ui_text(route, "program_keyword").trim().to_lowercase();
    let filtered = courses
        .iter()
        .filter(|course| {
            keyword.is_empty()
                || course["nameZh"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&keyword)
                || course["code"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&keyword)
        })
        .collect::<Vec<_>>();
    let mut list = ui::card(palette).gap_3().child(section_title(&format!(
        "课程清单 {}/{}",
        filtered.len(),
        courses.len()
    )));
    let search = text_input(
        app,
        route,
        "program_keyword",
        "搜索课程名或代码",
        window,
        cx,
    );
    list = list
        .child(Input::new(&search).prefix(IconName::Search))
        .child(muted(
            "这里只读展示培养方案课程；上课时间与当前安排请到「我的课表」查看。",
            palette,
        ));
    if filtered.is_empty() {
        list = list.child(empty(
            IconName::Search,
            "没有匹配的课程",
            "换个课程名或代码试试，培养方案里的课程清单不会因搜索改变。",
            palette,
        ));
    } else {
        for course in filtered {
            list = list.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .p_2()
                    .border_b_1()
                    .border_color(rgb(palette.border).alpha(palette.border_alpha))
                    .child(course["nameZh"].as_str().unwrap_or("").to_string())
                    .child(muted(course["code"].as_str().unwrap_or(""), palette)),
            );
        }
    }
    page = page.child(list);
    if let Some(printed) = info["printedTime"].as_str() {
        page = page.child(muted(printed, palette));
    }
    page.into_any_element()
}

fn render_course_select(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    if data["account"].is_null() {
        return div()
            .flex()
            .flex_col()
            .gap_4()
            .child(header(route, "直接向教务提交选课", app, cx, None))
            .child(empty(
                IconName::TriangleAlert,
                "还没有绑定教务系统账号",
                "选课要先用教务账号登录 —— 先去「课表配置」登录一次",
                palette,
            ))
            .child(
                Button::new("campus-select-bind")
                    .primary()
                    .label("去配置")
                    .on_click(
                        cx.listener(move |this, _, _, cx| this.navigate(Route::CampusSettings, cx)),
                    ),
            )
            .into_any_element();
    }
    let status = &data["selectStatus"];
    let grab = &data["grab"];
    let mut page = div().flex().flex_col().gap_4().child(header(
        route,
        status["turns"]
            .as_array()
            .and_then(|turns| {
                turns
                    .iter()
                    .find(|turn| turn["allowEnter"].as_bool() == Some(true))
            })
            .and_then(|turn| turn["name"].as_str())
            .unwrap_or("直接向教务提交选课"),
        app,
        cx,
        None,
    ));
    let refresh = Button::new("campus-select-refresh")
        .label("立即刷新")
        .icon(IconName::RefreshCw)
        .on_click(cx.listener(move |this, _, _, cx| {
            let turn = ui_value(route, "turn").as_str().map(str::to_string);
            let keyword = ui_text(route, "lesson_keyword");
            let store = this.store.clone();
            let date = this.date.clone();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(
                        async move { store.campus_refresh_select(date, turn, keyword) },
                    )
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
    page = page.child(render_grab_panel(app, grab, refresh.into_any_element()));
    if status.is_null() {
        page = page.child(ui::card(palette).child(empty(
            IconName::Hourglass,
            "当前没有开放的选课批次",
            "选课窗口由教务处统一开放。开放后这里会自动出现批次，进来就能一键选课。",
            palette,
        )));
        return page.into_any_element();
    }
    let turns = status["turns"].as_array().cloned().unwrap_or_default();
    let active_turn = ui_value(route, "turn")
        .as_str()
        .map(str::to_string)
        .or_else(|| {
            data["selectTurn"]
                .as_str()
                .filter(|turn| !turn.is_empty())
                .map(str::to_string)
        });
    if active_turn.is_none() {
        page = page.child(render_grab_plan(route, app, data, window, cx));
        if turns.is_empty() {
            page = page.child(empty(
                IconName::Hourglass,
                "当前没有开放的选课批次",
                "选课窗口由教务处统一开放。开放后这里会自动出现批次，进来就能一键选课。",
                palette,
            ));
        }
        for turn in turns {
            let id = value_id(&turn["id"]);
            let enter = turn["allowEnter"].as_bool().unwrap_or(false);
            let mut card = ui::card(palette).gap_2().child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(section_title(turn["name"].as_str().unwrap_or("选课批次")))
                    .child(ui::badge(
                        if enter { "可进入" } else { "未开放" },
                        if enter {
                            palette.primary
                        } else {
                            palette.muted_foreground
                        },
                        if enter {
                            palette.primary
                        } else {
                            palette.muted_foreground
                        },
                    )),
            );
            if let Some(text) = turn["selectDateTimeText"].as_str() {
                card = card.child(muted(format!("选课时间：{text}"), palette));
            }
            if let Some(text) = turn["dropDateTimeText"].as_str() {
                card = card.child(muted(format!("退课时间：{text}"), palette));
            }
            for reason in turn["disallowReasons"].as_array().into_iter().flatten() {
                card = card.child(muted(reason.as_str().unwrap_or(""), palette));
            }
            if let Some(text) = turn["bulletin"].as_str() {
                card = card.child(div().text_size(px(12.)).child(text.to_string()));
            }
            card = card.child(
                Button::new(format!("campus-enter-{id}"))
                    .primary()
                    .disabled(!enter)
                    .label(if enter {
                        "进入选课"
                    } else {
                        "尚未开放"
                    })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_ui(route, "turn", serde_json::Value::String(id.clone()));
                        let store = this.store.clone();
                        let date = this.date.clone();
                        let turn = id.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move {
                                    store.campus_refresh_select(date, Some(turn), String::new())
                                })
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
                    })),
            );
            page = page.child(card);
        }
    } else {
        page = page.child(
            Button::new("campus-leave-turn")
                .label("返回批次列表")
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_ui(route, "turn", serde_json::Value::Null);
                    if let Some(data) = this.page_data.get_mut(&route) {
                        data["selectTurn"] = serde_json::Value::Null;
                    }
                    cx.notify();
                })),
        );
        let search = text_input(app, route, "lesson_keyword", "搜索课程名或代码", window, cx);
        page =
            page.child(
                div()
                    .flex()
                    .gap_2()
                    .child(Input::new(&search).prefix(IconName::Search))
                    .child(Button::new("campus-lesson-search").label("查询").on_click(
                        cx.listener(move |this, _, _, cx| {
                            let turn = ui_value(route, "turn").as_str().map(str::to_string);
                            let keyword = ui_text(route, "lesson_keyword");
                            let store = this.store.clone();
                            let date = this.date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move {
                                        store.campus_refresh_select(date, turn, keyword)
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
                        }),
                    )),
            );
        let lessons = data["lessons"].as_array().cloned().unwrap_or_default();
        if lessons.is_empty() {
            page = page.child(empty(
                IconName::Search,
                "没有查到教学班",
                "换个关键字试试，或清空搜索看全部",
                palette,
            ));
        }
        let select_mode = ui_bool(route, "select_mode");
        let selected_ids = ui_value(route, "selected")
            .as_array()
            .cloned()
            .unwrap_or_default();
        let selected_count = selected_ids.len();
        page = page.child(
            div()
                .flex()
                .gap_2()
                .child(
                    Button::new("campus-multiselect")
                        .label("多选预定")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            set_ui(route, "select_mode", serde_json::json!(true));
                            cx.notify();
                        })),
                )
                .child(if select_mode {
                    Button::new("campus-exit-select")
                        .label("退出多选")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            set_ui(route, "select_mode", serde_json::json!(false));
                            set_ui(route, "selected", serde_json::json!([]));
                            cx.notify();
                        }))
                } else {
                    Button::new("campus-select-noop").label("")
                })
                .child(if select_mode {
                    Button::new("campus-enqueue-selected")
                        .primary()
                        .label(format!("加入抢课（{selected_count}）"))
                        .disabled(selected_count == 0)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let Some(lessons) = this.page_data.get(&route).and_then(|data| data["lessons"].as_array()).cloned() else { return };
                            let targets = selected_ids.iter().filter_map(|selected| {
                                let selected = selected.as_str()?;
                                let lesson = lessons.iter().find(|lesson| value_id(&lesson["id"]) == selected)?;
                                Some(serde_json::json!({
                                    "lessonId": lesson["id"].clone(),
                                    "lessonName": lesson["minorCourse"]["nameZh"].as_str().or(lesson["lessonName"].as_str()),
                                    "courseName": lesson["course"]["nameZh"].as_str(),
                                    "courseCode": lesson["course"]["code"].as_str(),
                                    "teacher": lesson_teacher(lesson),
                                    "credits": lesson["course"]["credits"].as_f64(),
                                    "virtualCost": null,
                                    "scheduleGroupId": null,
                                    "groupKey": null,
                                    "groupName": null,
                                    "priority": 0,
                                }))
                            }).collect::<Vec<_>>();
                            let turn = ui_value(route, "turn").as_str().map(str::to_string)
                                .or_else(|| this.page_data.get(&route).and_then(|data| data["selectTurn"].as_str()).map(str::to_string));
                            let Some(turn) = turn else { return };
                            let mode = ui_text(route, "grab_mode");
                            let mode = if mode.is_empty() { "predicate".into() } else { mode };
                            let store = this.store.clone();
                            let date = this.date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx.background_spawn(async move {
                                    store.campus_grab_enqueue_many(date, turn, targets, mode)
                                }).await;
                                let _ = this.update(cx, |this, cx| {
                                    match result {
                                        Ok(data) => {
                                            this.page_data.insert(route, data);
                                            set_ui(route, "selected", serde_json::json!([]));
                                            set_ui(route, "select_mode", serde_json::json!(false));
                                            this.error = None;
                                        }
                                        Err(error) => this.error = Some(error.to_string()),
                                    }
                                    cx.notify();
                                });
                            }).detach();
                        }))
                } else {
                    Button::new("campus-enqueue-noop").label("")
                }),
        );
        for lesson in lessons {
            let id = value_id(&lesson["id"]);
            let selected = ui_value(route, "selected")
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(id.as_str())));
            let title = lesson["minorCourse"]["nameZh"]
                .as_str()
                .or(lesson["course"]["nameZh"].as_str())
                .unwrap_or("（教务未给课程名）")
                .to_string();
            let teacher = lesson_teacher(&lesson);
            let schedule = schedule_text(&lesson);
            let mut card = ui::card(palette).gap_2().child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .flex_1()
                            .child(title)
                            .child(muted(format!("{teacher} · {schedule}"), palette)),
                    )
                    .child(muted(
                        format!(
                            "已选 {} / {} 人",
                            lesson["stdCount"].as_i64().unwrap_or(0),
                            lesson["limitCount"].as_i64().unwrap_or(0)
                        ),
                        palette,
                    )),
            );
            if select_mode {
                card = card.child(
                    Button::new(format!("campus-pick-{id}"))
                        .selected(selected)
                        .label(if selected { "已选" } else { "选择" })
                        .on_click(cx.listener(move |_, _, _, cx| {
                            toggle_selected(route, &id);
                            cx.notify();
                        })),
                );
            } else {
                let lesson_id = id.clone();
                card = card.child(
                    Button::new(format!("campus-lesson-{id}"))
                        .label("查看设置")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            set_ui(
                                route,
                                "lesson",
                                serde_json::Value::String(lesson_id.clone()),
                            );
                            cx.notify();
                        })),
                );
            }
            page = page.child(card);
        }
        if let Some(lesson) = data["lessons"].as_array().and_then(|lessons| {
            lessons
                .iter()
                .find(|lesson| value_id(&lesson["id"]) == ui_text(route, "lesson"))
        }) {
            page = page.child(render_lesson_settings(route, app, lesson, window, cx));
        }
        page = page.child(render_grab_plan(route, app, data, window, cx));
    }
    page.into_any_element()
}

fn render_grab_panel(app: &ReinApp, grab: &serde_json::Value, action: AnyElement) -> gpui_kit::Div {
    let palette = app.palette;
    let tasks = grab["tasks"].as_array().cloned().unwrap_or_default();
    let active = tasks
        .iter()
        .filter(|task| matches!(task["status"].as_str(), Some("waiting" | "running")))
        .count();
    let won = tasks
        .iter()
        .filter(|task| task["status"] == "success")
        .count();
    let mut card = ui::card(palette).gap_3().child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .child(section_title("抢课任务单"))
            .child(action),
    );
    card = card.child(
        div()
            .flex()
            .gap_6()
            .child(muted(format!("进行中 {active}"), palette))
            .child(muted(format!("已抢到 {won}"), palette))
            .child(muted(
                format!("教务时间 {}", grab["serverTime"].as_str().unwrap_or("—")),
                palette,
            )),
    );
    if let Some(error) = grab["lastError"].as_str().filter(|error| !error.is_empty()) {
        card = card.child(
            div()
                .text_color(rgb(palette.danger))
                .child(error.to_string()),
        );
    }
    if let Some(skew) = grab["skewSec"].as_i64() {
        if skew.abs() >= 30 {
            card = card.child(muted(
                format!(
                    "教务服务器比你本机{} {} 秒，抢课时以服务器时间为准",
                    if skew > 0 { "快" } else { "慢" },
                    skew.abs()
                ),
                palette,
            ));
        }
    }
    for task in tasks.iter().take(30) {
        card = card.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .p_2()
                .border_b_1()
                .border_color(rgb(palette.border).alpha(palette.border_alpha))
                .child(
                    div()
                        .flex_1()
                        .child(grab_title(task))
                        .child(muted(task["lastMessage"].as_str().unwrap_or(""), palette)),
                )
                .child(ui::badge(
                    grab_status(task),
                    palette.surface_tertiary,
                    palette.foreground,
                )),
        );
    }
    card
}

fn render_grab_plan(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let query = text_input(
        app,
        route,
        "plan_query",
        "课名 / 课程代码 / 教师，如：高数 张",
        window,
        cx,
    );
    let turn = ui_value(route, "turn").as_str().map(str::to_string);
    let mut card = ui::card(palette)
        .gap_3()
        .child(section_title("抢课计划"))
        .child(muted("写好就不用管了，窗口一开自动抢", palette))
        .child(Input::new(&query).prefix(IconName::Search));
    let spread = ui_bool(route, "plan_spread");
    card = card.child(
        Switch::new("campus-plan-spread")
            .label("每门课各排一组")
            .checked(spread)
            .on_change(cx.listener(move |_, checked, _, cx| {
                set_ui(route, "plan_spread", serde_json::json!(checked));
                cx.notify();
            })),
    );
    card = card.child(
        Button::new("campus-plan-add")
            .primary()
            .label("加入计划")
            .on_click(cx.listener(move |this, _, _, cx| {
                let query = input_text(&query, cx);
                if query.trim().is_empty() {
                    return;
                }
                let store = this.store.clone();
                let date = this.date.clone();
                let turn = turn.clone();
                let spread = spread;
                cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move {
                            store.campus_grab_intent(date, "add".into(), 0, query, turn, spread)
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
    for intent in data["grab"]["intents"].as_array().into_iter().flatten() {
        let id = intent["id"].as_i64().unwrap_or(0);
        card = card.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .p_2()
                .border_b_1()
                .border_color(rgb(palette.border).alpha(palette.border_alpha))
                .child(
                    div()
                        .flex_1()
                        .child(intent["query"].as_str().unwrap_or("").to_string())
                        .child(muted(
                            intent["lastMessage"].as_str().unwrap_or("").to_string(),
                            palette,
                        )),
                )
                .child(ui::badge(
                    intent_label(intent),
                    palette.surface_tertiary,
                    palette.foreground,
                ))
                .child(
                    Button::new(format!("campus-intent-now-{id}"))
                        .small()
                        .label("重新解析")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let store = this.store.clone();
                            let date = this.date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move {
                                        store.campus_grab_intent(
                                            date,
                                            "now".into(),
                                            id,
                                            String::new(),
                                            None,
                                            false,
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
                )
                .child(
                    Button::new(format!("campus-intent-remove-{id}"))
                        .small()
                        .danger()
                        .label("移除")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let store = this.store.clone();
                            let date = this.date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move {
                                        store.campus_grab_intent(
                                            date,
                                            "remove".into(),
                                            id,
                                            String::new(),
                                            None,
                                            false,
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
    }
    card
}

fn render_lesson_settings(
    route: Route,
    app: &mut ReinApp,
    lesson: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let id = value_id(&lesson["id"]);
    let turn = ui_value(route, "turn").as_str().unwrap_or("").to_string();
    let mode = ui_text(route, "grab_mode");
    let mode = if mode.is_empty() {
        "predicate".to_string()
    } else {
        mode
    };
    let mut card = ui::card(palette).gap_3().child(section_title(
        lesson["minorCourse"]["nameZh"]
            .as_str()
            .or(lesson["course"]["nameZh"].as_str())
            .unwrap_or("抢课设置"),
    ));
    let tabs = TabBar::new("campus-grab-mode")
        .segmented()
        .selected_index(if mode == "direct" { 1 } else { 0 })
        .children([Tab::new().label("占位优先"), Tab::new().label("直接提交")])
        .on_click(cx.listener(move |_, index, _, cx| {
            set_ui(
                route,
                "grab_mode",
                serde_json::Value::String(if *index == 1 { "direct" } else { "predicate" }.into()),
            );
            cx.notify();
        }));
    card = card.child(tabs).child(muted(
        if mode == "direct" {
            "直接提交：少一次往返，开窗更容易排在后面"
        } else {
            "占位优先：先占位次，不花意愿值"
        },
        palette,
    ));
    let store = app.store.clone();
    let date = app.date.clone();
    let lesson_id = id.clone();
    card = card.child(Button::new("campus-grab-enqueue").primary().label("加入抢课").on_click(cx.listener(move |this, _, _, cx| {
        let Some(lesson) = this.page_data.get(&route).and_then(|data| data["lessons"].as_array()).and_then(|lessons| lessons.iter().find(|lesson| value_id(&lesson["id"]) == lesson_id)).cloned() else { return };
        let target = serde_json::json!({
            "lessonId": lesson["id"].clone(),
            "lessonName": lesson["minorCourse"]["nameZh"].as_str().or(lesson["lessonName"].as_str()),
            "courseName": lesson["course"]["nameZh"].as_str(),
            "courseCode": lesson["course"]["code"].as_str(),
            "teacher": lesson_teacher(&lesson),
            "credits": lesson["course"]["credits"].as_f64(),
            "virtualCost": null,
            "scheduleGroupId": null,
            "groupKey": null,
            "groupName": null,
            "priority": 0,
        });
        let mode = ui_text(route, "grab_mode"); let mode = if mode.is_empty() { "predicate".into() } else { mode }; let store = store.clone(); let date = date.clone(); let turn = turn.clone();
        cx.spawn(async move |this, cx| { let result = cx.background_spawn(async move { store.campus_grab_enqueue(date, turn, target, mode, None, None) }).await; let _ = this.update(cx, |this, cx| { match result { Ok(data) => { this.page_data.insert(route, data); set_ui(route, "lesson", serde_json::Value::Null); }, Err(error) => this.error = Some(error.to_string()) } cx.notify(); }); }).detach();
    })));
    card
}

fn render_grab_tasks(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let tasks = data["grab"]["tasks"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let summary = if tasks.is_empty() {
        "还没有任务".to_string()
    } else {
        format!("共 {} 条", tasks.len())
    };
    let running = tasks
        .iter()
        .filter(|task| {
            matches!(
                task["status"].as_str(),
                Some("waiting" | "running" | "paused")
            )
        })
        .cloned()
        .collect::<Vec<_>>();
    let won = tasks
        .iter()
        .filter(|task| task["status"] == "success")
        .cloned()
        .collect::<Vec<_>>();
    let mut lost = tasks
        .iter()
        .filter(|task| {
            matches!(
                task["status"].as_str(),
                Some("failed" | "conflict" | "needs_ai" | "cancelled")
            )
        })
        .cloned()
        .collect::<Vec<_>>();
    lost.sort_by_key(|task| match task["status"].as_str() {
        Some("needs_ai") => 0,
        Some("conflict") => 1,
        Some("failed") => 2,
        _ => 3,
    });
    let action = if running.iter().any(|task| task["status"] != "paused") {
        Some(
            Button::new("campus-pause-all")
                .label("全部暂停")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let store = this.store.clone();
                    let date = this.date.clone();
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move {
                                store.campus_grab_bulk("pause".into(), date)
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
                }))
                .into_any_element(),
        )
    } else if !running.is_empty() {
        Some(
            Button::new("campus-resume-all")
                .label("全部恢复")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let store = this.store.clone();
                    let date = this.date.clone();
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move {
                                store.campus_grab_bulk("resume".into(), date)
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
                }))
                .into_any_element(),
        )
    } else {
        None
    };
    let mut page = div()
        .flex()
        .flex_col()
        .gap_4()
        .child(header(route, &summary, app, cx, action));
    if tasks.is_empty() {
        return page
            .child(empty(
                IconName::ListChecks,
                "还没有抢课任务",
                "在选课页挑一门课加入抢课，或者写一条抢课计划 —— 之后它们都会出现在这里。",
                palette,
            ))
            .child(
                Button::new("campus-tasks-select")
                    .primary()
                    .label("去选课")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.navigate(Route::CampusCourseSelect, cx)
                    })),
            )
            .into_any_element();
    }
    for (title, icon, group) in [
        ("进行中", IconName::Play, running),
        ("已抢到", IconName::CircleCheck, won.clone()),
        ("没抢到", IconName::RotateCcw, lost.clone()),
    ] {
        if group.is_empty() {
            continue;
        }
        let mut card = ui::card(palette).gap_2().child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(Icon::new(icon))
                .child(section_title(title))
                .child(muted(group.len().to_string(), palette)),
        );
        for task in group {
            let id = task["id"].as_i64().unwrap_or(0);
            let status = task["status"].as_str().unwrap_or("");
            let mut row = div()
                .flex()
                .items_center()
                .gap_2()
                .p_2()
                .border_b_1()
                .border_color(rgb(palette.border).alpha(palette.border_alpha))
                .child(
                    div()
                        .flex_1()
                        .child(grab_title(&task))
                        .child(muted(
                            format!(
                                "{} · 已尝试 {} 次",
                                task["courseCode"].as_str().unwrap_or(""),
                                task["attempts"].as_i64().unwrap_or(0)
                            ),
                            palette,
                        ))
                        .child(muted(task["lastMessage"].as_str().unwrap_or(""), palette)),
                )
                .child(ui::badge(
                    grab_status(&task),
                    palette.surface_tertiary,
                    palette.foreground,
                ));
            if status == "paused" || status == "waiting" || status == "running" {
                let action = if status == "paused" { "retry" } else { "pause" };
                row = row.child(
                    Button::new(format!("campus-task-toggle-{id}"))
                        .small()
                        .label(if status == "paused" {
                            "恢复"
                        } else {
                            "暂停"
                        })
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let store = this.store.clone();
                            let date = this.date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move {
                                        store.campus_grab_action(id, action.into(), date)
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
                if status != "success" {
                    row = row.child(
                        Button::new(format!("campus-task-cancel-{id}"))
                            .small()
                            .label("取消")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let store = this.store.clone();
                                let date = this.date.clone();
                                cx.spawn(async move |this, cx| {
                                    let result = cx
                                        .background_spawn(async move {
                                            store.campus_grab_action(id, "cancel".into(), date)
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
                }
            } else if status != "success" {
                row = row.child(
                    Button::new(format!("campus-task-retry-{id}"))
                        .small()
                        .label("重试")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let store = this.store.clone();
                            let date = this.date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move {
                                        store.campus_grab_action(id, "retry".into(), date)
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
            }
            row = row.child(
                Button::new(format!("campus-task-remove-{id}"))
                    .small()
                    .danger()
                    .label("移除")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let store = this.store.clone();
                        let date = this.date.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move {
                                    store.campus_grab_action(id, "remove".into(), date)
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
        if title == "已抢到" {
            card = card.child(muted(
                "抢到不等于课表里有 —— 回选课页「把结果同步到课表」。",
                palette,
            ));
        }
        page = page.child(card);
    }
    page = page.child(
        div()
            .flex()
            .justify_between()
            .child(
                Button::new("campus-clear-finished")
                    .label(format!("清掉已结束的 {} 条", won.len() + lost.len()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let store = this.store.clone();
                        let date = this.date.clone();
                        cx.spawn(async move |this, cx| {
                            let result = cx
                                .background_spawn(async move {
                                    store.campus_grab_bulk("clear".into(), date)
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
            )
            .child(Button::new("campus-tasks-back").label("去选课页").on_click(
                cx.listener(move |this, _, _, cx| this.navigate(Route::CampusCourseSelect, cx)),
            )),
    );
    page.into_any_element()
}

fn flatten_credits(node: &serde_json::Value, depth: usize, out: &mut Vec<(String, usize, String)>) {
    if !node.is_object() {
        return;
    }
    let name = node["type"]["nameZh"]
        .as_str()
        .unwrap_or("未命名模块")
        .to_string();
    let stats = node["courseStatistics"]
        .as_array()
        .map(|stats| {
            stats
                .iter()
                .map(|stat| {
                    format!(
                        "{} {} 学分",
                        stat["courseProperty"]["nameZh"].as_str().unwrap_or("—"),
                        stat["sumCredit"].as_f64().unwrap_or(0.0)
                    )
                })
                .collect::<Vec<_>>()
                .join(" · ")
        })
        .unwrap_or_default();
    out.push((name, depth, stats));
    for child in node["children"].as_array().into_iter().flatten() {
        flatten_credits(child, depth + 1, out);
    }
}

fn step_period(
    app: &mut ReinApp,
    route: Route,
    view: &str,
    anchor: &str,
    delta: i64,
    cx: &mut Context<ReinApp>,
) {
    let Ok(date) = chrono::NaiveDate::parse_from_str(anchor, "%Y-%m-%d") else {
        return;
    };
    let next = match view {
        "day" => date.checked_add_signed(chrono::Duration::days(delta)),
        "month" => {
            if delta > 0 {
                date.checked_add_months(chrono::Months::new(delta as u32))
            } else {
                date.checked_sub_months(chrono::Months::new((-delta) as u32))
            }
        }
        _ => date.checked_add_signed(chrono::Duration::weeks(delta)),
    };
    if let Some(next) = next {
        set_ui(
            route,
            "anchor",
            serde_json::Value::String(next.format("%Y-%m-%d").to_string()),
        );
    }
    let _ = app;
    cx.notify();
}

fn period_label(view: &str, anchor: &str) -> String {
    let Ok(date) = chrono::NaiveDate::parse_from_str(anchor, "%Y-%m-%d") else {
        return anchor.to_string();
    };
    match view {
        "day" => ui::format_date(anchor),
        "month" => date.format("%Y年%m月").to_string(),
        _ => {
            let start = date - chrono::Duration::days(date.weekday().num_days_from_monday() as i64);
            let end = start + chrono::Duration::days(6);
            format!("{} – {}", start.format("%m月%d日"), end.format("%m月%d日"))
        }
    }
}

fn week_dates(anchor: &str) -> Vec<String> {
    let Ok(date) = chrono::NaiveDate::parse_from_str(anchor, "%Y-%m-%d") else {
        return Vec::new();
    };
    let start = date - chrono::Duration::days(date.weekday().num_days_from_monday() as i64);
    (0..7)
        .map(|offset| {
            (start + chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string()
        })
        .collect()
}

fn value_id(value: &serde_json::Value) -> String {
    value
        .as_str()
        .map(str::to_string)
        .or_else(|| value.as_i64().map(|id| id.to_string()))
        .unwrap_or_default()
}

fn lesson_teacher(lesson: &serde_json::Value) -> String {
    lesson["teachers"]
        .as_array()
        .map(|teachers| {
            teachers
                .iter()
                .filter_map(|teacher| {
                    teacher["nameZh"]
                        .as_str()
                        .or(teacher["person"]["nameZh"].as_str())
                })
                .collect::<Vec<_>>()
                .join("、")
        })
        .unwrap_or_default()
}

fn schedule_text(lesson: &serde_json::Value) -> String {
    fn walk(value: &serde_json::Value, out: &mut Vec<String>) {
        match value {
            serde_json::Value::String(text) if !text.trim().is_empty() => {
                out.push(text.trim().to_string())
            }
            serde_json::Value::Array(values) => {
                for value in values {
                    walk(value, out)
                }
            }
            serde_json::Value::Object(values) => {
                for value in values.values() {
                    walk(value, out)
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    for group in lesson["scheduleGroups"].as_array().into_iter().flatten() {
        walk(&group["dateTimePlace"], &mut out);
    }
    out.sort();
    out.dedup();
    out.join(" ")
}

fn toggle_selected(route: Route, id: &str) {
    let mut selected = ui_value(route, "selected")
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if let Some(index) = selected.iter().position(|item| item == id) {
        selected.remove(index);
    } else {
        selected.push(id.to_string());
    }
    set_ui(
        route,
        "selected",
        serde_json::Value::Array(
            selected
                .into_iter()
                .map(serde_json::Value::String)
                .collect(),
        ),
    );
}

fn grab_title(task: &serde_json::Value) -> String {
    let course = task["courseName"].as_str().unwrap_or("未命名课程");
    let label = task["lessonName"].as_str().unwrap_or("");
    if label.is_empty() || label == course {
        course.to_string()
    } else {
        format!("{course} · {label}")
    }
}

fn grab_status(task: &serde_json::Value) -> &'static str {
    match task["status"].as_str() {
        Some("success") => "已抢到",
        Some("conflict") => "需办免听",
        Some("needs_ai") => "请求被拒",
        Some("failed") => "未成功",
        Some("cancelled") => "已取消",
        Some("paused") => "已暂停",
        _ if task["awaitWindow"].as_bool() == Some(true) && task["windowWall"].is_null() => {
            "等窗口公布"
        }
        _ if task["strikeKind"].as_str() == Some("throttled") => "教务限速中",
        _ if task["strikeKind"].as_str() == Some("server") => "教务异常中",
        _ if task["phase"].as_str() == Some("poll") => "等教务结果",
        _ if task["attempts"].as_i64().unwrap_or(0) > 0 => "尝试中",
        _ if task["fireAt"].is_number() => "待开抢",
        _ => "排队中",
    }
}

fn intent_label(intent: &serde_json::Value) -> &'static str {
    match intent["status"].as_str() {
        Some("ambiguous") => "要补课程代码",
        Some("pending") => "等解析",
        Some("empty") => "没匹配到",
        Some("ready") => "已排好志愿",
        _ => "已结束",
    }
}

fn weekday_label(weekday: i64) -> &'static str {
    match weekday {
        1 => "周一",
        2 => "周二",
        3 => "周三",
        4 => "周四",
        5 => "周五",
        6 => "周六",
        7 => "周日",
        _ => "不补课",
    }
}
