use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use chrono::Timelike;

use gpui_base::{h_flex, v_flex};
use gpui_component::{
    Disableable as _, Icon, Selectable as _, Sizable as _,
    button::{Button, ButtonVariants as _, Toggle},
    input::{Input, InputEvent, InputState},
    scroll::ScrollableElement as _,
};
use gpui_kit::assets::IconName;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Div, ElementId, Entity, Global,
    InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Window, div, px, relative, rgb,
};
use rein_lib::error::Result;
use rein_lib::native::{NativeStore, Todo};

use crate::app::ReinApp;
use crate::route::Route;
use crate::theme::ReinPalette;
use crate::ui;

const HOME_ROUTES: [Route; 8] = [
    Route::Home,
    Route::Nutrition,
    Route::NutritionAdjust,
    Route::NutritionFoods,
    Route::NutritionRecipes,
    Route::Todos,
    Route::Program,
    Route::ProgramWrapup,
];

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum HomeView {
    #[default]
    Bento,
    Spine,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum TodoView {
    #[default]
    Canvas,
    Week,
    List,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum CompareView {
    #[default]
    Matrix,
    Load,
}

#[derive(Clone, Debug, Default)]
struct FoodFilter {
    kcal_min: Option<f64>,
    kcal_max: Option<f64>,
    protein_min: Option<f64>,
    carb_max: Option<f64>,
    fat_max: Option<f64>,
    sodium_max: Option<f64>,
}

impl FoodFilter {
    fn count(&self) -> usize {
        [
            self.kcal_min,
            self.kcal_max,
            self.protein_min,
            self.carb_max,
            self.fat_max,
            self.sodium_max,
        ]
        .iter()
        .filter(|value| value.is_some())
        .count()
    }

    fn matches(&self, food: &serde_json::Value) -> bool {
        let value = |key: &str| food[key].as_f64().unwrap_or(0.0);
        self.kcal_min.is_none_or(|min| value("kcal") >= min)
            && self.kcal_max.is_none_or(|max| value("kcal") <= max)
            && self.protein_min.is_none_or(|min| value("protein") >= min)
            && self.carb_max.is_none_or(|max| value("carb") <= max)
            && self.fat_max.is_none_or(|max| value("fat") <= max)
            && self.sodium_max.is_none_or(|max| value("sodiumMg") <= max)
    }
}

#[derive(Clone, Debug, Default)]
struct ProgramSetup {
    initialized: bool,
    training_days: i64,
    equipment: String,
    start_mode: String,
    first_course_id: Option<String>,
    slots: Vec<String>,
    restrictions: Vec<String>,
}

#[derive(Default)]
struct HomeUi {
    home_view: HomeView,
    home_view_initialized: bool,
    todo_view: TodoView,
    compare_view: CompareView,
    todo_day_offset: i64,
    selected_todo: Option<i64>,
    todo_editor_open: bool,
    weight_dismissed: bool,
    metrics_expanded: bool,
    body_record_open: bool,
    quick_add_open: bool,
    food_category: Option<String>,
    food_sort: String,
    food_filter: FoodFilter,
    food_filter_open: bool,
    food_expanded: bool,
    selected_food: Option<i64>,
    record_food: Option<i64>,
    record_open: bool,
    recipe_filter: String,
    selected_recipe: Option<String>,
    menu_meals_count: i64,
    menu_preview: Option<serde_json::Value>,
    menu_open: bool,
    target_proposal: Option<serde_json::Value>,
    program_setup: ProgramSetup,
    program_drafts: Option<serde_json::Value>,
    selected_tier: String,
    program_strip_open: bool,
    program_adjust_open: bool,
    program_confirm_open: bool,
    program_shopping_open: bool,
    program_evidence_open: bool,
    program_review_open: bool,
    delete_armed: bool,
    wrapup_id: Option<i64>,
    navigate_after_write: Option<Route>,
    inputs: BTreeMap<String, Entity<InputState>>,
    values: BTreeMap<String, String>,
    numbers: BTreeMap<String, f64>,
    busy: BTreeSet<String>,
    subscriptions: Vec<Subscription>,
}

impl Global for HomeUi {}

fn f(value: &serde_json::Value, key: &str) -> f64 {
    value
        .get(key)
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0)
}

fn s<'a>(value: &'a serde_json::Value, key: &str) -> &'a str {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
}

fn i(value: &serde_json::Value, key: &str) -> i64 {
    value
        .get(key)
        .and_then(serde_json::Value::as_i64)
        .or_else(|| {
            value
                .get(key)
                .and_then(serde_json::Value::as_f64)
                .map(|number| number.round() as i64)
        })
        .unwrap_or(0)
}

pub(crate) fn open_meal_quick_add(cx: &mut Context<ReinApp>) {
    if !cx.has_global::<HomeUi>() {
        let mut ui = HomeUi::default();
        ui.food_sort = "default".into();
        ui.recipe_filter = "all".into();
        ui.menu_meals_count = 4;
        ui.selected_tier = "balanced".into();
        cx.set_global(ui);
    }
    cx.global_mut::<HomeUi>().quick_add_open = true;
    cx.notify();
}

pub fn render(
    route: Route,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    if !cx.has_global::<HomeUi>() {
        let mut ui = HomeUi::default();
        ui.food_sort = "default".into();
        ui.recipe_filter = "all".into();
        ui.menu_meals_count = 4;
        ui.selected_tier = "balanced".into();
        cx.set_global(ui);
    }
    if !cx.global::<HomeUi>().home_view_initialized {
        let view = app.shell_state["homeView"].as_str().unwrap_or("bento");
        cx.global_mut::<HomeUi>().home_view = if view == "spine" {
            HomeView::Spine
        } else {
            HomeView::Bento
        };
        cx.global_mut::<HomeUi>().home_view_initialized = true;
    }
    if !app.page_data.contains_key(&route) {
        app.load_route_data(cx);
        if app.error.is_none() {
            return loading_page(route, app.palette).into_any_element();
        }
        return error_card(
            &format!("{}读取失败", route.title()),
            app.error.as_deref().unwrap_or("请稍后重试"),
            app.palette,
            cx,
        )
        .into_any_element();
    }
    let data = app
        .page_data
        .get(&route)
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    initialize_ui(&data, cx);
    let page = match route {
        Route::Home => render_home(&data, app, window, cx),
        Route::Nutrition => render_nutrition(&data, app, window, cx).into_any_element(),
        Route::NutritionAdjust => render_adjust(&data, app, window, cx).into_any_element(),
        Route::NutritionFoods => render_foods(&data, app, window, cx).into_any_element(),
        Route::NutritionRecipes => render_recipes(&data, app, window, cx).into_any_element(),
        Route::Todos => render_todos(&data, app, window, cx).into_any_element(),
        Route::Program => render_program(&data, app, window, cx).into_any_element(),
        Route::ProgramWrapup => render_wrapup(&data, app, window, cx).into_any_element(),
        _ => unreachable!("home render only owns the eight home-domain routes"),
    };
    let mut root = v_flex().w_full().gap_6().child(page);
    if !cx.global::<HomeUi>().busy.is_empty() {
        root = root.child(
            h_flex()
                .items_center()
                .gap_2()
                .child(
                    Icon::new(IconName::RefreshCw)
                        .small()
                        .text_color(rgb(app.palette.primary)),
                )
                .child(subtitle("正在处理并刷新数据…", app.palette)),
        );
    }
    if let Some(error) = app.error.clone() {
        root = root.child(error_card("读取失败", &error, app.palette, cx));
    }
    root.into_any_element()
}

fn loading_page(route: Route, palette: ReinPalette) -> Div {
    ui::card(palette).child(ui::empty_state(
        route.icon(),
        &format!("正在读取{}", route.title()),
        "正在从 Rein 本地数据库加载真实数据。",
        palette,
    ))
}

fn error_card(title: &str, message: &str, palette: ReinPalette, cx: &mut Context<ReinApp>) -> Div {
    ui::card(palette)
        .border_color(rgb(palette.danger).alpha(0.35))
        .child(
            h_flex()
                .items_center()
                .gap_3()
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .text_color(rgb(palette.danger))
                                .child(title.to_string()),
                        )
                        .child(
                            div()
                                .text_size(px(13.))
                                .text_color(rgb(palette.muted_foreground))
                                .child(message.to_string()),
                        ),
                )
                .child(
                    Button::new("retry-home-data")
                        .small()
                        .label("重试")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.error = None;
                            this.reload_home_route(cx);
                            this.load_today(cx);
                        })),
                ),
        )
}

fn initialize_ui(data: &serde_json::Value, cx: &mut Context<ReinApp>) {
    if !data["profile"].is_object() || cx.global::<HomeUi>().program_setup.initialized {
        return;
    }
    let profile = &data["profile"];
    let mut setup = ProgramSetup {
        initialized: true,
        training_days: profile["trainingDaysPerWeek"].as_i64().unwrap_or(4),
        equipment: profile["equipment"].as_str().unwrap_or("gym").to_string(),
        start_mode: "next".into(),
        first_course_id: None,
        slots: profile["preferredTimeSlots"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        restrictions: profile["dietRestrictions"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
    };
    if setup.equipment.is_empty() {
        setup.equipment = "gym".into();
    }
    cx.global_mut::<HomeUi>().program_setup = setup;
}

fn text_value(cx: &Context<ReinApp>, key: &str) -> String {
    cx.global::<HomeUi>()
        .values
        .get(key)
        .cloned()
        .unwrap_or_default()
}

fn number_value(cx: &Context<ReinApp>, key: &str, fallback: f64) -> f64 {
    cx.global::<HomeUi>()
        .numbers
        .get(key)
        .copied()
        .unwrap_or(fallback)
}

fn set_number(
    key: &str,
    value: f64,
    min: f64,
    max: f64,
    step: f64,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) {
    let decimals = if step < 1.0 { 1usize } else { 0usize };
    let factor = 10_f64.powi(decimals as i32);
    let value = ((value.clamp(min, max) * factor).round() / factor).clamp(min, max);
    let input = cx.global::<HomeUi>().inputs.get(key).cloned();
    if let Some(input) = input {
        input.update(cx, |input, cx| {
            input.set_value(format_number(value, decimals), window, cx)
        });
    }
    cx.global_mut::<HomeUi>()
        .numbers
        .insert(key.to_string(), value);
    cx.notify();
}

fn input_control(
    key: impl Into<String>,
    placeholder: &str,
    initial: &str,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Entity<InputState> {
    let key = key.into();
    if let Some(input) = cx.global::<HomeUi>().inputs.get(&key).cloned() {
        return input;
    }
    let value = if initial.is_empty() {
        text_value(cx, &key)
    } else {
        initial.to_string()
    };
    let input = cx.new(|cx| {
        InputState::new(window, cx)
            .placeholder(placeholder.to_string())
            .default_value(value)
    });
    let subscription_key = key.clone();
    let subscription = cx.subscribe_in(
        &input,
        window,
        move |this, state, event: &InputEvent, window, cx| {
            if matches!(event, InputEvent::Change) {
                let value = state.read(cx).value().to_string();
                cx.global_mut::<HomeUi>()
                    .values
                    .insert(subscription_key.clone(), value);
                cx.notify();
            } else if matches!(event, InputEvent::PressEnter { .. })
                && subscription_key == "todo.new.title"
            {
                this.home_create_todo(window, cx);
            }
        },
    );
    cx.global_mut::<HomeUi>()
        .inputs
        .insert(key.to_string(), input.clone());
    cx.global_mut::<HomeUi>().subscriptions.push(subscription);
    input
}

fn format_number(value: f64, decimals: usize) -> String {
    if decimals == 0 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}")
    }
}

fn choice_button(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    selected: bool,
    on_click: impl Fn(&gpui_kit::ClickEvent, &mut Window, &mut App) + 'static,
) -> Button {
    Button::new(id)
        .small()
        .ghost()
        .selected(selected)
        .label(label)
        .on_click(on_click)
}

fn stepper(
    key: impl Into<String>,
    label: &str,
    value: f64,
    unit: &str,
    min: f64,
    max: f64,
    step: f64,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let key = key.into();
    let value = number_value(cx, &key, value);
    let decimals = if step < 1.0 { 1usize } else { 0usize };
    let minus_key = key.clone();
    let plus_key = key.clone();
    h_flex()
        .w_full()
        .items_center()
        .gap_3()
        .py_2()
        .child(div().flex_1().text_size(px(14.)).child(label.to_string()))
        .child(
            Button::new(format!("{key}-minus"))
                .small()
                .ghost()
                .label("−")
                .on_click(cx.listener(move |_, _, window, cx| {
                    set_number(&minus_key, value - step, min, max, step, window, cx)
                })),
        )
        .child(
            div()
                .w(px(72.))
                .text_center()
                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                .child(format!("{} {unit}", format_number(value, decimals))),
        )
        .child(
            Button::new(format!("{key}-plus"))
                .small()
                .ghost()
                .label("+")
                .on_click(cx.listener(move |_, _, window, cx| {
                    set_number(&plus_key, value + step, min, max, step, window, cx)
                })),
        )
}

fn section_title(title: &str, palette: ReinPalette) -> Div {
    h_flex()
        .items_center()
        .justify_between()
        .child(
            div()
                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                .text_size(px(16.))
                .text_color(rgb(palette.foreground))
                .child(title.to_string()),
        )
        .child(div().w(px(1.)))
}

fn subtitle(text: impl Into<String>, palette: ReinPalette) -> Div {
    div()
        .text_size(px(12.))
        .text_color(rgb(palette.muted_foreground))
        .child(text.into())
}

fn tag(text: impl Into<String>, palette: ReinPalette, color: u32) -> Div {
    h_flex()
        .items_center()
        .px_2()
        .py_1()
        .rounded_full()
        .bg(rgb(color).alpha(0.12))
        .text_color(rgb(color))
        .text_size(px(11.))
        .child(text.into())
}

fn stat(label: &str, value: impl Into<String>, unit: &str, palette: ReinPalette) -> Div {
    v_flex()
        .flex_1()
        .min_w_0()
        .gap_1()
        .child(subtitle(label, palette))
        .child(
            h_flex()
                .items_baseline()
                .gap_1()
                .child(
                    div()
                        .text_size(px(20.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .child(value.into()),
                )
                .child(
                    div()
                        .text_size(px(11.))
                        .text_color(rgb(palette.subtle_foreground))
                        .child(unit.to_string()),
                ),
        )
}

fn info_row(label: &str, value: String, palette: ReinPalette) -> Div {
    h_flex()
        .w_full()
        .items_center()
        .justify_between()
        .gap_4()
        .py_2()
        .child(
            div()
                .text_color(rgb(palette.muted_foreground))
                .child(label.to_string()),
        )
        .child(div().font_weight(gpui_kit::FontWeight::MEDIUM).child(value))
}

fn progress_bar(ratio: f64, color: u32, palette: ReinPalette) -> Div {
    ui::progress(ratio as f32, color, palette)
}

fn empty_card(icon: IconName, title: &str, hint: &str, palette: ReinPalette) -> Div {
    ui::card(palette).child(ui::empty_state(icon, title, hint, palette))
}

fn page_header(
    route: Route,
    subtitle_text: &str,
    app: &mut ReinApp,
    cx: &mut Context<ReinApp>,
    action: Option<AnyElement>,
) -> Div {
    let back: Option<AnyElement> = if route.back() {
        Some(
            Button::new(format!("{}-back", route.path()))
                .ghost()
                .small()
                .icon(IconName::ChevronLeft)
                .label("返回")
                .on_click(cx.listener(move |this, _, _, cx| this.back(cx)))
                .into_any_element(),
        )
    } else {
        None
    };
    ui::page_header(route, subtitle_text, app.palette, back, action)
}

fn render_home(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let view = cx.global::<HomeUi>().home_view;
    let action = h_flex()
        .gap_1()
        .child(choice_button(
            "home-bento",
            "便当总览",
            view == HomeView::Bento,
            cx.listener(move |this, _, _, cx| {
                cx.global_mut::<HomeUi>().home_view = HomeView::Bento;
                if let Err(error) = this.store.native_set_home_view("bento") {
                    this.error = Some(error.to_string());
                }
                cx.notify();
            }),
        ))
        .child(choice_button(
            "home-spine",
            "一日脊柱",
            view == HomeView::Spine,
            cx.listener(move |this, _, _, cx| {
                cx.global_mut::<HomeUi>().home_view = HomeView::Spine;
                if let Err(error) = this.store.native_set_home_view("spine") {
                    this.error = Some(error.to_string());
                }
                cx.notify();
            }),
        ))
        .into_any_element();
    let mut page = v_flex().w_full().gap_6().child(ui::page_header(
        Route::Home,
        &ui::format_date(s(data, "date")),
        app.palette,
        None,
        Some(action),
    ));
    page = page.child(match view {
        HomeView::Bento => render_bento(data, app, window, cx),
        HomeView::Spine => render_spine(data, app, cx),
    });
    if !cx.global::<HomeUi>().weight_dismissed {
        if let Some(reason) = data["home"]["weightAlert"]["reason"].as_str() {
            page = page.child(
                ui::card(app.palette)
                    .bg(rgb(app.palette.danger).alpha(0.08))
                    .child(
                        h_flex()
                            .items_center()
                            .gap_3()
                            .child(div().flex_1().child(reason.to_string()))
                            .child(
                                Button::new("weight-review")
                                    .small()
                                    .primary()
                                    .label("去复盘")
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.navigate(Route::Program, cx);
                                    })),
                            )
                            .child(
                                Button::new("weight-dismiss")
                                    .small()
                                    .label("知道了")
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        cx.global_mut::<HomeUi>().weight_dismissed = true;
                                        cx.notify();
                                    })),
                            ),
                    ),
            );
        }
    }
    if cx.global::<HomeUi>().quick_add_open {
        page = page.child(render_meal_form(data, app, window, cx));
    }
    page.into_any_element()
}

fn render_bento(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let mut page = v_flex().w_full().gap_3();
    let top = h_flex()
        .w_full()
        .items_stretch()
        .gap_3()
        .child(energy_card(data, app.palette, cx).flex_1())
        .child(home_todo_card(data, app, window, cx).flex_1())
        .child(
            v_flex()
                .flex_1()
                .gap_3()
                .child(focus_card(data, app.palette, cx))
                .child(ai_card(app.palette, cx)),
        );
    page = page.child(top);
    page = page.child(home_program_card(data, app, cx));
    let mut quick = h_flex().w_full().items_stretch().gap_3();
    for (id, label, icon, route) in [
        ("qa-food", "记饮食", IconName::Camera, Route::NutritionFoods),
        ("qa-workout", "记运动", IconName::Dumbbell, Route::Sports),
        ("qa-focus", "专注", IconName::Timer, Route::Focus),
        ("qa-ai", "问 AI", IconName::Sparkles, Route::Ai),
    ] {
        quick = quick.child(
            ui::card(app.palette)
                .id(id)
                .flex_1()
                .items_center()
                .justify_center()
                .gap_2()
                .child(Icon::new(icon).text_color(rgb(app.palette.primary)))
                .child(
                    div()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child(label),
                )
                .on_click(cx.listener(move |this, _, _, cx| this.navigate(route, cx))),
        );
    }
    page = page.child(quick);
    page = page.child(
        h_flex()
            .w_full()
            .items_stretch()
            .gap_3()
            .child(ledger_card(data, app.palette, cx).flex_1())
            .child(workout_card(data, app.palette, cx).flex_1()),
    );
    page.child(diet_card(data, app, window, cx))
}

fn home_program_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    cx: &mut Context<ReinApp>,
) -> Div {
    let program = &data["activeProgram"];
    if program.is_null() {
        return div();
    }
    let status = &program["programStatus"];
    let ended = status["ended"].as_bool() == Some(true);
    let program_id = program["id"].as_i64().unwrap_or(0);
    let today = &program["today"];
    let today_text = if ended {
        "本期已结束 · 生成成绩单".to_string()
    } else if status["upcoming"].as_bool() == Some(true) {
        format!("{} 开跑", status["startDate"].as_str().unwrap_or(""))
    } else if today["rest"].as_bool() == Some(true) {
        "今天休息".to_string()
    } else {
        format!(
            "今天 {} · {} 分钟",
            today["courseName"].as_str().unwrap_or("训练"),
            today["courseDurationMin"].as_i64().unwrap_or(45)
        )
    };
    ui::card(app.palette).child(
        h_flex()
            .items_center()
            .gap_3()
            .child(
                div()
                    .w(px(38.))
                    .h(px(38.))
                    .rounded_full()
                    .bg(rgb(app.palette.primary).alpha(0.12))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(Icon::new(IconName::Target).text_color(rgb(app.palette.primary))),
            )
            .child(
                v_flex()
                    .flex_1()
                    .gap_1()
                    .child(
                        h_flex()
                            .items_baseline()
                            .gap_2()
                            .child(
                                div()
                                    .text_size(px(19.))
                                    .font_weight(gpui_kit::FontWeight::BOLD)
                                    .child(format!("第 {} 周", status["week"])),
                            )
                            .child(subtitle(format!("共 {} 周", status["weeks"]), app.palette))
                            .child(tag(
                                goal_label(s(program, "goal")),
                                app.palette,
                                app.palette.primary,
                            ))
                            .child(tag(
                                format!("档位 · {}", tier_label(s(program, "tier"))),
                                app.palette,
                                app.palette.campus,
                            )),
                    )
                    .child(subtitle(today_text, app.palette)),
            )
            .child(
                Button::new("home-program")
                    .small()
                    .ghost()
                    .icon(IconName::ChevronRight)
                    .label(if ended { "成绩单" } else { "方案" })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if ended {
                            cx.global_mut::<HomeUi>().wrapup_id = Some(program_id);
                            this.navigate(Route::ProgramWrapup, cx);
                        } else {
                            this.navigate(Route::Program, cx);
                        }
                    })),
            ),
    )
}

fn energy_card(data: &serde_json::Value, palette: ReinPalette, cx: &mut Context<ReinApp>) -> Div {
    let summary = &data["summary"];
    let intake = f(&summary["intake"], "kcal").round();
    let base = f(&summary["targets"], "kcal").round();
    let exercise = f(summary, "exerciseKcal").round();
    let ceiling = (base + exercise).max(1.0);
    let remaining = ceiling - intake;
    let ratio = intake / (ceiling / 0.7);
    let mut card = ui::card(palette).child(
        h_flex()
            .items_center()
            .justify_between()
            .child(section_title("摄入总览", palette))
            .child(
                Button::new("energy-detail")
                    .small()
                    .ghost()
                    .icon(IconName::ChevronRight)
                    .label("详情")
                    .on_click(
                        cx.listener(move |this, _, _, cx| this.navigate(Route::Nutrition, cx)),
                    ),
            ),
    );
    card = card.child(
        h_flex()
            .items_baseline()
            .gap_2()
            .child(
                div()
                    .text_size(px(38.))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .child(format!("{intake:.0}")),
            )
            .child(
                v_flex()
                    .gap_1()
                    .child(
                        div()
                            .text_color(rgb(palette.muted_foreground))
                            .child(format!("/ {ceiling:.0} 大卡")),
                    )
                    .when(exercise > 0.0, |this| {
                        this.child(subtitle(format!("运动消耗 {exercise:.0}"), palette))
                    }),
            )
            .child(
                div()
                    .ml_auto()
                    .text_color(rgb(if remaining < 0.0 {
                        palette.danger
                    } else {
                        palette.muted_foreground
                    }))
                    .child(if remaining < 0.0 {
                        format!("已超 {:.0}", -remaining)
                    } else {
                        format!("剩余可吃 {remaining:.0}")
                    }),
            ),
    );
    let mut bar = div()
        .relative()
        .w_full()
        .h(px(12.))
        .rounded_full()
        .bg(rgb(palette.surface_tertiary))
        .child(
            div()
                .absolute()
                .left_0()
                .top_0()
                .h_full()
                .w(relative(ratio.clamp(0.0, 1.0) as f32))
                .rounded_full()
                .bg(rgb(palette.nutrition)),
        )
        .child(
            div()
                .absolute()
                .left(relative(0.7f32))
                .top(px(-3.))
                .w(px(2.))
                .h(px(18.))
                .rounded_full()
                .bg(rgb(palette.foreground).alpha(0.45)),
        );
    if exercise > 0.0 {
        let left = (base / (ceiling / 0.7)).clamp(0.0, 1.0);
        let width = (exercise / (ceiling / 0.7)).clamp(0.0, 1.0 - left);
        bar = bar.child(
            div()
                .absolute()
                .left(relative(left as f32))
                .top_0()
                .h_full()
                .w(relative(width as f32))
                .bg(rgb(palette.success)),
        );
    }
    card = card.child(bar).child(
        h_flex()
            .gap_4()
            .child(subtitle("已吃", palette))
            .when(exercise > 0.0, |this| {
                this.child(subtitle("运动加回", palette))
            })
            .child(subtitle("目标线", palette)),
    );
    let mut macros = h_flex().gap_4();
    for (label, key, color) in [
        ("蛋白质", "protein", palette.sports),
        ("碳水", "carb", palette.campus),
        ("脂肪", "fat", palette.ledger),
    ] {
        let current = f(&summary["intake"], key);
        let target = f(&summary["targets"], key);
        macros = macros.child(
            v_flex()
                .flex_1()
                .gap_2()
                .child(subtitle(label, palette))
                .child(progress_bar(
                    0.7 * current / target.max(1.0),
                    color,
                    palette,
                ))
                .child(
                    h_flex()
                        .items_baseline()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(18.))
                                .font_weight(gpui_kit::FontWeight::BOLD)
                                .child(format!("{current:.0}")),
                        )
                        .child(subtitle(format!("/{target:.0} g"), palette)),
                ),
        );
    }
    card.child(
        v_flex()
            .gap_4()
            .p_3()
            .rounded_md()
            .bg(rgb(palette.surface_secondary))
            .child(macros),
    )
}

fn home_todo_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let todos: Vec<Todo> = app
        .snapshot
        .as_ref()
        .map(|snapshot| {
            sorted_todos(&snapshot.todos, s(data, "date"))
                .into_iter()
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let shown: Vec<&Todo> = todos.iter().take(6).collect();
    let open = todos.iter().filter(|todo| todo.status != "done").count();
    let mut card = ui::card(app.palette).child(
        h_flex()
            .items_center()
            .justify_between()
            .child(section_title("待办", app.palette))
            .child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new("home-todo-add")
                            .small()
                            .ghost()
                            .icon(IconName::Plus)
                            .label("添加")
                            .on_click(
                                cx.listener(move |this, _, _, cx| this.navigate(Route::Todos, cx)),
                            ),
                    )
                    .child(
                        Button::new("home-todo-all")
                            .small()
                            .label(format!("全部 {}", todos.len()))
                            .on_click(
                                cx.listener(move |this, _, _, cx| this.navigate(Route::Todos, cx)),
                            ),
                    ),
            ),
    );
    if shown.is_empty() {
        card = card.child(ui::empty_state(
            IconName::ListTodo,
            "还没有待办",
            "点右上角「+」添加一条吧",
            app.palette,
        ));
    }
    for todo in shown {
        card = card.child(todo_row(todo, app, cx));
    }
    card.child(subtitle(format!("{open} 条未完成"), app.palette))
}

fn focus_card(data: &serde_json::Value, palette: ReinPalette, cx: &mut Context<ReinApp>) -> Div {
    ui::card(palette).child(
        h_flex()
            .items_center()
            .gap_3()
            .child(
                div()
                    .w(px(40.))
                    .h(px(40.))
                    .rounded_full()
                    .bg(rgb(palette.primary).alpha(0.12))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(Icon::new(IconName::Timer).text_color(rgb(palette.primary))),
            )
            .child(
                v_flex()
                    .flex_1()
                    .gap_1()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child("番茄钟"),
                    )
                    .child(subtitle(
                        format!(
                            "今日专注 {} 分钟 · {} 个番茄",
                            data["home"]["focusMinutes"], data["home"]["focusCount"]
                        ),
                        palette,
                    )),
            )
            .child(
                Button::new("home-focus")
                    .small()
                    .ghost()
                    .icon(IconName::ChevronRight)
                    .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::Focus, cx))),
            ),
    )
}

fn ai_card(palette: ReinPalette, cx: &mut Context<ReinApp>) -> Div {
    ui::card(palette)
        .gap_3()
        .child(
            h_flex()
                .items_center()
                .gap_3()
                .child(Icon::new(IconName::Sparkles).text_color(rgb(palette.primary)))
                .child(
                    v_flex()
                        .gap_1()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .child("AI 助手"),
                        )
                        .child(subtitle("提问 · 拍照记饮食 · 生成周计划", palette)),
                ),
        )
        .child(
            Button::new("home-ai")
                .small()
                .label("问点什么…")
                .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::Ai, cx))),
        )
}

fn ledger_card(data: &serde_json::Value, palette: ReinPalette, cx: &mut Context<ReinApp>) -> Div {
    let ledger = &data["home"]["ledger"];
    ui::card(palette)
        .child(
            h_flex()
                .items_center()
                .gap_3()
                .child(Icon::new(IconName::Wallet).text_color(rgb(palette.ledger)))
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .child("记账"),
                        )
                        .child(subtitle(
                            format!(
                                "本月支出 ¥{}",
                                cents(data["home"]["ledger"]["expenseCents"].as_i64().unwrap_or(0))
                            ),
                            palette,
                        ))
                        .child(subtitle(
                            format!("预算已用 {}%", ledger["budgetPct"]),
                            palette,
                        ))
                        .child(progress_bar(
                            f(ledger, "budgetPct") / 100.0,
                            palette.ledger,
                            palette,
                        )),
                )
                .child(
                    Button::new("home-ledger")
                        .small()
                        .ghost()
                        .icon(IconName::ChevronRight)
                        .on_click(
                            cx.listener(move |this, _, _, cx| this.navigate(Route::Ledger, cx)),
                        ),
                ),
        )
        .when_some(
            data["home"]["ledger"]["categories"]
                .as_array()
                .and_then(|items| items.first()),
            |this, category| {
                this.child(subtitle(
                    format!(
                        "{} ¥{}",
                        ledger_label(s(category, "category")),
                        cents(i(category, "amountCents"))
                    ),
                    palette,
                ))
            },
        )
}

fn workout_card(data: &serde_json::Value, palette: ReinPalette, cx: &mut Context<ReinApp>) -> Div {
    ui::card(palette).child(
        h_flex()
            .items_center()
            .gap_3()
            .child(Icon::new(IconName::Dumbbell).text_color(rgb(palette.sports)))
            .child(
                v_flex()
                    .flex_1()
                    .gap_1()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child("本周运动"),
                    )
                    .child(subtitle(
                        format!(
                            "已练 {} 次 · {} 分钟",
                            data["home"]["weekWorkoutCount"], data["home"]["weekMinutes"]
                        ),
                        palette,
                    )),
            )
            .child(
                Button::new("home-sports")
                    .small()
                    .ghost()
                    .icon(IconName::ChevronRight)
                    .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::Sports, cx))),
            ),
    )
}

fn diet_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let mut chips = h_flex().flex_wrap().gap_2();
    if let Some(items) = data["home"]["mealChips"].as_array() {
        for item in items {
            let on = i(item, "count") > 0;
            chips = chips.child(
                h_flex()
                    .items_center()
                    .gap_1()
                    .px_2()
                    .py_1()
                    .rounded_full()
                    .bg(rgb(if on {
                        app.palette.surface_tertiary
                    } else {
                        app.palette.surface_secondary
                    }))
                    .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(rgb(if on {
                        app.palette.nutrition
                    } else {
                        app.palette.subtle_foreground
                    })))
                    .child(subtitle(
                        format!(
                            "{}{}",
                            s(item, "label"),
                            if on {
                                format!(" {}", i(item, "kcal"))
                            } else {
                                String::new()
                            }
                        ),
                        app.palette,
                    )),
            );
        }
    }
    ui::card(app.palette).child(
        h_flex()
            .items_center()
            .gap_4()
            .child(Icon::new(IconName::Utensils).text_color(rgb(app.palette.nutrition)))
            .child(
                v_flex()
                    .flex_1()
                    .gap_2()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child("今日饮食"),
                    )
                    .child(subtitle(
                        format!(
                            "已记 {} 笔 · {} / {} kcal",
                            data["meals"].as_array().map_or(0, Vec::len),
                            data["home"]["todayKcal"],
                            data["summary"]["targets"]["kcal"]
                        ),
                        app.palette,
                    ))
                    .child(chips),
            )
            .child(
                Button::new("home-diet-add")
                    .small()
                    .primary()
                    .icon(IconName::Plus)
                    .label("记一笔")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().quick_add_open = true;
                        cx.notify();
                    })),
            ),
    )
}

fn render_spine(data: &serde_json::Value, app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let now = chrono::Local::now().hour() as i64 * 60 + chrono::Local::now().minute() as i64;
    let events = data["home"]["events"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut spine = v_flex().w_full().max_w(px(900.)).mx_auto().gap_3().pb_10();
    if events.is_empty() {
        return spine.child(empty_card(
            IconName::Activity,
            "今天还没有记录",
            "从记一笔饮食或待办开始吧",
            app.palette,
        ));
    }
    let mut inserted_now = false;
    for event in events {
        let minute = event["min"].as_i64();
        if !inserted_now && minute.is_some_and(|minute| minute > now) {
            spine = spine.child(now_row(now, app.palette));
            inserted_now = true;
        }
        let done = event["done"].as_bool() == Some(true);
        let planned = !done && minute.is_some_and(|minute| minute > now);
        let color = match s(&event, "color") {
            "sports" => app.palette.sports,
            "nutrition" => app.palette.nutrition,
            "ledger" => app.palette.ledger,
            "success" => app.palette.success,
            _ => app.palette.primary,
        };
        let icon = match s(&event, "icon") {
            "scale" => IconName::Scale,
            "meal" => IconName::Utensils,
            "workout" => IconName::Dumbbell,
            "timer" => IconName::Timer,
            "ledger" => IconName::Wallet,
            _ => IconName::ListTodo,
        };
        spine = spine.child(
            h_flex()
                .w_full()
                .items_center()
                .gap_4()
                .child(
                    div()
                        .w(px(54.))
                        .text_right()
                        .text_size(px(12.))
                        .text_color(rgb(app.palette.subtle_foreground))
                        .child(minute.map(minute_text).unwrap_or_else(|| "—".into())),
                )
                .child(
                    div()
                        .w(px(10.))
                        .h(px(10.))
                        .rounded_full()
                        .border_2()
                        .border_color(rgb(color))
                        .bg(rgb(app.palette.background)),
                )
                .child(
                    ui::card(app.palette)
                        .flex_1()
                        .flex_row()
                        .items_center()
                        .gap_3()
                        .when(planned, |this| this.border_dashed())
                        .child(
                            div()
                                .w(px(34.))
                                .h(px(34.))
                                .rounded_full()
                                .bg(rgb(color).alpha(0.12))
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(Icon::new(icon).text_color(rgb(color))),
                        )
                        .child(
                            v_flex()
                                .flex_1()
                                .gap_1()
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .text_color(rgb(if done {
                                            app.palette.subtle_foreground
                                        } else {
                                            app.palette.foreground
                                        }))
                                        .child(s(&event, "label").to_string()),
                                )
                                .child(subtitle(s(&event, "sub"), app.palette)),
                        )
                        .when_some(event["value"].as_str(), |this, value| {
                            this.child(
                                div()
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(value.to_string()),
                            )
                        })
                        .when_some(
                            event["source"]
                                .as_str()
                                .filter(|source| *source == "health_connect"),
                            |this, _| this.child(tag("手机同步", app.palette, app.palette.campus)),
                        ),
                ),
        );
    }
    if !inserted_now {
        spine = spine.child(now_row(now, app.palette));
    }
    spine
}

fn now_row(now: i64, palette: ReinPalette) -> Div {
    h_flex()
        .w_full()
        .items_center()
        .gap_4()
        .child(
            div()
                .w(px(54.))
                .text_right()
                .text_size(px(11.))
                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                .text_color(rgb(palette.primary))
                .child(format!("现在\n{}", minute_text(now))),
        )
        .child(
            div()
                .w(px(10.))
                .h(px(10.))
                .rounded_full()
                .bg(rgb(palette.primary)),
        )
        .child(subtitle("正在发生的这一刻", palette))
}

fn minute_text(minutes: i64) -> String {
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

fn sorted_todos<'a>(todos: &'a [Todo], today: &str) -> Vec<&'a Todo> {
    let mut todos: Vec<&Todo> = todos.iter().collect();
    todos.sort_by(|a, b| {
        let bucket = |todo: &Todo| match todo.date.as_deref() {
            None => 0,
            Some(date) if date < today => 1,
            Some(date) if date == today => 2,
            _ => 3,
        };
        (a.status == "done")
            .cmp(&(b.status == "done"))
            .then_with(|| bucket(a).cmp(&bucket(b)))
            .then_with(|| a.date.cmp(&b.date))
            .then_with(|| a.start_min.is_some().cmp(&b.start_min.is_some()))
            .then_with(|| a.start_min.cmp(&b.start_min))
            .then_with(|| b.priority.cmp(&a.priority))
            .then_with(|| a.id.cmp(&b.id))
    });
    todos
}

fn todo_row(todo: &Todo, app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let done = todo.status == "done";
    let read_only = todo.course_session_id.is_some();
    let id = todo.id;
    h_flex()
        .w_full()
        .items_center()
        .gap_3()
        .py_2()
        .child(
            Toggle::new(format!("todo-{id}"))
                .icon(IconName::Check)
                .checked(done)
                .disabled(read_only || app.busy_todo.is_some())
                .on_click(cx.listener(move |this, checked: &bool, _, cx| {
                    this.home_set_todo_done(id, *checked, cx)
                })),
        )
        .child(
            v_flex()
                .flex_1()
                .gap_1()
                .child(
                    div()
                        .text_color(rgb(if done || read_only {
                            app.palette.muted_foreground
                        } else {
                            app.palette.foreground
                        }))
                        .child(todo.title.clone()),
                )
                .child(
                    h_flex()
                        .flex_wrap()
                        .gap_2()
                        .child(subtitle(todo_category_label(&todo.category), app.palette))
                        .when_some(todo.start_min, |this, minutes| {
                            this.child(subtitle(minute_text(minutes), app.palette))
                        })
                        .when_some(todo.duration_min, |this, minutes| {
                            this.child(subtitle(format!("{minutes} 分钟"), app.palette))
                        })
                        .when(todo.priority > 0, |this| {
                            this.child(tag(
                                priority_label(todo.priority),
                                app.palette,
                                app.palette.warning,
                            ))
                        })
                        .when(read_only, |this| {
                            this.child(tag("课表自动完成", app.palette, app.palette.campus))
                        }),
                ),
        )
}

fn priority_label(priority: i64) -> &'static str {
    match priority {
        3 => "重要且紧急",
        2 => "紧急不重要",
        1 => "重要不紧急",
        _ => "普通",
    }
}

fn todo_category_label(category: &str) -> &'static str {
    match category {
        "workout" => "运动",
        "health" => "健康",
        "study" => "学习",
        "work" => "工作",
        "class" => "课程",
        _ => "日常",
    }
}

fn cents(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.abs();
    let fraction = abs % 100;
    if fraction == 0 {
        format!("{sign}{}", abs / 100)
    } else if fraction % 10 == 0 {
        format!("{sign}{}.{}", abs / 100, fraction / 10)
    } else {
        format!("{sign}{}.{fraction:02}", abs / 100)
    }
}

fn ledger_label(category: &str) -> &'static str {
    match category {
        "food" => "餐饮",
        "transport" => "交通",
        "shopping" => "购物",
        "entertainment" => "娱乐",
        "housing" => "居住",
        "medical" => "医疗",
        "education" => "教育",
        "bills" => "通讯缴费",
        "travel" => "旅行",
        "salary" => "工资",
        "bonus" => "奖金",
        "refund" => "退款",
        _ => "其他",
    }
}

// NUTRITION

fn render_nutrition(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let mut page = v_flex().w_full().gap_6().child(page_header(
        Route::Nutrition,
        "能量 · 宏量与微量元素详解",
        app,
        cx,
        None,
    ));
    let mut quick = h_flex()
        .w_full()
        .items_stretch()
        .gap_2()
        .p_3()
        .rounded_lg()
        .bg(rgb(app.palette.surface_secondary));
    for (id, label, icon) in [
        ("nutrition-log", "记饮食", IconName::Camera),
        ("nutrition-target", "改目标", IconName::SlidersHorizontal),
        ("nutrition-ai", "AI 助手", IconName::Sparkles),
    ] {
        let route = match id {
            "nutrition-target" => Some(Route::NutritionAdjust),
            "nutrition-ai" => Some(Route::Ai),
            _ => None,
        };
        let mut tile = ui::card(app.palette)
            .id(format!("nutrition-tile-{id}"))
            .flex_1()
            .items_center()
            .justify_center()
            .gap_2()
            .child(Icon::new(icon).text_color(rgb(app.palette.primary)))
            .child(
                div()
                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                    .child(label),
            );
        tile = match route {
            Some(route) => {
                tile.on_click(cx.listener(move |this, _, _, cx| this.navigate(route, cx)))
            }
            None => tile.on_click(cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().quick_add_open = true;
                cx.notify();
            })),
        };
        quick = quick.child(tile);
    }
    page = page.child(quick).child(energy_card(data, app.palette, cx));
    page = page.child(program_menu_card(data, app, window, cx));
    let checks = &data["checks"];
    let mut check_chips = h_flex().w_full().flex_wrap().gap_2().mt_4();
    if let Some(items) = checks["items"].as_array() {
        for item in items {
            let done = item["done"].as_bool() == Some(true);
            check_chips = check_chips.child(
                h_flex()
                    .items_center()
                    .gap_1()
                    .px_3()
                    .py_1()
                    .rounded_full()
                    .bg(rgb(if done {
                        app.palette.success
                    } else {
                        app.palette.surface_secondary
                    })
                    .alpha(if done { 0.14 } else { 1.0 }))
                    .child(
                        div()
                            .w(px(14.))
                            .text_color(rgb(if done {
                                app.palette.success
                            } else {
                                app.palette.subtle_foreground
                            }))
                            .child(if done { "✓" } else { "" }),
                    )
                    .child(subtitle(s(item, "label"), app.palette)),
            );
        }
    }
    page = page.child(
        ui::section_card("今日建议打卡", app.palette)
            .child(subtitle("六大类食物 · 尽量每日覆盖", app.palette))
            .child(
                h_flex()
                    .items_center()
                    .justify_between()
                    .child(subtitle("按食物类别判断当天吃没吃过", app.palette))
                    .child(
                        div()
                            .text_size(px(22.))
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(format!("{}/{}", checks["done"], checks["total"])),
                    ),
            )
            .child(check_chips),
    );
    let mut micros = ui::section_card("微量元素", app.palette).child(subtitle(
        "对照《中国居民膳食营养素参考摄入量》（DRI）",
        app.palette,
    ));
    if let Some(items) = data["micros"].as_array() {
        for item in items {
            let over = item["over"].as_bool() == Some(true);
            micros = micros.child(
                v_flex()
                    .w_full()
                    .gap_2()
                    .py_3()
                    .child(
                        h_flex()
                            .items_center()
                            .justify_between()
                            .child(
                                h_flex()
                                    .items_center()
                                    .gap_2()
                                    .child(
                                        div()
                                            .font_weight(gpui_kit::FontWeight::MEDIUM)
                                            .child(s(item, "label").to_string()),
                                    )
                                    .when(item["isLimit"].as_bool() == Some(true), |this| {
                                        this.child(tag("上限", app.palette, app.palette.warning))
                                    }),
                            )
                            .child(
                                h_flex()
                                    .items_baseline()
                                    .gap_1()
                                    .child(
                                        div()
                                            .text_size(px(16.))
                                            .font_weight(gpui_kit::FontWeight::BOLD)
                                            .text_color(rgb(if over {
                                                app.palette.danger
                                            } else {
                                                app.palette.foreground
                                            }))
                                            .child(format_number(f(item, "value"), 1)),
                                    )
                                    .child(subtitle(
                                        format!("/ {} {}", item["dri"], s(item, "unit")),
                                        app.palette,
                                    )),
                            ),
                    )
                    .child(progress_bar(
                        f(item, "pct") / 100.0,
                        if over {
                            app.palette.danger
                        } else {
                            app.palette.primary
                        },
                        app.palette,
                    ))
                    .child(subtitle(s(item, "desc"), app.palette)),
            );
        }
    }
    page = page.child(micros);
    if cx.global::<HomeUi>().quick_add_open {
        page = page.child(render_meal_form(data, app, window, cx));
    }
    page
}

fn program_menu_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let program = &data["activeProgram"];
    if program.is_null() || program["today"].is_null() {
        return div();
    }
    let day = &program["today"];
    let meals = program["todayMeals"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let total = |key: &str| meals.iter().map(|meal| f(meal, key)).sum::<f64>();
    let mut card = ui::section_card("今日菜单", app.palette).child(
        h_flex()
            .items_center()
            .gap_2()
            .child(tag(
                if day["rest"].as_bool() == Some(true) {
                    "休息日"
                } else {
                    "训练日"
                },
                app.palette,
                app.palette.sports,
            ))
            .child(subtitle("今日菜单合计不等于今天已摄入的量", app.palette)),
    );
    card = card.child(
        h_flex()
            .items_baseline()
            .justify_between()
            .child(subtitle("今日菜单合计", app.palette))
            .child(
                div()
                    .text_size(px(22.))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .child(format!("{} 大卡", total("kcal").round())),
            ),
    );
    let mut macros = h_flex().gap_4();
    for (label, key, color) in [
        ("蛋白质", "protein", app.palette.sports),
        ("碳水", "carb", app.palette.campus),
        ("脂肪", "fat", app.palette.ledger),
    ] {
        let energy = match key {
            "protein" | "carb" => 4.0,
            _ => 9.0,
        };
        let overall = total("protein") * 4.0 + total("carb") * 4.0 + total("fat") * 9.0;
        let percent = if overall > 0.0 {
            total(key) * energy / overall * 100.0
        } else {
            0.0
        };
        macros = macros.child(
            v_flex()
                .flex_1()
                .gap_1()
                .child(subtitle(label, app.palette))
                .child(progress_bar(percent / 100.0, color, app.palette))
                .child(subtitle(
                    format!("{}g · {}%", total(key).round(), percent.round()),
                    app.palette,
                )),
        );
    }
    card = card.child(macros);
    for meal in &meals {
        card = card.child(
            h_flex()
                .w_full()
                .items_start()
                .gap_3()
                .py_2()
                .child(tag(s(meal, "slot"), app.palette, app.palette.primary).w(px(72.)))
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .items_baseline()
                                .gap_2()
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .child(s(meal, "name").to_string()),
                                )
                                .child(subtitle(
                                    format!(
                                        "约{}大卡 · 蛋白{}g",
                                        f(meal, "kcal").round(),
                                        f(meal, "protein").round()
                                    ),
                                    app.palette,
                                )),
                        )
                        .child(subtitle(
                            meal["items"]
                                .as_array()
                                .map(|items| {
                                    items
                                        .iter()
                                        .filter_map(serde_json::Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join("、")
                                })
                                .unwrap_or_default(),
                            app.palette,
                        )),
                ),
        );
    }
    card.child(
        Button::new("program-menu-log")
            .small()
            .label("＋ 记一笔")
            .on_click(cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().quick_add_open = true;
                cx.notify();
            })),
    )
}

// ADJUST

fn render_adjust(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let calc = calc_from_ui(data, cx);
    let preview = calc_preview(&calc);
    let current = &data["profile"]["targets"];
    let mut calculator = ui::section_card("方案计算器", app.palette).child(subtitle(
        "Mifflin-St Jeor · 活动系数 · 目标缺口",
        app.palette,
    ));
    calculator = calculator.child(
        h_flex()
            .items_center()
            .justify_between()
            .py_2()
            .child(div().child("性别"))
            .child(
                h_flex()
                    .gap_1()
                    .child(choice_button(
                        "calc-male",
                        "男",
                        s(&calc, "sex") == "male",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.sex".into(), "male".into());
                            cx.notify();
                        }),
                    ))
                    .child(choice_button(
                        "calc-female",
                        "女",
                        s(&calc, "sex") == "female",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.sex".into(), "female".into());
                            cx.notify();
                        }),
                    )),
            ),
    );
    calculator = calculator
        .child(stepper(
            "calc.age",
            "年龄",
            i(&data["calc"], "age") as f64,
            "岁",
            10.0,
            100.0,
            1.0,
            window,
            cx,
        ))
        .child(stepper(
            "calc.height",
            "身高",
            f(&data["calc"], "heightCm"),
            "cm",
            100.0,
            250.0,
            1.0,
            window,
            cx,
        ))
        .child(stepper(
            "calc.weight",
            "体重",
            f(&data["calc"], "weightKg"),
            "kg",
            30.0,
            200.0,
            0.5,
            window,
            cx,
        ));
    calculator = calculator.child(
        h_flex()
            .items_center()
            .justify_between()
            .py_2()
            .child(div().child("活动水平"))
            .child(
                h_flex()
                    .gap_1()
                    .child(choice_button(
                        "calc-sedentary",
                        "久坐",
                        s(&calc, "activityLevel") == "sedentary",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.activity".into(), "sedentary".into());
                            cx.notify();
                        }),
                    ))
                    .child(choice_button(
                        "calc-light",
                        "轻度",
                        s(&calc, "activityLevel") == "light",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.activity".into(), "light".into());
                            cx.notify();
                        }),
                    ))
                    .child(choice_button(
                        "calc-moderate",
                        "中度",
                        s(&calc, "activityLevel") == "moderate",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.activity".into(), "moderate".into());
                            cx.notify();
                        }),
                    ))
                    .child(choice_button(
                        "calc-active",
                        "高度",
                        s(&calc, "activityLevel") == "active",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.activity".into(), "active".into());
                            cx.notify();
                        }),
                    )),
            ),
    );
    calculator = calculator.child(
        h_flex()
            .items_center()
            .justify_between()
            .py_2()
            .child(div().child("我的目标"))
            .child(
                h_flex()
                    .gap_1()
                    .child(choice_button(
                        "calc-cut",
                        "减脂",
                        s(&calc, "goal") == "cut",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.goal".into(), "cut".into());
                            cx.notify();
                        }),
                    ))
                    .child(choice_button(
                        "calc-keep",
                        "保持",
                        s(&calc, "goal") == "keep",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.goal".into(), "keep".into());
                            cx.notify();
                        }),
                    ))
                    .child(choice_button(
                        "calc-bulk",
                        "增肌",
                        s(&calc, "goal") == "bulk",
                        cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("calc.goal".into(), "bulk".into());
                            cx.notify();
                        }),
                    )),
            ),
    );
    let mut plan = v_flex()
        .gap_3()
        .p_4()
        .rounded_md()
        .bg(rgb(app.palette.surface_secondary));
    plan = plan
        .child(subtitle(
            format!("{} · 推荐每日目标", goal_label(s(&calc, "goal"))),
            app.palette,
        ))
        .child(
            h_flex()
                .items_baseline()
                .gap_2()
                .child(
                    div()
                        .text_size(px(36.))
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .text_color(rgb(app.palette.primary))
                        .child(format!(
                            "{}",
                            preview["targets"]["kcal"].as_i64().unwrap_or(0)
                        )),
                )
                .child(subtitle("大卡/天", app.palette)),
        );
    if s(&calc, "goal") != "keep" {
        plan = plan.child(tag(
            if s(&calc, "goal") == "cut" {
                "减脂缺口约 400 大卡"
            } else {
                "增肌盈余约 300 大卡"
            },
            app.palette,
            app.palette.primary,
        ));
    }
    let mut cells = h_flex().flex_wrap().gap_4();
    for (key, label, unit) in [
        ("protein", "蛋白质", "g"),
        ("carb", "碳水", "g"),
        ("fat", "脂肪", "g"),
        ("sodiumMg", "钠", "mg"),
        ("waterMl", "饮水", "ml"),
    ] {
        cells = cells.child(
            v_flex().gap_1().child(subtitle(label, app.palette)).child(
                h_flex()
                    .items_baseline()
                    .gap_1()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(format!("{}", preview["targets"][key].as_i64().unwrap_or(0))),
                    )
                    .child(subtitle(unit, app.palette)),
            ),
        );
    }
    plan = plan
        .child(cells)
        .child(subtitle(
            format!(
                "基础代谢 {} 大卡 · 总消耗 {} 大卡",
                preview["bmr"], preview["tdee"]
            ),
            app.palette,
        ))
        .child(subtitle(
            format!(
                "较当前：能量 {} → {} 大卡",
                current["kcal"].as_i64().unwrap_or(0),
                preview["targets"]["kcal"].as_i64().unwrap_or(0)
            ),
            app.palette,
        ));
    calculator = calculator
        .child(plan)
        .child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("calc-save")
                        .small()
                        .label("保存计算参数")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let calc = calc_from_ui(
                                &this
                                    .page_data
                                    .get(&Route::NutritionAdjust)
                                    .cloned()
                                    .unwrap_or_else(|| serde_json::json!({})),
                                cx,
                            );
                            this.run_home_action("calc-save", cx, move |store, _| {
                                store.save_calc_params(calc)
                            });
                        })),
                )
                .child(
                    Button::new("calc-adopt")
                        .small()
                        .primary()
                        .label("采用该方案")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let data = this
                                .page_data
                                .get(&Route::NutritionAdjust)
                                .cloned()
                                .unwrap_or_else(|| serde_json::json!({}));
                            let calc = calc_from_ui(&data, cx);
                            let preview = calc_preview(&calc);
                            this.run_home_action("calc-adopt", cx, move |store, _| {
                                store.adopt_target_plan(calc, preview["targets"].clone())
                            });
                        })),
                ),
        )
        .child(subtitle("采用后同步更新身体资料与每日目标", app.palette));

    let right = v_flex()
        .flex_1()
        .gap_6()
        .child(body_tracker_card(data, app, window, cx))
        .child(ai_target_card(data, app, window, cx));
    let targets = targets_card(data, app, window, cx);
    v_flex()
        .w_full()
        .gap_6()
        .child(page_header(
            Route::NutritionAdjust,
            "方案计算 / AI 智能调整 / 手动微调",
            app,
            cx,
            None,
        ))
        .child(
            h_flex()
                .w_full()
                .items_start()
                .gap_6()
                .child(calculator.flex_1())
                .child(right),
        )
        .child(targets)
}

fn calc_from_ui(data: &serde_json::Value, cx: &Context<ReinApp>) -> serde_json::Value {
    let calc = &data["calc"];
    serde_json::json!({
        "sex": cx.global::<HomeUi>().values.get("calc.sex").cloned().unwrap_or_else(|| calc["sex"].as_str().unwrap_or("male").into()),
        "age": number_value(cx, "calc.age", i(calc, "age") as f64) as i64,
        "heightCm": number_value(cx, "calc.height", f(calc, "heightCm")),
        "weightKg": number_value(cx, "calc.weight", f(calc, "weightKg")),
        "activityLevel": cx.global::<HomeUi>().values.get("calc.activity").cloned().unwrap_or_else(|| calc["activityLevel"].as_str().unwrap_or("light").into()),
        "goal": cx.global::<HomeUi>().values.get("calc.goal").cloned().unwrap_or_else(|| calc["goal"].as_str().unwrap_or("keep").into()),
    })
}

fn calc_preview(params: &serde_json::Value) -> serde_json::Value {
    let weight = f(params, "weightKg");
    let height = f(params, "heightCm");
    let age = i(params, "age") as f64;
    let bmr = (10.0 * weight + 6.25 * height - 5.0 * age
        + if s(params, "sex") == "male" {
            5.0
        } else {
            -161.0
        })
    .round();
    let factor = match s(params, "activityLevel") {
        "sedentary" => 1.2,
        "moderate" => 1.55,
        "active" => 1.725,
        _ => 1.375,
    };
    let tdee = (bmr * factor).round();
    let delta = match s(params, "goal") {
        "cut" => -400.0,
        "bulk" => 300.0,
        _ => 0.0,
    };
    let protein_per_kg = match s(params, "goal") {
        "cut" => 1.8,
        "bulk" => 1.6,
        _ => 1.2,
    };
    let kcal = (((tdee + delta) / 10.0).round() * 10.0).max(1200.0);
    let protein = (weight * protein_per_kg).round();
    let fat = (kcal * 0.25 / 9.0).round();
    let carb = ((kcal - protein * 4.0 - fat * 9.0) / 4.0).round().max(50.0);
    serde_json::json!({
        "bmr": bmr, "tdee": tdee,
        "targets": { "kcal": kcal, "protein": protein, "carb": carb, "fat": fat, "sodiumMg": 1500, "waterMl": (weight * 30.0 / 100.0).round() * 100.0 },
    })
}

fn targets_from_ui(data: &serde_json::Value, cx: &Context<ReinApp>) -> serde_json::Value {
    let targets = &data["profile"]["targets"];
    serde_json::json!({
        "kcal": number_value(cx, "target.kcal", f(targets, "kcal")),
        "protein": number_value(cx, "target.protein", f(targets, "protein")),
        "carb": number_value(cx, "target.carb", f(targets, "carb")),
        "fat": number_value(cx, "target.fat", f(targets, "fat")),
        "sodiumMg": number_value(cx, "target.sodium", f(targets, "sodiumMg")),
        "waterMl": number_value(cx, "target.water", f(targets, "waterMl")),
    })
}

fn targets_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let targets = &data["profile"]["targets"];
    let mut card = ui::section_card("手动微调", app.palette).child(
        h_flex()
            .items_center()
            .justify_between()
            .child(subtitle("六项步进器 · 直接改 · 保存后生效", app.palette))
            .child(tag("每日目标", app.palette, app.palette.primary)),
    );
    card = card
        .child(stepper(
            "target.kcal",
            "能量",
            f(targets, "kcal"),
            "大卡",
            800.0,
            5000.0,
            50.0,
            window,
            cx,
        ))
        .child(stepper(
            "target.protein",
            "蛋白质",
            f(targets, "protein"),
            "g",
            20.0,
            300.0,
            5.0,
            window,
            cx,
        ))
        .child(stepper(
            "target.carb",
            "碳水",
            f(targets, "carb"),
            "g",
            50.0,
            600.0,
            10.0,
            window,
            cx,
        ))
        .child(stepper(
            "target.fat",
            "脂肪",
            f(targets, "fat"),
            "g",
            20.0,
            200.0,
            5.0,
            window,
            cx,
        ))
        .child(stepper(
            "target.sodium",
            "钠",
            f(targets, "sodiumMg"),
            "mg",
            500.0,
            5000.0,
            100.0,
            window,
            cx,
        ))
        .child(stepper(
            "target.water",
            "饮水",
            f(targets, "waterMl"),
            "ml",
            500.0,
            5000.0,
            100.0,
            window,
            cx,
        ));
    card.child(
        Button::new("targets-save")
            .small()
            .primary()
            .label("保存每日目标")
            .on_click(cx.listener(move |this, _, _, cx| {
                let data = this
                    .page_data
                    .get(&Route::NutritionAdjust)
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                let targets = targets_from_ui(&data, cx);
                this.run_home_action("targets-save", cx, move |store, _| {
                    store.save_targets(targets)
                });
            })),
    )
}

fn body_tracker_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let metrics = data["metrics"].as_array().cloned().unwrap_or_default();
    let latest_weight = metrics
        .iter()
        .find_map(|metric| metric["weightKg"].as_f64());
    let latest_height = metrics
        .iter()
        .find_map(|metric| metric["heightCm"].as_f64())
        .or_else(|| data["profile"]["heightCm"].as_f64());
    let bmi = latest_weight
        .zip(latest_height)
        .filter(|(_, height)| *height > 0.0)
        .map(|(weight, height)| weight / (height / 100.0).powi(2));
    let mut card = ui::section_card("体重 · 身高追踪", app.palette)
        .child(subtitle("按天记录变化 · 自动同步身体资料", app.palette));
    if metrics.is_empty() {
        card = card.child(ui::empty_state(
            IconName::Scale,
            "还没有记录",
            "点右上角「记录」，开始追踪体重与身高",
            app.palette,
        ));
    } else {
        card = card.child(
            h_flex()
                .gap_2()
                .child(stat(
                    "最新体重",
                    latest_weight
                        .map(|value| format!("{value:.1}"))
                        .unwrap_or_else(|| "--".into()),
                    "kg",
                    app.palette,
                ))
                .child(stat(
                    "最新身高",
                    latest_height
                        .map(|value| format!("{value:.0}"))
                        .unwrap_or_else(|| "--".into()),
                    "cm",
                    app.palette,
                ))
                .child(stat(
                    "BMI",
                    bmi.map(|value| format!("{value:.1}"))
                        .unwrap_or_else(|| "--".into()),
                    bmi.map(|_| "").unwrap_or(""),
                    app.palette,
                )),
        );
        let weights: Vec<f64> = metrics
            .iter()
            .filter_map(|metric| metric["weightKg"].as_f64())
            .collect();
        if !weights.is_empty() {
            let min = weights.iter().copied().fold(f64::INFINITY, f64::min);
            let max = weights.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            let mut bars = h_flex().w_full().h(px(84.)).items_end().gap_1();
            for weight in weights.iter().take(30).rev() {
                let ratio = if max - min < 0.01 {
                    0.5
                } else {
                    (*weight - min) / (max - min)
                };
                bars = bars.child(
                    div()
                        .flex_1()
                        .h(relative(0.15 + ratio as f32 * 0.85))
                        .rounded_sm()
                        .bg(rgb(app.palette.primary).alpha(0.65)),
                );
            }
            card = card
                .child(subtitle(
                    format!(
                        "近 {} 次体重 · 最低 {:.1} · 最高 {:.1} kg",
                        weights.len().min(30),
                        min,
                        max
                    ),
                    app.palette,
                ))
                .child(bars);
        }
        let expanded = cx.global::<HomeUi>().metrics_expanded;
        let shown = if expanded {
            metrics.len()
        } else {
            metrics.len().min(5)
        };
        for metric in metrics.iter().take(shown) {
            let metric_id = metric["id"].as_i64().unwrap_or(0);
            card = card.child(
                h_flex()
                    .w_full()
                    .items_center()
                    .gap_3()
                    .py_2()
                    .child(subtitle(s(metric, "date"), app.palette).flex_1())
                    .child(
                        div().child(
                            metric["weightKg"]
                                .as_f64()
                                .map(|value| format!("{value:.1} kg"))
                                .unwrap_or_else(|| "--".into()),
                        ),
                    )
                    .child(subtitle(
                        metric["heightCm"]
                            .as_f64()
                            .map(|value| format!("{value:.0} cm"))
                            .unwrap_or_else(|| "--".into()),
                        app.palette,
                    ))
                    .child(
                        Button::new(format!("metric-delete-{}", metric["id"]))
                            .small()
                            .ghost()
                            .icon(IconName::Trash)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.run_home_action("metric-delete", cx, move |store, _| {
                                    store.delete_body_metric(metric_id)
                                });
                            })),
                    ),
            );
        }
        if metrics.len() > 5 {
            card = card.child(
                Button::new("metrics-more")
                    .small()
                    .label(if expanded {
                        "仅显示最近 5 条".to_string()
                    } else {
                        format!("查看全部 {} 条记录", metrics.len())
                    })
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let expanded = cx.global::<HomeUi>().metrics_expanded;
                        cx.global_mut::<HomeUi>().metrics_expanded = !expanded;
                        cx.notify();
                    })),
            );
        }
    }
    card = card.child(
        Button::new("body-record")
            .small()
            .label("记录")
            .on_click(cx.listener(move |_, _, _, cx| {
                let open = cx.global::<HomeUi>().body_record_open;
                cx.global_mut::<HomeUi>().body_record_open = !open;
                cx.notify();
            })),
    );
    if cx.global::<HomeUi>().body_record_open {
        let date = input_control("body.date", "YYYY-MM-DD", &app.date, window, cx);
        card = card
            .child(Input::new(&date).cleanable(true))
            .child(stepper(
                "body.weight",
                "体重",
                latest_weight.unwrap_or(70.0),
                "kg",
                30.0,
                200.0,
                0.1,
                window,
                cx,
            ))
            .child(stepper(
                "body.height",
                "身高",
                latest_height.unwrap_or(175.0),
                "cm",
                100.0,
                250.0,
                0.5,
                window,
                cx,
            ))
            .child(
                Button::new("body-save")
                    .small()
                    .primary()
                    .label("保存")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let date = text_value(cx, "body.date");
                        let weight = number_value(cx, "body.weight", 70.0);
                        let height = number_value(cx, "body.height", 175.0);
                        cx.global_mut::<HomeUi>().body_record_open = false;
                        this.run_home_action("body-save", cx, move |store, _| {
                            store.record_body_metric(date, weight, height)
                        });
                    })),
            )
            .child(subtitle("同一天再次记录会覆盖当天数值。", app.palette));
    }
    card
}

fn ai_target_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let input = input_control(
        "ai.target",
        "如：能量降到 1800 大卡，蛋白质提到 130 克",
        "",
        window,
        cx,
    );
    let mut card = ui::section_card("AI 智能调整", app.palette)
        .child(subtitle("一句话描述 · 给出可确认的新目标", app.palette))
        .child(Input::new(&input).cleanable(true))
        .child(
            Button::new("ai-target-generate")
                .small()
                .primary()
                .label("生成")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let text = text_value(cx, "ai.target");
                    let data = this
                        .page_data
                        .get(&Route::NutritionAdjust)
                        .cloned()
                        .unwrap_or_else(|| serde_json::json!({}));
                    let current = targets_from_ui(&data, cx);
                    this.home_propose_target(text, current, cx);
                })),
        )
        .child(subtitle(
            "未连接模型时使用本地规则解析；建议必须确认后才会写入。",
            app.palette,
        ));
    if let Some(proposal) = cx.global::<HomeUi>().target_proposal.clone() {
        card = card.child(subtitle(s(&proposal, "reply"), app.palette));
        if let Some(changes) = proposal["changes"].as_array() {
            for change in changes {
                card = card.child(info_row(
                    s(change, "label"),
                    format!(
                        "{} → {} {}",
                        format_number(f(change, "from"), 0),
                        format_number(f(change, "to"), 0),
                        s(change, "unit")
                    ),
                    app.palette,
                ));
            }
        }
        card = card.child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("ai-target-dismiss")
                        .small()
                        .label("放弃")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>().target_proposal = None;
                            cx.notify();
                        })),
                )
                .child(
                    Button::new("ai-target-apply")
                        .small()
                        .primary()
                        .label("采用新方案")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let Some(targets) = cx
                                .global::<HomeUi>()
                                .target_proposal
                                .as_ref()
                                .map(|proposal| proposal["targets"].clone())
                            else {
                                return;
                            };
                            cx.global_mut::<HomeUi>().target_proposal = None;
                            this.run_home_action("ai-target-apply", cx, move |store, _| {
                                store.save_targets(targets)
                            });
                        })),
                ),
        );
    }
    card
}

// FOODS

fn filtered_foods(data: &serde_json::Value, cx: &Context<ReinApp>) -> Vec<serde_json::Value> {
    let query = text_value(cx, "food.search").trim().to_lowercase();
    let category = cx.global::<HomeUi>().food_category.clone();
    let sort = cx.global::<HomeUi>().food_sort.clone();
    let filter = cx.global::<HomeUi>().food_filter.clone();
    let mut foods: Vec<serde_json::Value> = data["foods"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter(|food| {
                    (category.is_none()
                        || food["category"].as_str().unwrap_or("其他")
                            == category.as_deref().unwrap_or(""))
                        && (query.is_empty()
                            || s(food, "name").to_lowercase().contains(&query)
                            || food["category"]
                                .as_str()
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(&query))
                        && filter.matches(food)
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    if sort != "default" {
        let (key, descending) = match sort.as_str() {
            "kcal_asc" => ("kcal", false),
            "protein_desc" => ("protein", true),
            "protein_asc" => ("protein", false),
            "carb_desc" => ("carb", true),
            "carb_asc" => ("carb", false),
            "fat_desc" => ("fat", true),
            "fat_asc" => ("fat", false),
            _ => ("kcal", true),
        };
        foods.sort_by(|a, b| {
            let ordering = f(a, key).total_cmp(&f(b, key));
            if descending {
                ordering.reverse()
            } else {
                ordering
            }
        });
    }
    foods
}

fn render_foods(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let all = data["foods"].as_array().cloned().unwrap_or_default();
    let foods = filtered_foods(data, cx);
    let search = input_control("food.search", "搜索食物或分类", "", window, cx);
    let mut page = v_flex().w_full().gap_4().child(page_header(
        Route::NutritionFoods,
        &format!("共 {} 种食物", all.len()),
        app,
        cx,
        None,
    ));
    page = page.child(subtitle(
        "热量与营养素按每 100 克计；份量仅供参考，不是推荐摄入量。",
        app.palette,
    ));
    page = page.child(
        h_flex()
            .w_full()
            .items_center()
            .gap_2()
            .child(
                Input::new(&search)
                    .cleanable(true)
                    .prefix(IconName::Search)
                    .flex_1(),
            )
            .child(
                Button::new("food-record")
                    .primary()
                    .icon(IconName::Plus)
                    .label("记录")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().record_open = true;
                        cx.global_mut::<HomeUi>().record_food = None;
                        cx.notify();
                    })),
            ),
    );
    let mut categories = Vec::new();
    for food in &all {
        let category = food["category"].as_str().unwrap_or("其他").to_string();
        if !categories.contains(&category) {
            categories.push(category);
        }
    }
    let mut category_row = h_flex().w_full().flex_wrap().gap_2();
    category_row = category_row.child(choice_button(
        "food-cat-all",
        "全部",
        cx.global::<HomeUi>().food_category.is_none(),
        cx.listener(move |_, _, _, cx| {
            cx.global_mut::<HomeUi>().food_category = None;
            cx.global_mut::<HomeUi>().food_expanded = false;
            cx.notify();
        }),
    ));
    for category in categories {
        let selected = cx.global::<HomeUi>().food_category.as_deref() == Some(category.as_str());
        category_row = category_row.child(choice_button(
            format!("food-cat-{category}"),
            category.clone(),
            selected,
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().food_category = Some(category.clone());
                cx.global_mut::<HomeUi>().food_expanded = false;
                cx.notify();
            }),
        ));
    }
    page = page.child(category_row);
    let sort = cx.global::<HomeUi>().food_sort.clone();
    let filter_count = cx.global::<HomeUi>().food_filter.count();
    page = page.child(
        h_flex()
            .w_full()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child(
                Button::new("food-sort")
                    .small()
                    .selected(sort != "default")
                    .icon(IconName::ArrowDownUp)
                    .label(if sort == "default" {
                        "排序".to_string()
                    } else {
                        sort_label(&sort).into()
                    })
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let options = [
                            "default",
                            "kcal_desc",
                            "kcal_asc",
                            "protein_desc",
                            "protein_asc",
                            "carb_desc",
                            "carb_asc",
                            "fat_desc",
                            "fat_asc",
                        ];
                        let current = cx.global::<HomeUi>().food_sort.clone();
                        let index = options
                            .iter()
                            .position(|option| *option == current)
                            .unwrap_or(0);
                        cx.global_mut::<HomeUi>().food_sort =
                            options[(index + 1) % options.len()].into();
                        cx.notify();
                    })),
            )
            .child(
                Button::new("food-filter")
                    .small()
                    .selected(filter_count > 0)
                    .icon(IconName::SlidersHorizontal)
                    .label(if filter_count > 0 {
                        format!("筛选 · {filter_count} 项条件")
                    } else {
                        "筛选".into()
                    })
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let open = cx.global::<HomeUi>().food_filter_open;
                        cx.global_mut::<HomeUi>().food_filter_open = !open;
                        cx.notify();
                    })),
            )
            .when(filter_count > 0, |this| {
                this.child(subtitle(format!("符合 {} 项", foods.len()), app.palette))
            }),
    );
    if cx.global::<HomeUi>().food_filter_open {
        let mut panel = ui::card(app.palette).child(section_title("营养素筛选", app.palette));
        panel = panel
            .child(stepper(
                "filter.kcalMin",
                "热量下限",
                cx.global::<HomeUi>().food_filter.kcal_min.unwrap_or(0.0),
                "大卡",
                0.0,
                2000.0,
                50.0,
                window,
                cx,
            ))
            .child(stepper(
                "filter.kcalMax",
                "热量上限",
                cx.global::<HomeUi>().food_filter.kcal_max.unwrap_or(1000.0),
                "大卡",
                0.0,
                2000.0,
                50.0,
                window,
                cx,
            ))
            .child(stepper(
                "filter.proteinMin",
                "蛋白质下限",
                cx.global::<HomeUi>().food_filter.protein_min.unwrap_or(0.0),
                "g",
                0.0,
                100.0,
                5.0,
                window,
                cx,
            ))
            .child(stepper(
                "filter.carbMax",
                "碳水上限",
                cx.global::<HomeUi>().food_filter.carb_max.unwrap_or(100.0),
                "g",
                0.0,
                150.0,
                5.0,
                window,
                cx,
            ))
            .child(stepper(
                "filter.fatMax",
                "脂肪上限",
                cx.global::<HomeUi>().food_filter.fat_max.unwrap_or(100.0),
                "g",
                0.0,
                150.0,
                5.0,
                window,
                cx,
            ))
            .child(stepper(
                "filter.sodiumMax",
                "钠上限",
                cx.global::<HomeUi>()
                    .food_filter
                    .sodium_max
                    .unwrap_or(2000.0),
                "mg",
                0.0,
                5000.0,
                100.0,
                window,
                cx,
            ));
        panel = panel.child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("food-filter-clear")
                        .small()
                        .label("清空条件")
                        .on_click(cx.listener(move |_, _, window, cx| {
                            cx.global_mut::<HomeUi>().food_filter = FoodFilter::default();
                            for key in [
                                "filter.kcalMin",
                                "filter.kcalMax",
                                "filter.proteinMin",
                                "filter.carbMax",
                                "filter.fatMax",
                                "filter.sodiumMax",
                            ] {
                                cx.global_mut::<HomeUi>().numbers.remove(key);
                            }
                            cx.notify();
                        })),
                )
                .child(
                    Button::new("food-filter-apply")
                        .small()
                        .primary()
                        .label("应用")
                        .on_click(cx.listener(move |_, _, window, cx| {
                            let number =
                                |key: &str| cx.global::<HomeUi>().numbers.get(key).copied();
                            cx.global_mut::<HomeUi>().food_filter = FoodFilter {
                                kcal_min: number("filter.kcalMin"),
                                kcal_max: number("filter.kcalMax"),
                                protein_min: number("filter.proteinMin"),
                                carb_max: number("filter.carbMax"),
                                fat_max: number("filter.fatMax"),
                                sodium_max: number("filter.sodiumMax"),
                            };
                            cx.global_mut::<HomeUi>().food_filter_open = false;
                            cx.notify();
                        })),
                ),
        );
        page = page.child(panel);
    }
    if let Some(food) = cx
        .global::<HomeUi>()
        .selected_food
        .and_then(|id| all.iter().find(|food| food["id"].as_i64() == Some(id)))
    {
        page = page.child(food_detail_card(food, app, cx));
    }
    if cx.global::<HomeUi>().record_open {
        page = page.child(render_meal_form(data, app, window, cx));
    }
    let expanded = cx.global::<HomeUi>().food_expanded;
    let shown = if expanded {
        foods.len()
    } else {
        foods.len().min(150)
    };
    let mut list = ui::card(app.palette).p_4().gap_0();
    if foods.is_empty() {
        list = list.child(ui::empty_state(
            IconName::Search,
            "没有匹配的食物",
            "换个关键词或筛选条件试试",
            app.palette,
        ));
    }
    for food in foods.iter().take(shown) {
        let id = food["id"].as_i64().unwrap_or(0);
        let unit = food["units"].as_array().and_then(|units| {
            units
                .iter()
                .find(|unit| unit["name"].as_str() == food["defaultUnit"].as_str())
                .or_else(|| units.first())
        });
        list = list.child(
            div()
                .id(format!("food-row-{id}"))
                .w_full()
                .px_2()
                .py_3()
                .border_b_1()
                .border_color(rgb(app.palette.border).alpha(app.palette.border_alpha))
                .on_click(cx.listener(move |_, _, _, cx| {
                    cx.global_mut::<HomeUi>().selected_food = Some(id);
                    cx.notify();
                }))
                .child(
                    h_flex()
                        .w_full()
                        .items_center()
                        .gap_3()
                        .child(
                            v_flex()
                                .flex_1()
                                .gap_1()
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .child(s(food, "name").to_string()),
                                )
                                .child(
                                    h_flex()
                                        .gap_2()
                                        .child(tag(
                                            food["category"].as_str().unwrap_or("其他"),
                                            app.palette,
                                            app.palette.campus,
                                        ))
                                        .when_some(unit, |this, unit| {
                                            this.child(subtitle(
                                                format!(
                                                    "份量 1 {} ≈ {} g",
                                                    s(unit, "name"),
                                                    f(unit, "grams").round()
                                                ),
                                                app.palette,
                                            ))
                                        }),
                                ),
                        )
                        .child(
                            v_flex()
                                .items_end()
                                .gap_1()
                                .child(
                                    h_flex()
                                        .items_baseline()
                                        .gap_1()
                                        .child(
                                            div()
                                                .text_size(px(17.))
                                                .font_weight(gpui_kit::FontWeight::BOLD)
                                                .child(format!("{}", f(food, "kcal").round())),
                                        )
                                        .child(subtitle("大卡", app.palette)),
                                )
                                .child(subtitle(
                                    format!(
                                        "蛋白 {}g · 碳水 {}g · 脂肪 {}g",
                                        format_number(f(food, "protein"), 1),
                                        format_number(f(food, "carb"), 1),
                                        format_number(f(food, "fat"), 1)
                                    ),
                                    app.palette,
                                )),
                        )
                        .child(
                            Icon::new(IconName::ChevronRight)
                                .small()
                                .text_color(rgb(app.palette.subtle_foreground)),
                        ),
                ),
        );
    }
    if foods.len() > shown {
        list = list
            .child(subtitle(
                format!("已显示 {shown} / {}", foods.len()),
                app.palette,
            ))
            .child(
                Button::new("food-more")
                    .small()
                    .w_full()
                    .label(format!("显示全部 {} 项", foods.len()))
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().food_expanded = true;
                        cx.notify();
                    })),
            );
    }
    page.child(list)
}

fn sort_label(sort: &str) -> &'static str {
    match sort {
        "kcal_desc" => "热量 高→低",
        "kcal_asc" => "热量 低→高",
        "protein_desc" => "蛋白质 高→低",
        "protein_asc" => "蛋白质 低→高",
        "carb_desc" => "碳水 高→低",
        "carb_asc" => "碳水 低→高",
        "fat_desc" => "脂肪 高→低",
        "fat_asc" => "脂肪 低→高",
        _ => "排序",
    }
}

fn food_detail_card(food: &serde_json::Value, app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let id = food["id"].as_i64().unwrap_or(0);
    let mut card = ui::section_card(&format!("{} · 食物详情", s(food, "name")), app.palette)
        .child(subtitle("以下数值均为每 100 克", app.palette));
    let mut macros = h_flex().flex_wrap().gap_4();
    for (key, label, unit, color) in [
        ("kcal", "热量", "大卡", app.palette.nutrition),
        ("protein", "蛋白质", "g", app.palette.sports),
        ("carb", "碳水", "g", app.palette.campus),
        ("fat", "脂肪", "g", app.palette.ledger),
        ("fiber", "膳食纤维", "g", app.palette.success),
        ("sodiumMg", "钠", "mg", app.palette.warning),
    ] {
        macros = macros.child(
            v_flex().gap_1().child(subtitle(label, app.palette)).child(
                h_flex()
                    .items_baseline()
                    .gap_1()
                    .child(
                        div()
                            .text_size(px(20.))
                            .font_weight(gpui_kit::FontWeight::BOLD)
                            .text_color(rgb(color))
                            .child(format_number(f(food, key), 1)),
                    )
                    .child(subtitle(unit, app.palette)),
            ),
        );
    }
    card = card.child(macros);
    let mut micros = h_flex().flex_wrap().gap_2();
    for (key, label, unit) in [
        ("potassiumMg", "钾", "mg"),
        ("calciumMg", "钙", "mg"),
        ("ironMg", "铁", "mg"),
        ("zincMg", "锌", "mg"),
        ("magnesiumMg", "镁", "mg"),
        ("vitAUg", "维生素A", "μg"),
        ("vitCMg", "维生素C", "mg"),
        ("vitDUg", "维生素D", "μg"),
        ("vitEMg", "维生素E", "mg"),
        ("vitB12Ug", "维生素B12", "μg"),
        ("folateUg", "叶酸", "μg"),
    ] {
        micros = micros.child(tag(
            format!("{label} {} {unit}", format_number(f(food, key), 1)),
            app.palette,
            app.palette.muted_foreground,
        ));
    }
    card = card.child(micros);
    if let Some(units) = food["units"].as_array() {
        for unit in units {
            card = card.child(info_row(
                "份量",
                format!("1 {} ≈ {} g", s(unit, "name"), f(unit, "grams").round()),
                app.palette,
            ));
        }
    }
    card.child(
        h_flex()
            .gap_2()
            .child(
                Button::new("food-detail-close")
                    .small()
                    .label("关闭")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().selected_food = None;
                        cx.notify();
                    })),
            )
            .child(
                Button::new("food-detail-record")
                    .small()
                    .primary()
                    .label("记录这一食物")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().record_food = Some(id);
                        cx.global_mut::<HomeUi>().record_open = true;
                        cx.notify();
                    })),
            ),
    )
}

// RECIPES

fn render_recipes(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let recipes = data["recipes"].as_array().cloned().unwrap_or_default();
    let filter = cx.global::<HomeUi>().recipe_filter.clone();
    let visible: Vec<&serde_json::Value> = recipes
        .iter()
        .filter(|recipe| filter == "all" || s(recipe, "mealType") == filter)
        .collect();
    let mut page = v_flex().w_full().gap_4().child(page_header(
        Route::NutritionRecipes,
        &format!("{} 个模板 · 营养由食物库实算", recipes.len()),
        app,
        cx,
        None,
    ));
    page = page.child(
        ui::card(app.palette)
            .bg(rgb(app.palette.primary).alpha(0.08))
            .child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .child(Icon::new(IconName::Sparkles).text_color(rgb(app.palette.primary)))
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(
                                div()
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child("AI 定制一日菜单"),
                            )
                            .child(subtitle(
                                "按你的目标与偏好生成；未连接模型时使用模板实算",
                                app.palette,
                            )),
                    )
                    .child(
                        Button::new("recipe-menu-generate")
                            .primary()
                            .label("生成")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let count = cx.global::<HomeUi>().menu_meals_count;
                                cx.global_mut::<HomeUi>().menu_open = true;
                                this.home_generate_menu(count, 0, cx);
                            })),
                    ),
            ),
    );
    let mut segments = h_flex().gap_1();
    for (value, label) in [
        ("all", "全部"),
        ("breakfast", "早餐"),
        ("lunch", "午餐"),
        ("dinner", "晚餐"),
        ("snack", "加餐"),
    ] {
        segments = segments.child(choice_button(
            format!("recipe-filter-{value}"),
            label,
            filter == value,
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().recipe_filter = value.into();
                cx.notify();
            }),
        ));
    }
    page = page.child(segments);
    if cx.global::<HomeUi>().menu_open {
        page = page.child(menu_preview_card(data, app, window, cx));
    }
    if let Some(recipe) = cx
        .global::<HomeUi>()
        .selected_recipe
        .as_ref()
        .and_then(|id| recipes.iter().find(|recipe| s(recipe, "id") == id))
    {
        page = page.child(recipe_detail_card(recipe, app, cx));
    }
    if visible.is_empty() {
        page = page.child(empty_card(
            IconName::ChefHat,
            "这个餐次还没有食谱",
            "换个餐次筛选试试",
            app.palette,
        ));
    }
    for recipe in visible {
        let id = s(recipe, "id").to_string();
        let like_id = id.clone();
        let dislike_id = id.clone();
        let open_id = id.clone();
        let rating = i(recipe, "rating");
        let restricted = recipe["restricted"].as_bool() == Some(true);
        let mut row = ui::card(app.palette)
            .flex_row()
            .items_center()
            .gap_3()
            .when(restricted, |this| this.opacity(0.6))
            .child(
                v_flex()
                    .flex_1()
                    .gap_2()
                    .child(
                        h_flex()
                            .items_center()
                            .flex_wrap()
                            .gap_2()
                            .child(
                                div()
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(s(recipe, "name").to_string()),
                            )
                            .child(tag(
                                meal_label(s(recipe, "mealType")),
                                app.palette,
                                app.palette.campus,
                            ))
                            .when(restricted, |this| {
                                this.child(tag("忌口", app.palette, app.palette.danger))
                            }),
                    )
                    .child(
                        h_flex()
                            .flex_wrap()
                            .items_baseline()
                            .gap_3()
                            .child(
                                h_flex()
                                    .items_baseline()
                                    .gap_1()
                                    .child(
                                        div()
                                            .text_size(px(20.))
                                            .font_weight(gpui_kit::FontWeight::BOLD)
                                            .child(format!("{}", f(recipe, "baseKcal").round())),
                                    )
                                    .child(subtitle("大卡", app.palette)),
                            )
                            .child(subtitle(
                                format!("蛋白 {}g", f(recipe, "baseProtein").round()),
                                app.palette,
                            ))
                            .child(subtitle(
                                format!("碳水 {}g", f(recipe, "baseCarb").round()),
                                app.palette,
                            ))
                            .child(subtitle(
                                format!("脂肪 {}g", f(recipe, "baseFat").round()),
                                app.palette,
                            )),
                    )
                    .child(subtitle(
                        recipe["allergens"]
                            .as_array()
                            .map(|items| {
                                if items.is_empty() {
                                    "无常见过敏原".into()
                                } else {
                                    items
                                        .iter()
                                        .filter_map(serde_json::Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join("、")
                                }
                            })
                            .unwrap_or_default(),
                        app.palette,
                    )),
            )
            .child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new(format!("recipe-like-{id}"))
                            .small()
                            .selected(rating == 1)
                            .icon(IconName::ThumbsUp)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let next = if rating == 1 { 0 } else { 1 };
                                let like_id = like_id.clone();
                                this.run_home_action("recipe-pref", cx, move |store, _| {
                                    store.set_recipe_pref(like_id, next)
                                });
                            })),
                    )
                    .child(
                        Button::new(format!("recipe-dislike-{id}"))
                            .small()
                            .selected(rating == -1)
                            .icon(IconName::ThumbsDown)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let next = if rating == -1 { 0 } else { -1 };
                                let dislike_id = dislike_id.clone();
                                this.run_home_action("recipe-pref", cx, move |store, _| {
                                    store.set_recipe_pref(dislike_id, next)
                                });
                            })),
                    )
                    .child(
                        Button::new(format!("recipe-open-{id}"))
                            .small()
                            .ghost()
                            .icon(IconName::ChevronRight)
                            .on_click(cx.listener(move |_, _, _, cx| {
                                cx.global_mut::<HomeUi>().selected_recipe = Some(open_id.clone());
                                cx.notify();
                            })),
                    ),
            );
    }
    page
}

fn recipe_detail_card(
    recipe: &serde_json::Value,
    app: &mut ReinApp,
    cx: &mut Context<ReinApp>,
) -> Div {
    let mut card = ui::section_card(s(recipe, "name"), app.palette).child(subtitle(
        format!(
            "{} · {} 大卡 · 蛋白 {}g",
            meal_label(s(recipe, "mealType")),
            f(recipe, "baseKcal").round(),
            f(recipe, "baseProtein").round()
        ),
        app.palette,
    ));
    if let Some(items) = recipe["items"].as_array() {
        for item in items {
            let quantity = if let Some(grams) = item["grams"].as_f64() {
                format!("{grams} g")
            } else {
                format!(
                    "{} {}",
                    item["count"].as_f64().unwrap_or(1.0),
                    item["unit"].as_str().unwrap_or("")
                )
            };
            card = card.child(info_row(s(item, "food"), quantity, app.palette));
        }
    }
    card.child(
        Button::new("recipe-detail-close")
            .small()
            .label("关闭")
            .on_click(cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().selected_recipe = None;
                cx.notify();
            })),
    )
}

fn menu_preview_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let count = cx.global::<HomeUi>().menu_meals_count;
    let mut card =
        ui::section_card("AI 定制一日菜单", app.palette).child(subtitle("每日餐次", app.palette));
    let mut segments = h_flex().gap_1();
    for value in [3, 4, 5] {
        segments = segments.child(choice_button(
            format!("menu-count-{value}"),
            format!("{value} 餐"),
            count == value,
            cx.listener(move |this, _, _, cx| {
                cx.global_mut::<HomeUi>().menu_meals_count = value;
                this.home_generate_menu(value, 0, cx);
            }),
        ));
    }
    card = card.child(segments);
    if let Some(preview) = cx.global::<HomeUi>().menu_preview.clone() {
        card = card.child(
            h_flex()
                .items_baseline()
                .gap_3()
                .child(
                    div()
                        .text_size(px(24.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .child(format!("{} 大卡", preview["total"]["kcal"])),
                )
                .child(subtitle(
                    format!(
                        "蛋白 {}g · 碳水 {}g · 脂肪 {}g",
                        preview["total"]["protein"],
                        preview["total"]["carb"],
                        preview["total"]["fat"]
                    ),
                    app.palette,
                ))
                .child(subtitle(
                    format!("目标 {} 大卡", data["profile"]["targets"]["kcal"]),
                    app.palette,
                )),
        );
        if let Some(meals) = preview["meals"].as_array() {
            for meal in meals {
                card = card.child(
                    v_flex()
                        .gap_1()
                        .py_2()
                        .child(
                            h_flex()
                                .items_baseline()
                                .gap_2()
                                .child(tag(s(meal, "slot"), app.palette, app.palette.primary))
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .child(s(meal, "name").to_string()),
                                )
                                .child(subtitle(
                                    format!("约{}大卡", f(meal, "kcal").round()),
                                    app.palette,
                                )),
                        )
                        .child(subtitle(
                            meal["items"]
                                .as_array()
                                .map(|items| {
                                    items
                                        .iter()
                                        .filter_map(serde_json::Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join("、")
                                })
                                .unwrap_or_default(),
                            app.palette,
                        )),
                );
            }
        }
        if let Some(warnings) = preview["warnings"].as_array() {
            for warning in warnings.iter().filter_map(serde_json::Value::as_str) {
                card = card.child(subtitle(warning, app.palette));
            }
        }
        card = card.child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("menu-again")
                        .small()
                        .label("换一批")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let count = cx.global::<HomeUi>().menu_meals_count;
                            this.home_generate_menu(count, 1, cx);
                        })),
                )
                .child(
                    Button::new("menu-close")
                        .small()
                        .primary()
                        .label("完成")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            cx.global_mut::<HomeUi>().menu_open = false;
                            cx.notify();
                        })),
                ),
        );
    }
    card
}

fn meal_label(kind: &str) -> &'static str {
    match kind {
        "breakfast" => "早餐",
        "lunch" => "午餐",
        "dinner" => "晚餐",
        _ => "加餐",
    }
}

// TODOS

fn render_todos(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let view = cx.global::<HomeUi>().todo_view;
    let selected = selected_date(app, cx);
    let title = match view {
        TodoView::Canvas => ui::format_date(&selected),
        TodoView::Week => "本周".into(),
        TodoView::List => "全部待办".into(),
    };
    let subtitle_text = match view {
        TodoView::Canvas => {
            let todos = data["todos"]
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .filter(|todo| todo["date"].as_str() == Some(selected.as_str()))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let done = todos.iter().filter(|todo| todo["status"] == "done").count();
            format!("{done}/{} 已完成", todos.len())
        }
        TodoView::Week => "本周时间线 · 长按块可跨天改时".into(),
        TodoView::List => "按日期分组".into(),
    };
    let add = Button::new("todos-add")
        .small()
        .primary()
        .icon(IconName::Plus)
        .label("添加待办")
        .on_click(cx.listener(move |this, _, window, cx| this.home_create_todo(window, cx)));
    let todo_input = input_control("todo.new.title", "添加今天的待办，回车保存", "", window, cx);
    let mut page = v_flex().w_full().gap_4().child(page_header(
        Route::Todos,
        &subtitle_text,
        app,
        cx,
        Some(add.into()),
    ));
    if view == TodoView::Canvas {
        page = page.child(
            div()
                .font_weight(gpui_kit::FontWeight::BOLD)
                .text_size(px(20.))
                .child(title),
        );
    }
    let mut toolbar = h_flex().w_full().items_center().justify_between().gap_2();
    let mut segments = h_flex().gap_1();
    for (value, label) in [
        (TodoView::Canvas, "画布"),
        (TodoView::Week, "周"),
        (TodoView::List, "清单"),
    ] {
        segments = segments.child(choice_button(
            format!("todo-view-{label}"),
            label,
            view == value,
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().todo_view = value;
                cx.notify();
            }),
        ));
    }
    toolbar = toolbar.child(segments).child(
        h_flex()
            .flex_1()
            .max_w(px(420.))
            .gap_2()
            .child(
                Input::new(&todo_input)
                    .cleanable(true)
                    .prefix(IconName::Plus)
                    .flex_1(),
            )
            .child(
                Button::new("todo-inline-add")
                    .primary()
                    .label("保存")
                    .on_click(
                        cx.listener(move |this, _, window, cx| this.home_create_todo(window, cx)),
                    ),
            ),
    );
    page = page.child(toolbar);
    match view {
        TodoView::Canvas => page = page.child(todo_canvas(data, app, window, cx)),
        TodoView::Week => page = page.child(todo_week(data, app, cx)),
        TodoView::List => page = page.child(todo_list(data, app, cx)),
    }
    page
}

fn todo_canvas(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let date = selected_date(app, cx);
    let todos = data["todos"].as_array().cloned().unwrap_or_default();
    let day: Vec<&serde_json::Value> = todos
        .iter()
        .filter(|todo| todo["date"].as_str() == Some(date.as_str()))
        .collect();
    let scheduled: Vec<&serde_json::Value> = day
        .iter()
        .copied()
        .filter(|todo| todo["startMin"].is_i64())
        .collect();
    let pool: Vec<&serde_json::Value> = todos
        .iter()
        .filter(|todo| {
            (todo["date"].is_null() || todo["date"].as_str() == Some(date.as_str()))
                && todo["startMin"].is_null()
                && todo["status"] != "done"
        })
        .collect();
    let mut page = v_flex().w_full().gap_4();
    page = page.child(
        h_flex()
            .w_full()
            .items_center()
            .justify_between()
            .child(
                Button::new("todo-prev-day")
                    .small()
                    .ghost()
                    .icon(IconName::ChevronLeft)
                    .label("前一天")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let offset = cx.global::<HomeUi>().todo_day_offset;
                        cx.global_mut::<HomeUi>().todo_day_offset = offset - 1;
                        cx.notify();
                    })),
            )
            .child(subtitle(
                format!(
                    "正在看 {}",
                    if date == app.date {
                        "今天".into()
                    } else {
                        ui::format_date(&date)
                    }
                ),
                app.palette,
            ))
            .child(
                Button::new("todo-next-day")
                    .small()
                    .ghost()
                    .icon(IconName::ChevronRight)
                    .label("后一天")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let offset = cx.global::<HomeUi>().todo_day_offset;
                        cx.global_mut::<HomeUi>().todo_day_offset = offset + 1;
                        cx.notify();
                    })),
            ),
    );
    let ritual: Vec<i64> = todos
        .iter()
        .filter(|todo| {
            todo["status"] != "done"
                && todo["courseSessionId"].is_null()
                && todo["date"]
                    .as_str()
                    .map_or(true, |date| date < app.date.as_str())
        })
        .filter_map(|todo| todo["id"].as_i64())
        .collect();
    if !ritual.is_empty() {
        page = page.child(
            ui::card(app.palette)
                .bg(rgb(app.palette.primary).alpha(0.07))
                .child(
                    h_flex()
                        .items_center()
                        .gap_3()
                        .child(Icon::new(IconName::Sparkles).text_color(rgb(app.palette.primary)))
                        .child(
                            v_flex()
                                .flex_1()
                                .gap_1()
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .child("每日规划"),
                                )
                                .child(subtitle(
                                    format!(
                                        "有 {} 条逾期或未安排事项，先加入今天再排时间",
                                        ritual.len()
                                    ),
                                    app.palette,
                                )),
                        )
                        .child(
                            Button::new("todo-ritual")
                                .small()
                                .primary()
                                .label("加入今天")
                                .on_click(
                                    cx.listener(move |this, _, _, cx| this.home_move_ritual(cx)),
                                ),
                        ),
                ),
        );
    }
    if !pool.is_empty() {
        let mut pool_card = ui::section_card(&format!("未安排 {}", pool.len()), app.palette)
            .child(subtitle("拖进时间轴，或点卡片选择", app.palette));
        let mut chips = h_flex().w_full().flex_wrap().gap_2();
        for todo in pool {
            let id = todo["id"].as_i64().unwrap_or(0);
            chips = chips.child(
                Button::new(format!("pool-{id}"))
                    .small()
                    .label(format!(
                        "{} · {}",
                        todo["title"].as_str().unwrap_or(""),
                        todo["durationMin"]
                            .as_i64()
                            .map(|minutes| format!("{minutes} 分钟"))
                            .unwrap_or_else(|| "未定日期".into())
                    ))
                    .selected(cx.global::<HomeUi>().selected_todo == Some(id))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.global_mut::<HomeUi>().selected_todo = Some(id);
                        this.home_quick_schedule(id, cx);
                    })),
            );
        }
        pool_card = pool_card.child(chips);
        page = page.child(pool_card);
    }
    let now = chrono::Local::now().hour() as i64 * 60 + chrono::Local::now().minute() as i64;
    let mut timeline = ui::section_card("今日时间轴", app.palette);
    if scheduled.is_empty() {
        timeline = timeline.child(ui::empty_state(
            IconName::CalendarDays,
            "这一天还没有安排",
            "从上方未安排池加入第一件事",
            app.palette,
        ));
    }
    for hour in 6..22 {
        let mut row = h_flex().w_full().items_start().gap_3().py_1();
        row = row.child(
            div()
                .w(px(54.))
                .pt_2()
                .text_size(px(12.))
                .text_color(rgb(app.palette.subtle_foreground))
                .child(format!("{hour:02}:00")),
        );
        let mut blocks = v_flex().flex_1().gap_2();
        for todo in scheduled
            .iter()
            .filter(|todo| todo["startMin"].as_i64().unwrap_or(0) / 60 == hour)
        {
            let id = todo["id"].as_i64().unwrap_or(0);
            let done = todo["status"] == "done";
            blocks = blocks.child(
                ui::card(app.palette)
                    .bg(rgb(if done {
                        app.palette.surface_secondary
                    } else {
                        app.palette.primary
                    })
                    .alpha(if done { 1.0 } else { 0.08 }))
                    .border_color(rgb(app.palette.primary).alpha(0.25))
                    .child(
                        h_flex()
                            .items_center()
                            .gap_3()
                            .child(
                                Toggle::new(format!("timeline-todo-{id}"))
                                    .icon(IconName::Check)
                                    .checked(done)
                                    .disabled(
                                        !todo["courseSessionId"].is_null()
                                            || app.busy_todo.is_some(),
                                    )
                                    .on_click(cx.listener(move |this, checked: &bool, _, cx| {
                                        this.home_set_todo_done(id, *checked, cx)
                                    })),
                            )
                            .child(
                                v_flex()
                                    .flex_1()
                                    .gap_1()
                                    .child(
                                        div().font_weight(gpui_kit::FontWeight::SEMIBOLD).child(
                                            todo["title"].as_str().unwrap_or("").to_string(),
                                        ),
                                    )
                                    .child(subtitle(
                                        format!(
                                            "{} · {} 分钟",
                                            minute_text(todo["startMin"].as_i64().unwrap_or(0)),
                                            todo["durationMin"].as_i64().unwrap_or(30)
                                        ),
                                        app.palette,
                                    )),
                            )
                            .child(
                                Button::new(format!("timeline-edit-{id}"))
                                    .small()
                                    .ghost()
                                    .label("编辑")
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        cx.global_mut::<HomeUi>().selected_todo = Some(id);
                                        cx.global_mut::<HomeUi>().todo_editor_open = true;
                                        cx.notify();
                                    })),
                            ),
                    ),
            );
        }
        if date == app.date && now / 60 == hour {
            blocks = blocks.child(
                h_flex()
                    .items_center()
                    .gap_2()
                    .child(div().h(px(2.)).flex_1().bg(rgb(app.palette.danger)))
                    .child(subtitle(format!("现在 {}", minute_text(now)), app.palette)),
            );
        }
        row = row.child(blocks);
        timeline = timeline.child(row);
    }
    page = page.child(timeline);
    if let Some(id) = cx.global::<HomeUi>().selected_todo {
        if let Some(todo) = todos.iter().find(|todo| todo["id"].as_i64() == Some(id)) {
            page = page.child(todo_editor_card(todo, data, app, window, cx));
        }
    }
    page
}

fn todo_editor_card(
    todo: &serde_json::Value,
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let id = todo["id"].as_i64().unwrap_or(0);
    let done = todo["status"] == "done";
    let mut card = ui::section_card("待办详情", app.palette);
    card = card.child(info_row(
        "标题",
        todo["title"].as_str().unwrap_or("").into(),
        app.palette,
    ));
    card = card.child(info_row(
        "日期",
        todo["date"].as_str().unwrap_or("未安排").into(),
        app.palette,
    ));
    card = card.child(info_row(
        "分类",
        todo_category_label(todo["category"].as_str().unwrap_or("general")).into(),
        app.palette,
    ));
    if let Some(notes) = todo["notes"].as_str().filter(|notes| !notes.is_empty()) {
        card = card.child(subtitle(notes, app.palette));
    }
    card = card.child(
        h_flex()
            .gap_2()
            .child(
                Button::new("todo-detail-toggle")
                    .small()
                    .label(if done { "标记未完成" } else { "完成" })
                    .on_click(
                        cx.listener(move |this, _, _, cx| this.home_set_todo_done(id, !done, cx)),
                    ),
            )
            .child(
                Button::new("todo-detail-schedule")
                    .small()
                    .label("快排到下一空档")
                    .on_click(cx.listener(move |this, _, _, cx| this.home_quick_schedule(id, cx))),
            )
            .child(
                Button::new("todo-detail-edit")
                    .small()
                    .label("编辑")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let open = cx.global::<HomeUi>().todo_editor_open;
                        cx.global_mut::<HomeUi>().todo_editor_open = !open;
                        cx.notify();
                    })),
            )
            .child(
                Button::new("todo-detail-delete")
                    .small()
                    .danger()
                    .label("删除")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.run_home_action("todo-delete", cx, move |store, _| {
                            store.delete_todo_native(id)
                        });
                    })),
            ),
    );
    if cx.global::<HomeUi>().todo_editor_open {
        let title_key = format!("todo.edit.{id}.title");
        let time_key = format!("todo.edit.{id}.time");
        let notes_key = format!("todo.edit.{id}.notes");
        let category_key = format!("todo.edit.{id}.category");
        let priority_key = format!("todo.edit.{id}.priority");
        let duration_key = format!("todo.edit.{id}.duration");
        let title = input_control(
            title_key.clone(),
            "待办标题",
            todo["title"].as_str().unwrap_or(""),
            window,
            cx,
        );
        let time = input_control(
            time_key.clone(),
            "HH:mm",
            &todo["startMin"]
                .as_i64()
                .map(minute_text)
                .unwrap_or_default(),
            window,
            cx,
        );
        let notes = input_control(
            notes_key.clone(),
            "备注",
            todo["notes"].as_str().unwrap_or(""),
            window,
            cx,
        );
        let stored_category = text_value(cx, &category_key);
        let category = if stored_category.is_empty() {
            todo["category"].as_str().unwrap_or("general").to_string()
        } else {
            stored_category
        };
        let stored_priority = text_value(cx, &priority_key);
        let priority = stored_priority
            .parse::<i64>()
            .unwrap_or_else(|_| todo["priority"].as_i64().unwrap_or(0));
        let mut categories = h_flex().gap_2().flex_wrap();
        for (value, label) in [
            ("general", "日常"),
            ("work", "工作"),
            ("study", "学习"),
            ("health", "健康"),
            ("workout", "运动"),
            ("class", "课程"),
        ] {
            let category_key = category_key.clone();
            categories = categories.child(choice_button(
                format!("todo-category-{value}"),
                label,
                category == value,
                cx.listener(move |_, _, _, cx| {
                    cx.global_mut::<HomeUi>()
                        .values
                        .insert(category_key.clone(), value.into());
                    cx.notify();
                }),
            ));
        }
        let mut priorities = h_flex().gap_2().flex_wrap();
        for (value, label) in [(0, "低"), (1, "普通"), (2, "重要"), (3, "紧急")] {
            let priority_key = priority_key.clone();
            priorities = priorities.child(choice_button(
                format!("todo-priority-{value}"),
                label,
                priority == value,
                cx.listener(move |_, _, _, cx| {
                    cx.global_mut::<HomeUi>()
                        .values
                        .insert(priority_key.clone(), value.to_string());
                    cx.notify();
                }),
            ));
        }
        card = card
            .child(Input::new(&title).cleanable(true))
            .child(Input::new(&time).cleanable(true))
            .child(Input::new(&notes).cleanable(true))
            .child(subtitle("分类", app.palette))
            .child(categories)
            .child(subtitle("优先级", app.palette))
            .child(priorities)
            .child(stepper(
                duration_key.clone(),
                "时长",
                todo["durationMin"].as_f64().unwrap_or(30.0),
                "分钟",
                5.0,
                480.0,
                5.0,
                window,
                cx,
            ))
            .child(
                Button::new("todo-edit-save")
                    .small()
                    .primary()
                    .label("保存修改")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let title = text_value(cx, &title_key);
                        let time = text_value(cx, &time_key);
                        let notes = text_value(cx, &notes_key);
                        let category = text_value(cx, &category_key);
                        let priority = text_value(cx, &priority_key)
                            .parse::<i64>()
                            .unwrap_or(0);
                        let start = parse_time(&time);
                        let duration = number_value(cx, &duration_key, 30.0) as i64;
                        let date = selected_date(this, cx);
                        let patch = serde_json::json!({
                            "title": title,
                            "date": date,
                            "startMin": start,
                            "durationMin": duration,
                            "notes": notes,
                            "category": category,
                            "priority": priority,
                        });
                        cx.global_mut::<HomeUi>().todo_editor_open = false;
                        this.run_home_action("todo-edit", cx, move |store, _| {
                            store.update_todo_detail(id, patch)
                        });
                    })),
            );
    }
    let _ = data;
    card
}

fn parse_time(text: &str) -> Option<i64> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let mut parts = text.split(':');
    let hour = parts.next()?.parse::<i64>().ok()?;
    let minute = parts.next()?.parse::<i64>().ok()?;
    if hour <= 24 && minute < 60 {
        Some((hour * 60 + minute).min(1439))
    } else {
        None
    }
}

fn todo_week(data: &serde_json::Value, app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let week = &data["week"];
    let mut page = v_flex().w_full().gap_4();
    let mut columns = h_flex().w_full().items_start().gap_2();
    if let Some(days) = week["days"].as_array() {
        for day in days {
            let date = s(day, "date").to_string();
            let mut column = ui::card(app.palette).flex_1().p_3().gap_2();
            column = column.child(
                v_flex()
                    .gap_1()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(format!("周{} {}日", s(day, "label"), date[8..].to_string())),
                    )
                    .child(subtitle(
                        format!("{}/{} 完成", day["done"], day["total"]),
                        app.palette,
                    )),
            );
            if let Some(todos) = day["todos"].as_array() {
                for todo in todos {
                    let id = todo["id"].as_i64().unwrap_or(0);
                    let date_for_click = date.clone();
                    column = column.child(
                        Button::new(format!("week-todo-{id}"))
                            .small()
                            .w_full()
                            .label(format!(
                                "{} {}",
                                todo["startMin"]
                                    .as_i64()
                                    .map(minute_text)
                                    .unwrap_or_else(|| "--:--".into()),
                                todo["title"].as_str().unwrap_or("")
                            ))
                            .selected(cx.global::<HomeUi>().selected_todo == Some(id))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let date = date_for_click.clone();
                                let offset =
                                    chrono::NaiveDate::parse_from_str(&this.date, "%Y-%m-%d")
                                        .ok()
                                        .and_then(|today| {
                                            chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d")
                                                .ok()
                                                .map(|date| (date - today).num_days())
                                        })
                                        .unwrap_or(0);
                                cx.global_mut::<HomeUi>().todo_day_offset = offset;
                                cx.global_mut::<HomeUi>().selected_todo = Some(id);
                                cx.global_mut::<HomeUi>().todo_view = TodoView::Canvas;
                                cx.notify();
                            })),
                    );
                }
            }
            columns = columns.child(column);
        }
    }
    page = page.child(columns);
    let mut summary = ui::section_card("本周回顾", app.palette).child(subtitle(
        format!("{} – {}", week["start"], week["end"]),
        app.palette,
    ));
    summary = summary.child(
        h_flex()
            .items_center()
            .gap_6()
            .child(
                v_flex()
                    .w(px(120.))
                    .h(px(120.))
                    .rounded_full()
                    .border_8()
                    .border_color(rgb(app.palette.primary))
                    .items_center()
                    .justify_center()
                    .child(
                        v_flex()
                            .items_center()
                            .child(
                                div()
                                    .text_size(px(24.))
                                    .font_weight(gpui_kit::FontWeight::BOLD)
                                    .child(format!("{}%", (f(week, "ratio") * 100.0).round())),
                            )
                            .child(subtitle(
                                format!("{}/{} 完成", week["done"], week["total"]),
                                app.palette,
                            )),
                    ),
            )
            .child(
                v_flex()
                    .flex_1()
                    .gap_2()
                    .child(subtitle("按天完成率", app.palette))
                    .child(h_flex().h(px(64.)).items_end().gap_2().children(
                        week["days"].as_array().into_iter().flatten().map(|day| {
                            let ratio = if i(day, "total") == 0 {
                                0.06
                            } else {
                                (i(day, "done") as f64 / i(day, "total") as f64).max(0.06)
                            };
                            div()
                                .flex_1()
                                .h(relative(ratio as f32))
                                .rounded_sm()
                                .bg(rgb(app.palette.primary).alpha(0.65))
                        }),
                    ))
                    .child(subtitle(s(week, "insight"), app.palette)),
            ),
    );
    page.child(summary)
}

fn todo_list(data: &serde_json::Value, app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let todos = data["todos"].as_array().cloned().unwrap_or_default();
    let mut groups: BTreeMap<String, Vec<serde_json::Value>> = BTreeMap::new();
    for todo in &todos {
        let key = todo["date"].as_str().unwrap_or("inbox").to_string();
        groups.entry(key).or_default().push(todo.clone());
    }
    let today = chrono::NaiveDate::parse_from_str(s(data, "date"), "%Y-%m-%d").ok();
    let mut keys: Vec<String> = groups.keys().cloned().collect();
    keys.sort_by_key(|key| {
        if key == "inbox" {
            return 1_000_000_000;
        }
        let diff = today
            .and_then(|today| {
                chrono::NaiveDate::parse_from_str(key, "%Y-%m-%d")
                    .ok()
                    .map(|date| (date - today).num_days())
            })
            .unwrap_or(0);
        if diff >= 0 { diff } else { 1000 - diff }
    });
    let mut page = v_flex().w_full().gap_4();
    if keys.is_empty() {
        page = page.child(empty_card(
            IconName::ListTodo,
            "还没有待办",
            "点右上角「+」，粘贴一句话让 AI 帮你拆成待办",
            app.palette,
        ));
    }
    for key in keys {
        let items = groups.get(&key).cloned().unwrap_or_default();
        let label = if key == "inbox" {
            "收件箱".to_string()
        } else {
            let diff = today
                .and_then(|today| {
                    chrono::NaiveDate::parse_from_str(&key, "%Y-%m-%d")
                        .ok()
                        .map(|date| (date - today).num_days())
                })
                .unwrap_or(0);
            match diff {
                0 => "今天".into(),
                1 => "明天".into(),
                -1 => "昨天".into(),
                _ => ui::format_date(&key),
            }
        };
        let mut card = ui::section_card(&label, app.palette)
            .child(subtitle(format!("{} 条", items.len()), app.palette));
        for todo in items {
            if let Ok(todo) = serde_json::from_value::<Todo>(todo) {
                card = card.child(todo_row(&todo, app, cx));
            }
        }
        page = page.child(card);
    }
    page.child(subtitle(format!("共 {} 条", todos.len()), app.palette))
}

// PROGRAM

fn render_program(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let mut page = v_flex().w_full().gap_4().child(page_header(
        Route::Program,
        "程序算基线 · 日程级安排 · AI 只复盘调参",
        app,
        cx,
        None,
    ));
    let active = &data["activeProgram"];
    if active.is_null() {
        page = page.child(program_setup_card(data, app, window, cx));
        if let Some(drafts) = cx.global::<HomeUi>().program_drafts.clone() {
            page = page.child(program_compare_card(&drafts, data, app, window, cx));
        }
    } else if let Some(error) = active["blobError"]
        .as_str()
        .filter(|error| !error.is_empty())
    {
        page = page.child(empty_card(
            IconName::CircleAlert,
            "方案数据损坏",
            error,
            app.palette,
        ));
    } else {
        page = page.child(program_status_card(active, app, cx));
        page = page.child(program_actions_card(active, data, app, window, cx));
        if cx.global::<HomeUi>().program_review_open {
            page = page.child(program_review_card(active, app, cx));
        }
        if let Some(adjustments) = active["adjustments"]
            .as_array()
            .filter(|items| !items.is_empty())
        {
            let mut history = ui::section_card("调整历史", app.palette)
                .child(subtitle(format!("{} 次", adjustments.len()), app.palette));
            for adjustment in adjustments.iter().rev() {
                history = history.child(
                    v_flex()
                        .gap_2()
                        .py_3()
                        .child(
                            h_flex()
                                .items_baseline()
                                .gap_2()
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .child(format!("v{}", adjustment["version"])),
                                )
                                .child(subtitle(
                                    format!(
                                        "{} · {}",
                                        if adjustment["source"] == "ai" {
                                            "AI 复盘"
                                        } else {
                                            "手动"
                                        },
                                        adjustment["at"]
                                            .as_str()
                                            .unwrap_or("")
                                            .chars()
                                            .take(10)
                                            .collect::<String>()
                                    ),
                                    app.palette,
                                )),
                        )
                        .child(
                            div().child(adjustment["summary"].as_str().unwrap_or("").to_string()),
                        )
                        .children(adjustment["changes"].as_array().into_iter().flatten().map(
                            |change| {
                                h_flex()
                                    .gap_2()
                                    .child(subtitle(
                                        change["label"].as_str().unwrap_or(""),
                                        app.palette,
                                    ))
                                    .child(
                                        div().text_color(rgb(app.palette.subtle_foreground)).child(
                                            change["before"].as_str().unwrap_or("").to_string(),
                                        ),
                                    )
                                    .child(
                                        div().font_weight(gpui_kit::FontWeight::SEMIBOLD).child(
                                            change["after"].as_str().unwrap_or("").to_string(),
                                        ),
                                    )
                            },
                        )),
                );
            }
            page = page.child(history);
        }
    }
    if let Some(programs) = data["programs"].as_array() {
        let archived: Vec<&serde_json::Value> = programs
            .iter()
            .filter(|program| program["status"] == "archived")
            .collect();
        if !archived.is_empty() {
            let mut history = ui::section_card("历史方案", app.palette)
                .child(subtitle(format!("{} 份", archived.len()), app.palette));
            for program in archived {
                let id = program["id"].as_i64().unwrap_or(0);
                let start = program["programStatus"]["startDate"].as_str().unwrap_or("");
                let end = program["programStatus"]["endDate"].as_str().unwrap_or("");
                history = history.child(
                    Button::new(format!("history-program-{id}"))
                        .small()
                        .w_full()
                        .label(format!(
                            "{} · {} · v{} ｜ {} ~ {} · 调整 {} 次 ｜ 结营成绩单 ›",
                            goal_label(s(program, "goal")),
                            tier_label(s(program, "tier")),
                            program["version"],
                            start,
                            end,
                            program["adjustments"].as_array().map_or(0, Vec::len)
                        ))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.global_mut::<HomeUi>().wrapup_id = Some(id);
                            this.navigate(Route::ProgramWrapup, cx);
                        })),
                );
            }
            page = page.child(history);
        }
    }
    page
}

fn program_setup_card(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let setup = cx.global::<HomeUi>().program_setup.clone();
    let mut card = ui::section_card("定制你的方案", app.palette)
        .child(subtitle("保存到「我 › 个人约束」", app.palette));
    card = card.child(subtitle("每周能练几天", app.palette));
    let mut day_buttons = h_flex().flex_wrap().gap_2();
    for days in [3, 4, 5, 6] {
        day_buttons = day_buttons.child(choice_button(
            format!("program-days-{days}"),
            format!("{days} 天"),
            setup.training_days == days,
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().program_setup.training_days = days;
                cx.global_mut::<HomeUi>().program_setup.first_course_id = None;
                cx.notify();
            }),
        ));
    }
    card = card
        .child(day_buttons)
        .child(subtitle("什么时候开始", app.palette));
    let mut start_buttons = h_flex().flex_wrap().gap_2();
    for (value, label) in [
        ("today", "今天开始"),
        ("tomorrow", "明天开始"),
        ("next", "下周一"),
    ] {
        start_buttons = start_buttons.child(choice_button(
            format!("program-start-{value}"),
            label,
            setup.start_mode == value,
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().program_setup.start_mode = value.into();
                if value == "next" {
                    cx.global_mut::<HomeUi>().program_setup.first_course_id = None;
                }
                cx.notify();
            }),
        ));
    }
    card = card.child(start_buttons);
    if setup.start_mode != "next" {
        card = card.child(subtitle("首个训练日练", app.palette));
        let mut courses = h_flex().flex_wrap().gap_2();
        courses = courses.child(choice_button(
            "program-first-default",
            "按模板顺序",
            setup.first_course_id.is_none(),
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().program_setup.first_course_id = None;
                cx.notify();
            }),
        ));
        if let Some(items) = data["courses"].as_array() {
            for course in items
                .iter()
                .filter(|course| course["equipment"].as_str().unwrap_or("gym") == setup.equipment)
                .take(8)
            {
                let id = course["id"].as_str().unwrap_or("").to_string();
                let selected = setup.first_course_id.as_deref() == Some(id.as_str());
                let label = course["name"].as_str().unwrap_or(&id).to_string();
                courses = courses.child(choice_button(
                    format!("program-first-{id}"),
                    &label,
                    selected,
                    cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().program_setup.first_course_id = Some(id.clone());
                        cx.notify();
                    }),
                ));
            }
        }
        card = card.child(courses);
    }
    card = card.child(subtitle("可用器械", app.palette));
    let mut equipment = h_flex().gap_2();
    for (value, label) in [("gym", "健身房"), ("home", "居家徒手"), ("mixed", "都可以")] {
        equipment = equipment.child(choice_button(
            format!("program-equipment-{value}"),
            label,
            setup.equipment == value,
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>().program_setup.equipment = value.into();
                cx.global_mut::<HomeUi>().program_setup.first_course_id = None;
                cx.notify();
            }),
        ));
    }
    card = card.child(equipment).child(subtitle("忌口", app.palette));
    let mut restrictions = h_flex().flex_wrap().gap_2();
    for restriction in ["乳制品", "麸质", "海鲜", "蛋类", "大豆", "坚果"] {
        let selected = setup.restrictions.iter().any(|item| item == restriction);
        restrictions = restrictions.child(choice_button(
            format!("program-restriction-{restriction}"),
            restriction,
            selected,
            cx.listener(move |_, _, _, cx| {
                let selected = cx
                    .global::<HomeUi>()
                    .program_setup
                    .restrictions
                    .iter()
                    .any(|item| item == restriction);
                if selected {
                    cx.global_mut::<HomeUi>()
                        .program_setup
                        .restrictions
                        .retain(|item| item != &restriction);
                } else {
                    cx.global_mut::<HomeUi>()
                        .program_setup
                        .restrictions
                        .push(restriction.into());
                }
                cx.notify();
            }),
        ));
    }
    for restriction in &setup.restrictions {
        if !["乳制品", "麸质", "海鲜", "蛋类", "大豆", "坚果"].contains(&restriction.as_str())
        {
            let restriction = restriction.clone();
            restrictions = restrictions.child(choice_button(
                format!("program-custom-{restriction}"),
                format!("{restriction} ×"),
                true,
                cx.listener(move |_, _, _, cx| {
                    cx.global_mut::<HomeUi>()
                        .program_setup
                        .restrictions
                        .retain(|item| item != &restriction);
                    cx.notify();
                }),
            ));
        }
    }
    let custom = input_control("program.restriction", "其他忌口关键词", "", window, cx);
    card = card.child(restrictions).child(
        h_flex()
            .gap_2()
            .child(Input::new(&custom).cleanable(true).flex_1())
            .child(
                Button::new("program-restriction-add")
                    .small()
                    .label("添加")
                    .on_click(cx.listener(move |_, _, window, cx| {
                        let value = text_value(cx, "program.restriction");
                        if !value.trim().is_empty() {
                            cx.global_mut::<HomeUi>()
                                .program_setup
                                .restrictions
                                .push(value.trim().into());
                            cx.global_mut::<HomeUi>()
                                .values
                                .insert("program.restriction".into(), String::new());
                        }
                        if let Some(input) = cx
                            .global::<HomeUi>()
                            .inputs
                            .get("program.restriction")
                            .cloned()
                        {
                            input.update(cx, |input, cx| input.set_value("", window, cx));
                        }
                        cx.notify();
                    })),
            ),
    );
    card = card.child(subtitle("常练时段", app.palette));
    let mut slots = h_flex().flex_wrap().gap_2();
    slots = slots.child(choice_button(
        "program-slots-free",
        "自由安排",
        setup.slots.is_empty(),
        cx.listener(move |_, _, _, cx| {
            cx.global_mut::<HomeUi>().program_setup.slots.clear();
            cx.notify();
        }),
    ));
    for (value, label) in [("morning", "早晨"), ("noon", "午间"), ("evening", "晚间")] {
        let selected = setup.slots.iter().any(|slot| slot == value);
        slots = slots.child(choice_button(
            format!("program-slot-{value}"),
            label,
            selected,
            cx.listener(move |_, _, _, cx| {
                let selected = cx
                    .global::<HomeUi>()
                    .program_setup
                    .slots
                    .iter()
                    .any(|slot| slot == value);
                if selected {
                    cx.global_mut::<HomeUi>()
                        .program_setup
                        .slots
                        .retain(|slot| slot != value);
                } else {
                    cx.global_mut::<HomeUi>()
                        .program_setup
                        .slots
                        .push(value.into());
                }
                cx.notify();
            }),
        ));
    }
    card = card.child(slots);
    let has_drafts = cx.global::<HomeUi>().program_drafts.is_some();
    card.child(
        Button::new("program-generate")
            .primary()
            .w_full()
            .label(if has_drafts {
                "按新条件重新计算"
            } else {
                "计算三套方案"
            })
            .on_click(cx.listener(move |this, _, _, cx| this.home_generate_drafts(cx))),
    )
}

fn program_setup_json(cx: &Context<ReinApp>) -> serde_json::Value {
    let setup = &cx.global::<HomeUi>().program_setup;
    serde_json::json!({
        "trainingDays": setup.training_days,
        "equipment": setup.equipment,
        "startMode": setup.start_mode,
        "firstCourseId": setup.first_course_id,
        "slots": setup.slots,
        "restrictions": setup.restrictions,
    })
}

fn program_compare_card(
    drafts: &serde_json::Value,
    data: &serde_json::Value,
    app: &mut ReinApp,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let plans = drafts["drafts"].as_array().cloned().unwrap_or_default();
    let selected_tier = cx.global::<HomeUi>().selected_tier.clone();
    let selected = plans
        .iter()
        .find(|plan| s(plan, "tier") == selected_tier)
        .or_else(|| plans.iter().find(|plan| plan["tier"] == "balanced"));
    let mut page = v_flex().w_full().gap_4();
    if plans
        .iter()
        .any(|plan| plan["feasible"].as_bool() != Some(true))
    {
        page = page.child(
            ui::card(app.palette)
                .bg(rgb(app.palette.danger).alpha(0.08))
                .child(subtitle(
                    plans
                        .first()
                        .and_then(|plan| plan["issues"].as_array())
                        .map(|issues| {
                            issues
                                .iter()
                                .filter_map(serde_json::Value::as_str)
                                .collect::<Vec<_>>()
                                .join("；")
                        })
                        .unwrap_or_else(|| "身体数据不完整，请先在「我」页补全".into()),
                    app.palette,
                )),
        );
    }
    let view = cx.global::<HomeUi>().compare_view;
    let mut tabs = h_flex().gap_1();
    tabs = tabs.child(choice_button(
        "program-compare-matrix",
        "参数对比",
        view == CompareView::Matrix,
        cx.listener(move |_, _, _, cx| {
            cx.global_mut::<HomeUi>().compare_view = CompareView::Matrix;
            cx.notify();
        }),
    ));
    tabs = tabs.child(choice_button(
        "program-compare-load",
        "强度预览",
        view == CompareView::Load,
        cx.listener(move |_, _, _, cx| {
            cx.global_mut::<HomeUi>().compare_view = CompareView::Load;
            cx.notify();
        }),
    ));
    page = page.child(tabs);
    let mut compare = ui::section_card(
        if view == CompareView::Matrix {
            "三档参数对比"
        } else {
            "4 周负荷"
        },
        app.palette,
    );
    let mut headers = h_flex()
        .w_full()
        .gap_2()
        .pb_2()
        .child(div().w(px(120.)))
        .child(h_flex().flex_1().gap_2().children(plans.iter().map(|plan| {
            let tier = s(plan, "tier").to_string();
            Button::new(format!("program-tier-{tier}"))
                .small()
                .selected(tier == selected_tier)
                .label(plan["tierLabel"].as_str().unwrap_or(&tier))
                .on_click(cx.listener(move |_, _, _, cx| {
                    cx.global_mut::<HomeUi>().selected_tier = tier.clone();
                    cx.notify();
                }))
        })));
    compare = compare.child(headers);
    if view == CompareView::Matrix {
        for (label, key) in [
            ("每日热量", "kcal"),
            ("蛋白质", "protein"),
            ("碳水", "carb"),
            ("脂肪", "fat"),
            ("训练天数", "trainingDays"),
            ("餐次数", "mealsCount"),
        ] {
            let mut row = h_flex()
                .w_full()
                .gap_2()
                .py_2()
                .child(div().w(px(120.)).child(subtitle(label, app.palette)));
            for plan in &plans {
                let value = if key == "trainingDays" || key == "mealsCount" {
                    format!("{}", plan["params"][key].as_i64().unwrap_or(0))
                } else {
                    format!("{}", plan["params"]["targets"][key].as_i64().unwrap_or(0))
                };
                row = row.child(
                    div()
                        .flex_1()
                        .text_center()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child(value),
                );
            }
            compare = compare.child(row);
        }
    } else if let Some(plan) = selected {
        let mut legend = h_flex().flex_wrap().gap_2();
        if let Some(days) = plan["days"].as_array() {
            for week in days.chunks(7) {
                let mut row = h_flex().w_full().gap_1();
                for day in week {
                    let label = if day["rest"].as_bool() == Some(true) {
                        "休".to_string()
                    } else {
                        day["courseName"]
                            .as_str()
                            .unwrap_or("—")
                            .chars()
                            .next()
                            .unwrap_or('—')
                            .to_string()
                    };
                    row = row.child(
                        div()
                            .flex_1()
                            .h(px(38.))
                            .rounded_sm()
                            .bg(rgb(if day["rest"].as_bool() == Some(true) {
                                app.palette.surface_secondary
                            } else {
                                app.palette.sports
                            })
                            .alpha(
                                if day["rest"].as_bool() == Some(true) {
                                    1.0
                                } else {
                                    0.18
                                },
                            ))
                            .items_center()
                            .justify_center()
                            .child(label),
                    );
                    if let Some(name) = day["courseName"].as_str() {
                        legend = legend.child(tag(name, app.palette, app.palette.sports));
                    }
                }
                compare = compare.child(row);
            }
        }
        compare = compare.child(legend);
    }
    page = page.child(compare);
    if let Some(plan) = selected {
        let tier = s(plan, "tier").to_string();
        let diff = match tier.as_str() {
            "conservative" => "缺口更小、餐次更少，先建立可持续的执行节奏。",
            "aggressive" => "缺口更大、训练与餐次更多，适合执行力有富余的阶段。",
            _ => "标准缺口与训练频率，是多数人的均衡起点。",
        };
        let fit = match tier.as_str() {
            "conservative" => "刚开始调整、恢复压力较大，或上一次完成率偏低。",
            "aggressive" => "已有稳定训练与饮食记录，完成率长期超过 85%。",
            _ => "希望稳步推进，又能长期坚持的大多数人。",
        };
        page = page.child(
            ui::card(app.palette).child(
                v_flex()
                    .gap_2()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child("差在哪"),
                    )
                    .child(subtitle(diff, app.palette))
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child("这档适合"),
                    )
                    .child(subtitle(fit, app.palette)),
            ),
        );
        page = page.child(
            Button::new("program-activate")
                .primary()
                .w_full()
                .disabled(plan["feasible"].as_bool() != Some(true))
                .label(format!(
                    "启用「{}」方案",
                    plan["tierLabel"].as_str().unwrap_or("均衡")
                ))
                .on_click(cx.listener(move |_, _, _, cx| {
                    cx.global_mut::<HomeUi>().program_confirm_open = true;
                    cx.notify();
                })),
        );
        if cx.global::<HomeUi>().program_confirm_open {
            let confirm = ui::card(app.palette)
                .bg(rgb(app.palette.primary).alpha(0.07))
                .child(
                    v_flex()
                        .gap_3()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .child("启用这套方案？"),
                        )
                        .child(subtitle(
                            format!(
                                "「{}」· 4 周，从 {} 开始。",
                                plan["tierLabel"].as_str().unwrap_or("均衡"),
                                plan["startDate"].as_str().unwrap_or("")
                            ),
                            app.palette,
                        ))
                        .child(subtitle(
                            "未来 4 周的训练课写入日程表；每日营养目标同步为方案值；已有生效方案会自动归档。",
                            app.palette,
                        ))
                        .child(
                            Button::new("program-activate-confirm")
                                .primary()
                                .label("确认启用")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    let Some(plan) = cx
                                        .global::<HomeUi>()
                                        .program_drafts
                                        .as_ref()
                                        .and_then(|drafts| drafts["drafts"].as_array())
                                        .and_then(|plans| {
                                            plans.iter().find(|plan| s(plan, "tier") == tier.as_str())                                        })
                                        .cloned()
                                    else {
                                        return;
                                    };
                                    cx.global_mut::<HomeUi>().program_confirm_open = false;
                                    this.run_home_action(
                                        "program-activate",
                                        cx,
                                        move |store, date| store.activate_program(date, plan),
                                    );
                                })),
                        ),
                );
            page = page.child(confirm);
        }
    }
    page = page.child(program_evidence_card(app, cx));
    let _ = data;
    page
}

fn program_evidence_card(app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let mut card =
        ui::section_card("为什么是这样", app.palette).child(subtitle("3 条研究曲线", app.palette));
    if cx.global::<HomeUi>().program_evidence_open {
        card = card
            .child(subtitle(
                "每个肌群每周直接训练 2–3 次，比一次堆满更容易恢复与累积。",
                app.palette,
            ))
            .child(subtitle(
                "力量、休息与营养需要配套；完成率比短期强度更重要。",
                app.palette,
            ))
            .child(subtitle(
                "方案先由程序计算基线，AI 只基于执行数据提出可确认的参数调整。",
                app.palette,
            ));
    }
    card.child(
        Button::new("program-evidence")
            .small()
            .label(if cx.global::<HomeUi>().program_evidence_open {
                "收起"
            } else {
                "查看研究依据"
            })
            .on_click(cx.listener(move |_, _, _, cx| {
                let open = cx.global::<HomeUi>().program_evidence_open;
                cx.global_mut::<HomeUi>().program_evidence_open = !open;
                cx.notify();
            })),
    )
}

fn program_status_card(
    program: &serde_json::Value,
    app: &mut ReinApp,
    cx: &mut Context<ReinApp>,
) -> Div {
    let status = &program["programStatus"];
    let params = &program["blob"]["params"];
    let mut card = ui::card(app.palette)
        .bg(rgb(app.palette.primary).alpha(0.08))
        .child(
            h_flex()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .text_size(px(20.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .child(format!("第 {} 周 / {}", status["week"], status["weeks"])),
                )
                .child(tag(
                    goal_label(s(program, "goal")),
                    app.palette,
                    app.palette.primary,
                ))
                .child(tag(
                    format!("{} v{}", tier_label(s(program, "tier")), program["version"]),
                    app.palette,
                    app.palette.campus,
                ))
                .child(subtitle(
                    format!(
                        "{} 结束",
                        status["endDate"]
                            .as_str()
                            .unwrap_or("")
                            .get(5..)
                            .unwrap_or("")
                    ),
                    app.palette,
                )),
        )
        .child(progress_bar(
            f(status, "progress"),
            app.palette.primary,
            app.palette,
        ));
    if cx.global::<HomeUi>().program_strip_open {
        card = card
            .child(info_row(
                "每日热量",
                format!("{} 大卡", params["targets"]["kcal"].as_i64().unwrap_or(0)),
                app.palette,
            ))
            .child(info_row(
                "蛋白质",
                format!("{} g", params["targets"]["protein"].as_i64().unwrap_or(0)),
                app.palette,
            ))
            .child(info_row(
                "每日热量偏移",
                format!(
                    "{}{} 大卡",
                    if f(params, "kcalDelta") > 0.0 {
                        "+"
                    } else {
                        ""
                    },
                    f(params, "kcalDelta")
                ),
                app.palette,
            ))
            .child(info_row(
                "基础代谢",
                format!("{} 大卡", params["bmr"]),
                app.palette,
            ))
            .child(info_row(
                "每日消耗",
                format!("{} 大卡", params["tdee"]),
                app.palette,
            ))
            .child(subtitle(
                format!(
                    "{} ~ {} · {}餐{}练",
                    status["startDate"],
                    status["endDate"],
                    params["mealsCount"],
                    params["trainingDays"]
                ),
                app.palette,
            ));
    }
    card.child(
        Button::new("program-strip-toggle")
            .small()
            .label(if cx.global::<HomeUi>().program_strip_open {
                "收起参数"
            } else {
                "展开参数"
            })
            .on_click(cx.listener(move |_, _, _, cx| {
                let open = cx.global::<HomeUi>().program_strip_open;
                cx.global_mut::<HomeUi>().program_strip_open = !open;
                cx.notify();
            })),
    )
}

fn program_actions_card(
    program: &serde_json::Value,
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let status = &program["programStatus"];
    let ended = status["ended"].as_bool() == Some(true);
    let program_id = program["id"].as_i64().unwrap_or(0);
    let mut card = ui::section_card("方案管理", app.palette);
    if ended {
        card = card.child(
            Button::new("program-wrapup")
                .primary()
                .w_full()
                .label("生成本期成绩单 · 方案期已结束")
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.global_mut::<HomeUi>().wrapup_id = Some(program_id);
                    this.navigate(Route::ProgramWrapup, cx);
                })),
        );
    }
    let mut actions = h_flex().w_full().flex_wrap().gap_2();
    for (id, label, hint, icon) in [
        (
            "review",
            "AI 本周复盘",
            "看数据调下一周",
            IconName::WandSparkles,
        ),
        (
            "shopping",
            "本周采购清单",
            "未来 7 天食材汇总",
            IconName::ShoppingBag,
        ),
        (
            "adjust",
            "手动调参",
            "缺口 / 蛋白 / 频率",
            IconName::SlidersHorizontal,
        ),
        ("evidence", "为什么是这样", "3 条研究曲线", IconName::Info),
    ] {
        if id == "shopping" && ended {
            continue;
        }
        actions = actions.child(
            ui::card(app.palette)
                .id(format!("program-action-{id}"))
                .flex_1()
                .min_w(px(180.))
                .items_center()
                .gap_2()
                .child(Icon::new(icon).text_color(rgb(app.palette.primary)))
                .child(
                    v_flex()
                        .gap_1()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .child(label),
                        )
                        .child(subtitle(hint, app.palette)),
                )
                .on_click(cx.listener(move |_, _, _, cx| {
                    match id {
                        "review" => {
                            cx.global_mut::<HomeUi>().program_review_open = true;
                        }
                        "shopping" => {
                            cx.global_mut::<HomeUi>().program_shopping_open = true;
                        }
                        "adjust" => {
                            cx.global_mut::<HomeUi>().program_adjust_open = true;
                        }
                        _ => {
                            cx.global_mut::<HomeUi>().program_evidence_open = true;
                        }
                    }
                    cx.notify();
                })),
        );
    }
    card = card.child(actions);
    if cx.global::<HomeUi>().program_shopping_open {
        card = card.child(shopping_card(data, app, cx));
    }
    if cx.global::<HomeUi>().program_adjust_open {
        card = card.child(program_adjust_card(program, app, window, cx));
    }
    card = card.child(
        h_flex()
            .w_full()
            .items_center()
            .justify_center()
            .gap_4()
            .child(
                Button::new("program-archive")
                    .small()
                    .label("归档方案")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.run_home_action("program-archive", cx, move |store, date| {
                            store.archive_program(date, program_id)
                        });
                    })),
            )
            .child(
                Button::new("program-delete")
                    .small()
                    .danger()
                    .label(if cx.global::<HomeUi>().delete_armed {
                        "再点一次确认删除"
                    } else {
                        "删除方案"
                    })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let armed = cx.global::<HomeUi>().delete_armed;
                        if !armed {
                            cx.global_mut::<HomeUi>().delete_armed = true;
                            cx.notify();
                            return;
                        }
                        let id = program_id;
                        this.run_home_action("program-delete", cx, move |store, date| {
                            store.delete_program(date, id)
                        });
                    })),
            ),
    );
    card
}

fn program_review_card(
    program: &serde_json::Value,
    app: &mut ReinApp,
    cx: &mut Context<ReinApp>,
) -> Div {
    let report = &program["report"];
    let rate = if ip(report, "training.planned") > 0 {
        ip(report, "training.done") as f64 / ip(report, "training.planned") as f64
    } else {
        0.0
    };
    let advice = if ip(report, "training.planned") == 0 {
        "这份方案没有计划训练日，先从建立训练节奏开始。"
    } else if rate < 0.6 {
        "完成率是唯一短板。下一期先降档，把计划练完比增加强度更重要。"
    } else if rate < 0.85 {
        "节奏基本稳定。维持当前档位，优先提升执行质量。"
    } else {
        "完成率有富余，可以尝试提高一档目标。"
    };
    ui::section_card("AI 本周复盘", app.palette)
        .child(subtitle(
            "当前展示本地执行数据；连接模型后可逐条采纳 AI 建议。",
            app.palette,
        ))
        .child(info_row(
            "训练完成",
            format!(
                "{}/{} 次",
                ip(report, "training.done"),
                ip(report, "training.planned")
            ),
            app.palette,
        ))
        .child(info_row(
            "真实运动",
            format!(
                "{} 次 · {} 分钟",
                ip(report, "actual.count"),
                report["actual"]["minutes"]
            ),
            app.palette,
        ))
        .child(info_row(
            "饮食记录",
            format!("{} 天", report["recordedDays"]),
            app.palette,
        ))
        .child(info_row(
            "体重变化",
            report["weightDeltaKg"]
                .as_f64()
                .map(|value| format!("{value:+.1} kg"))
                .unwrap_or_else(|| "—".into()),
            app.palette,
        ))
        .child(subtitle(advice, app.palette))
        .child(
            Button::new("program-review-close")
                .small()
                .label("关闭")
                .on_click(cx.listener(move |_, _, _, cx| {
                    cx.global_mut::<HomeUi>().program_review_open = false;
                    cx.notify();
                })),
        )
}

fn program_adjust_card(
    program: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let params = &program["blob"]["params"];
    let program_id = program["id"].as_i64().unwrap_or(0);
    let delta_default = f(params, "kcalDelta");
    let protein_default = f(params, "proteinPerKg");
    let days_default = i(params, "trainingDays") as f64;
    let summary = input_control(
        "program.adjust.summary",
        "一句话原因（可选）",
        "",
        window,
        cx,
    );
    ui::section_card("手动调参", app.palette)
        .child(stepper(
            "program.delta",
            "每日热量偏移（大卡）",
            f(params, "kcalDelta"),
            "大卡",
            -800.0,
            600.0,
            50.0,
            window,
            cx,
        ))
        .child(stepper(
            "program.protein",
            "蛋白质（g/kg 体重）",
            f(params, "proteinPerKg"),
            "g/kg",
            1.0,
            2.4,
            0.1,
            window,
            cx,
        ))
        .child(stepper(
            "program.days",
            "每周训练天数",
            i(params, "trainingDays") as f64,
            "天",
            0.0,
            7.0,
            1.0,
            window,
            cx,
        ))
        .child(Input::new(&summary).cleanable(true))
        .child(
            Button::new("program-adjust-save")
                .small()
                .primary()
                .label("应用并重排今日起的日程")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let delta = number_value(cx, "program.delta", delta_default);
                    let protein = number_value(cx, "program.protein", protein_default);
                    let days = number_value(cx, "program.days", days_default) as i64;
                    let summary = text_value(cx, "program.adjust.summary");
                    cx.global_mut::<HomeUi>().program_adjust_open = false;
                    this.run_home_action("program-adjust", cx, move |store, date| {
                        store.adjust_program(date, program_id, delta, protein, days, summary)
                    });
                })),
        )
}

fn shopping_card(data: &serde_json::Value, app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let shopping = &data["shopping"];
    let mut card = ui::section_card("本周采购清单", app.palette).child(subtitle(
        format!(
            "{} 天 · {} · {} 天 AI 菜单 · {} 天模板菜单",
            shopping["totalDays"], shopping["range"], shopping["aiDays"], shopping["templateDays"]
        ),
        app.palette,
    ));
    if let Some(rows) = shopping["rows"].as_array() {
        for row in rows {
            let key = s(row, "key").to_string();
            let checked = row["checked"].as_bool() == Some(true);
            let amount = if let Some(grams) = row["totalGrams"].as_f64() {
                format!("{}g", grams.round())
            } else if let Some(count) = row["totalCount"].as_f64() {
                format!("{}{}", count, row["unit"].as_str().unwrap_or(""))
            } else {
                "—".into()
            };
            card = card.child(
                h_flex()
                    .w_full()
                    .items_center()
                    .gap_3()
                    .py_2()
                    .child(
                        Toggle::new(format!("shopping-{key}"))
                            .icon(IconName::Check)
                            .checked(checked)
                            .on_click(cx.listener(move |this, checked: &bool, _, cx| {
                                let key = key.clone();
                                let checked = *checked;
                                this.run_home_action("shopping-check", cx, move |store, _| {
                                    store.set_shopping_check(key, checked)
                                });
                            })),
                    )
                    .child(div().flex_1().child(s(row, "label").to_string()))
                    .child(subtitle(
                        format!("{} · {}天", s(row, "category"), row["days"]),
                        app.palette,
                    ))
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(amount),
                    ),
            );
        }
    }
    if shopping["rows"]
        .as_array()
        .map_or(true, |rows| rows.is_empty())
    {
        card = card.child(ui::empty_state(
            IconName::ShoppingBag,
            "范围内没有可汇总的菜单",
            "先生成或启用一份方案",
            app.palette,
        ));
    }
    card.child(
        Button::new("shopping-clear")
            .small()
            .label("清空勾选")
            .on_click(cx.listener(move |this, _, _, cx| {
                this.run_home_action("shopping-clear", cx, |store, _| {
                    store.clear_shopping_checks()
                })
            })),
    )
}

fn goal_label(goal: &str) -> &'static str {
    match goal {
        "cut" => "减脂",
        "bulk" => "增肌",
        _ => "保持",
    }
}

fn tier_label(tier: &str) -> &'static str {
    match tier {
        "conservative" => "保守",
        "aggressive" => "进取",
        _ => "均衡",
    }
}

fn ip(value: &serde_json::Value, path: &str) -> i64 {
    path.split('.')
        .fold(value, |value, key| &value[key])
        .as_i64()
        .or_else(|| {
            path.split('.')
                .fold(value, |value, key| &value[key])
                .as_f64()
                .map(|number| number.round() as i64)
        })
        .unwrap_or(0)
}

// WRAPUP

fn render_wrapup(
    data: &serde_json::Value,
    app: &mut ReinApp,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let programs = data["programs"].as_array().cloned().unwrap_or_default();
    let selected_id = cx.global::<HomeUi>().wrapup_id;
    let program = selected_id
        .and_then(|id| {
            programs
                .iter()
                .find(|program| program["id"].as_i64() == Some(id))
        })
        .or_else(|| {
            programs
                .iter()
                .find(|program| program["status"] == "archived")
        })
        .or_else(|| {
            programs
                .iter()
                .find(|program| program["programStatus"]["ended"].as_bool() == Some(true))
        })
        .or_else(|| {
            programs
                .iter()
                .find(|program| program["status"] == "active")
        });
    let mut page =
        v_flex()
            .w_full()
            .gap_4()
            .child(page_header(Route::ProgramWrapup, "", app, cx, None));
    let Some(program) = program else {
        return page
            .child(empty_card(
                IconName::Target,
                "没有找到这份方案",
                "回健康方案查看历史方案",
                app.palette,
            ))
            .child(
                Button::new("wrapup-missing")
                    .primary()
                    .label("回健康方案")
                    .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::Program, cx))),
            );
    };
    let Some(wrapup) = program.get("wrapup").filter(|wrapup| !wrapup.is_null()) else {
        return page.child(empty_card(
            IconName::CircleAlert,
            "结营数据读取失败",
            "方案内容可能损坏，请回健康方案查看",
            app.palette,
        ));
    };
    let report = &wrapup["report"];
    let hero = ui::card(app.palette)
        .items_center()
        .gap_3()
        .p_6()
        .child(subtitle(s(wrapup, "subtitle"), app.palette))
        .child(
            div()
                .text_size(px(24.))
                .font_weight(gpui_kit::FontWeight::BOLD)
                .child(s(wrapup, "heroTitle").to_string()),
        )
        .child(
            v_flex()
                .w(px(132.))
                .h(px(132.))
                .rounded_full()
                .border_8()
                .border_color(rgb(app.palette.sports))
                .items_center()
                .justify_center()
                .child(
                    v_flex()
                        .items_center()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(30.))
                                .font_weight(gpui_kit::FontWeight::BOLD)
                                .child(s(wrapup, "completionText").to_string()),
                        )
                        .child(subtitle("训练完成率", app.palette)),
                ),
        );
    let mut stats = h_flex().w_full().gap_3();
    for (label, value, unit) in [
        ("坚持", ip(report, "streakDays"), "天"),
        ("训练", ip(report, "training.done"), "次"),
        ("记录", ip(report, "recordedDays"), "天"),
        ("调整", ip(report, "adjustmentsCount"), "次"),
    ] {
        stats = stats.child(stat(&label, value.to_string(), unit, app.palette));
    }
    page = page.child(hero.child(stats));
    let weight = &wrapup["compare"]["weight"];
    let intake = &wrapup["compare"]["intake"];
    let frequency = &wrapup["compare"]["trainingFreq"];
    let compare = ui::section_card("开始 → 结束", app.palette)
        .child(info_row(
            "体重",
            format!(
                "{} → {} kg",
                weight["before"]
                    .as_f64()
                    .map(|value| format!("{value:.1}"))
                    .unwrap_or_else(|| "—".into()),
                weight["after"]
                    .as_f64()
                    .map(|value| format!("{value:.1}"))
                    .unwrap_or_else(|| "—".into())
            ),
            app.palette,
        ))
        .child(info_row(
            "日均摄入（有记录的日子）",
            format!(
                "{} → {} 大卡",
                intake["before"]
                    .as_i64()
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| "—".into()),
                intake["after"]
                    .as_i64()
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| "—".into())
            ),
            app.palette,
        ))
        .child(info_row(
            "训练频率",
            format!("{} → {} 次/周", frequency["before"], frequency["after"]),
            app.palette,
        ))
        .child(info_row(
            "日程完成",
            format!(
                "{}（{}/{} 项）",
                percent(ip(report, "schedule.done"), ip(report, "schedule.planned")),
                report["schedule"]["done"],
                report["schedule"]["planned"]
            ),
            app.palette,
        ))
        .child(
            div().pt_3().child(
                div()
                    .text_size(px(20.))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .child(format!("共 {} 天", report["spanDays"])),
            ),
        )
        .child(subtitle(
            format!("{} ~ {}", report["startDate"], report["endDate"]),
            app.palette,
        ))
        .child(
            h_flex()
                .flex_wrap()
                .gap_2()
                .child(tag(
                    format!("运动 {} 次", report["actual"]["count"]),
                    app.palette,
                    app.palette.sports,
                ))
                .child(tag(
                    format!("{} 分钟", report["actual"]["minutes"]),
                    app.palette,
                    app.palette.campus,
                ))
                .child(tag(
                    format!("运动消耗 {} 大卡", report["actual"]["kcal"]),
                    app.palette,
                    app.palette.nutrition,
                )),
        );
    page = page.child(compare);
    if let Some(badges) = wrapup["badges"]
        .as_array()
        .filter(|badges| !badges.is_empty())
    {
        let mut card = ui::section_card(&format!("获得 {} 枚徽章", badges.len()), app.palette);
        for badge in badges {
            card = card.child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .py_2()
                    .child(
                        div()
                            .w(px(36.))
                            .h(px(36.))
                            .rounded_full()
                            .bg(rgb(app.palette.sports).alpha(0.14))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(
                                Icon::new(match s(badge, "icon") {
                                    "flame" => IconName::Flame,
                                    "meal" => IconName::Utensils,
                                    "scale" => IconName::Scale,
                                    _ => IconName::Target,
                                })
                                .text_color(rgb(app.palette.sports)),
                            ),
                    )
                    .child(
                        v_flex()
                            .gap_1()
                            .child(
                                div()
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(s(badge, "title").to_string()),
                            )
                            .child(subtitle(s(badge, "sub"), app.palette)),
                    ),
            );
        }
        page = page.child(card);
    }
    page = page.child(
        ui::card(app.palette)
            .bg(rgb(app.palette.surface_secondary))
            .child(
                v_flex()
                    .gap_2()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child("下一期建议"),
                    )
                    .child(subtitle(s(wrapup, "nextTierText"), app.palette)),
            ),
    );
    let is_active = wrapup["isActive"].as_bool() == Some(true);
    let next_tier = s(wrapup, "nextTier").to_string();
    let program_id = program["id"].as_i64().unwrap_or(0);
    page = page.child(
        Button::new("wrapup-next")
            .primary()
            .w_full()
            .label(if is_active {
                format!("归档并开启下一期（{}档起步）", tier_label(&next_tier))
            } else {
                format!("开启下一期（{}档起步）", tier_label(&next_tier))
            })
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.global_mut::<HomeUi>().selected_tier = next_tier.clone();
                if is_active {
                    cx.global_mut::<HomeUi>().navigate_after_write = Some(Route::Program);
                    this.run_home_action("wrapup-archive", cx, move |store, date| {
                        store.archive_program(date, program_id)
                    });
                } else {
                    this.navigate(Route::Program, cx);
                }
            })),
    );
    let full = ui::section_card("完整报告", app.palette)
        .child(subtitle(
            format!("第 {} 版", wrapup["version"]),
            app.palette,
        ))
        .child(info_row(
            "日均摄入（有记录的日子）",
            format!(
                "{} · 目标 {} 大卡",
                report["avgIntake"]
                    .as_i64()
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| "—".into()),
                report["targetKcal"]
            ),
            app.palette,
        ))
        .child(info_row(
            "训练完成率",
            format!(
                "{} · {}/{} 次（含运动记录与日程勾选）",
                percent(ip(report, "training.done"), ip(report, "training.planned")),
                report["training"]["done"],
                report["training"]["planned"]
            ),
            app.palette,
        ))
        .child(info_row(
            "真实运动",
            format!(
                "{} 次 · 含跟课 {} 次 · 有记录 {} 天饮食",
                report["actual"]["count"], report["actual"]["sessions"], report["recordedDays"]
            ),
            app.palette,
        ))
        .child(info_row(
            "体重变化",
            report["weightDeltaKg"]
                .as_f64()
                .map(|value| format!("{value:+.1} kg"))
                .unwrap_or_else(|| "—".into()),
            app.palette,
        ))
        .child(subtitle(
            "计划训练日 = 当天有运动记录，或勾了方案日程；未记录的饮食日不参与平均摄入统计。",
            app.palette,
        ));
    page.child(full)
}

fn percent(done: i64, planned: i64) -> String {
    if planned == 0 {
        "—".into()
    } else {
        format!("{}%", (done as f64 / planned as f64 * 100.0).round())
    }
}

// FORMS

fn render_meal_form(
    data: &serde_json::Value,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let foods = data["foods"].as_array().cloned().unwrap_or_default();
    let selected = cx
        .global::<HomeUi>()
        .record_food
        .and_then(|id| foods.iter().find(|food| food["id"].as_i64() == Some(id)))
        .cloned();
    let search = input_control("meal.search", "搜索要记录的食物", "", window, cx);
    let note = input_control("meal.note", "备注（可选）", "", window, cx);
    let meal_type = cx
        .global::<HomeUi>()
        .values
        .get("meal.type")
        .cloned()
        .unwrap_or_else(|| "lunch".into());
    let mut card = ui::section_card("记一笔饮食", app.palette).child(subtitle(
        "选择食物、份量与餐次；营养按食物库实算。",
        app.palette,
    ));
    if let Some(food) = selected {
        card = card
            .child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .child(Icon::new(IconName::Utensils).text_color(rgb(app.palette.nutrition)))
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(
                                div()
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(s(&food, "name").to_string()),
                            )
                            .child(subtitle(
                                format!("每 100 克 {} 大卡", f(&food, "kcal").round()),
                                app.palette,
                            )),
                    )
                    .child(
                        Button::new("meal-change-food")
                            .small()
                            .label("更换")
                            .on_click(cx.listener(move |_, _, _, cx| {
                                cx.global_mut::<HomeUi>().record_food = None;
                                cx.notify();
                            })),
                    ),
            )
            .child(stepper(
                "meal.grams",
                "克重",
                number_value(cx, "meal.grams", 100.0),
                "g",
                1.0,
                2000.0,
                10.0,
                window,
                cx,
            ));
    } else {
        card = card.child(Input::new(&search).cleanable(true).prefix(IconName::Search));
        let query = text_value(cx, "meal.search").trim().to_lowercase();
        let matches: Vec<&serde_json::Value> = foods
            .iter()
            .filter(|food| query.is_empty() || s(food, "name").to_lowercase().contains(&query))
            .take(8)
            .collect();
        for food in matches {
            let id = food["id"].as_i64().unwrap_or(0);
            card = card.child(
                Button::new(format!("meal-pick-{id}"))
                    .small()
                    .w_full()
                    .label(format!(
                        "{} · {} 大卡/100g",
                        s(food, "name"),
                        f(food, "kcal").round()
                    ))
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().record_food = Some(id);
                        cx.notify();
                    })),
            );
        }
    }
    let mut meals = h_flex().gap_1();
    for (value, label) in [
        ("breakfast", "早餐"),
        ("lunch", "午餐"),
        ("dinner", "晚餐"),
        ("snack", "加餐"),
    ] {
        meals = meals.child(choice_button(
            format!("meal-type-{value}"),
            label,
            meal_type == value,
            cx.listener(move |_, _, _, cx| {
                cx.global_mut::<HomeUi>()
                    .values
                    .insert("meal.type".into(), value.into());
                cx.notify();
            }),
        ));
    }
    card = card.child(meals).child(Input::new(&note).cleanable(true));
    let food_id = cx.global::<HomeUi>().record_food;
    card = card.child(
        h_flex()
            .gap_2()
            .child(
                Button::new("meal-cancel")
                    .small()
                    .label("取消")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.global_mut::<HomeUi>().quick_add_open = false;
                        cx.global_mut::<HomeUi>().record_open = false;
                        cx.notify();
                    })),
            )
            .child(
                Button::new("meal-save")
                    .small()
                    .primary()
                    .label("保存记录")
                    .disabled(food_id.is_none())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let Some(food_id) = food_id else { return };
                        let grams = number_value(cx, "meal.grams", 100.0);
                        let meal_type = cx
                            .global::<HomeUi>()
                            .values
                            .get("meal.type")
                            .cloned()
                            .unwrap_or_else(|| "lunch".into());
                        let note = text_value(cx, "meal.note");
                        let date = this.date.clone();
                        cx.global_mut::<HomeUi>().quick_add_open = false;
                        cx.global_mut::<HomeUi>().record_open = false;
                        cx.global_mut::<HomeUi>().record_food = None;
                        this.run_home_action("meal-save", cx, move |store, _| {
                            store.log_meal(
                                food_id,
                                date,
                                meal_type,
                                grams,
                                (!note.trim().is_empty()).then_some(note.trim().to_string()),
                            )
                        });
                    })),
            ),
    );
    card
}

impl ReinApp {
    fn reload_home_route(&mut self, cx: &mut Context<Self>) {
        self.page_data.remove(&self.route);
        self.load_route_data(cx);
        cx.notify();
    }

    fn run_home_action<F>(&mut self, key: &'static str, cx: &mut Context<Self>, action: F)
    where
        F: FnOnce(Arc<NativeStore>, String) -> Result<serde_json::Value> + Send + 'static,
    {
        if cx.global::<HomeUi>().busy.contains(key) {
            return;
        }
        cx.global_mut::<HomeUi>().busy.insert(key.to_string());
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        let date = self.date.clone();
        let route = self.route;
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { action(store, date) })
                .await;
            let _ = this.update(cx, |this, cx| {
                cx.global_mut::<HomeUi>().busy.remove(key);
                match result {
                    Ok(data) => {
                        cx.global_mut::<HomeUi>().numbers.clear();
                        this.page_data.insert(route, data);
                        for other in HOME_ROUTES {
                            if other != route {
                                this.page_data.remove(&other);
                            }
                        }
                        if let Some(next) = cx.global_mut::<HomeUi>().navigate_after_write.take() {
                            this.navigate(next, cx);
                        }
                        this.load_today(cx);
                    }
                    Err(error) => {
                        cx.global_mut::<HomeUi>().navigate_after_write = None;
                        this.error = Some(error.to_string());
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn home_set_todo_done(&mut self, id: i64, done: bool, cx: &mut Context<Self>) {
        if self.busy_todo.is_some() {
            return;
        }
        if let Some(snapshot) = self.snapshot.as_mut() {
            if let Some(todo) = snapshot.todos.iter_mut().find(|todo| todo.id == id) {
                todo.status = if done { "done" } else { "todo" }.to_string();
            }
        }
        self.busy_todo = Some(id);
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        let route = self.route;
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { store.set_todo_done(id, done) })
                .await;
            let _ = this.update(cx, |this, cx| {
                this.busy_todo = None;
                match result {
                    Ok(_) => {
                        this.page_data.remove(&route);
                        for other in HOME_ROUTES {
                            if other != route {
                                this.page_data.remove(&other);
                            }
                        }
                        this.load_route_data(cx);
                        this.load_today(cx);
                    }
                    Err(error) => {
                        this.load_today(cx);
                        self_error(&mut this.error, error);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn home_create_todo(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let title = text_value(cx, "todo.new.title").trim().to_string();
        if title.is_empty() {
            self.error = Some("待办标题不能为空".into());
            cx.notify();
            return;
        }
        if let Some(input) = cx.global::<HomeUi>().inputs.get("todo.new.title").cloned() {
            input.update(cx, |input, cx| input.set_value("", window, cx));
        }
        cx.global_mut::<HomeUi>()
            .values
            .insert("todo.new.title".into(), String::new());
        let date = selected_date(self, cx);
        self.run_home_action("todo-create", cx, move |store, _| {
            store.create_scheduled_todo(title, date, None, None, "general".into())
        });
    }

    fn home_quick_schedule(&mut self, id: i64, cx: &mut Context<Self>) {
        let Some(data) = self.page_data.get(&self.route).cloned() else {
            return;
        };
        let Some(todo) = data["todos"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"].as_i64() == Some(id)))
        else {
            return;
        };
        let date = selected_date(self, cx);
        let duration = todo["durationMin"].as_i64().unwrap_or(30);
        let scheduled: Vec<(i64, i64)> = data["todos"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter(|item| item["date"].as_str() == Some(date.as_str()))
                    .filter_map(|item| {
                        let start = item["startMin"].as_i64()?;
                        let duration = item["durationMin"].as_i64().unwrap_or(30);
                        Some((start, start + duration))
                    })
                    .filter_map(|(start, end)| {
                        if start < 22 * 60 && end > 6 * 60 {
                            Some((start.max(6 * 60), end.min(22 * 60)))
                        } else {
                            None
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        let from = if date == self.date {
            let now =
                chrono::Local::now().hour() as i64 * 60 + chrono::Local::now().minute() as i64;
            now.max(6 * 60)
        } else {
            6 * 60
        };
        let mut cursor = from;
        let mut intervals = scheduled;
        intervals.sort();
        let mut start = None;
        for (busy_start, busy_end) in intervals {
            if busy_end <= cursor {
                continue;
            }
            if busy_start - cursor >= duration {
                start = Some(cursor);
                break;
            }
            cursor = cursor.max(busy_end);
        }
        let start = start.or_else(|| (cursor + duration <= 22 * 60).then_some(cursor));
        let Some(start) = start else {
            self.error = Some("今天 22 点前没有装得下的空档了".into());
            cx.notify();
            return;
        };
        let title = todo["title"].as_str().unwrap_or("").to_string();
        self.run_home_action("todo-schedule", cx, move |store, _| {
            store.update_todo_fields(id, Some(date), Some(start), Some(duration), title)
        });
    }

    fn home_move_ritual(&mut self, cx: &mut Context<Self>) {
        let Some(data) = self.page_data.get(&self.route).cloned() else {
            return;
        };
        let today = self.date.clone();
        let ids: Vec<i64> = data["todos"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter(|item| {
                        item["status"] != "done"
                            && item["courseSessionId"].is_null()
                            && item["date"]
                                .as_str()
                                .map_or(true, |date| date < today.as_str())
                    })
                    .filter_map(|item| item["id"].as_i64())
                    .collect()
            })
            .unwrap_or_default();
        if ids.is_empty() {
            self.error = Some("没有需要加入今天的待办".into());
            cx.notify();
            return;
        }
        self.run_home_action("todo-ritual", cx, move |store, date| {
            store.move_todos_to_today(date, ids)
        });
    }

    fn home_propose_target(
        &mut self,
        text: String,
        current: serde_json::Value,
        cx: &mut Context<Self>,
    ) {
        if text.trim().is_empty() {
            self.error = Some("请先描述想调整的目标".into());
            cx.notify();
            return;
        }
        let key = "ai-target";
        if cx.global::<HomeUi>().busy.contains(key) {
            return;
        }
        cx.global_mut::<HomeUi>().busy.insert(key.into());
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { store.propose_target_adjustment(text, current) })
                .await;
            let _ = this.update(cx, |this, cx| {
                cx.global_mut::<HomeUi>().busy.remove(key);
                match result {
                    Ok(proposal) => cx.global_mut::<HomeUi>().target_proposal = Some(proposal),
                    Err(error) => {
                        cx.global_mut::<HomeUi>().navigate_after_write = None;
                        this.error = Some(error.to_string());
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn home_generate_menu(&mut self, meals_count: i64, rotation: i64, cx: &mut Context<Self>) {
        let key = "menu-generate";
        if cx.global::<HomeUi>().busy.contains(key) {
            return;
        }
        cx.global_mut::<HomeUi>().busy.insert(key.into());
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        let date = self.date.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    store.generate_menu_preview(date, meals_count, rotation)
                })
                .await;
            let _ = this.update(cx, |this, cx| {
                cx.global_mut::<HomeUi>().busy.remove(key);
                match result {
                    Ok(preview) => cx.global_mut::<HomeUi>().menu_preview = Some(preview),
                    Err(error) => {
                        cx.global_mut::<HomeUi>().navigate_after_write = None;
                        this.error = Some(error.to_string());
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn home_generate_drafts(&mut self, cx: &mut Context<Self>) {
        let key = "program-generate";
        if cx.global::<HomeUi>().busy.contains(key) {
            return;
        }
        let setup = program_setup_json(cx);
        cx.global_mut::<HomeUi>().busy.insert(key.into());
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        let date = self.date.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { store.generate_program_drafts(date, setup) })
                .await;
            let _ = this.update(cx, |this, cx| {
                cx.global_mut::<HomeUi>().busy.remove(key);
                match result {
                    Ok(result) => {
                        cx.global_mut::<HomeUi>().program_drafts = result["drafts"]
                            .as_object()
                            .cloned()
                            .map(serde_json::Value::Object);
                        let selected = cx.global::<HomeUi>().selected_tier.clone();
                        if !["conservative", "balanced", "aggressive"].contains(&selected.as_str())
                        {
                            cx.global_mut::<HomeUi>().selected_tier = "balanced".into();
                        }
                    }
                    Err(error) => {
                        cx.global_mut::<HomeUi>().navigate_after_write = None;
                        this.error = Some(error.to_string());
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }
}

fn self_error(target: &mut Option<String>, error: impl std::fmt::Display) {
    *target = Some(error.to_string());
}

fn selected_date(app: &ReinApp, cx: &Context<ReinApp>) -> String {
    let offset = cx.global::<HomeUi>().todo_day_offset;
    chrono::NaiveDate::parse_from_str(&app.date, "%Y-%m-%d")
        .map(|date| {
            (date + chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string()
        })
        .unwrap_or_else(|_| app.date.clone())
}
