use std::cell::RefCell;
use std::collections::HashMap;

use gpui_component::{
    Disableable as _, Icon, Selectable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Input, InputEvent, InputState},
    label::Label,
    scroll::ScrollableElement as _,
    tab::{Tab, TabBar},
};
use gpui_kit::assets::IconName;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement,
    ParentElement as _, Styled as _, Subscription, Window, div, px, relative, rgb,
};

use crate::app::ReinApp;
use crate::route::Route;
use crate::ui;

thread_local! {
    static INPUTS: RefCell<HashMap<(Route, String), Entity<InputState>>> = RefCell::new(HashMap::new());
    static INPUT_SUBSCRIPTIONS: RefCell<HashMap<(Route, String), Subscription>> = RefCell::new(HashMap::new());
    static UI_STATE: RefCell<HashMap<(Route, String), serde_json::Value>> = RefCell::new(HashMap::new());
}

pub(crate) fn ui_value(route: Route, key: &str) -> serde_json::Value {
    UI_STATE.with(|state| {
        state
            .borrow()
            .get(&(route, key.to_string()))
            .cloned()
            .unwrap_or(serde_json::Value::Null)
    })
}

pub(crate) fn set_ui(route: Route, key: &str, value: serde_json::Value) {
    UI_STATE.with(|state| {
        state.borrow_mut().insert((route, key.to_string()), value);
    });
}

pub(crate) fn ui_bool(route: Route, key: &str) -> bool {
    ui_value(route, key).as_bool().unwrap_or(false)
}

pub(crate) fn ui_text(route: Route, key: &str) -> String {
    ui_value(route, key).as_str().unwrap_or("").to_string()
}

pub(crate) fn reload(app: &mut ReinApp, route: Route, cx: &mut Context<ReinApp>) {
    app.page_data.remove(&route);
    app.error = None;
    app.load_route_data(cx);
    cx.notify();
}

pub(crate) fn page_value(app: &ReinApp, route: Route) -> serde_json::Value {
    app.page_data
        .get(&route)
        .cloned()
        .unwrap_or(serde_json::Value::Null)
}

pub(crate) fn text_input(
    app: &mut ReinApp,
    route: Route,
    key: &str,
    placeholder: &str,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Entity<InputState> {
    text_input_with_default(app, route, key, placeholder, "", window, cx)
}

pub(crate) fn text_input_with_default(
    _app: &mut ReinApp,
    route: Route,
    key: &str,
    placeholder: &str,
    default: &str,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Entity<InputState> {
    let id = (route, key.to_string());
    if let Some(input) = INPUTS.with(|inputs| inputs.borrow().get(&id).cloned()) {
        return input;
    }
    let initial = default.to_string();
    let input = cx.new(|cx| {
        InputState::new(window, cx)
            .placeholder(placeholder.to_string())
            .default_value(initial.clone())
    });
    set_ui(route, key, serde_json::Value::String(initial));
    INPUTS.with(|inputs| {
        inputs.borrow_mut().insert(id.clone(), input.clone());
    });
    let subscription_key = id.clone();
    let subscription = cx.subscribe_in(
        &input,
        window,
        move |this, state, event: &InputEvent, _, cx| {
            if matches!(event, InputEvent::Change) {
                let value = state.read(cx).value().to_string();
                set_ui(
                    subscription_key.0,
                    &subscription_key.1,
                    serde_json::Value::String(value),
                );
                cx.notify();
            }
        },
    );
    INPUT_SUBSCRIPTIONS.with(|subscriptions| {
        subscriptions.borrow_mut().insert(id, subscription);
    });
    input
}

pub(crate) fn input_text(input: &Entity<InputState>, cx: &Context<ReinApp>) -> String {
    input.read(cx).value().to_string()
}

pub(crate) fn muted(text: impl Into<String>, palette: crate::theme::ReinPalette) -> gpui_kit::Div {
    div()
        .text_size(px(12.))
        .text_color(rgb(palette.muted_foreground))
        .child(text.into())
}

pub(crate) fn section_title(text: &str) -> Label {
    Label::new(text.to_string())
        .id(format!("ledger-section-title-{text}"))
        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
        .text_size(px(16.))
}

pub(crate) fn empty(
    icon: IconName,
    title: &str,
    hint: impl Into<String>,
    palette: crate::theme::ReinPalette,
) -> gpui_kit::Div {
    let hint = hint.into();
    ui::empty_state(icon, title, &hint, palette)
}

pub(crate) fn open_new_entry() {
    set_ui(Route::Ledger, "editor", serde_json::json!(true));
    set_ui(Route::Ledger, "editing", serde_json::Value::Null);
}

pub fn render(
    route: Route,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let data = page_value(app, route);
    if data.is_null() {
        return div()
            .child(if app.error.is_some() {
                empty(
                    IconName::NotebookPen,
                    "流水读取失败",
                    app.error.as_deref().unwrap_or("请重试"),
                    app.palette,
                )
            } else {
                empty(
                    IconName::NotebookPen,
                    "正在读取本月流水…",
                    "正在加载账本、预算与近半年记录",
                    app.palette,
                )
            })
            .into_any_element();
    }
    let stored_month = ui_text(route, "month");
    let month = if stored_month.is_empty() {
        data["month"].as_str().unwrap_or("").to_string()
    } else {
        stored_month
    };
    let today_month = app.date.get(..7).unwrap_or("").to_string();
    let can_next = month < today_month;
    let month_label = month_label(&month);
    let entries = data["entries"].as_array().cloned().unwrap_or_default();
    let month_entries = entries
        .iter()
        .filter(|entry| {
            entry["date"]
                .as_str()
                .is_some_and(|date| date.starts_with(&month))
        })
        .cloned()
        .collect::<Vec<_>>();
    let expense = month_entries
        .iter()
        .filter(|entry| entry["kind"] == "expense")
        .map(|entry| entry["amountCents"].as_i64().unwrap_or(0))
        .sum::<i64>();
    let income = month_entries
        .iter()
        .filter(|entry| entry["kind"] == "income")
        .map(|entry| entry["amountCents"].as_i64().unwrap_or(0))
        .sum::<i64>();
    let budget = data["settings"]["monthlyBudgetCents"].as_i64().unwrap_or(0);
    let filter = ui_text(route, "filter");
    let keyword = ui_text(route, "keyword").trim().to_lowercase();
    let filtered = month_entries
        .iter()
        .filter(|entry| {
            (filter.is_empty() || entry["category"].as_str() == Some(filter.as_str()))
                && (keyword.is_empty()
                    || entry["note"]
                        .as_str()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains(&keyword))
        })
        .cloned()
        .collect::<Vec<_>>();
    let show_filters = !month_entries.is_empty() || !filter.is_empty() || !keyword.is_empty();

    let previous = Button::new("ledger-previous")
        .ghost()
        .small()
        .icon(IconName::ChevronLeft)
        .on_click(cx.listener(move |this, _, _, cx| shift_month(this, route, -1, cx)));
    let next = Button::new("ledger-next")
        .ghost()
        .small()
        .icon(IconName::ChevronRight)
        .disabled(!can_next)
        .on_click(cx.listener(move |this, _, _, cx| shift_month(this, route, 1, cx)));
    let header_action = div()
        .flex()
        .items_center()
        .gap_2()
        .child(previous)
        .child(
            div()
                .text_size(px(14.))
                .font_weight(gpui_kit::FontWeight::BOLD)
                .child(month_label.clone()),
        )
        .child(next)
        .into_any_element();
    let back = route.back().then(|| ui::back_button(app, cx));
    let mut page = div().flex().flex_col().gap_6().child(ui::page_header(
        route,
        "流水、预算与月度结余",
        app.palette,
        back,
        Some(header_action),
    ));

    if let Some(error) = app.error.as_ref().filter(|error| !data.is_null()) {
        page = page.child(
            ui::card(app.palette)
                .child(
                    div()
                        .text_color(rgb(app.palette.danger))
                        .child(error.clone()),
                )
                .child(
                    Button::new("ledger-retry")
                        .label("重试")
                        .on_click(cx.listener(move |this, _, _, cx| reload(this, route, cx))),
                ),
        );
    }

    let stats = render_stats(
        route, app, &data, &month, expense, income, budget, window, cx,
    );
    let mut flow = div().flex().flex_col().gap_3().min_w_0();
    if show_filters {
        let search = text_input(app, route, "keyword", "搜索备注", window, cx);
        let add_inline = Button::new("ledger-add-inline")
            .primary()
            .icon(IconName::Plus)
            .label("记一笔")
            .on_click(cx.listener(move |this, _, _, cx| {
                set_ui(route, "editor", serde_json::json!(true));
                set_ui(route, "editing", serde_json::Value::Null);
                cx.notify();
            }));
        flow = flow.child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(Input::new(&search).cleanable(true).prefix(IconName::Search))
                .child(add_inline),
        );
        let mut chips = div().flex().gap_2().overflow_x_scrollbar();
        chips = chips.child(
            Button::new("ledger-filter-all")
                .small()
                .selected(filter.is_empty())
                .label("全部")
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_ui(route, "filter", serde_json::Value::String(String::new()));
                    cx.notify();
                })),
        );
        let mut used = Vec::new();
        for entry in &month_entries {
            let category = entry["category"].as_str().unwrap_or("other");
            if !used.contains(&category.to_string()) {
                used.push(category.to_string());
            }
        }
        for category in used {
            let label = category_label(&category).0;
            let selected = filter == category;
            let category_for_click = category.clone();
            chips = chips.child(
                Button::new(format!("ledger-filter-{category}"))
                    .small()
                    .selected(selected)
                    .label(label)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let next = if ui_text(route, "filter") == category_for_click {
                            String::new()
                        } else {
                            category_for_click.clone()
                        };
                        set_ui(route, "filter", serde_json::Value::String(next));
                        cx.notify();
                    })),
            );
        }
        flow = flow.child(chips);
    }

    if filtered.is_empty() {
        let no_match = !filter.is_empty() || !keyword.is_empty();
        let title = if no_match {
            "没有匹配的流水"
        } else {
            "本月还没有流水"
        };
        let hint = if no_match {
            "换个关键词，或点上面的分类重新筛"
        } else {
            "记下第一笔收支，月底就能看到钱花在了哪里"
        };
        let mut state = ui::card(app.palette).child(empty(
            if no_match {
                IconName::SearchX
            } else {
                IconName::NotebookPen
            },
            title,
            hint,
            app.palette,
        ));
        state = state.child(
            Button::new("ledger-empty-add")
                .primary()
                .icon(IconName::Plus)
                .label("记一笔")
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_ui(route, "editor", serde_json::json!(true));
                    set_ui(route, "editing", serde_json::Value::Null);
                    cx.notify();
                })),
        );
        flow = flow.child(state);
    } else {
        flow = flow.child(render_entry_list(route, app, &filtered, cx));
        if !filter.is_empty() || !keyword.is_empty() {
            flow = flow.child(
                Button::new("ledger-add-after-list")
                    .label("记一笔")
                    .icon(IconName::Plus)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_ui(route, "editor", serde_json::json!(true));
                        cx.notify();
                    })),
            );
        }
    }
    page = page.child(
        div()
            .flex()
            .items_start()
            .gap_6()
            .child(stats)
            .child(flow.flex_1()),
    );

    if ui_bool(route, "budget_editor") {
        page = page.child(render_budget_editor(route, app, budget, window, cx));
    }
    if ui_bool(route, "editor") {
        page = page.child(render_entry_editor(route, app, &month, window, cx));
    }
    page.into_any_element()
}

fn render_stats(
    route: Route,
    app: &mut ReinApp,
    data: &serde_json::Value,
    month: &str,
    expense: i64,
    income: i64,
    budget: i64,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let mut card = ui::card(palette).w(px(360.)).flex_none().gap_4();
    card = card.child(
        div()
            .grid()
            .grid_cols(3)
            .gap_2()
            .child(metric_cell("本月支出", expense, palette.ledger, palette))
            .child(metric_cell("本月收入", income, palette.success, palette))
            .child(metric_cell(
                "结余",
                income - expense,
                palette.foreground,
                palette,
            )),
    );
    let over = budget > 0 && expense > budget;
    let ratio = if budget > 0 {
        (expense as f32 / budget as f32).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut budget_block = div()
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(section_title("月度预算"))
                .child(if over {
                    ui::badge("已超支", palette.danger, palette.danger)
                } else {
                    div()
                })
                .child(
                    Button::new("ledger-budget-edit")
                        .small()
                        .ghost()
                        .label(if budget > 0 { "调整" } else { "设置预算" })
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_ui(route, "budget_editor", serde_json::json!(true));
                            cx.notify();
                        })),
                ),
        )
        .child(if budget > 0 {
            div()
                .flex()
                .flex_col()
                .gap_2()
                .child(ui::progress(
                    ratio,
                    if over { palette.danger } else { palette.ledger },
                    palette,
                ))
                .child(muted(
                    format!("已用 ¥{} / 预算 ¥{}", cents(expense), cents(budget)),
                    palette,
                ))
        } else {
            muted("还没设月度预算。", palette)
        });
    card = card.child(budget_block);
    card = card
        .child(ui::divider(palette))
        .child(section_title("分类占比"));
    let mut categories: HashMap<String, i64> = HashMap::new();
    for entry in data["entries"].as_array().into_iter().flatten() {
        if entry["date"]
            .as_str()
            .is_some_and(|date| date.starts_with(month))
            && entry["kind"] == "expense"
        {
            let key = entry["category"].as_str().unwrap_or("other").to_string();
            *categories.entry(key).or_default() += entry["amountCents"].as_i64().unwrap_or(0);
        }
    }
    if expense > 0 {
        let mut order = categories.iter().collect::<Vec<_>>();
        order.sort_by(|a, b| b.1.cmp(a.1));
        for (category, amount) in order {
            let pct = (*amount as f32 / expense as f32 * 100.0).round() as i64;
            card = card.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .w(px(8.))
                                    .h(px(8.))
                                    .rounded_full()
                                    .bg(rgb(category_color(category, palette))),
                            )
                            .child(category_label(category).0),
                    )
                    .child(muted(format!("{pct}% · ¥{}", cents(*amount)), palette)),
            );
        }
    } else {
        card = card.child(muted("本月还没有支出。", palette));
    }
    card = card
        .child(ui::divider(palette))
        .child(section_title("近 6 个月"));
    let trend = data["entries"].as_array().cloned().unwrap_or_default();
    let mut months = Vec::new();
    if let Ok(current) = chrono::NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d") {
        for offset in (0..6).rev() {
            if let Some(date) = current.checked_sub_months(chrono::Months::new(offset)) {
                months.push(date.format("%Y-%m").to_string());
            }
        }
    }
    let max = months
        .iter()
        .flat_map(|month| {
            let month = month.clone();
            trend
                .iter()
                .filter(move |entry| {
                    entry["date"]
                        .as_str()
                        .is_some_and(|date| date.starts_with(&month))
                })
                .map(|entry| entry["amountCents"].as_i64().unwrap_or(0))
        })
        .max()
        .unwrap_or(0)
        .max(1);
    let any = months.iter().any(|month| {
        trend.iter().any(|entry| {
            entry["date"]
                .as_str()
                .is_some_and(|date| date.starts_with(month))
        })
    });
    if any {
        let mut bars = div()
            .flex()
            .items_end()
            .justify_between()
            .h(px(80.))
            .gap_2();
        for month_key in months {
            let month_expense = trend
                .iter()
                .filter(|entry| {
                    entry["date"]
                        .as_str()
                        .is_some_and(|date| date.starts_with(&month_key))
                        && entry["kind"] == "expense"
                })
                .map(|entry| entry["amountCents"].as_i64().unwrap_or(0))
                .sum::<i64>();
            let month_income = trend
                .iter()
                .filter(|entry| {
                    entry["date"]
                        .as_str()
                        .is_some_and(|date| date.starts_with(&month_key))
                        && entry["kind"] == "income"
                })
                .map(|entry| entry["amountCents"].as_i64().unwrap_or(0))
                .sum::<i64>();
            let selected = month_key == month;
            let key = month_key.clone();
            bars = bars.child(
                Button::new(format!("ledger-trend-{month_key}"))
                    .ghost()
                    .selected(selected)
                    .flex_1()
                    .h_full()
                    .child(
                        div()
                            .flex()
                            .items_end()
                            .justify_center()
                            .gap_1()
                            .h_full()
                            .child(
                                div()
                                    .w(px(8.))
                                    .h(px(
                                        (month_expense as f32 / max as f32 * 56.0).clamp(4.0, 56.0),
                                    ))
                                    .rounded_sm()
                                    .bg(rgb(palette.ledger)),
                            )
                            .child(
                                div()
                                    .w(px(8.))
                                    .h(px(
                                        (month_income as f32 / max as f32 * 56.0).clamp(4.0, 56.0),
                                    ))
                                    .rounded_sm()
                                    .bg(rgb(palette.success)),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(10.))
                            .text_color(rgb(palette.muted_foreground))
                            .child(month_key.get(5..).unwrap_or("").to_string()),
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        set_ui(route, "month", serde_json::Value::String(key.clone()));
                        cx.notify();
                    })),
            );
        }
        card = card.child(bars).child(muted("支出 / 收入", palette));
    } else {
        card = card.child(muted("近半年还没有记录。", palette));
    }
    card
}

fn render_entry_list(
    route: Route,
    app: &ReinApp,
    entries: &[serde_json::Value],
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let mut list = div().flex().flex_col().gap_4();
    let mut dates = Vec::new();
    for entry in entries {
        let date = entry["date"].as_str().unwrap_or("").to_string();
        if !dates.contains(&date) {
            dates.push(date);
        }
    }
    for date in dates {
        let day = entries
            .iter()
            .filter(|entry| entry["date"].as_str() == Some(date.as_str()))
            .cloned()
            .collect::<Vec<_>>();
        let day_expense = day
            .iter()
            .filter(|entry| entry["kind"] == "expense")
            .map(|entry| entry["amountCents"].as_i64().unwrap_or(0))
            .sum::<i64>();
        let day_income = day
            .iter()
            .filter(|entry| entry["kind"] == "income")
            .map(|entry| entry["amountCents"].as_i64().unwrap_or(0))
            .sum::<i64>();
        list = list.child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(
                    div()
                        .flex()
                        .items_baseline()
                        .justify_between()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .child(ui::format_date(&date)),
                        )
                        .child(muted(
                            format!(
                                "支出 ¥{}{}",
                                cents(day_expense),
                                if day_income > 0 {
                                    format!(" · 收入 ¥{}", cents(day_income))
                                } else {
                                    String::new()
                                }
                            ),
                            palette,
                        )),
                )
                .child(
                    ui::card(palette)
                        .p_0()
                        .gap_0()
                        .children(day.iter().enumerate().map(|(index, entry)| {
                            let id = entry["id"].as_i64().unwrap_or(0);
                            let category =
                                entry["category"].as_str().unwrap_or("other").to_string();
                            let note = entry["note"].as_str().unwrap_or("").to_string();
                            let amount = entry["amountCents"].as_i64().unwrap_or(0);
                            let income = entry["kind"] == "income";
                            let mut row = div().flex().items_center().gap_3().p_3();
                            if index > 0 {
                                row = row
                                    .border_t_1()
                                    .border_color(rgb(palette.border).alpha(palette.border_alpha));
                            }
                            row.child(
                                div()
                                    .w(px(34.))
                                    .h(px(34.))
                                    .rounded_full()
                                    .bg(rgb(category_color(&category, palette)))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .child(
                                        Icon::new(category_label(&category).1)
                                            .text_color(rgb(palette.primary_foreground)),
                                    ),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap_1()
                                    .child(category_label(&category).0)
                                    .child(muted(note, palette)),
                            )
                            .child(
                                div()
                                    .text_size(px(16.))
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(format!(
                                        "{}¥{}",
                                        if income { "+" } else { "−" },
                                        cents(amount)
                                    )),
                            )
                            .child(
                                Button::new(format!("ledger-edit-{id}"))
                                    .ghost()
                                    .small()
                                    .icon(IconName::Pencil)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        set_ui(route, "editing", serde_json::json!(id));
                                        set_ui(route, "editor", serde_json::json!(true));
                                        cx.notify();
                                    })),
                            )
                            .into_any_element()
                        })),
                ),
        );
    }
    list
}

fn render_entry_editor(
    route: Route,
    app: &mut ReinApp,
    month: &str,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let palette = app.palette;
    let data = page_value(app, route);
    let editing = ui_value(route, "editing").as_i64();
    let existing = editing.and_then(|id| {
        data["entries"]
            .as_array()
            .and_then(|entries| {
                entries
                    .iter()
                    .find(|entry| entry["id"].as_i64() == Some(id))
            })
            .cloned()
    });
    let kind = ui_text(route, "entry_kind");
    let kind = if kind.is_empty() {
        existing
            .as_ref()
            .and_then(|entry| entry["kind"].as_str())
            .unwrap_or("expense")
            .to_string()
    } else {
        kind
    };
    let category = ui_text(route, "entry_category");
    let category = if category.is_empty() {
        existing
            .as_ref()
            .and_then(|entry| entry["category"].as_str())
            .unwrap_or("food")
            .to_string()
    } else {
        category
    };
    let input_prefix = editing
        .map(|id| format!("entry_{id}_"))
        .unwrap_or_else(|| "entry_".into());
    let amount_default = existing
        .as_ref()
        .and_then(|entry| entry["amountCents"].as_i64())
        .map(cents)
        .unwrap_or_default();
    let note_default = existing
        .as_ref()
        .and_then(|entry| entry["note"].as_str())
        .unwrap_or("")
        .to_string();
    let date_default = existing
        .as_ref()
        .and_then(|entry| entry["date"].as_str())
        .unwrap_or(month)
        .to_string();
    let amount = text_input_with_default(
        app,
        route,
        &format!("{input_prefix}amount"),
        "金额（元）",
        &amount_default,
        window,
        cx,
    );
    let note = text_input_with_default(
        app,
        route,
        &format!("{input_prefix}note"),
        "备注（可选）",
        &note_default,
        window,
        cx,
    );
    let date = text_input_with_default(
        app,
        route,
        &format!("{input_prefix}date"),
        "YYYY-MM-DD",
        &date_default,
        window,
        cx,
    );
    let kind_for_tab = kind.clone();
    let tabs = TabBar::new("ledger-entry-kind")
        .segmented()
        .selected_index(if kind == "income" { 1 } else { 0 })
        .children([Tab::new().label("支出"), Tab::new().label("收入")])
        .on_click(cx.listener(move |_, index, _, cx| {
            set_ui(
                route,
                "entry_kind",
                serde_json::Value::String(if *index == 1 { "income" } else { "expense" }.into()),
            );
            cx.notify();
        }));
    let mut category_buttons = div().flex().flex_wrap().gap_2();
    for (key, label, _) in categories() {
        let selected = category == key;
        let key_owned = key.to_string();
        category_buttons = category_buttons.child(
            Button::new(format!("ledger-category-{key}"))
                .small()
                .selected(selected)
                .label(label)
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_ui(
                        route,
                        "entry_category",
                        serde_json::Value::String(key_owned.clone()),
                    );
                    cx.notify();
                })),
        );
    }
    let store = app.store.clone();
    let save_kind = kind_for_tab.clone();
    let save_category = category.clone();
    let amount_for_save = amount.clone();
    let note_for_save = note.clone();
    let date_for_save = date.clone();
    let save = Button::new("ledger-entry-save")
        .primary()
        .label("保存")
        .on_click(cx.listener(move |this, _, _, cx| {
            let raw = input_text(&amount_for_save, cx).trim().to_string();
            let parsed = raw.parse::<f64>().unwrap_or(0.0);
            let amount_cents = (parsed * 100.0).round() as i64;
            if amount_cents <= 0 {
                this.error = Some("金额必须大于 0".into());
                cx.notify();
                return;
            }
            let date = input_text(&date_for_save, cx);
            let note = input_text(&note_for_save, cx);
            let note = (!note.trim().is_empty()).then(|| note);
            let store = store.clone();
            let editing = editing;
            let kind = save_kind.clone();
            let category = save_category.clone();
            cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move {
                        if let Some(id) = editing {
                            store.ledger_update(id, kind, category, amount_cents, note, date)
                        } else {
                            store.ledger_create(kind, category, amount_cents, note, date)
                        }
                    })
                    .await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(data) => {
                            this.page_data.insert(route, data);
                            set_ui(route, "editor", serde_json::json!(false));
                            set_ui(route, "editing", serde_json::Value::Null);
                            this.error = None;
                            this.refresh_route_data(cx);
                        }
                        Err(error) => this.error = Some(error.to_string()),
                    }
                    cx.notify();
                });
            })
            .detach();
        }));
    let mut editor = ui::card(palette)
        .gap_3()
        .child(section_title(if editing.is_some() {
            "编辑流水"
        } else {
            "记一笔"
        }))
        .child(tabs)
        .child(category_buttons)
        .child(
            div()
                .flex()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(muted("金额（元）", palette))
                        .child(Input::new(&amount)),
                )
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(muted("日期", palette))
                        .child(Input::new(&date)),
                ),
        )
        .child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(muted("备注", palette))
                .child(Input::new(&note)),
        )
        .child(
            div().flex().gap_2().child(save).child(
                Button::new("ledger-entry-cancel")
                    .label("取消")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_ui(route, "editor", serde_json::json!(false));
                        set_ui(route, "editing", serde_json::Value::Null);
                        cx.notify();
                    })),
            ),
        );
    if let Some(id) = editing {
        let store = app.store.clone();
        let date = app.date.clone();
        editor = editor.child(
            Button::new("ledger-entry-delete")
                .danger()
                .label("删除这笔流水")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let store = store.clone();
                    let date = date.clone();
                    cx.spawn(async move |this, cx| {
                        let result = cx
                            .background_spawn(async move { store.ledger_delete(id, date) })
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            match result {
                                Ok(data) => {
                                    this.page_data.insert(route, data);
                                    set_ui(route, "editor", serde_json::json!(false));
                                    this.refresh_route_data(cx);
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
    editor
}

fn render_budget_editor(
    route: Route,
    app: &mut ReinApp,
    budget: i64,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> gpui_kit::Div {
    let default = if budget > 0 {
        cents(budget)
    } else {
        String::new()
    };
    let input =
        text_input_with_default(app, route, "budget", "月度预算（元）", &default, window, cx);
    let store = app.store.clone();
    let date = app.date.clone();
    ui::card(app.palette)
        .gap_3()
        .child(section_title("设置月度预算"))
        .child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(muted("预算（元）", app.palette))
                .child(Input::new(&input)),
        )
        .child(
            div()
                .flex()
                .gap_2()
                .child(
                    Button::new("ledger-budget-save")
                        .primary()
                        .label("保存预算")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let cents = (input_text(&input, cx).parse::<f64>().unwrap_or(0.0)
                                * 100.0)
                                .round() as i64;
                            let store = store.clone();
                            let date = date.clone();
                            cx.spawn(async move |this, cx| {
                                let result = cx
                                    .background_spawn(async move {
                                        store.ledger_set_budget(cents, date)
                                    })
                                    .await;
                                let _ = this.update(cx, |this, cx| {
                                    match result {
                                        Ok(data) => {
                                            this.page_data.insert(route, data);
                                            set_ui(
                                                route,
                                                "budget_editor",
                                                serde_json::json!(false),
                                            );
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
                    Button::new("ledger-budget-cancel")
                        .label("取消")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            set_ui(route, "budget_editor", serde_json::json!(false));
                            cx.notify();
                        })),
                ),
        )
}

fn shift_month(app: &mut ReinApp, route: Route, delta: i64, cx: &mut Context<ReinApp>) {
    let current = ui_text(route, "month");
    let data = page_value(app, route);
    let month = if current.is_empty() {
        data["month"].as_str().unwrap_or("").to_string()
    } else {
        current
    };
    let Ok(date) = chrono::NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d") else {
        return;
    };
    let next = if delta > 0 {
        date.checked_add_months(chrono::Months::new(delta as u32))
    } else if delta < 0 {
        date.checked_sub_months(chrono::Months::new((-delta) as u32))
    } else {
        Some(date)
    };
    let Some(next) = next else {
        return;
    };
    let next = next.format("%Y-%m").to_string();
    if delta > 0 && next.as_str() > app.date.get(..7).unwrap_or("") {
        return;
    }
    set_ui(route, "month", serde_json::Value::String(next));
    let _ = app;
    cx.notify();
}

fn metric_cell(
    label: &str,
    value: i64,
    color: u32,
    palette: crate::theme::ReinPalette,
) -> gpui_kit::Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .child(muted(label, palette))
        .child(
            div()
                .flex()
                .items_baseline()
                .gap_1()
                .child(
                    div()
                        .text_size(px(20.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .text_color(rgb(color))
                        .child(cents(value)),
                )
                .child(muted("元", palette)),
        )
}

fn month_label(month: &str) -> String {
    let mut parts = month.split('-');
    let year = parts.next().unwrap_or("");
    let month = parts.next().unwrap_or("1");
    format!("{year}年{month}月")
}

fn cents(value: i64) -> String {
    let sign = if value < 0 { "-" } else { "" };
    let value = value.abs();
    let integer = value / 100;
    let fraction = value % 100;
    if fraction == 0 {
        format!("{sign}{integer}")
    } else if fraction % 10 == 0 {
        format!("{sign}{integer}.{}", fraction / 10)
    } else {
        format!("{sign}{integer}.{fraction:02}")
    }
}

fn categories() -> [(&'static str, &'static str, IconName); 13] {
    [
        ("food", "餐饮", IconName::Utensils),
        ("transport", "交通", IconName::Car),
        ("shopping", "购物", IconName::ShoppingBag),
        ("entertainment", "娱乐", IconName::Gamepad2),
        ("housing", "居住", IconName::House),
        ("medical", "医疗", IconName::HeartPulse),
        ("education", "教育", IconName::GraduationCap),
        ("bills", "通讯缴费", IconName::Receipt),
        ("travel", "旅行", IconName::Plane),
        ("salary", "工资", IconName::Wallet),
        ("bonus", "奖金", IconName::Gift),
        ("refund", "退款", IconName::RotateCcw),
        ("other", "其他", IconName::Ellipsis),
    ]
}

fn category_label(key: &str) -> (&'static str, IconName) {
    categories()
        .into_iter()
        .find(|(candidate, _, _)| *candidate == key)
        .map(|(_, label, icon)| (label, icon))
        .unwrap_or(("其他", IconName::Ellipsis))
}

fn category_color(key: &str, palette: crate::theme::ReinPalette) -> u32 {
    match key {
        "salary" | "bonus" | "refund" => palette.success,
        "food" => palette.nutrition,
        "transport" | "travel" => palette.campus,
        "education" => palette.primary,
        _ => palette.ledger,
    }
}
