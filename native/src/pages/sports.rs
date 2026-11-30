use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDate, TimeZone, Utc};
use gpui_base::{h_flex, v_flex};
use gpui_component::{
    Disableable as _, Icon, Selectable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Input, InputState, Textarea, TextareaState},
    scroll::ScrollableElement as _,
    switch::Switch,
};
use gpui_kit::assets::IconName;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, AppContext as _, Context, Div, ElementId, Entity, IntoElement, ParentElement as _,
    Styled as _, Window, div, px, relative, rgb,
};
use serde_json::{Value, json};

use crate::app::ReinApp;
use crate::route::Route;
use crate::theme::ReinPalette;
use crate::ui;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static TICKER_RUNNING: AtomicBool = AtomicBool::new(false);

fn new_id(prefix: &str) -> String {
    format!(
        "{prefix}-{}-{}",
        Utc::now().timestamp_millis(),
        NEXT_ID.fetch_add(1, Ordering::Relaxed)
    )
}

#[derive(Clone)]
struct PlanDraft {
    initialized_for: String,
    id: String,
    workout_type: String,
    exercises: Vec<Value>,
    picker_for: Option<usize>,
}

impl PlanDraft {
    const fn new() -> Self {
        Self {
            initialized_for: String::new(),
            id: String::new(),
            workout_type: String::new(),
            exercises: Vec::new(),
            picker_for: None,
        }
    }
}

#[derive(Clone)]
struct ExerciseFilter {
    kind: String,
    category: String,
    muscle: String,
    equipment: String,
    sort: String,
    only_favorite: bool,
    show_hidden: bool,
}

impl ExerciseFilter {
    const fn new() -> Self {
        Self {
            kind: String::new(),
            category: String::new(),
            muscle: String::new(),
            equipment: String::new(),
            sort: String::new(),
            only_favorite: false,
            show_hidden: false,
        }
    }

    fn badge_count(&self) -> usize {
        usize::from(!self.kind.is_empty())
            + usize::from(!self.muscle.is_empty())
            + usize::from(!self.equipment.is_empty())
            + usize::from(self.only_favorite)
            + usize::from(self.sort != "recent" && !self.sort.is_empty())
    }
}

#[derive(Clone)]
struct ExerciseDraft {
    open: bool,
    initialized_for: String,
    id: String,
    kind: String,
    category: String,
    equipment: String,
    muscles: Value,
    sets: i64,
    reps: i64,
    weight: f64,
    target_sec: i64,
    duration_min: i64,
    rest_sec: i64,
}

impl ExerciseDraft {
    const fn new() -> Self {
        Self {
            open: false,
            initialized_for: String::new(),
            id: String::new(),
            kind: String::new(),
            category: String::new(),
            equipment: String::new(),
            muscles: Value::Null,
            sets: 3,
            reps: 10,
            weight: 20.0,
            target_sec: 45,
            duration_min: 20,
            rest_sec: 90,
        }
    }
}

#[derive(Clone)]
struct ManualWorkout {
    open: bool,
    group: String,
    workout_type: String,
    duration_min: f64,
    effort: i64,
    start_time: String,
}

impl ManualWorkout {
    const fn new() -> Self {
        Self {
            open: false,
            group: String::new(),
            workout_type: String::new(),
            duration_min: 30.0,
            effort: 3,
            start_time: String::new(),
        }
    }
}

#[derive(Clone)]
struct FocusTimer {
    mode: String,
    phase: String,
    active: bool,
    running: bool,
    remaining_sec: i64,
    phase_total_sec: i64,
    up_elapsed_sec: i64,
    recorded_cycles: i64,
    anchor_ms: i64,
    base_remaining_sec: i64,
    base_up_sec: i64,
    started_at_ms: i64,
    paused_accum_sec: i64,
    pause_started_ms: i64,
    completed_rounds: i64,
    linked_todo: Option<i64>,
    focus_min: i64,
    break_min: i64,
    long_break_min: i64,
    rounds_before_long_break: i64,
    max_pause_min: i64,
    plan_rounds: i64,
    plan_round: i64,
    plan_open: bool,
    settings_open: bool,
    end_open: bool,
    giveup_open: bool,
}

impl FocusTimer {
    const fn new() -> Self {
        Self {
            mode: String::new(),
            phase: String::new(),
            active: false,
            running: false,
            remaining_sec: 0,
            phase_total_sec: 0,
            up_elapsed_sec: 0,
            recorded_cycles: 0,
            anchor_ms: 0,
            base_remaining_sec: 0,
            base_up_sec: 0,
            started_at_ms: 0,
            paused_accum_sec: 0,
            pause_started_ms: 0,
            completed_rounds: 0,
            linked_todo: None,
            focus_min: 25,
            break_min: 5,
            long_break_min: 15,
            rounds_before_long_break: 4,
            max_pause_min: 9,
            plan_rounds: 4,
            plan_round: 1,
            plan_open: false,
            settings_open: false,
            end_open: false,
            giveup_open: false,
        }
    }
}

#[derive(Clone)]
struct RunTimer {
    restored_for: Option<i64>,
    phase: String,
    goal_kind: String,
    goal_time_min: i64,
    goal_distance_km: f64,
    session_id: Option<i64>,
    started_at_ms: i64,
    anchor_ms: i64,
    base_elapsed_sec: i64,
    elapsed_sec: i64,
    distance_km: f64,
    last_persist_ms: i64,
}

impl RunTimer {
    const fn new() -> Self {
        Self {
            restored_for: None,
            phase: String::new(),
            goal_kind: String::new(),
            goal_time_min: 30,
            goal_distance_km: 5.0,
            session_id: None,
            started_at_ms: 0,
            anchor_ms: 0,
            base_elapsed_sec: 0,
            elapsed_sec: 0,
            distance_km: 0.0,
            last_persist_ms: 0,
        }
    }
}

#[derive(Clone)]
struct CourseSession {
    restored_for: Option<i64>,
    active: bool,
    paused: bool,
    session_id: Option<i64>,
    plan_id: String,
    plan_name: String,
    workout_type: String,
    exercises: Vec<Value>,
    ex_index: usize,
    set_index: i64,
    phase: String,
    rest_remaining_sec: i64,
    weight_kg: f64,
    started_at_ms: i64,
    anchor_ms: i64,
    base_elapsed_sec: i64,
    elapsed_sec: i64,
    done_sets: Vec<Value>,
    last_persist_ms: i64,
}

impl CourseSession {
    const fn new() -> Self {
        Self {
            restored_for: None,
            active: false,
            paused: false,
            session_id: None,
            plan_id: String::new(),
            plan_name: String::new(),
            workout_type: String::new(),
            exercises: Vec::new(),
            ex_index: 0,
            set_index: 1,
            phase: String::new(),
            rest_remaining_sec: 0,
            weight_kg: 0.0,
            started_at_ms: 0,
            anchor_ms: 0,
            base_elapsed_sec: 0,
            elapsed_sec: 0,
            done_sets: Vec::new(),
            last_persist_ms: 0,
        }
    }
}

struct SportsUi {
    records_view: String,
    day_anchor: String,
    week_anchor: String,
    year_anchor: String,
    selected_plan: String,
    plan_draft: PlanDraft,
    plan_ex_detail: Option<usize>,
    delete_plan_open: bool,
    exercise_filter: ExerciseFilter,
    filter_open: bool,
    exercise_detail: String,
    exercise_draft: ExerciseDraft,
    manual: ManualWorkout,
    hr_open: bool,
    tutorial: String,
    detail_workout: Option<i64>,
    delete_workout: Option<i64>,
    focus: FocusTimer,
    run: RunTimer,
    course: CourseSession,
    notice: String,
}

impl SportsUi {
    const fn new() -> Self {
        Self {
            records_view: String::new(),
            day_anchor: String::new(),
            week_anchor: String::new(),
            year_anchor: String::new(),
            selected_plan: String::new(),
            plan_draft: PlanDraft::new(),
            plan_ex_detail: None,
            delete_plan_open: false,
            exercise_filter: ExerciseFilter::new(),
            filter_open: false,
            exercise_detail: String::new(),
            exercise_draft: ExerciseDraft::new(),
            manual: ManualWorkout::new(),
            hr_open: false,
            tutorial: String::new(),
            detail_workout: None,
            delete_workout: None,
            focus: FocusTimer::new(),
            run: RunTimer::new(),
            course: CourseSession::new(),
            notice: String::new(),
        }
    }
}

static SPORTS_UI: Mutex<SportsUi> = Mutex::new(SportsUi::new());

fn ui() -> MutexGuard<'static, SportsUi> {
    SPORTS_UI.lock().unwrap_or_else(|error| error.into_inner())
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn rfc3339(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .unwrap_or_else(Utc::now)
        .to_rfc3339()
}

fn array<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

fn string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn optional_string(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|item| !item.is_empty())
}

fn optional_int(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(Value::as_i64)
}

fn int(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn float(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn bool_value(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn number_text(value: f64) -> String {
    if (value - value.round()).abs() < 0.0001 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}")
    }
}

fn parse_date(raw: &str) -> NaiveDate {
    NaiveDate::parse_from_str(raw, "%Y-%m-%d").unwrap_or_else(|_| Local::now().date_naive())
}

fn shift_days(raw: &str, days: i64) -> String {
    (parse_date(raw) + ChronoDuration::days(days))
        .format("%Y-%m-%d")
        .to_string()
}

fn shift_months(raw: &str, months: i64) -> String {
    let date = parse_date(raw);
    let mut year = date.year() + (months / 12) as i32;
    let mut month = date.month() as i32 + (months % 12) as i32;
    if month > 12 {
        year += 1;
        month -= 12;
    } else if month <= 0 {
        year -= 1;
        month += 12;
    }
    let last_day = NaiveDate::from_ymd_opt(year, month as u32, 1)
        .and_then(|date| {
            let next = if month == 12 {
                NaiveDate::from_ymd_opt(year + 1, 1, 1)
            } else {
                NaiveDate::from_ymd_opt(year, month as u32 + 1, 1)
            };
            next.map(|next| next - ChronoDuration::days(1))
        })
        .map(|date| date.day())
        .unwrap_or(date.day());
    NaiveDate::from_ymd_opt(year, month as u32, date.day().min(last_day))
        .unwrap_or(date)
        .format("%Y-%m-%d")
        .to_string()
}

fn week_start(raw: &str) -> String {
    let date = parse_date(raw);
    (date - ChronoDuration::days(date.weekday().num_days_from_monday() as i64))
        .format("%Y-%m-%d")
        .to_string()
}

fn fmt_date(raw: &str) -> String {
    parse_date(raw).format("%Y年%m月%d日").to_string()
}

fn fmt_short_date(raw: &str) -> String {
    let date = parse_date(raw);
    format!("{}月{}日", date.month(), date.day())
}

fn weekday_label(raw: &str) -> &'static str {
    match parse_date(raw).weekday().num_days_from_monday() {
        0 => "一",
        1 => "二",
        2 => "三",
        3 => "四",
        4 => "五",
        5 => "六",
        _ => "日",
    }
}

fn min_to_hhmm(minutes: i64) -> String {
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

fn fmt_clock(seconds: i64) -> String {
    let seconds = seconds.max(0);
    if seconds >= 3600 {
        format!(
            "{:02}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        )
    } else {
        format!("{:02}:{:02}", seconds / 60, seconds % 60)
    }
}

fn fmt_pace(seconds: i64) -> String {
    format!("{:02}:{:02}", seconds / 60, seconds % 60)
}

fn workout_label(raw: &str) -> &'static str {
    match raw {
        "walk" => "快走",
        "hike" => "徒步",
        "stairs" => "爬楼梯",
        "chores" => "做家务",
        "dogwalk" => "遛狗",
        "run" => "跑步",
        "cycle" => "骑行",
        "hiit" => "HIIT",
        "rope" => "跳绳",
        "elliptical" => "椭圆机",
        "row" => "划船机",
        "dance" => "跳舞",
        "ball" => "球类",
        "basketball" => "篮球",
        "badminton" => "羽毛球",
        "tennis" => "网球",
        "pingpong" => "乒乓球",
        "football" => "足球",
        "golf" => "高尔夫",
        "swim" => "游泳",
        "kayak" => "皮划艇",
        "strength" => "力量训练",
        "yoga" => "瑜伽",
        "pilates" => "普拉提",
        "boxing" => "拳击",
        "martial" => "武术散打",
        "climbing" => "攀岩",
        "skate" => "滑冰轮滑",
        "ski" => "滑雪",
        _ => "其他",
    }
}

fn kind_label(raw: &str) -> &'static str {
    match raw {
        "strength" => "力量",
        "timed" => "计时",
        "cardio" => "有氧",
        _ => "其他",
    }
}

fn category_label(raw: &str) -> &'static str {
    match raw {
        "push" => "推",
        "pull" => "拉",
        "legs" => "腿",
        "core" => "核心",
        "cardio" => "有氧",
        "mobility" => "柔韧",
        _ => "其他",
    }
}

fn equipment_label(raw: &str) -> &'static str {
    match raw {
        "barbell" => "杠铃",
        "dumbbell" => "哑铃",
        "machine" => "器械",
        "cable" => "绳索",
        "bodyweight" => "自重",
        "band" => "弹力带",
        "cardio" => "有氧器械",
        _ => "其他",
    }
}

fn muscle_label(raw: &str) -> &'static str {
    match raw {
        "chest-up" | "chest-low" => "胸",
        "lats" => "背",
        "delt-ant" | "delt-lat" | "delt-post" => "肩",
        "biceps" => "肱二头肌",
        "triceps" => "肱三头肌",
        "forearm" => "前臂",
        "abs" | "obliques" => "核心",
        "glute-max" | "glute-med" | "glute-min" => "臀",
        "quads-lat" | "quads-rec" | "quads-med" | "vastus-intermedius" => "股四头肌",
        "hamstrings" => "腘绳肌",
        "calves" | "soleus" => "小腿",
        "adductors" => "大腿内侧",
        "traps-up" | "traps-mid" | "traps-low" => "斜方肌",
        "lower-back" => "下背",
        _ => "其他",
    }
}

fn estimate_plan_minutes(plan: &Value) -> i64 {
    let mut seconds = 0.0;
    for exercise in array(plan, "exercises") {
        match string(exercise, "kind").as_str() {
            "cardio" => seconds += int(exercise, "durationMin") as f64 * 60.0,
            "timed" => {
                let sets = int(exercise, "sets").max(1) as f64;
                let per = int(exercise, "targetSec").max(0) as f64;
                let rest = int(exercise, "restSec").max(0) as f64;
                seconds += sets * per + (sets - 1.0) * rest;
            }
            _ => {
                let sets = int(exercise, "sets").max(1) as f64;
                let rest = int(exercise, "restSec").max(0) as f64;
                seconds += sets * 45.0 + (sets - 1.0) * rest;
            }
        }
    }
    (seconds / 60.0).round().max(1.0) as i64
}

fn exercise_sub(exercise: &Value) -> String {
    match string(exercise, "kind").as_str() {
        "strength" => {
            let sets = int(exercise, "sets");
            let scheme = if exercise.get("reps").is_some_and(|value| !value.is_null()) {
                format!("{sets}×{}", int(exercise, "reps"))
            } else {
                format!("{sets} 组")
            };
            let weight = if exercise
                .get("weightKg")
                .is_some_and(|value| !value.is_null())
            {
                format!(" @{}kg", number_text(float(exercise, "weightKg")))
            } else {
                "（自重）".into()
            };
            format!("{scheme}{weight} · 休息 {}s", int(exercise, "restSec"))
        }
        "timed" => format!(
            "{}×{}s · 组间休息 {}s",
            int(exercise, "sets"),
            int(exercise, "targetSec"),
            int(exercise, "restSec")
        ),
        _ => format!("{} 分钟 · 有氧放松", int(exercise, "durationMin")),
    }
}

fn default_exercise() -> Value {
    json!({
        "id": new_id("exercise"),
        "exerciseId": "",
        "name": "",
        "kind": "strength",
        "sets": 3,
        "reps": 10,
        "weightKg": 20.0,
        "targetSec": null,
        "durationMin": null,
        "restSec": 60,
        "tips": "",
        "muscles": {},
    })
}

fn resolve_exercise_name(exercise: &Value, library: &[Value]) -> String {
    let id = string(exercise, "exerciseId");
    library
        .iter()
        .find(|item| string(item, "id") == id)
        .map(|item| string(item, "name"))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| string(exercise, "name"))
}

fn data(app: &ReinApp) -> Value {
    app.page_data
        .get(&app.route)
        .cloned()
        .unwrap_or_else(|| json!({}))
}

fn reload(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let route = app.route;
    let path = route.path().to_string();
    let date = app.date.clone();
    let store = app.store.clone();
    match store.route_data(&path, &date) {
        Ok(value) => {
            app.page_data.insert(route, value);
            app.error = None;
        }
        Err(error) => app.error = Some(error.to_string()),
    }
    cx.notify();
}

fn set_notice(message: impl Into<String>) {
    ui().notice = message.into();
}

fn notice_palette(palette: ReinPalette) -> Div {
    let notice = ui().notice.clone();
    if notice.is_empty() {
        div()
    } else {
        div()
            .w_full()
            .px_4()
            .py_2()
            .rounded_md()
            .bg(rgb(palette.surface_secondary))
            .text_color(rgb(palette.muted_foreground))
            .text_size(px(12.))
            .child(notice)
    }
}

fn page_header(
    route: Route,
    title: &str,
    subtitle: &str,
    palette: ReinPalette,
    cx: &mut Context<ReinApp>,
    action: Option<AnyElement>,
) -> Div {
    let mut lead = div();
    if route.back() {
        lead = lead.child(
            Button::new("sports-back")
                .ghost()
                .icon(IconName::ChevronLeft)
                .accessibility_label("返回")
                .on_click(cx.listener(move |this, _, _, cx| this.back(cx))),
        );
    }
    let mut header = h_flex().items_center().gap_3().pb_4().child(lead).child(
        v_flex()
            .flex_1()
            .gap_1()
            .child(
                div()
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .text_size(px(26.))
                    .text_color(rgb(palette.foreground))
                    .child(title.to_string()),
            )
            .child(
                div()
                    .text_size(px(13.))
                    .text_color(rgb(palette.muted_foreground))
                    .child(subtitle.to_string()),
            ),
    );
    if let Some(action) = action {
        header = header.child(action);
    }
    header
}

fn choice(id: &str, label: &str, selected: bool) -> Button {
    if selected {
        Button::new(id.to_string())
            .primary()
            .small()
            .label(label.to_string())
            .selected(true)
    } else {
        Button::new(id.to_string())
            .secondary()
            .small()
            .label(label.to_string())
    }
}

fn card_title(title: &str, palette: ReinPalette) -> Div {
    h_flex().items_center().justify_between().child(
        div()
            .text_size(px(16.))
            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
            .text_color(rgb(palette.foreground))
            .child(title.to_string()),
    )
}

fn muted_text(text: impl Into<String>, palette: ReinPalette) -> Div {
    div()
        .text_size(px(12.))
        .text_color(rgb(palette.muted_foreground))
        .child(text.into())
}

fn keyed_input(
    window: &mut Window,
    cx: &mut Context<ReinApp>,
    key: impl Into<ElementId>,
    placeholder: &str,
    default: &str,
) -> Entity<InputState> {
    let placeholder = placeholder.to_string();
    let default = default.to_string();
    window.use_keyed_state(key, cx, move |window, cx| {
        InputState::new(window, cx)
            .placeholder(placeholder)
            .default_value(default)
    })
}

fn keyed_textarea(
    window: &mut Window,
    cx: &mut Context<ReinApp>,
    key: impl Into<ElementId>,
    placeholder: &str,
    default: &str,
) -> Entity<TextareaState> {
    let placeholder = placeholder.to_string();
    let default = default.to_string();
    window.use_keyed_state(key, cx, move |window, cx| {
        TextareaState::new(window, cx)
            .placeholder(placeholder)
            .default_value(default)
    })
}

fn input_field(label: &str, input: &Entity<InputState>, palette: ReinPalette) -> Div {
    v_flex()
        .gap_2()
        .child(
            div()
                .text_size(px(12.))
                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                .text_color(rgb(palette.muted_foreground))
                .child(label.to_string()),
        )
        .child(Input::new(input).cleanable(true).w_full())
}

fn textarea_field(label: &str, input: &Entity<TextareaState>, palette: ReinPalette) -> Div {
    v_flex()
        .gap_2()
        .child(
            div()
                .text_size(px(12.))
                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                .text_color(rgb(palette.muted_foreground))
                .child(label.to_string()),
        )
        .child(Textarea::new(input).h(px(76.)).w_full())
}

type StepApply = Rc<dyn Fn(f64, &mut ReinApp, &mut Context<ReinApp>)>;

fn stepper(
    id: &str,
    label: &str,
    value: f64,
    unit: &str,
    min: f64,
    max: f64,
    step: f64,
    palette: ReinPalette,
    cx: &mut Context<ReinApp>,
    apply: StepApply,
) -> Div {
    let minus_apply = apply.clone();
    let plus_apply = apply.clone();
    h_flex()
        .items_center()
        .justify_between()
        .gap_3()
        .py_2()
        .child(
            v_flex()
                .gap_1()
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(rgb(palette.muted_foreground))
                        .child(label.to_string()),
                )
                .child(
                    h_flex()
                        .items_baseline()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(20.))
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .child(number_text(value)),
                        )
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(rgb(palette.subtle_foreground))
                                .child(unit.to_string()),
                        ),
                ),
        )
        .child(
            h_flex()
                .items_center()
                .gap_2()
                .child(
                    Button::new(format!("{id}-minus"))
                        .secondary()
                        .label("−")
                        .disabled(value <= min)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            minus_apply(-step, this, cx);
                            cx.notify();
                        })),
                )
                .child(
                    Button::new(format!("{id}-plus"))
                        .secondary()
                        .label("+")
                        .disabled(value >= max)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            plus_apply(step, this, cx);
                            cx.notify();
                        })),
                ),
        )
}

fn bars_view(bars: &[(String, f64, bool)], palette: ReinPalette) -> Div {
    let max = bars
        .iter()
        .map(|(_, value, _)| *value)
        .fold(60.0, f64::max)
        .max(1.0);
    let mut row = h_flex().w_full().justify_between().gap_1();
    for (index, (label, value, highlight)) in bars.iter().enumerate() {
        let ratio = (*value / max).clamp(0.0, 1.0);
        let color = if *highlight {
            palette.sports
        } else {
            palette.sports
        };
        row = row.child(
            v_flex()
                .flex_1()
                .min_w_0()
                .items_center()
                .gap_1()
                .child(
                    div()
                        .w(px(18.))
                        .h(px(64.))
                        .rounded_full()
                        .bg(rgb(palette.surface_secondary))
                        .flex()
                        .justify_end()
                        .child(
                            div()
                                .w_full()
                                .h(relative(ratio.max(0.015) as f32))
                                .rounded_full()
                                .bg(rgb(color).alpha(if *highlight { 1.0 } else { 0.45 })),
                        ),
                )
                .child(
                    div()
                        .text_size(px(10.))
                        .font_weight(gpui_kit::FontWeight::MEDIUM)
                        .text_color(rgb(if *highlight {
                            palette.sports
                        } else {
                            palette.muted_foreground
                        }))
                        .child(if index < 9 {
                            label.clone()
                        } else {
                            index.to_string()
                        }),
                ),
        );
    }
    row
}

fn metric_cell(label: &str, value: impl Into<String>, unit: &str, palette: ReinPalette) -> Div {
    v_flex()
        .flex_1()
        .min_w_0()
        .gap_1()
        .child(
            div()
                .text_size(px(11.))
                .text_color(rgb(palette.muted_foreground))
                .child(label.to_string()),
        )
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
                        .text_size(px(10.))
                        .text_color(rgb(palette.subtle_foreground))
                        .child(unit.to_string()),
                ),
        )
}

fn empty(icon: IconName, title: &str, hint: &str, palette: ReinPalette) -> Div {
    ui::empty_state(icon, title, hint, palette)
}

fn ensure_ticker(cx: &mut Context<ReinApp>) {
    if TICKER_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    cx.spawn(async move |this, cx| {
        loop {
            cx.background_executor().timer(Duration::from_secs(1)).await;
            let _ = this.update(cx, |app, cx| tick_app(app, cx));
        }
    })
    .detach();
}

fn tick_app(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let current = now_ms();
    let mut focus_records = Vec::new();
    let mut run_snapshot = None;
    let mut course_snapshot = None;
    let mut active = false;
    {
        let mut state = ui();
        focus_records = tick_focus(&mut state.focus, current);
        active = state.focus.active || state.run.phase == "running" || state.course.active;
        run_snapshot = tick_run(&mut state.run, current);
        course_snapshot = tick_course(&mut state.course, current);
    }
    let had_focus_records = !focus_records.is_empty();
    for record in focus_records {
        if let Err(error) = app.store.sports_save_pomodoro(record) {
            app.error = Some(error.to_string());
        }
    }
    if let Some((id, snapshot)) = run_snapshot {
        if let Err(error) = app.store.sports_snapshot_session(id, 0, 1, 0.0, snapshot) {
            app.error = Some(error.to_string());
        }
    }
    if let Some((id, ex_index, set_index, weight, snapshot)) = course_snapshot {
        if let Err(error) = app
            .store
            .sports_snapshot_session(id, ex_index, set_index, weight, snapshot)
        {
            app.error = Some(error.to_string());
        }
    }
    if had_focus_records {
        reload(app, cx);
    } else if active {
        cx.notify();
    }
}

fn focus_record(focus: &FocusTimer, completed: bool, started_at: i64, ended_at: i64) -> Value {
    let focus_min = if completed {
        focus.focus_min.max(1)
    } else {
        ((ended_at - started_at).max(0) as f64 / 60_000.0)
            .round()
            .max(1.0) as i64
    };
    json!({
        "todoId": focus.linked_todo,
        "startedAt": rfc3339(started_at),
        "endedAt": rfc3339(ended_at),
        "focusMin": focus_min,
        "breakMin": if completed { focus.break_min } else { 0 },
        "completed": completed,
    })
}

fn enter_focus_break(focus: &mut FocusTimer, current: i64) {
    let long = focus.completed_rounds > 0
        && focus.completed_rounds % focus.rounds_before_long_break.max(1) == 0;
    focus.phase = "break".into();
    focus.phase_total_sec = if long {
        focus.long_break_min
    } else {
        focus.break_min
    }
    .max(1)
        * 60;
    focus.remaining_sec = focus.phase_total_sec;
    focus.base_remaining_sec = focus.remaining_sec;
    focus.anchor_ms = current;
    focus.running = true;
    focus.pause_started_ms = 0;
}

fn finish_focus_plan_if_done(focus: &mut FocusTimer) {
    if focus.plan_round >= focus.plan_rounds.max(1) {
        focus.active = false;
        focus.running = false;
        focus.phase = "focus".into();
        focus.plan_round = 1;
        focus.remaining_sec = focus.focus_min.max(1) * 60;
        focus.phase_total_sec = focus.remaining_sec;
    }
}

fn tick_focus(focus: &mut FocusTimer, current: i64) -> Vec<Value> {
    let mut records = Vec::new();
    if !focus.active {
        return records;
    }
    if focus.mode == "up" {
        if focus.running {
            focus.up_elapsed_sec =
                focus.base_up_sec + ((current - focus.anchor_ms).max(0) / 1000) as i64;
            let cycle = focus.focus_min.max(1) * 60;
            let crossed = focus.up_elapsed_sec / cycle;
            while focus.recorded_cycles < crossed {
                focus.recorded_cycles += 1;
                focus.completed_rounds += 1;
                let end = current - (focus.up_elapsed_sec - focus.recorded_cycles * cycle) * 1000;
                records.push(focus_record(focus, true, end - cycle * 1000, end));
            }
        }
        return records;
    }

    if focus.running {
        focus.remaining_sec =
            focus.base_remaining_sec - ((current - focus.anchor_ms).max(0) / 1000) as i64;
        if focus.remaining_sec <= 0 {
            focus.remaining_sec = 0;
            if focus.phase == "focus" {
                records.push(focus_record(focus, true, focus.started_at_ms, current));
                focus.completed_rounds += 1;
                if focus.plan_round < focus.plan_rounds.max(1) {
                    enter_focus_break(focus, current);
                } else {
                    finish_focus_plan_if_done(focus);
                }
            } else if focus.plan_round < focus.plan_rounds.max(1) {
                focus.plan_round += 1;
                focus.phase = "focus".into();
                focus.phase_total_sec = focus.focus_min.max(1) * 60;
                focus.remaining_sec = focus.phase_total_sec;
                focus.base_remaining_sec = focus.remaining_sec;
                focus.anchor_ms = current;
                focus.started_at_ms = current;
                focus.running = true;
            } else {
                finish_focus_plan_if_done(focus);
            }
        }
    } else if focus.pause_started_ms > 0 && focus.max_pause_min > 0 {
        let paused =
            focus.paused_accum_sec + ((current - focus.pause_started_ms).max(0) / 1000) as i64;
        if paused >= focus.max_pause_min * 60 {
            let invested = focus.phase_total_sec - focus.remaining_sec;
            if focus.phase == "focus" && invested >= 60 {
                records.push(focus_record(focus, false, focus.started_at_ms, current));
            }
            focus.pause_started_ms = 0;
            focus.paused_accum_sec = 0;
            if focus.phase == "focus" {
                if focus.plan_round < focus.plan_rounds.max(1) {
                    enter_focus_break(focus, current);
                } else {
                    finish_focus_plan_if_done(focus);
                }
            } else {
                finish_focus_plan_if_done(focus);
            }
        }
    }
    records
}

fn run_state(run: &RunTimer) -> Value {
    json!({
        "kind": "run",
        "phase": run.phase,
        "goalKind": run.goal_kind,
        "goalTimeMin": run.goal_time_min,
        "goalDistanceKm": run.goal_distance_km,
        "accumMs": run.elapsed_sec * 1000,
        "distanceM": run.distance_km * 1000.0,
        "points": [],
        "pausedMs": 0,
        "pauseCount": 0,
        "autoPauseMs": 0,
        "autoPauseCount": 0,
        "gapMs": 0,
        "gapSlowCount": 0,
        "gapFastCount": 0,
        "gapDropCount": 0,
        "finalKm": if run.phase == "summary" { Some(run.distance_km) } else { None },
    })
}

fn tick_run(run: &mut RunTimer, current: i64) -> Option<(i64, Value)> {
    if run.phase == "running" {
        run.elapsed_sec = run.base_elapsed_sec + ((current - run.anchor_ms).max(0) / 1000) as i64;
    }
    let due = run.session_id.is_some()
        && run.phase == "running"
        && current - run.last_persist_ms >= 15_000;
    if due {
        run.last_persist_ms = current;
        run.session_id.map(|id| (id, run_state(run)))
    } else {
        None
    }
}

fn course_state(course: &CourseSession) -> Value {
    json!({
        "kind": "course",
        "phase": course.phase,
        "paused": course.paused,
        "exIndex": course.ex_index,
        "setIndex": course.set_index,
        "weightKg": course.weight_kg,
        "elapsedSec": course.elapsed_sec,
        "doneSets": &course.done_sets,
    })
}

fn tick_course(course: &mut CourseSession, current: i64) -> Option<(i64, i64, i64, f64, Value)> {
    if !course.active {
        return None;
    }
    if !course.paused {
        course.elapsed_sec =
            course.base_elapsed_sec + ((current - course.anchor_ms).max(0) / 1000) as i64;
        if course.phase == "rest" {
            course.rest_remaining_sec = (course.rest_remaining_sec - 1).max(0);
            if course.rest_remaining_sec == 0 {
                course.set_index += 1;
                course.phase = "exercise".into();
            }
        }
    }
    let due = course.session_id.is_some() && current - course.last_persist_ms >= 15_000;
    if due {
        course.last_persist_ms = current;
        course.session_id.map(|id| {
            (
                id,
                course.ex_index as i64,
                course.set_index,
                course.weight_kg,
                course_state(course),
            )
        })
    } else {
        None
    }
}

fn restore_run(run: &mut RunTimer, session: &Value) {
    let Some(id) = session.get("id").and_then(Value::as_i64) else {
        return;
    };
    if run.restored_for == Some(id) {
        return;
    }
    let state = session.get("state").unwrap_or(&Value::Null);
    if state.get("kind").and_then(Value::as_str) != Some("run") {
        return;
    }
    run.restored_for = Some(id);
    run.session_id = Some(id);
    run.phase = string(state, "phase");
    if run.phase.is_empty() {
        run.phase = "paused".into();
    }
    run.goal_kind = string(state, "goalKind");
    if run.goal_kind.is_empty() {
        run.goal_kind = "open".into();
    }
    run.goal_time_min = int(state, "goalTimeMin").max(5);
    run.goal_distance_km = float(state, "goalDistanceKm").max(0.5);
    run.elapsed_sec = int(state, "accumMs").max(0) / 1000;
    run.distance_km = float(state, "distanceM") / 1000.0;
    run.started_at_ms = now_ms() - run.elapsed_sec * 1000;
    run.base_elapsed_sec = run.elapsed_sec;
    run.anchor_ms = now_ms();
    run.last_persist_ms = now_ms();
}

fn restore_course(course: &mut CourseSession, session: &Value, plans: &[Value]) {
    let Some(id) = session.get("id").and_then(Value::as_i64) else {
        return;
    };
    if course.restored_for == Some(id) {
        return;
    }
    let plan_id = string(session, "planId");
    let Some(plan) = plans.iter().find(|plan| string(plan, "id") == plan_id) else {
        return;
    };
    let state = session.get("state").unwrap_or(&Value::Null);
    course.restored_for = Some(id);
    course.active = true;
    course.session_id = Some(id);
    course.plan_id = plan_id;
    course.plan_name = string(plan, "name");
    course.workout_type = string(plan, "workoutType");
    course.exercises = array(plan, "exercises").to_vec();
    course.ex_index = int(state, "exIndex").max(0) as usize;
    course.set_index = int(state, "setIndex").max(1);
    course.phase = string(state, "phase");
    if course.phase.is_empty() {
        course.phase = "exercise".into();
    }
    course.paused = bool_value(state, "paused");
    course.weight_kg = float(state, "weightKg");
    course.elapsed_sec = int(state, "elapsedSec").max(0);
    course.done_sets = array(state, "doneSets").to_vec();
    course.started_at_ms = now_ms() - course.elapsed_sec * 1000;
    course.base_elapsed_sec = course.elapsed_sec;
    course.anchor_ms = now_ms();
    course.last_persist_ms = now_ms();
}

pub fn render(
    route: Route,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    ensure_ticker(cx);
    if !app.page_data.contains_key(&route) {
        if let Some(error) = app.error.clone() {
            return div()
                .w_full()
                .child(empty(
                    IconName::CircleAlert,
                    "读取失败",
                    &error,
                    app.palette,
                ))
                .child(
                    Button::new("sports-retry")
                        .secondary()
                        .label("重试")
                        .on_click(cx.listener(move |this, _, _, cx| reload(this, cx))),
                )
                .into_any_element();
        }
        return div()
            .w_full()
            .child(empty(
                route.icon(),
                "正在读取…",
                "运动数据正在加载",
                app.palette,
            ))
            .into_any_element();
    }

    let rendered = match route {
        Route::Sports => render_sports(app, window, cx),
        Route::SportsSettings => render_sports_settings(app, cx),
        Route::SportsSettingsRun => render_run_settings(app, window, cx),
        Route::SportsSettingsCourse => render_course_settings(app, cx),
        Route::SportsPlans => render_plans(app, cx),
        Route::SportsPlanDetail => render_plan_detail(app, window, cx),
        Route::SportsPlanEdit => render_plan_edit(app, window, cx),
        Route::SportsExercises => render_exercises(app, window, cx),
        Route::SportsRecords => render_records(app, window, cx),
        Route::Focus => render_focus(app, window, cx),
        Route::Record => render_record(app, cx),
        Route::SessionRun => render_run(app, window, cx),
        _ => render_sports(app, window, cx),
    };
    rendered.into_any_element()
}

fn render_sports(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let week = array(&value, "weekWorkouts");
    let today = app.date.clone();
    let week_minutes: f64 = week.iter().map(|item| float(item, "durationMin")).sum();
    let week_kcal: f64 = week.iter().map(|item| float(item, "kcal")).sum();
    let today_kcal: f64 = week
        .iter()
        .filter(|item| string(item, "date") == today)
        .map(|item| float(item, "kcal"))
        .sum();
    let latest = week.iter().max_by_key(|item| int(item, "id"));
    let start = week_start(&today);
    let day_bars = (0..7)
        .map(|offset| {
            let date = shift_days(&start, offset);
            let minutes = week
                .iter()
                .filter(|item| string(item, "date") == date)
                .map(|item| float(item, "durationMin"))
                .sum();
            (weekday_label(&date).to_string(), minutes, date == today)
        })
        .collect::<Vec<_>>();

    let mut week_card = ui::card(palette)
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_size(px(17.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .child("本周运动"),
                )
                .child(
                    h_flex()
                        .items_center()
                        .gap_2()
                        .child(muted_text(
                            format!(
                                "{} 分钟 · {} 大卡",
                                number_text(week_minutes),
                                number_text(week_kcal)
                            ),
                            palette,
                        ))
                        .child(
                            Button::new("sports-records")
                                .secondary()
                                .small()
                                .label("详情")
                                .icon(IconName::ChevronRight)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.navigate(Route::SportsRecords, cx)
                                })),
                        ),
                ),
        )
        .child(bars_view(&day_bars, palette))
        .child(ui::divider(palette))
        .child(muted_text(
            format!(
                "今日消耗 {} 大卡，已计入「能量与营养」",
                number_text(today_kcal)
            ),
            palette,
        ));
    if let Some(latest) = latest {
        week_card = week_card.child(ui::divider(palette)).child(
            h_flex()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .w(px(30.))
                        .h(px(30.))
                        .rounded_md()
                        .bg(rgb(palette.sports).alpha(0.14))
                        .text_color(rgb(palette.sports))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(
                            workout_label(&string(latest, "type"))
                                .chars()
                                .next()
                                .unwrap_or('运')
                                .to_string(),
                        ),
                )
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .child(string(latest, "name")),
                        )
                        .child(muted_text(
                            format!(
                                "{} · {} 分钟",
                                fmt_date(&string(latest, "date")),
                                number_text(float(latest, "durationMin"))
                            ),
                            palette,
                        )),
                ),
        );
    }

    let mut quick = h_flex().gap_3();
    for (id, label, icon, route) in [
        ("run", "跑步", IconName::Footprints, Route::SessionRun),
        ("manual", "手动记", IconName::Pencil, Route::Sports),
        (
            "exercises",
            "动作库",
            IconName::ListChecks,
            Route::SportsExercises,
        ),
    ] {
        let button = Button::new(format!("sports-quick-{id}"))
            .secondary()
            .w_full()
            .h(px(82.))
            .on_click(cx.listener(move |this, _, _, cx| {
                if id == "manual" {
                    ui().manual.open = true;
                    cx.notify();
                } else {
                    this.navigate(route, cx);
                }
            }))
            .child(
                v_flex()
                    .items_center()
                    .gap_2()
                    .child(Icon::new(icon).text_color(rgb(palette.sports)))
                    .child(
                        div()
                            .text_size(px(12.))
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(label),
                    ),
            );
        quick = quick.child(button);
    }

    let plans = array(&value, "plans");
    let mut plan_card = ui::card(palette).child(
        h_flex()
            .items_center()
            .justify_between()
            .child(
                div()
                    .text_size(px(17.))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .child("训练课程"),
            )
            .child(
                Button::new("sports-all-plans")
                    .ghost()
                    .small()
                    .label("全部课程")
                    .icon(IconName::ChevronRight)
                    .on_click(
                        cx.listener(move |this, _, _, cx| this.navigate(Route::SportsPlans, cx)),
                    ),
            ),
    );
    if plans.is_empty() {
        plan_card = plan_card.child(
            Button::new("sports-first-plan")
                .secondary()
                .w_full()
                .label("创建第一个训练课程")
                .icon(IconName::Plus)
                .on_click(cx.listener(move |this, _, _, cx| {
                    ui().selected_plan = "new".into();
                    this.navigate(Route::SportsPlanEdit, cx);
                })),
        );
    } else {
        for plan in plans.iter().take(3) {
            let id = string(plan, "id");
            let name = string(plan, "name");
            let subtitle = string(plan, "subtitle");
            let minutes = estimate_plan_minutes(plan);
            let count = array(plan, "exercises").len();
            let edit_id = id.clone();
            plan_card = plan_card.child(
                Button::new(format!("sports-plan-{id}"))
                    .ghost()
                    .w_full()
                    .p_0()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        ui().selected_plan = edit_id.clone();
                        this.navigate(Route::SportsPlanDetail, cx);
                    }))
                    .child(
                        h_flex()
                            .items_center()
                            .gap_3()
                            .py_2()
                            .child(
                                v_flex()
                                    .flex_1()
                                    .gap_1()
                                    .child(
                                        div()
                                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                            .child(name.clone()),
                                    )
                                    .child(muted_text(
                                        if subtitle.is_empty() {
                                            format!("{count} 个动作 · 约 {minutes} 分钟")
                                        } else {
                                            format!(
                                                "{subtitle} · {count} 个动作 · 约 {minutes} 分钟"
                                            )
                                        },
                                        palette,
                                    )),
                            )
                            .child(Icon::new(IconName::ChevronRight).small()),
                    ),
            );
        }
        plan_card = plan_card.child(
            Button::new("sports-new-plan")
                .secondary()
                .w_full()
                .label("新建课程")
                .icon(IconName::Plus)
                .on_click(cx.listener(move |this, _, _, cx| {
                    ui().selected_plan = "new".into();
                    this.navigate(Route::SportsPlanEdit, cx);
                })),
        );
    }

    let library = array(&value, "exercises");
    let workout_sets = array(&value, "workoutSets");
    let week_set_count = workout_sets
        .iter()
        .filter(|set| {
            string(set, "date") >= start
                && string(set, "date") <= shift_days(&start, 6)
                && !bool_value(set, "warmup")
        })
        .count();
    let mut insights = div().grid().grid_cols(2).gap_4();
    if week_set_count > 0 {
        let mut by_category: BTreeMap<String, i64> = BTreeMap::new();
        for set in workout_sets.iter().filter(|set| {
            string(set, "date") >= start
                && string(set, "date") <= shift_days(&start, 6)
                && !bool_value(set, "warmup")
        }) {
            let exercise_id = string(set, "exerciseId");
            let category = library
                .iter()
                .find(|exercise| string(exercise, "id") == exercise_id)
                .map(|exercise| category_label(&string(exercise, "category")).to_string())
                .unwrap_or_else(|| "其他".into());
            *by_category.entry(category).or_default() += 1;
        }
        let mut card = ui::card(palette).child(card_title("运动负荷", palette));
        for (category, count) in by_category.iter().take(5) {
            card = card.child(
                h_flex()
                    .items_center()
                    .justify_between()
                    .child(muted_text(category, palette))
                    .child(format!("{count} 组")),
            );
        }
        insights = insights.child(card);
    }

    let mut strength: BTreeMap<String, (String, f64, i64)> = BTreeMap::new();
    for set in workout_sets {
        if bool_value(set, "warmup") {
            continue;
        }
        let key = optional_string(set, "exerciseId")
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| string(set, "exerciseName"));
        let entry = strength
            .entry(key)
            .or_insert_with(|| (string(set, "exerciseName"), float(set, "weightKg"), 0));
        entry.1 = entry.1.max(float(set, "weightKg"));
        entry.2 += 1;
    }
    if !strength.is_empty() {
        let mut card = ui::card(palette).child(card_title("力量进步", palette));
        for (_, (name, weight, count)) in strength.iter().take(4) {
            card = card.child(
                h_flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::MEDIUM)
                            .child(name.clone()),
                    )
                    .child(muted_text(
                        format!("最高 {} kg · {count} 组", number_text(*weight)),
                        palette,
                    )),
            );
        }
        insights = insights.child(card);
    }

    let workout_todos = array(&value, "dayTodos")
        .iter()
        .filter(|todo| string(todo, "category") == "workout")
        .collect::<Vec<_>>();
    let todo_input = keyed_input(window, cx, "sports-workout-todo", "添加运动待办", "");
    let mut todo_card = ui::card(palette)
        .child(card_title("运动计划", palette))
        .child(
            h_flex()
                .gap_2()
                .child(Input::new(&todo_input).cleanable(true).w_full())
                .child(
                    Button::new("sports-add-workout-todo")
                        .primary()
                        .icon(IconName::Plus)
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let title = todo_input.read(cx).value().to_string();
                            if title.trim().is_empty() {
                                set_notice("待办标题不能为空");
                                cx.notify();
                                return;
                            }
                            let result = this.store.sports_create_todo(
                                title.trim().to_string(),
                                this.date.clone(),
                                "workout".into(),
                            );
                            match result {
                                Ok(_) => {
                                    todo_input
                                        .update(cx, |input, cx| input.set_value("", window, cx));
                                    set_notice("已添加运动待办");
                                    reload(this, cx);
                                }
                                Err(error) => {
                                    set_notice(error.to_string());
                                    cx.notify();
                                }
                            }
                        })),
                ),
        );
    if workout_todos.is_empty() {
        todo_card = todo_card.child(empty(
            IconName::ListTodo,
            "还没有待办",
            "点上方「添加待办」开始，带时间的会出现在时间线里",
            palette,
        ));
    } else {
        for todo in workout_todos {
            let id = int(&todo, "id");
            let done = string(&todo, "status") == "done";
            let title = string(&todo, "title");
            todo_card =
                todo_card.child(
                    h_flex()
                        .items_center()
                        .gap_3()
                        .child(
                            Button::new(format!("sports-todo-{id}"))
                                .ghost()
                                .icon(if done {
                                    IconName::Check
                                } else {
                                    IconName::Plus
                                })
                                .accessibility_label(if done {
                                    "标记为未完成"
                                } else {
                                    "标记为完成"
                                })
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.set_todo_done(id, !done, cx)
                                })),
                        )
                        .child(
                            div()
                                .flex_1()
                                .text_color(rgb(if done {
                                    palette.subtle_foreground
                                } else {
                                    palette.foreground
                                }))
                                .child(if done { format!("✓ {title}") } else { title }),
                        )
                        .child(muted_text(
                            optional_int(&todo, "startMin")
                                .map(min_to_hhmm)
                                .unwrap_or_else(|| "收件箱".into()),
                            palette,
                        )),
                );
        }
    }

    let action = h_flex()
        .gap_2()
        .child(
            Button::new("sports-heart-rate")
                .secondary()
                .icon(IconName::Heart)
                .label("设备管理")
                .on_click(cx.listener(move |this, _, _, cx| {
                    ui().hr_open = true;
                    cx.notify();
                })),
        )
        .child(
            Button::new("sports-settings")
                .secondary()
                .icon(IconName::Settings)
                .accessibility_label("运动设置")
                .on_click(
                    cx.listener(move |this, _, _, cx| this.navigate(Route::SportsSettings, cx)),
                ),
        );

    let mut page = div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::Sports,
            "运动",
            "",
            palette,
            cx,
            Some(action.into_any_element()),
        ))
        .child(
            h_flex()
                .items_start()
                .gap_4()
                .child(week_card.flex_1())
                .child(quick.w(px(360.)).flex_none()),
        )
        .child(plan_card)
        .child(insights)
        .child(todo_card)
        .child(notice_palette(palette));
    if ui().manual.open {
        page = page.child(render_manual_workout(app, window, cx));
    }
    if ui().hr_open {
        page = page.child(render_heart_rate_panel(app, cx));
    }
    page
}

fn render_heart_rate_panel(app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    ui::card(palette)
        .child(card_title("心率设备", palette))
        .child(muted_text(
            "当前原生页面尚未接入蓝牙扫描。跑步与训练记录仍可正常使用，心率估算不会伪装成已连接。",
            palette,
        ))
        .child(
            Button::new("close-heart-rate")
                .secondary()
                .label("关闭")
                .on_click(cx.listener(move |_, _, _, cx| {
                    ui().hr_open = false;
                    cx.notify();
                })),
        )
}

fn render_manual_workout(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let manual = ui().manual.clone();
    let groups = [
        ("daily", "走路日常"),
        ("cardio", "跑跳有氧"),
        ("ball", "球类"),
        ("water", "水上"),
        ("gym", "力量场馆"),
        ("outdoor", "户外其他"),
    ];
    let types = WORKOUT_TYPES
        .iter()
        .filter(|(_, group)| *group == manual.group)
        .collect::<Vec<_>>();
    let selected_type = if manual.workout_type.is_empty() {
        types
            .first()
            .map(|(key, _)| *key)
            .unwrap_or("other")
            .to_string()
    } else {
        manual.workout_type.clone()
    };
    let met = workout_met(&selected_type, manual.effort);
    let weight = data(app)
        .get("weightKg")
        .and_then(Value::as_f64)
        .unwrap_or(70.0);
    let estimate = (met * 3.5 * weight / 200.0 * manual.duration_min).round();
    let kcal_input = keyed_input(
        window,
        cx,
        "sports-manual-kcal",
        "消耗大卡",
        &estimate.to_string(),
    );
    let name_input = keyed_input(window, cx, "sports-manual-name", "运动名称", "");
    let time_input = keyed_input(window, cx, "sports-manual-time", "开始时刻（可选）", "");

    let mut group_row = h_flex().gap_2().flex_wrap();
    for (key, label) in groups {
        group_row = group_row.child(
            choice(&format!("manual-group-{key}"), label, manual.group == key).on_click(
                cx.listener(move |this, _, _, cx| {
                    let mut state = ui();
                    state.manual.group = key.into();
                    let first = WORKOUT_TYPES
                        .iter()
                        .find(|(_, group)| *group == key)
                        .map(|(workout, _)| *workout)
                        .unwrap_or("other");
                    state.manual.workout_type = first.into();
                    drop(state);
                    reload(this, cx);
                }),
            ),
        );
    }
    let mut type_row = h_flex().gap_2().flex_wrap();
    for (key, label) in types {
        type_row = type_row.child(
            choice(
                &format!("manual-type-{key}"),
                label,
                selected_type.as_str() == *key,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                ui().manual.workout_type = (*key).into();
                reload(this, cx);
            })),
        );
    }
    let mut effort_row = h_flex().gap_2().flex_wrap();
    for (value, label) in [
        (1, "毫不累"),
        (2, "有点累"),
        (3, "适中"),
        (4, "挺累"),
        (5, "累坏了"),
    ] {
        effort_row = effort_row.child(
            choice(
                &format!("manual-effort-{value}"),
                label,
                manual.effort == value,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                ui().manual.effort = value;
                reload(this, cx);
            })),
        );
    }

    ui::card(palette)
        .child(card_title("记运动", palette))
        .child(group_row)
        .child(type_row)
        .child(stepper(
            "manual-duration",
            "运动时间",
            manual.duration_min,
            "分钟",
            1.0,
            600.0,
            5.0,
            palette,
            cx,
            Rc::new(move |delta, _, _| {
                ui().manual.duration_min = (ui().manual.duration_min + delta).clamp(1.0, 600.0);
            }),
        ))
        .child(input_field("开始时刻（可选）", &time_input, palette))
        .child(effort_row)
        .child(input_field(
            "消耗（大卡，可填实测值）",
            &kcal_input,
            palette,
        ))
        .child(muted_text(
            format!(
                "估算依据：{} 公斤 × {} 分钟 × 体感 {}",
                number_text(weight),
                number_text(manual.duration_min),
                manual.effort
            ),
            palette,
        ))
        .child(input_field("名称（可选）", &name_input, palette))
        .child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("manual-save")
                        .primary()
                        .label("保存运动")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let kcal = kcal_input
                                .read(cx)
                                .value()
                                .to_string()
                                .parse::<f64>()
                                .unwrap_or(estimate);
                            let custom_name = name_input.read(cx).value().to_string();
                            let name = if custom_name.trim().is_empty() {
                                format!(
                                    "{} · {}分钟",
                                    workout_label(&selected_type),
                                    number_text(this.ui_manual_duration())
                                )
                            } else {
                                custom_name.trim().to_string()
                            };
                            let start_time = time_input.read(cx).value().to_string();
                            let start_min = parse_hhmm(&start_time);
                            let result = this.store.sports_create_workout(json!({
                                "name": name,
                                "type": selected_type,
                                "date": this.date,
                                "startMin": start_min,
                                "durationMin": this.ui_manual_duration(),
                                "effort": this.ui_manual_effort(),
                                "kcal": kcal,
                                "note": null,
                            }));
                            match result {
                                Ok(_) => {
                                    ui().manual.open = false;
                                    set_notice("运动已保存");
                                    reload(this, cx);
                                }
                                Err(error) => {
                                    set_notice(error.to_string());
                                    cx.notify();
                                }
                            }
                        })),
                )
                .child(
                    Button::new("manual-close")
                        .secondary()
                        .label("取消")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().manual.open = false;
                            cx.notify();
                        })),
                ),
        )
}

trait ManualWorkoutExt {
    fn ui_manual_duration(&self) -> f64;
    fn ui_manual_effort(&self) -> i64;
}

impl ManualWorkoutExt for ReinApp {
    fn ui_manual_duration(&self) -> f64 {
        ui().manual.duration_min
    }

    fn ui_manual_effort(&self) -> i64 {
        ui().manual.effort
    }
}

const WORKOUT_TYPES: &[(&str, &str)] = &[
    ("walk", "快走"),
    ("hike", "徒步"),
    ("stairs", "爬楼梯"),
    ("chores", "做家务"),
    ("dogwalk", "遛狗"),
    ("run", "跑步"),
    ("cycle", "骑行"),
    ("hiit", "HIIT"),
    ("rope", "跳绳"),
    ("elliptical", "椭圆机"),
    ("row", "划船机"),
    ("dance", "跳舞"),
    ("ball", "球类"),
    ("basketball", "篮球"),
    ("badminton", "羽毛球"),
    ("tennis", "网球"),
    ("pingpong", "乒乓球"),
    ("football", "足球"),
    ("golf", "高尔夫"),
    ("swim", "游泳"),
    ("kayak", "皮划艇"),
    ("strength", "力量训练"),
    ("yoga", "瑜伽"),
    ("pilates", "普拉提"),
    ("boxing", "拳击"),
    ("martial", "武术散打"),
    ("climbing", "攀岩"),
    ("skate", "滑冰轮滑"),
    ("ski", "滑雪"),
    ("other", "其他"),
];

fn workout_met(kind: &str, effort: i64) -> f64 {
    let low = match kind {
        "walk" => 2.8,
        "hike" => 3.5,
        "stairs" => 4.0,
        "chores" => 2.5,
        "dogwalk" => 2.0,
        "run" => 8.0,
        "cycle" => 5.0,
        "hiit" => 7.0,
        "rope" => 8.8,
        "elliptical" => 4.6,
        "row" => 4.0,
        "dance" => 4.5,
        "ball" | "basketball" => 4.5,
        "badminton" => 3.5,
        "tennis" => 4.0,
        "pingpong" => 2.5,
        "football" => 5.0,
        "golf" => 3.0,
        "swim" => 6.0,
        "kayak" => 4.0,
        "strength" => 3.5,
        "yoga" => 2.5,
        "pilates" => 2.5,
        "boxing" => 5.0,
        "martial" => 4.0,
        "climbing" => 5.0,
        "skate" => 4.5,
        "ski" => 5.0,
        _ => 3.5,
    };
    let high = match kind {
        "walk" => 4.3,
        "hike" => 6.5,
        "stairs" => 9.0,
        "chores" => 4.0,
        "dogwalk" => 3.8,
        "run" => 11.5,
        "cycle" => 10.0,
        "hiit" => 12.0,
        "rope" => 12.3,
        "elliptical" => 8.0,
        "row" => 10.0,
        "dance" => 8.5,
        "ball" | "basketball" => 8.0,
        "badminton" => 7.0,
        "tennis" => 8.0,
        "pingpong" => 5.5,
        "football" => 9.5,
        "golf" => 4.5,
        "swim" => 10.5,
        "kayak" => 8.0,
        "strength" => 6.5,
        "yoga" => 4.0,
        "pilates" => 5.0,
        "boxing" => 10.0,
        "martial" => 8.0,
        "climbing" => 9.0,
        "skate" => 8.5,
        "ski" => 8.5,
        _ => 6.5,
    };
    if effort <= 2 {
        low
    } else if effort == 3 {
        (low + high) / 2.0
    } else {
        high
    }
}

fn parse_hhmm(raw: &str) -> Option<i64> {
    let mut parts = raw.trim().split(':');
    let hour = parts.next()?.parse::<i64>().ok()?;
    let minute = parts.next()?.parse::<i64>().ok()?;
    if parts.next().is_some() || !(0..24).contains(&hour) || !(0..60).contains(&minute) {
        return None;
    }
    Some(hour * 60 + minute)
}

fn render_sports_settings(app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let mut rows = ui::card(palette).gap_0().p_0();
    for (index, (title, subtitle, icon, route)) in [
        (
            "跑步设置",
            "自动暂停 · 后台记录 · 锁屏保活",
            IconName::Footprints,
            Route::SportsSettingsRun,
        ),
        (
            "课程设置",
            "训练准备时长、课程与动作",
            IconName::Dumbbell,
            Route::SportsSettingsCourse,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        if index > 0 {
            rows = rows.child(ui::divider(palette));
        }
        rows = rows.child(
            Button::new(route.path())
                .ghost()
                .w_full()
                .p_0()
                .child(ui::settings_row(title, subtitle, icon, palette))
                .on_click(cx.listener(move |this, _, _, cx| this.navigate(route, cx))),
        );
    }
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::SportsSettings,
            "运动设置",
            "",
            palette,
            cx,
            None,
        ))
        .child(rows)
        .child(muted_text(
            "这些设置只影响运动模块，随时可以改；改完从下一次训练 / 跑步生效。",
            palette,
        ))
}

fn render_run_settings(app: &mut ReinApp, _window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let prefs = value.get("prefs").cloned().unwrap_or_else(|| json!({}));
    let auto_pause = bool_value(&prefs, "autoPauseOn");
    let pace = int(&prefs, "autoPausePaceSec").max(300);
    let tutorial = ui().tutorial.clone();
    let mut page = div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::SportsSettingsRun,
            "跑步设置",
            "",
            palette,
            cx,
            None,
        ))
        .child(
            ui::card(palette)
                .child(card_title("自动暂停", palette))
                .child(
                    h_flex()
                        .items_center()
                        .justify_between()
                        .child(v_flex().gap_1().child("自动暂停").child(muted_text(
                            format!("慢于 {}/km 自动停表，快起来自动继续", fmt_pace(pace)),
                            palette,
                        )))
                        .child(
                            Switch::new("run-auto-pause")
                                .checked(auto_pause)
                                .label("自动暂停")
                                .on_click(cx.listener(move |this, checked, _, cx| {
                                    let _ = this.store.sports_set_pref(
                                        "rein.native.run.autoPauseOn",
                                        i64::from(*checked),
                                    );
                                    set_notice(if *checked {
                                        "已开启自动暂停"
                                    } else {
                                        "已关闭自动暂停"
                                    });
                                    reload(this, cx);
                                })),
                        ),
                )
                .child(muted_text(
                    "自动暂停期间不计入时长与配速；站立不动约 10 秒进入，走动后自动恢复。",
                    palette,
                )),
        )
        .child(
            ui::card(palette)
                .child(card_title("后台记录", palette))
                .child(status_row(
                    "定位授权",
                    "当前平台无需原生前台服务",
                    IconName::MapPin,
                    palette,
                ))
                .child(status_row(
                    "通知权限",
                    "当前平台无需保活",
                    IconName::Bell,
                    palette,
                ))
                .child(status_row(
                    "原生保活",
                    "当前平台无需保活",
                    IconName::BatteryCharging,
                    palette,
                ))
                .child(muted_text(
                    "当前版本没有原生前台服务（桌面 / 浏览器）；下面的教程只适用于 Android 手机。",
                    palette,
                ))
                .child(
                    Button::new("run-status-refresh")
                        .secondary()
                        .icon(IconName::RefreshCw)
                        .label("刷新状态")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_notice("状态已刷新：当前平台无需原生前台服务");
                            reload(this, cx);
                        })),
                ),
        );
    let mut tutorials = ui::card(palette)
        .child(card_title("后台教程", palette))
        .child(muted_text(
            "不同厂商的菜单名称略有不同，按关键词找即可；做完回到本页，状态行会自己刷新。",
            palette,
        ));
    for (key, title, subtitle, icon) in [
        (
            "background",
            "跑步时拿不到后台数据",
            "熄屏后没有轨迹？检查定位、电池与通知",
            IconName::Footprints,
        ),
        (
            "killed",
            "跑步后台被杀",
            "省电模式或系统清理结束进程后，怎么恢复",
            IconName::ShieldAlert,
        ),
    ] {
        tutorials = tutorials.child(
            Button::new(format!("tutorial-{key}"))
                .ghost()
                .w_full()
                .p_0()
                .child(ui::settings_row(title, subtitle, icon, palette))
                .on_click(cx.listener(move |_, _, _, cx| {
                    let mut state = ui();
                    state.tutorial = if state.tutorial == key {
                        String::new()
                    } else {
                        key.into()
                    };
                    cx.notify();
                })),
        );
    }
    if !tutorial.is_empty() {
        let steps: &[(&str, &str)] = if tutorial == "background" {
            &[
                (
                    "位置权限设为「始终」",
                    "系统设置 › 应用 › Rein › 权限 › 位置，选择「始终允许」。",
                ),
                (
                    "关闭电池优化",
                    "系统设置 › 电池 / 省电 › Rein，选择「无限制」或「不优化」。",
                ),
                ("允许通知", "系统设置 › 应用 › Rein › 通知，允许通知。"),
                (
                    "锁屏测试一次",
                    "开跑后锁屏 1 分钟再解锁，轨迹不断点就说明设置生效。",
                ),
            ]
        } else {
            &[
                (
                    "在多任务界面锁定 Rein",
                    "打开最近任务，点按 Rein 卡片上的锁形图标。",
                ),
                (
                    "允许自启动 / 后台运行",
                    "系统设置 › 应用 › Rein，打开「自启动」「后台运行」。",
                ),
                ("关闭省电模式", "系统设置 › 电池，退出省电 / 超级省电模式。"),
                (
                    "被杀后重新打开 Rein",
                    "按快照接续即可，不要先结束旧记录再重新开跑。",
                ),
            ]
        };
        let mut detail = ui::card(palette).child(card_title(
            if tutorial == "background" {
                "跑步时拿不到后台数据"
            } else {
                "跑步后台被杀"
            },
            palette,
        ));
        for (index, (title, description)) in steps.iter().enumerate() {
            detail = detail.child(
                h_flex()
                    .items_start()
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
                        v_flex()
                            .gap_1()
                            .child(
                                div()
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(*title),
                            )
                            .child(muted_text(*description, palette)),
                    ),
            );
        }
        page = page.child(detail);
    }
    page = page.child(tutorials).child(muted_text(
        "自动暂停已从开跑准备页移到这里；准备页不再放开关。",
        palette,
    ));
    page
}

fn status_row(label: &str, value: &str, icon: IconName, palette: ReinPalette) -> Div {
    h_flex()
        .items_center()
        .justify_between()
        .gap_3()
        .py_2()
        .child(
            h_flex()
                .items_center()
                .gap_2()
                .child(
                    Icon::new(icon)
                        .small()
                        .text_color(rgb(palette.subtle_foreground)),
                )
                .child(label.to_string()),
        )
        .child(
            div()
                .text_size(px(12.))
                .text_color(rgb(palette.muted_foreground))
                .child(value.to_string()),
        )
}

fn render_course_settings(app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let prefs = value.get("prefs").cloned().unwrap_or_else(|| json!({}));
    let prep = int(&prefs, "prepSec").clamp(1, 30) as f64;
    let mut rows = ui::card(palette).gap_0().p_0();
    for (index, (title, subtitle, icon, route)) in [
        (
            "我的课程",
            "全部课程、计划与最近使用",
            IconName::ClipboardList,
            Route::SportsPlans,
        ),
        (
            "动作库",
            "课程的唯一动作来源：查看与编辑",
            IconName::ListChecks,
            Route::SportsExercises,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        if index > 0 {
            rows = rows.child(ui::divider(palette));
        }
        rows = rows.child(
            Button::new(route.path())
                .ghost()
                .w_full()
                .p_0()
                .child(ui::settings_row(title, subtitle, icon, palette))
                .on_click(cx.listener(move |this, _, _, cx| this.navigate(route, cx))),
        );
    }
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::SportsSettingsCourse,
            "课程设置",
            "",
            palette,
            cx,
            None,
        ))
        .child(
            ui::card(palette)
                .child(card_title("训练准备时长", palette))
                .child(stepper(
                    "course-prep",
                    "准备时长",
                    prep,
                    "秒",
                    1.0,
                    30.0,
                    1.0,
                    palette,
                    cx,
                    Rc::new(move |delta, this, cx| {
                        let next = (prep + delta).clamp(1.0, 30.0) as i64;
                        if let Err(error) = this
                            .store
                            .sports_set_pref("rein.native.sports.prepSec", next)
                        {
                            set_notice(error.to_string());
                        }
                        reload(this, cx);
                    }),
                ))
                .child(muted_text(
                    "每组开始前「准备姿势」的倒计时，给摆姿势、握杠留时间；改完从下一组生效。",
                    palette,
                ))
                .child(muted_text(
                    "改完从下一组训练生效；零散停顿用训练气泡的暂停，比把准备时长调大更准确。",
                    palette,
                )),
        )
        .child(
            ui::card(palette)
                .child(card_title("课程与动作", palette))
                .child(rows),
        )
}

fn render_plans(app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let plans = array(&value, "plans");
    let seed = value.get("seed").cloned().unwrap_or_else(|| json!({}));
    let mut page = div().w_full().flex().flex_col().gap_4().child(page_header(
        Route::SportsPlans,
        "全部课程",
        "最近使用的排在前面",
        palette,
        cx,
        None,
    ));
    if int(&seed, "latestVersion") > int(&seed, "currentVersion") {
        let mut banner =
            ui::card(palette).child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .child(Icon::new(IconName::Sparkles).text_color(rgb(palette.sports)))
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(div().font_weight(gpui_kit::FontWeight::SEMIBOLD).child(
                                format!(
                                    "内置课程有更新（{} → {}）",
                                    int(&seed, "currentVersion"),
                                    int(&seed, "latestVersion")
                                ),
                            ))
                            .child(muted_text("不会自动覆盖，由你选一种方式", palette)),
                    ),
            );
        for (key, label) in [
            ("migrate", "合并新版（推荐）"),
            ("override", "整体换成新版"),
            ("keep", "暂不更新"),
        ] {
            banner = banner.child(
                Button::new(format!("seed-{key}"))
                    .secondary()
                    .small()
                    .label(label)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        match this.store.sports_apply_seed(key) {
                            Ok(_) => set_notice("课程更新已应用"),
                            Err(error) => set_notice(error.to_string()),
                        }
                        reload(this, cx);
                    })),
            );
        }
        page = page.child(banner);
    }
    page = page.child(
        Button::new("plans-new")
            .primary()
            .w_full()
            .icon(IconName::Plus)
            .label("新建课程")
            .on_click(cx.listener(move |this, _, _, cx| {
                ui().selected_plan = "new".into();
                this.navigate(Route::SportsPlanEdit, cx);
            })),
    );
    if plans.is_empty() {
        page = page.child(empty(
            IconName::Plus,
            "还没有训练课程",
            "点上方「新建课程」创建一个",
            palette,
        ));
    } else {
        let mut grid = div().grid().grid_cols(2).gap_4();
        for plan in plans {
            let id = string(plan, "id");
            let name = string(plan, "name");
            let subtitle = optional_string(plan, "subtitle").unwrap_or_else(|| "自定义课程".into());
            let minutes = estimate_plan_minutes(plan);
            let count = array(plan, "exercises").len();
            let used = optional_string(plan, "lastUsedAt")
                .map(|_| "最近使用".to_string())
                .unwrap_or_else(|| "未使用".into());
            grid = grid.child(
                Button::new(format!("plan-row-{id}"))
                    .ghost()
                    .w_full()
                    .p_0()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        ui().selected_plan = id.clone();
                        this.navigate(Route::SportsPlanDetail, cx);
                    }))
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
                                            .child(name),
                                    )
                                    .child(muted_text(
                                        format!("约 {minutes} 分钟 ｜ {subtitle} · {count} 个动作"),
                                        palette,
                                    )),
                            )
                            .child(
                                v_flex()
                                    .items_end()
                                    .gap_1()
                                    .child(ui::badge(
                                        workout_label(&string(plan, "workoutType")),
                                        palette.sports,
                                        palette.foreground,
                                    ))
                                    .child(muted_text(used, palette)),
                            )
                            .child(Icon::new(IconName::ChevronRight).small()),
                    ),
            );
        }
        page = page.child(ui::card(palette).child(grid));
    }
    page.child(notice_palette(palette))
}

fn render_plan_detail(app: &mut ReinApp, _window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let selected = ui().selected_plan.clone();
    let plan = array(&value, "plans")
        .iter()
        .find(|plan| string(plan, "id") == selected)
        .cloned();
    let Some(plan) = plan else {
        return div()
            .w_full()
            .child(page_header(
                Route::SportsPlanDetail,
                "课程详情",
                "",
                palette,
                cx,
                None,
            ))
            .child(empty(
                IconName::Search,
                "课程不存在或已删除",
                "回到全部课程看看其他内容",
                palette,
            ));
    };
    let name = string(&plan, "name");
    let id = string(&plan, "id");
    let library = array(&value, "exercises");
    let subtitle = optional_string(&plan, "subtitle").unwrap_or_else(|| "自定义课程".into());
    let minutes = estimate_plan_minutes(&plan);
    let exercises = array(&plan, "exercises");
    let active = value.get("activeSession").cloned().unwrap_or(Value::Null);
    let active_id = active.get("id").and_then(Value::as_i64);
    let active_plan = string(&active, "planId");
    let course = ui().course.clone();
    if active_id.is_some() && course.restored_for != active_id {
        restore_course(&mut ui().course, &active, array(&value, "plans"));
    }
    let course = ui().course.clone();
    let same_course = course.active && course.plan_id == id;

    let edit_action = Button::new("plan-edit")
        .secondary()
        .icon(IconName::Pencil)
        .accessibility_label("编辑课程")
        .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::SportsPlanEdit, cx)));
    let mut page = div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::SportsPlanDetail,
            &name,
            "",
            palette,
            cx,
            Some(edit_action.into_any_element()),
        ))
        .child(
            v_flex()
                .gap_2()
                .child(
                    div()
                        .text_size(px(22.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .child(format!("约 {minutes} 分钟")),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .flex_wrap()
                        .child(muted_text(subtitle, palette))
                        .child(ui::badge(
                            workout_label(&string(&plan, "workoutType")),
                            palette.sports,
                            palette.foreground,
                        ))
                        .child(ui::badge(
                            format!("{} 个动作", exercises.len()),
                            palette.surface_tertiary,
                            palette.foreground,
                        )),
                ),
        );

    if same_course {
        page = page.child(render_course_session(app, cx));
    } else if active_id.is_some() {
        let is_run = active_plan == "__run__";
        page = page.child(
            ui::card(palette)
                .child(card_title(
                    if is_run {
                        "正在跑步，请先接续"
                    } else {
                        "正在上另一门课程，请先接续"
                    },
                    palette,
                ))
                .child(muted_text(
                    "已有进行中的会话，不能同时开启新的训练。",
                    palette,
                ))
                .child(
                    Button::new("plan-conflict-go")
                        .primary()
                        .label(if is_run {
                            "回到跑步"
                        } else {
                            "回到进行中的训练"
                        })
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if is_run {
                                this.navigate(Route::SessionRun, cx);
                            } else {
                                ui().selected_plan = active_plan.clone();
                                this.navigate(Route::SportsPlanDetail, cx);
                            }
                        })),
                ),
        );
    }

    let mut grid = div().grid().grid_cols(2).gap_3();
    for (index, exercise) in exercises.iter().enumerate() {
        let display_name = resolve_exercise_name(exercise, library);
        let summary = exercise_sub(exercise);
        let group = optional_string(exercise, "group").unwrap_or_else(|| (index + 1).to_string());
        grid = grid.child(
            Button::new(format!("plan-exercise-{index}"))
                .ghost()
                .w_full()
                .p_0()
                .on_click(cx.listener(move |_, _, _, cx| {
                    ui().plan_ex_detail = Some(index);
                    cx.notify();
                }))
                .child(
                    h_flex()
                        .items_center()
                        .gap_3()
                        .p_3()
                        .child(
                            div()
                                .min_w(px(34.))
                                .h(px(34.))
                                .px_2()
                                .rounded_full()
                                .bg(rgb(palette.surface_secondary))
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(group),
                        )
                        .child(
                            v_flex()
                                .flex_1()
                                .gap_1()
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .child(display_name),
                                )
                                .child(muted_text(summary, palette)),
                        )
                        .child(Icon::new(IconName::ChevronDown).small()),
                ),
        );
    }
    page = page.child(ui::card(palette).child(grid));
    if !same_course && active_id.is_none() {
        let plan_for_start = plan.clone();
        page = page.child(
            Button::new("plan-start")
                .primary()
                .w_full()
                .icon(IconName::Play)
                .label(format!("开始「{name}」"))
                .on_click(cx.listener(move |this, _, _, cx| {
                    start_course(this, &plan_for_start, cx);
                })),
        );
    }
    page = page.child(
        Button::new("plan-delete")
            .danger()
            .w_full()
            .icon(IconName::Trash)
            .label("删除课程")
            .on_click(cx.listener(move |_, _, _, cx| {
                ui().delete_plan_open = true;
                cx.notify();
            })),
    );
    if ui().delete_plan_open {
        page = page.child(
            ui::card(palette)
                .child(card_title("删除课程", palette))
                .child(muted_text(
                    format!("删除「{name}」后，课程从列表移除且无法恢复；用它跑过的训练记录仍在"),
                    palette,
                ))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("plan-delete-cancel")
                                .secondary()
                                .label("取消")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    ui().delete_plan_open = false;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("plan-delete-confirm")
                                .danger()
                                .label("确认删除")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    match this.store.sports_delete_plan(&id) {
                                        Ok(_) => {
                                            ui().delete_plan_open = false;
                                            set_notice("课程已删除");
                                            this.navigate(Route::SportsPlans, cx);
                                            reload(this, cx);
                                        }
                                        Err(error) => {
                                            set_notice(error.to_string());
                                            cx.notify();
                                        }
                                    }
                                })),
                        ),
                ),
        );
    }
    if let Some(index) = ui().plan_ex_detail {
        if let Some(exercise) = exercises.get(index) {
            page = page.child(render_plan_exercise_detail(exercise, library, palette, cx));
        }
    }
    page.child(notice_palette(palette))
}

fn render_plan_exercise_detail(
    exercise: &Value,
    library: &[Value],
    palette: ReinPalette,
    cx: &mut Context<ReinApp>,
) -> Div {
    let name = resolve_exercise_name(exercise, library);
    let exercise_id = string(exercise, "exerciseId");
    let record = library
        .iter()
        .find(|item| string(item, "id") == exercise_id);
    let tips = optional_string(exercise, "tips")
        .or_else(|| record.and_then(|item| optional_string(item, "tips")))
        .unwrap_or_default();
    let steps = record
        .map(|item| array(item, "steps").to_vec())
        .unwrap_or_default();
    let muscles = record
        .map(|item| item.get("muscles").cloned().unwrap_or_else(|| json!({})))
        .unwrap_or_else(|| {
            exercise
                .get("muscles")
                .cloned()
                .unwrap_or_else(|| json!({}))
        });
    let mut card = ui::card(palette)
        .child(card_title("动作详情", palette))
        .child(
            div()
                .text_size(px(19.))
                .font_weight(gpui_kit::FontWeight::BOLD)
                .child(name),
        )
        .child(muted_text(exercise_sub(exercise), palette));
    if !tips.is_empty() {
        card = card.child(tips);
    }
    if !steps.is_empty() {
        card = card.child(
            v_flex()
                .gap_2()
                .child(
                    div()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child("动作要领"),
                )
                .children(steps.iter().enumerate().map(|(index, step)| {
                    muted_text(
                        format!("{}. {}", index + 1, step.as_str().unwrap_or_default()),
                        palette,
                    )
                })),
        );
    }
    if let Some(map) = muscles.as_object() {
        let labels = map
            .iter()
            .map(|(key, level)| {
                format!(
                    "{} {}",
                    muscle_label(key),
                    if level.as_i64().unwrap_or(0) == 3 {
                        "主攻"
                    } else if level.as_i64().unwrap_or(0) == 2 {
                        "辅助"
                    } else {
                        "稳定"
                    }
                )
            })
            .collect::<Vec<_>>();
        if !labels.is_empty() {
            card = card.child(muted_text(
                format!("激活肌群：{}", labels.join(" · ")),
                palette,
            ));
        }
    }
    card.child(
        Button::new("close-plan-exercise")
            .secondary()
            .label("关闭")
            .on_click(cx.listener(move |_, _, _, cx| {
                ui().plan_ex_detail = None;
                cx.notify();
            })),
    )
}

fn start_course(app: &mut ReinApp, plan: &Value, cx: &mut Context<ReinApp>) {
    let plan_id = string(plan, "id");
    let plan_name = string(plan, "name");
    let workout_type = string(plan, "workoutType");
    let exercises = array(plan, "exercises").to_vec();
    if exercises.is_empty() {
        set_notice("至少添加一个动作");
        cx.notify();
        return;
    }
    let started = now_ms();
    let mut course = CourseSession::new();
    course.active = true;
    course.paused = false;
    course.plan_id = plan_id.clone();
    course.plan_name = plan_name.clone();
    course.workout_type = workout_type;
    course.exercises = exercises;
    course.phase = "exercise".into();
    course.started_at_ms = started;
    course.anchor_ms = started;
    course.weight_kg = float(&course.exercises[0], "weightKg");
    let state = course_state(&course);
    match app
        .store
        .sports_start_session(plan_id, plan_name, rfc3339(started), state)
    {
        Ok(id) => {
            course.session_id = Some(id);
            course.restored_for = Some(id);
            ui().course = course;
            set_notice("训练已开始");
            reload(app, cx);
        }
        Err(error) => {
            set_notice(error.to_string());
            cx.notify();
        }
    }
}

fn render_course_session(app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let course = ui().course.clone();
    let Some(exercise) = course.exercises.get(course.ex_index) else {
        return div();
    };
    let name = string(exercise, "name");
    let sets = int(exercise, "sets").max(1);
    let resting = course.phase == "rest";
    let mut panel = ui::card(palette)
        .child(card_title(&course.plan_name, palette))
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_size(px(18.))
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child(name),
                )
                .child(muted_text(
                    format!(
                        "第 {} / {sets} 组 · {}",
                        course.set_index,
                        fmt_clock(course.elapsed_sec)
                    ),
                    palette,
                )),
        );
    if resting {
        panel = panel.child(
            v_flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .text_size(px(32.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .child(fmt_clock(course.rest_remaining_sec)),
                )
                .child(muted_text("组间休息", palette)),
        );
    } else {
        panel = panel.child(muted_text(exercise_sub(exercise), palette));
        if string(exercise, "kind") == "strength" {
            panel = panel.child(stepper(
                "course-weight",
                "本次重量",
                course.weight_kg,
                "kg",
                0.0,
                500.0,
                2.5,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().course.weight_kg = (ui().course.weight_kg + delta).clamp(0.0, 500.0);
                }),
            ));
        }
        panel = panel.child(
            Button::new("course-complete-set")
                .primary()
                .w_full()
                .icon(IconName::Check)
                .label("完成本组")
                .on_click(cx.listener(move |this, _, _, cx| complete_course_set(this, cx))),
        );
    }
    panel = panel
        .child(
            Button::new("course-pause")
                .secondary()
                .label(if course.paused {
                    "继续训练"
                } else {
                    "暂停训练"
                })
                .on_click(cx.listener(move |_, _, _, cx| {
                    let was_paused = course.paused;
                    let mut state = ui();
                    state.course.paused = !state.course.paused;
                    if state.course.paused {
                        state.course.elapsed_sec = state.course.base_elapsed_sec
                            + ((now_ms() - state.course.anchor_ms).max(0) / 1000) as i64;
                        state.course.base_elapsed_sec = state.course.elapsed_sec;
                    } else {
                        state.course.anchor_ms = now_ms();
                    }
                    drop(state);
                    set_notice(if was_paused {
                        "训练已继续"
                    } else {
                        "训练已暂停"
                    });
                    cx.notify();
                })),
        )
        .child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("course-finish")
                        .primary()
                        .label("结束并保存")
                        .on_click(cx.listener(move |this, _, _, cx| finish_course(this, cx))),
                )
                .child(
                    Button::new("course-discard")
                        .danger()
                        .label("放弃本次训练")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let id = ui().course.session_id;
                            if let Some(id) = id {
                                let _ = this.store.sports_abort_session(id);
                            }
                            ui().course = CourseSession::new();
                            set_notice("已放弃本次训练");
                            reload(this, cx);
                        })),
                ),
        );
    panel
}

fn complete_course_set(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let mut course = ui().course.clone();
    let Some(exercise) = course.exercises.get(course.ex_index).cloned() else {
        return;
    };
    let kind = string(&exercise, "kind");
    let done = json!({
        "exerciseKey": string(&exercise, "id"),
        "exerciseName": string(&exercise, "name"),
        "exerciseId": optional_string(&exercise, "exerciseId"),
        "kind": kind,
        "setNo": course.set_index,
        "weightKg": if kind == "strength" { Some(course.weight_kg) } else { None },
        "reps": if kind == "strength" { optional_integer_json(&exercise, "reps") } else { None },
        "sec": if kind == "timed" { optional_integer_json(&exercise, "targetSec") } else { None },
        "warmup": false,
    });
    course.done_sets.push(done);
    let sets = int(&exercise, "sets").max(1);
    if course.set_index < sets {
        course.phase = "rest".into();
        course.rest_remaining_sec = int(&exercise, "restSec").max(0);
        if course.rest_remaining_sec == 0 {
            course.set_index += 1;
            course.phase = "exercise".into();
        }
    } else if course.ex_index + 1 < course.exercises.len() {
        course.ex_index += 1;
        course.set_index = 1;
        course.phase = "exercise".into();
        course.weight_kg = float(&course.exercises[course.ex_index], "weightKg");
    } else {
        ui().course = course.clone();
        finish_course(app, cx);
        return;
    }
    ui().course = course;
    cx.notify();
}

fn finish_course(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let course = ui().course.clone();
    let Some(id) = course.session_id else {
        return;
    };
    let duration = (course.elapsed_sec.max(0) as f64 / 60.0)
        .round()
        .max(1.0);
    let weight = data(app)
        .get("weightKg")
        .and_then(Value::as_f64)
        .unwrap_or(70.0);
    let kcal = (5.0 * 3.5 * weight / 200.0 * duration).round();
    let input = json!({
        "id": id,
        "name": course.plan_name,
        "workoutType": course.workout_type,
        "date": app.date,
        "durationMin": duration,
        "intensity": "moderate",
        "kcal": kcal,
        "note": "原生训练",
        "sets": &course.done_sets,
    });
    match app.store.sports_finish_session(input) {
        Ok(_) => {
            ui().course = CourseSession::new();
            set_notice("训练已保存");
            reload(app, cx);
        }
        Err(error) => {
            set_notice(error.to_string());
            cx.notify();
        }
    }
}

fn optional_integer_json(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(Value::as_i64)
}

fn render_plan_edit(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let selected = ui().selected_plan.clone();
    let is_new = selected == "new" || selected.is_empty();
    let plan = array(&value, "plans")
        .iter()
        .find(|plan| string(plan, "id") == selected)
        .cloned();
    if !is_new && plan.is_none() {
        return div().w_full().child(empty(
            IconName::Search,
            "课程不存在或已删除",
            "回到全部课程看看其他内容",
            palette,
        ));
    }
    let mut state = ui();
    let needs_init = state.plan_draft.initialized_for != selected;
    if needs_init {
        let (id, workout_type, exercises) = if is_new {
            (new_id("plan"), "strength".into(), vec![default_exercise()])
        } else {
            let plan = plan.as_ref().unwrap();
            (
                string(plan, "id"),
                string(plan, "workoutType"),
                array(plan, "exercises").to_vec(),
            )
        };
        state.plan_draft = PlanDraft {
            initialized_for: selected.clone(),
            id,
            workout_type,
            exercises,
            picker_for: None,
        };
    }
    let draft = state.plan_draft.clone();
    drop(state);
    let draft_id = draft.id.clone();
    let name_default = plan
        .as_ref()
        .map(|plan| string(plan, "name"))
        .unwrap_or_default();
    let subtitle_default = plan
        .as_ref()
        .map(|plan| string(plan, "subtitle"))
        .unwrap_or_default();
    let name_input = keyed_input(
        window,
        cx,
        ElementId::Name(format!("plan-name-{draft_id}").into()),
        "如：推力日",
        &name_default,
    );
    let subtitle_input = keyed_input(
        window,
        cx,
        ElementId::Name(format!("plan-subtitle-{draft_id}").into()),
        "如：胸 · 肩 · 三头",
        &subtitle_default,
    );
    if needs_init {
        name_input.update(cx, |input, cx| {
            input.set_value(name_default.clone(), window, cx);
        });
        subtitle_input.update(cx, |input, cx| {
            input.set_value(subtitle_default.clone(), window, cx);
        });
    }

    let library = array(&value, "exercises");
    let library_owned = library.to_vec();
    let library_for_save = library_owned.clone();
    let basics = ui::card(palette).child(
        div()
            .grid()
            .grid_cols(3)
            .gap_4()
            .child(input_field("课程名称", &name_input, palette))
            .child(input_field("副标题", &subtitle_input, palette))
            .child(
                v_flex()
                    .gap_2()
                    .child(muted_text("课程类型", palette))
                    .child(
                        h_flex().gap_2().flex_wrap().children(
                            ["strength", "hiit", "yoga", "ball", "other"]
                                .iter()
                                .map(|kind| {
                                    choice(
                                        &format!("plan-type-{kind}"),
                                        workout_label(kind),
                                        draft.workout_type == *kind,
                                    )
                                    .on_click(cx.listener(
                                        move |_, _, _, cx| {
                                            ui().plan_draft.workout_type = (*kind).into();
                                            cx.notify();
                                        },
                                    ))
                                }),
                        ),
                    ),
            ),
    );
    let mut page = div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::SportsPlanEdit,
            if is_new {
                "新建课程"
            } else {
                "编辑课程"
            },
            &format!(
                "约 {} 分钟",
                estimate_plan_minutes(&json!({"exercises": &draft.exercises}))
            ),
            palette,
            cx,
            None,
        ))
        .child(basics);
    let mut exercise_grid = div().grid().grid_cols(2).gap_4();
    for (index, exercise) in draft.exercises.iter().enumerate() {
        exercise_grid = exercise_grid.child(render_plan_exercise_editor(
            index, exercise, &library, palette, window, cx,
        ));
    }
    page = page.child(exercise_grid);
    page = page
        .child(
            Button::new("plan-add-exercise")
                .secondary()
                .w_full()
                .icon(IconName::Plus)
                .label("添加动作")
                .on_click(cx.listener(move |_, _, _, cx| {
                    ui().plan_draft.exercises.push(default_exercise());
                    cx.notify();
                })),
        )
        .child(
            Button::new("plan-save")
                .primary()
                .w_full()
                .label(if is_new {
                    "创建课程"
                } else {
                    "保存修改"
                })
                .on_click(cx.listener(move |this, _, _, cx| {
                    let name = name_input.read(cx).value().to_string();
                    let subtitle = subtitle_input.read(cx).value().to_string();
                    let mut draft = ui().plan_draft.clone();
                    for exercise in &mut draft.exercises {
                        if string(exercise, "name").is_empty() {
                            let resolved = resolve_exercise_name(exercise, &library_for_save);
                            if !resolved.is_empty() {
                                exercise["name"] = Value::String(resolved);
                            }
                        }
                    }
                    draft.exercises.retain(|exercise| {
                        !string(exercise, "exerciseId").is_empty()
                            || !string(exercise, "name").is_empty()
                    });
                    let result = this.store.sports_save_plan(json!({
                        "id": draft.id,
                        "name": name.trim(),
                        "subtitle": subtitle.trim(),
                        "workoutType": draft.workout_type,
                        "exercises": &draft.exercises,
                    }));
                    match result {
                        Ok(saved) => {
                            ui().selected_plan = string(&saved, "id");
                            ui().plan_draft.initialized_for.clear();
                            set_notice(if is_new {
                                "课程已创建"
                            } else {
                                "课程已更新"
                            });
                            this.navigate(Route::SportsPlanDetail, cx);
                            reload(this, cx);
                        }
                        Err(error) => {
                            set_notice(error.to_string());
                            cx.notify();
                        }
                    }
                })),
        );
    if let Some(index) = draft.picker_for {
        page = page.child(render_exercise_picker(index, &library, palette, window, cx));
    }
    page.child(notice_palette(palette))
}

fn render_plan_exercise_editor(
    index: usize,
    exercise: &Value,
    library: &[Value],
    palette: ReinPalette,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let id = string(exercise, "id");
    let name = resolve_exercise_name(exercise, library);
    let current_kind = string(exercise, "kind");
    let sets = int(exercise, "sets").max(1) as f64;
    let rest = int(exercise, "restSec").max(0) as f64;
    let reps = optional_integer_json(exercise, "reps").unwrap_or(10) as f64;
    let weight = float(exercise, "weightKg");
    let target = optional_integer_json(exercise, "targetSec").unwrap_or(45) as f64;
    let duration = optional_integer_json(exercise, "durationMin").unwrap_or(15) as f64;
    let mut card =
        ui::card(palette)
            .child(
                h_flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(format!("动作 {}", index + 1)),
                    )
                    .child(
                        h_flex()
                            .gap_2()
                            .child(
                                Button::new(format!("plan-ex-up-{index}"))
                                    .ghost()
                                    .icon(IconName::ArrowUp)
                                    .disabled(index == 0)
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        let mut draft = ui().plan_draft.clone();
                                        if index > 0 {
                                            draft.exercises.swap(index, index - 1);
                                            ui().plan_draft = draft;
                                        }
                                        cx.notify();
                                    })),
                            )
                            .child(
                                Button::new(format!("plan-ex-down-{index}"))
                                    .ghost()
                                    .icon(IconName::ArrowDown)
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        let mut draft = ui().plan_draft.clone();
                                        if index + 1 < draft.exercises.len() {
                                            draft.exercises.swap(index, index + 1);
                                            ui().plan_draft = draft;
                                        }
                                        cx.notify();
                                    })),
                            )
                            .child(
                                Button::new(format!("plan-ex-delete-{index}"))
                                    .ghost()
                                    .icon(IconName::Trash)
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        let mut draft = ui().plan_draft.clone();
                                        if index < draft.exercises.len() {
                                            draft.exercises.remove(index);
                                            ui().plan_draft = draft;
                                        }
                                        cx.notify();
                                    })),
                            ),
                    ),
            )
            .child(
                Button::new(format!("plan-ex-pick-{index}"))
                    .secondary()
                    .w_full()
                    .label(if name.is_empty() {
                        "点击从动作库选择".to_string()
                    } else {
                        name.clone()
                    })
                    .on_click(cx.listener(move |_, _, _, cx| {
                        ui().plan_draft.picker_for = Some(index);
                        cx.notify();
                    })),
            )
            .child(h_flex().gap_2().flex_wrap().children(
                ["strength", "timed", "cardio"].iter().map(|kind| {
                    choice(
                        &format!("plan-ex-kind-{index}-{kind}"),
                        kind_label(kind),
                        *kind == current_kind.as_str(),
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let mut draft = ui().plan_draft.clone();
                        if let Some(exercise) = draft.exercises.get_mut(index) {
                            exercise["kind"] = Value::String((*kind).into());
                            if *kind == "strength" {
                                exercise["sets"] = json!(3);
                                exercise["reps"] = json!(10);
                                exercise["weightKg"] = json!(20.0);
                                exercise["targetSec"] = Value::Null;
                                exercise["durationMin"] = Value::Null;
                                exercise["restSec"] = json!(60);
                            } else if *kind == "timed" {
                                exercise["sets"] = json!(3);
                                exercise["targetSec"] = json!(45);
                                exercise["reps"] = Value::Null;
                                exercise["weightKg"] = Value::Null;
                                exercise["durationMin"] = Value::Null;
                                exercise["restSec"] = json!(45);
                            } else {
                                exercise["sets"] = json!(1);
                                exercise["durationMin"] = json!(15);
                                exercise["reps"] = Value::Null;
                                exercise["weightKg"] = Value::Null;
                                exercise["targetSec"] = Value::Null;
                                exercise["restSec"] = json!(0);
                            }
                            ui().plan_draft = draft;
                        }
                        cx.notify();
                    }))
                }),
            ));
    if current_kind != "cardio" {
        card = card.child(stepper(
            &format!("plan-ex-sets-{index}"),
            "组数",
            sets,
            "组",
            1.0,
            20.0,
            1.0,
            palette,
            cx,
            Rc::new(move |delta, _, _| {
                if let Some(exercise) = ui().plan_draft.exercises.get_mut(index) {
                    exercise["sets"] = json!((sets + delta).clamp(1.0, 20.0) as i64);
                }
            }),
        ));
    }
    if current_kind == "strength" {
        card = card
            .child(stepper(
                &format!("plan-ex-reps-{index}"),
                "每组次数",
                reps,
                "次",
                1.0,
                100.0,
                1.0,
                palette,
                cx,
                Rc::new(move |delta, _, _| {
                    if let Some(exercise) = ui().plan_draft.exercises.get_mut(index) {
                        exercise["reps"] = json!((reps + delta).clamp(1.0, 100.0) as i64);
                    }
                }),
            ))
            .child(stepper(
                &format!("plan-ex-weight-{index}"),
                "建议重量",
                weight,
                "kg",
                0.0,
                500.0,
                2.5,
                palette,
                cx,
                Rc::new(move |delta, _, _| {
                    if let Some(exercise) = ui().plan_draft.exercises.get_mut(index) {
                        exercise["weightKg"] = json!((weight + delta).clamp(0.0, 500.0));
                    }
                }),
            ));
    } else if current_kind == "timed" {
        card = card.child(stepper(
            &format!("plan-ex-target-{index}"),
            "每组目标",
            target,
            "秒",
            10.0,
            3600.0,
            5.0,
            palette,
            cx,
            Rc::new(move |delta, _, _| {
                if let Some(exercise) = ui().plan_draft.exercises.get_mut(index) {
                    exercise["targetSec"] = json!((target + delta).clamp(10.0, 3600.0) as i64);
                }
            }),
        ));
    } else {
        card = card.child(stepper(
            &format!("plan-ex-duration-{index}"),
            "时长",
            duration,
            "分钟",
            5.0,
            300.0,
            5.0,
            palette,
            cx,
            Rc::new(move |delta, _, _| {
                if let Some(exercise) = ui().plan_draft.exercises.get_mut(index) {
                    exercise["durationMin"] = json!((duration + delta).clamp(5.0, 300.0) as i64);
                }
            }),
        ));
    }
    card = card.child(stepper(
        &format!("plan-ex-rest-{index}"),
        "组间休息",
        rest,
        "秒",
        0.0,
        300.0,
        15.0,
        palette,
        cx,
        Rc::new(move |delta, _, _| {
            if let Some(exercise) = ui().plan_draft.exercises.get_mut(index) {
                exercise["restSec"] = json!((rest + delta).clamp(0.0, 300.0) as i64);
            }
        }),
    ));
    let tips_input = keyed_textarea(
        _window,
        cx,
        ElementId::Name(format!("plan-ex-tips-{id}").into()),
        "发力细节、注意事项",
        optional_string(exercise, "tips")
            .as_deref()
            .unwrap_or_default(),
    );
    let tips_value = tips_input.read(cx).value().to_string();
    if let Some(draft_exercise) = ui().plan_draft.exercises.get_mut(index) {
        draft_exercise["tips"] = Value::String(tips_value);
    }
    card.child(textarea_field("动作要点", &tips_input, palette))
}

fn render_exercise_picker(
    index: usize,
    library: &[Value],
    palette: ReinPalette,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let library_owned = library.to_vec();
    let search = keyed_input(window, cx, "plan-picker-search", "搜索动作名", "");
    let query = search.read(cx).value().to_string().to_lowercase();
    let current_kind = ui()
        .plan_draft
        .exercises
        .get(index)
        .map(|exercise| string(exercise, "kind"))
        .unwrap_or_else(|| "strength".into());
    let mut card = ui::card(palette)
        .child(card_title("从动作库选择", palette))
        .child(Input::new(&search).cleanable(true).w_full());
    let mut count = 0;
    for exercise in library
        .iter()
        .filter(|exercise| {
            !bool_value(exercise, "hidden")
                && string(exercise, "kind") == current_kind
                && (query.is_empty()
                    || string(exercise, "name").to_lowercase().contains(&query)
                    || array(exercise, "aliases").iter().any(|alias| {
                        alias
                            .as_str()
                            .unwrap_or_default()
                            .to_lowercase()
                            .contains(&query)
                    }))
        })
        .take(40)
    {
        count += 1;
        let id = string(exercise, "id");
        let name = string(exercise, "name");
        let library_for_pick = library_owned.clone();
        card = card.child(
            Button::new(format!("pick-{id}"))
                .secondary()
                .w_full()
                .label(name)
                .on_click(cx.listener(move |this, _, _, cx| {
                    let picked = library_for_pick
                        .iter()
                        .find(|exercise| string(exercise, "id") == id)
                        .cloned();
                    if let Some(picked) = picked {
                        let mut draft = ui().plan_draft.clone();
                        if let Some(exercise) = draft.exercises.get_mut(index) {
                            exercise["exerciseId"] = json!(id);
                            exercise["name"] = picked.get("name").cloned().unwrap_or(Value::Null);
                            exercise["kind"] = picked.get("kind").cloned().unwrap_or(Value::Null);
                            exercise["tips"] = picked.get("tips").cloned().unwrap_or(Value::Null);
                            exercise["muscles"] =
                                picked.get("muscles").cloned().unwrap_or_else(|| json!({}));
                            if string(exercise, "kind") == "strength" {
                                if exercise.get("weightKg").is_none() {
                                    exercise["weightKg"] = picked
                                        .get("defaultWeightKg")
                                        .cloned()
                                        .unwrap_or(json!(20.0));
                                }
                                if exercise.get("reps").is_none() {
                                    exercise["reps"] =
                                        picked.get("defaultReps").cloned().unwrap_or(json!(10));
                                }
                            }
                            draft.picker_for = None;
                            ui().plan_draft = draft;
                        }
                    }
                    reload(this, cx);
                })),
        );
    }
    if count == 0 {
        card = card.child(empty(
            IconName::Dumbbell,
            "没有匹配的动作",
            "换个关键词试试",
            palette,
        ));
    }
    card.child(
        Button::new("plan-picker-close")
            .ghost()
            .label("关闭")
            .on_click(cx.listener(move |_, _, _, cx| {
                ui().plan_draft.picker_for = None;
                cx.notify();
            })),
    )
}

fn render_exercises(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let library = array(&value, "exercises");
    let search = keyed_input(window, cx, "exercise-library-search", "搜索动作名", "");
    let query = search.read(cx).value().to_string().to_lowercase();
    let filter = ui().exercise_filter.clone();
    let mut rows = library
        .iter()
        .filter(|exercise| {
            if bool_value(exercise, "hidden") && !filter.show_hidden {
                return false;
            }
            if !filter.category.is_empty() && string(exercise, "category") != filter.category {
                return false;
            }
            if !filter.kind.is_empty() && string(exercise, "kind") != filter.kind {
                return false;
            }
            if !filter.muscle.is_empty()
                && exercise
                    .get("muscles")
                    .and_then(serde_json::Value::as_object)
                    .is_none_or(|muscles| !muscles.contains_key(&filter.muscle))
            {
                return false;
            }
            if !filter.equipment.is_empty()
                && optional_string(exercise, "equipment").unwrap_or_default() != filter.equipment
            {
                return false;
            }
            if filter.only_favorite && !bool_value(exercise, "favorite") {
                return false;
            }
            query.is_empty()
                || string(exercise, "name").to_lowercase().contains(&query)
                || array(exercise, "aliases").iter().any(|alias| {
                    alias
                        .as_str()
                        .unwrap_or_default()
                        .to_lowercase()
                        .contains(&query)
                })
        })
        .cloned()
        .collect::<Vec<_>>();
    if filter.sort == "name" {
        rows.sort_by(|a, b| string(a, "name").cmp(&string(b, "name")));
    } else if filter.sort == "sessions" {
        rows.sort_by_key(|exercise| std::cmp::Reverse(int(exercise, "sessions")));
    }
    rows.sort_by_key(|exercise| std::cmp::Reverse(bool_value(exercise, "favorite")));

    let hidden_count = library
        .iter()
        .filter(|exercise| bool_value(exercise, "hidden"))
        .count();
    let mut page = div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::SportsExercises,
            "动作库",
            &format!("{} 个动作", library.len()),
            palette,
            cx,
            None,
        ))
        .child(
            h_flex()
                .gap_2()
                .child(
                    Input::new(&search)
                        .cleanable(true)
                        .prefix(Icon::new(IconName::Search))
                        .w_full(),
                )
                .child(
                    Button::new("exercise-filter")
                        .secondary()
                        .icon(IconName::SlidersHorizontal)
                        .label(if filter.badge_count() > 0 {
                            format!("筛选 {}", filter.badge_count())
                        } else {
                            "筛选".into()
                        })
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().filter_open = !ui().filter_open;
                            cx.notify();
                        })),
                ),
        );
    let mut categories = h_flex().gap_2().flex_wrap();
    for (key, label) in [
        ("", "全部"),
        ("push", "推"),
        ("pull", "拉"),
        ("legs", "腿"),
        ("core", "核心"),
        ("cardio", "有氧"),
        ("mobility", "柔韧"),
        ("other", "其他"),
    ] {
        categories = categories.child(
            choice(
                &format!("exercise-category-{key}"),
                label,
                filter.category == key,
            )
            .on_click(cx.listener(move |_, _, _, cx| {
                ui().exercise_filter.category = key.into();
                cx.notify();
            })),
        );
    }
    categories = categories.child(
        choice("exercise-favorite", "收藏", filter.only_favorite).on_click(cx.listener(
            |_, _, _, cx| {
                ui().exercise_filter.only_favorite = !ui().exercise_filter.only_favorite;
                cx.notify();
            },
        )),
    );
    page = page.child(categories);
    if ui().filter_open {
        page = page.child(render_exercise_filter(palette, cx));
    }
    if rows.is_empty() {
        page = page.child(empty(
            IconName::Dumbbell,
            "没有匹配的动作",
            "换个关键词，或在下方新建一个自定义动作",
            palette,
        ));
    } else {
        let mut grid = div().grid().grid_cols(2).gap_4();
        for exercise in rows {
            let id = string(&exercise, "id");
            let name = string(&exercise, "name");
            let favorite = bool_value(&exercise, "favorite");
            let custom = bool_value(&exercise, "isCustom");
            let hidden = bool_value(&exercise, "hidden");
            let muscles = exercise
                .get("muscles")
                .and_then(Value::as_object)
                .map(|map| {
                    map.iter()
                        .filter(|(_, level)| level.as_i64().unwrap_or(0) == 3)
                        .map(|(key, _)| muscle_label(key))
                        .collect::<Vec<_>>()
                        .join(" · ")
                })
                .filter(|line| !line.is_empty())
                .unwrap_or_else(|| category_label(&string(&exercise, "category")).into());
            let equipment = optional_string(&exercise, "equipment")
                .map(|value| equipment_label(&value).to_string())
                .unwrap_or_default();
            let sessions = int(&exercise, "sessions");
            let detail_id = id.clone();
            let favorite_id = id.clone();
            grid = grid.child(
                ui::card(palette).child(
                    h_flex()
                        .items_center()
                        .gap_2()
                        .p_0()
                        .child(
                            Button::new(format!("exercise-detail-{id}"))
                                .ghost()
                                .flex_1()
                                .p_0()
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    ui().exercise_detail = detail_id.clone();
                                    cx.notify();
                                }))
                                .child(
                                    v_flex()
                                        .gap_1()
                                        .child(
                                            h_flex()
                                                .items_center()
                                                .gap_2()
                                                .child(
                                                    div()
                                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                                        .child(name.clone()),
                                                )
                                                .when(custom, |row| {
                                                    row.child(ui::badge(
                                                        "自建",
                                                        palette.sports,
                                                        palette.foreground,
                                                    ))
                                                })
                                                .when(hidden, |row| {
                                                    row.child(ui::badge(
                                                        "已隐藏",
                                                        palette.surface_tertiary,
                                                        palette.muted_foreground,
                                                    ))
                                                }),
                                        )
                                        .child(muted_text(
                                            format!(
                                                "{muscles} ｜ {equipment} ｜ {}",
                                                if sessions > 0 {
                                                    format!("练过 {sessions} 次")
                                                } else {
                                                    "还没练过".into()
                                                }
                                            ),
                                            palette,
                                        )),
                                ),
                        )
                        .child(
                            Button::new(format!("exercise-favorite-{id}"))
                                .ghost()
                                .icon(IconName::Star)
                                .selected(favorite)
                                .accessibility_label(if favorite {
                                    "取消收藏"
                                } else {
                                    "收藏"
                                })
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    let _ = this
                                        .store
                                        .sports_set_exercise_favorite(&favorite_id, !favorite);
                                    reload(this, cx);
                                })),
                        ),
                ),
            );
        }
        page = page.child(grid);
    }
    page = page.child(
        Button::new("exercise-new")
            .secondary()
            .w_full()
            .icon(IconName::Plus)
            .label("新建自定义动作")
            .on_click(cx.listener(move |_, _, _, cx| {
                ui().exercise_draft = ExerciseDraft {
                    open: true,
                    initialized_for: "new".into(),
                    ..ExerciseDraft::new()
                };
                cx.notify();
            })),
    );
    if hidden_count > 0 || filter.show_hidden {
        page = page.child(
            h_flex()
                .items_center()
                .justify_between()
                .child(muted_text(
                    format!("显示已隐藏的动作（{hidden_count}）"),
                    palette,
                ))
                .child(
                    Switch::new("exercise-show-hidden")
                        .checked(filter.show_hidden)
                        .label("显示已隐藏的动作")
                        .on_click(cx.listener(move |_, checked, _, cx| {
                            ui().exercise_filter.show_hidden = *checked;
                            cx.notify();
                        })),
                ),
        );
    }
    if !ui().exercise_detail.is_empty() {
        if let Some(exercise) = library
            .iter()
            .find(|exercise| string(exercise, "id") == ui().exercise_detail)
        {
            page = page.child(render_exercise_detail(
                exercise, &value, palette, window, cx,
            ));
        }
    }
    if ui().exercise_draft.open {
        page = page.child(render_exercise_form(app, window, cx));
    }
    page.child(notice_palette(palette))
}

fn render_exercise_filter(palette: ReinPalette, cx: &mut Context<ReinApp>) -> Div {
    let filter = ui().exercise_filter.clone();
    let mut card = ui::card(palette).child(card_title("筛选与排序", palette));
    card = card.child(
        h_flex()
            .gap_2()
            .flex_wrap()
            .child(muted_text("排序", palette))
            .children(
                [
                    ("recent", "最近使用"),
                    ("name", "名称"),
                    ("sessions", "练得最多"),
                ]
                .iter()
                .map(|(key, label)| {
                    choice(&format!("exercise-sort-{key}"), label, filter.sort == *key).on_click(
                        cx.listener(move |_, _, _, cx| {
                            ui().exercise_filter.sort = (*key).into();
                            cx.notify();
                        }),
                    )
                }),
            ),
    );
    card = card.child(
        h_flex()
            .gap_2()
            .flex_wrap()
            .child(muted_text("类型", palette))
            .children(
                [
                    ("", "全部"),
                    ("strength", "力量"),
                    ("timed", "计时"),
                    ("cardio", "有氧"),
                ]
                .iter()
                .map(|(key, label)| {
                    choice(&format!("exercise-kind-{key}"), label, filter.kind == *key).on_click(
                        cx.listener(move |_, _, _, cx| {
                            ui().exercise_filter.kind = (*key).into();
                            cx.notify();
                        }),
                    )
                }),
            ),
    );
    card = card.child(
        h_flex()
            .gap_2()
            .flex_wrap()
            .child(muted_text("肌群", palette))
            .children(
                [
                    ("", "全部"),
                    ("chest-up", "胸"),
                    ("lats", "背"),
                    ("delt-ant", "肩"),
                    ("biceps", "肱二头肌"),
                    ("abs", "核心"),
                    ("glute-max", "臀"),
                    ("quads-lat", "股四头肌"),
                    ("hamstrings", "腘绳肌"),
                    ("calves", "小腿"),
                ]
                .iter()
                .map(|(key, label)| {
                    choice(&format!("exercise-muscle-{key}"), label, filter.muscle == *key).on_click(
                        cx.listener(move |_, _, _, cx| {
                            ui().exercise_filter.muscle = (*key).into();
                            cx.notify();
                        }),
                    )
                }),
            ),
    );
    card = card.child(
        h_flex()
            .gap_2()
            .flex_wrap()
            .child(muted_text("器材", palette))
            .children(
                [
                    ("", "全部"),
                    ("barbell", "杠铃"),
                    ("dumbbell", "哑铃"),
                    ("machine", "器械"),
                    ("cable", "绳索"),
                    ("bodyweight", "自重"),
                    ("band", "弹力带"),
                    ("cardio", "有氧器械"),
                    ("other", "其他"),
                ]
                .iter()
                .map(|(key, label)| {
                    choice(
                        &format!("exercise-equipment-{key}"),
                        label,
                        filter.equipment == *key,
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        ui().exercise_filter.equipment = (*key).into();
                        cx.notify();
                    }))
                }),
            ),
    );
    card.child(
        h_flex()
            .gap_2()
            .child(
                Button::new("exercise-filter-reset")
                    .secondary()
                    .label("重置")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let show_hidden = ui().exercise_filter.show_hidden;
                        ui().exercise_filter = ExerciseFilter {
                            sort: "recent".into(),
                            show_hidden,
                            ..ExerciseFilter::new()
                        };
                        cx.notify();
                    })),
            )
            .child(
                Button::new("exercise-filter-done")
                    .primary()
                    .label("完成")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        ui().filter_open = false;
                        cx.notify();
                    })),
            ),
    )
}

fn render_exercise_detail(
    exercise: &Value,
    data: &Value,
    palette: ReinPalette,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let id = string(exercise, "id");
    let name = string(exercise, "name");
    let custom = bool_value(exercise, "isCustom");
    let hidden = bool_value(exercise, "hidden");
    let tips = string(exercise, "tips");
    let steps = array(exercise, "steps");
    let muscles = exercise
        .get("muscles")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let history = array(data, "workoutSets")
        .iter()
        .filter(|set| optional_string(set, "exerciseId").unwrap_or_default() == id)
        .collect::<Vec<_>>();
    let mut card = ui::card(palette)
        .child(card_title("动作详情", palette))
        .child(
            div()
                .text_size(px(20.))
                .font_weight(gpui_kit::FontWeight::BOLD)
                .child(name),
        )
        .child(muted_text(
            format!(
                "{} · {}",
                kind_label(&string(exercise, "kind")),
                category_label(&string(exercise, "category"))
            ),
            palette,
        ));
    if !tips.is_empty() {
        card = card.child(tips);
    }
    if !steps.is_empty() {
        card = card.child(
            v_flex()
                .gap_2()
                .child(
                    div()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child("动作要领"),
                )
                .children(steps.iter().enumerate().map(|(index, step)| {
                    muted_text(
                        format!("{}. {}", index + 1, step.as_str().unwrap_or_default()),
                        palette,
                    )
                })),
        );
    }
    if let Some(map) = muscles.as_object() {
        let labels = map
            .iter()
            .map(|(key, level)| format!("{}({})", muscle_label(key), level.as_i64().unwrap_or(0)))
            .collect::<Vec<_>>();
        if !labels.is_empty() {
            card = card.child(muted_text(
                format!("激活肌群：{}", labels.join(" · ")),
                palette,
            ));
        }
    }
    if !history.is_empty() {
        let best = history
            .iter()
            .map(|set| float(set, "weightKg"))
            .fold(0.0, f64::max);
        card = card.child(muted_text(
            format!(
                "历史最高 {} kg · {} 条做组记录",
                number_text(best),
                history.len()
            ),
            palette,
        ));
    }
    let mut actions = h_flex().gap_2();
    if custom {
        let edit_id = id.clone();
        actions = actions.child(
            Button::new("exercise-edit")
                .secondary()
                .label("编辑动作")
                .on_click(cx.listener(move |_, _, _, cx| {
                    ui().exercise_draft = ExerciseDraft {
                        open: true,
                        initialized_for: String::new(),
                        id: edit_id.clone(),
                        ..ExerciseDraft::new()
                    };
                    ui().exercise_detail.clear();
                    cx.notify();
                })),
        );
    } else if hidden {
        let restore_id = id.clone();
        actions = actions.child(
            Button::new("exercise-restore")
                .secondary()
                .label("恢复显示")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let _ = this.store.sports_restore_exercise(&restore_id);
                    reload(this, cx);
                })),
        );
    }
    actions = actions.child(
        Button::new("exercise-detail-close")
            .ghost()
            .label("关闭")
            .on_click(cx.listener(move |_, _, _, cx| {
                ui().exercise_detail.clear();
                cx.notify();
            })),
    );
    card.child(actions)
}

fn render_exercise_form(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let library = array(&value, "exercises");
    let mut state = ui();
    let mut draft = state.exercise_draft.clone();
    if !draft.open {
        return div();
    }
    let needs_init = draft.initialized_for == "new"
        || (!draft.id.is_empty() && draft.initialized_for != draft.id);
    if draft.initialized_for != draft.id && draft.initialized_for != "new" {
        if let Some(exercise) = library
            .iter()
            .find(|exercise| string(exercise, "id") == draft.id)
        {
            draft.kind = string(exercise, "kind");
            draft.category = string(exercise, "category");
            draft.equipment = optional_string(exercise, "equipment").unwrap_or_default();
            draft.muscles = exercise
                .get("muscles")
                .cloned()
                .unwrap_or_else(|| json!({}));
            draft.sets = int(exercise, "defaultSets").max(1);
            draft.reps = optional_integer_json(exercise, "defaultReps").unwrap_or(10);
            draft.weight = optional_number_json(exercise, "defaultWeightKg").unwrap_or(20.0);
            draft.target_sec = optional_integer_json(exercise, "defaultTargetSec").unwrap_or(45);
            draft.duration_min =
                optional_integer_json(exercise, "defaultDurationMin").unwrap_or(20);
            draft.rest_sec = int(exercise, "defaultRestSec");
            draft.initialized_for = draft.id.clone();
            state.exercise_draft = draft.clone();
        }
    } else if draft.initialized_for == "new" {
        draft.kind = if draft.kind.is_empty() {
            "strength".into()
        } else {
            draft.kind
        };
        draft.category = if draft.category.is_empty() {
            "other".into()
        } else {
            draft.category
        };
        draft.muscles = if draft.muscles.is_null() {
            json!({})
        } else {
            draft.muscles
        };
        draft.initialized_for = draft.id.clone();
        state.exercise_draft = draft.clone();
    }
    drop(state);
    let key = if draft.id.is_empty() {
        "new".to_string()
    } else {
        draft.id.clone()
    };
    let existing = library
        .iter()
        .find(|exercise| string(exercise, "id") == draft.id);
    let name_default = existing
        .map(|exercise| string(exercise, "name"))
        .unwrap_or_default();
    let tips_default = existing
        .map(|exercise| string(exercise, "tips"))
        .unwrap_or_default();
    let steps_default = existing
        .map(|exercise| {
            array(exercise, "steps")
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    let name_input = keyed_input(
        window,
        cx,
        ElementId::Name(format!("exercise-name-{key}").into()),
        "如：反向飞鸟",
        &name_default,
    );
    let tips_input = keyed_textarea(
        window,
        cx,
        ElementId::Name(format!("exercise-tips-{key}").into()),
        "发力细节、注意事项",
        &tips_default,
    );
    let steps_input = keyed_textarea(
        window,
        cx,
        ElementId::Name(format!("exercise-steps-{key}").into()),
        "每行一步",
        &steps_default,
    );
    if needs_init {
        name_input.update(cx, |input, cx| {
            input.set_value(name_default.clone(), window, cx);
        });
        tips_input.update(cx, |input, cx| {
            input.set_value(tips_default.clone(), window, cx);
        });
        steps_input.update(cx, |input, cx| {
            input.set_value(steps_default.clone(), window, cx);
        });
    }

    let mut card = ui::card(palette)
        .child(card_title(
            if existing.is_some() {
                "编辑动作"
            } else {
                "新建动作"
            },
            palette,
        ))
        .child(input_field("动作名称", &name_input, palette))
        .child(
            h_flex()
                .gap_2()
                .flex_wrap()
                .children(["strength", "timed", "cardio"].iter().map(|kind| {
                    choice(
                        &format!("exercise-form-kind-{kind}"),
                        kind_label(kind),
                        draft.kind == *kind,
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        ui().exercise_draft.kind = (*kind).into();
                        cx.notify();
                    }))
                })),
        )
        .child(
            h_flex().gap_2().flex_wrap().children(
                [
                    "push", "pull", "legs", "core", "cardio", "mobility", "other",
                ]
                .iter()
                .map(|category| {
                    choice(
                        &format!("exercise-form-category-{category}"),
                        category_label(category),
                        draft.category == *category,
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        ui().exercise_draft.category = (*category).into();
                        cx.notify();
                    }))
                }),
            ),
        )
        .child(
            h_flex()
                .gap_2()
                .flex_wrap()
                .child(
                    choice(
                        "exercise-form-equipment-none",
                        "未指定",
                        draft.equipment.is_empty(),
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        ui().exercise_draft.equipment.clear();
                        cx.notify();
                    })),
                )
                .children(
                    [
                        "barbell",
                        "dumbbell",
                        "machine",
                        "cable",
                        "bodyweight",
                        "band",
                        "cardio",
                        "other",
                    ]
                    .iter()
                    .map(|equipment| {
                        choice(
                            &format!("exercise-form-equipment-{equipment}"),
                            equipment_label(equipment),
                            draft.equipment == *equipment,
                        )
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().exercise_draft.equipment = (*equipment).into();
                            cx.notify();
                        }))
                    }),
                ),
        );
    let muscle_keys = [
        "chest-up",
        "lats",
        "delt-ant",
        "biceps",
        "triceps",
        "abs",
        "glute-max",
        "quads-lat",
        "hamstrings",
        "calves",
    ];
    let mut muscle_row = h_flex().gap_2().flex_wrap();
    for muscle in muscle_keys {
        let level = draft
            .muscles
            .get(muscle)
            .and_then(Value::as_i64)
            .unwrap_or(0);
        muscle_row = muscle_row.child(
            choice(
                &format!("exercise-muscle-{muscle}"),
                &format!(
                    "{} {}",
                    muscle_label(muscle),
                    if level == 0 {
                        ""
                    } else if level == 3 {
                        "主攻"
                    } else if level == 2 {
                        "辅助"
                    } else {
                        "稳定"
                    }
                ),
                level > 0,
            )
            .on_click(cx.listener(move |_, _, _, cx| {
                let mut draft = ui().exercise_draft.clone();
                if !draft.muscles.is_object() {
                    draft.muscles = json!({});
                }
                let current = draft
                    .muscles
                    .get(muscle)
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                let next = match current {
                    0 => 3,
                    3 => 2,
                    2 => 1,
                    _ => 0,
                };
                if next == 0 {
                    if let Some(map) = draft.muscles.as_object_mut() {
                        map.remove(muscle);
                    }
                } else {
                    draft.muscles[muscle] = json!(next);
                }
                ui().exercise_draft = draft;
                cx.notify();
            })),
        );
    }
    card = card.child(muscle_row);
    if draft.kind == "strength" {
        card = card
            .child(stepper(
                "exercise-form-sets",
                "默认组数",
                draft.sets as f64,
                "组",
                1.0,
                20.0,
                1.0,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().exercise_draft.sets =
                        (ui().exercise_draft.sets as f64 + delta).clamp(1.0, 20.0) as i64;
                }),
            ))
            .child(stepper(
                "exercise-form-reps",
                "默认次数",
                draft.reps as f64,
                "次",
                1.0,
                100.0,
                1.0,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().exercise_draft.reps =
                        (ui().exercise_draft.reps as f64 + delta).clamp(1.0, 100.0) as i64;
                }),
            ))
            .child(stepper(
                "exercise-form-weight",
                "默认重量",
                draft.weight,
                "kg",
                0.0,
                500.0,
                2.5,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().exercise_draft.weight =
                        (ui().exercise_draft.weight + delta).clamp(0.0, 500.0);
                }),
            ));
    } else if draft.kind == "timed" {
        card = card
            .child(stepper(
                "exercise-form-sets",
                "默认组数",
                draft.sets as f64,
                "组",
                1.0,
                20.0,
                1.0,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().exercise_draft.sets =
                        (ui().exercise_draft.sets as f64 + delta).clamp(1.0, 20.0) as i64;
                }),
            ))
            .child(stepper(
                "exercise-form-target",
                "每组目标",
                draft.target_sec as f64,
                "秒",
                10.0,
                3600.0,
                5.0,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().exercise_draft.target_sec =
                        (ui().exercise_draft.target_sec as f64 + delta).clamp(10.0, 3600.0) as i64;
                }),
            ));
    } else {
        card = card.child(stepper(
            "exercise-form-duration",
            "默认时长",
            draft.duration_min as f64,
            "分钟",
            5.0,
            300.0,
            5.0,
            palette,
            cx,
            Rc::new(|delta, _, _| {
                ui().exercise_draft.duration_min =
                    (ui().exercise_draft.duration_min as f64 + delta).clamp(5.0, 300.0) as i64;
            }),
        ));
    }
    card = card
        .child(stepper("exercise-form-rest", "组间休息", draft.rest_sec as f64, "秒", 0.0, 300.0, 15.0, palette, cx, Rc::new(|delta, _, _| { ui().exercise_draft.rest_sec = (ui().exercise_draft.rest_sec as f64 + delta).clamp(0.0, 300.0) as i64; })))
        .child(textarea_field("动作要点", &tips_input, palette))
        .child(textarea_field("动作要领", &steps_input, palette))
        .child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("exercise-form-save")
                        .primary()
                        .label("保存动作")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let draft = ui().exercise_draft.clone();
                            let name = name_input.read(cx).value().to_string();
                            let tips = tips_input.read(cx).value().to_string();
                            let steps = steps_input.read(cx).value().to_string();
                            let input = json!({
                                "id": if draft.id.is_empty() { Value::Null } else { json!(&draft.id) },
                                "name": name.trim(),
                                "kind": &draft.kind,
                                "category": &draft.category,
                                "equipment": if draft.equipment.is_empty() { Value::Null } else { json!(&draft.equipment) },
                                "muscles": &draft.muscles,
                                "tips": tips.trim(),
                                "steps": steps.lines().map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>(),
                                "defaultSets": draft.sets,
                                "defaultReps": if draft.kind == "strength" { json!(draft.reps) } else { Value::Null },
                                "defaultWeightKg": if draft.kind == "strength" { json!(draft.weight) } else { Value::Null },
                                "defaultTargetSec": if draft.kind == "timed" { json!(draft.target_sec) } else { Value::Null },
                                "defaultDurationMin": if draft.kind == "cardio" { json!(draft.duration_min) } else { Value::Null },
                                "defaultRestSec": draft.rest_sec,
                                "weightStep": 2.5,
                            });
                            match this.store.sports_save_exercise(input) {
                                Ok(_) => {
                                    ui().exercise_draft.open = false;
                                    set_notice("动作已保存");
                                    reload(this, cx);
                                }
                                Err(error) => {
                                    set_notice(error.to_string());
                                    cx.notify();
                                }
                            }
                        })),
                )
                .child(
                    Button::new("exercise-form-close")
                        .secondary()
                        .label("取消")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().exercise_draft.open = false;
                            cx.notify();
                        })),
                ),
        );
    card
}

fn optional_number_json(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

fn render_records(app: &mut ReinApp, _window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let today = app.date.clone();
    {
        let mut state = ui();
        if state.records_view.is_empty() {
            state.records_view = "week".into();
        }
        if state.day_anchor.is_empty() {
            state.day_anchor = today.clone();
            state.week_anchor = today.clone();
            state.year_anchor = today.clone();
        }
    }
    let view = ui().records_view.clone();
    let day_anchor = ui().day_anchor.clone();
    let week_anchor = ui().week_anchor.clone();
    let year_anchor = ui().year_anchor.clone();
    let workouts = array(&value, "allWorkouts");
    let (period_label, current_word, at_current, period_workouts) = match view.as_str() {
        "day" => {
            let date = parse_date(&day_anchor);
            let label = format!(
                "{}年{}月{}日 周{}",
                date.year(),
                date.month(),
                date.day(),
                weekday_label(&day_anchor)
            );
            let items = workouts
                .iter()
                .filter(|workout| string(workout, "date") == day_anchor)
                .cloned()
                .collect::<Vec<_>>();
            (label, "今天", day_anchor == today, items)
        }
        "year" => {
            let year = parse_date(&year_anchor).year();
            let items = workouts
                .iter()
                .filter(|workout| parse_date(&string(workout, "date")).year() == year)
                .cloned()
                .collect::<Vec<_>>();
            (
                format!("{year}年"),
                "今年",
                year == parse_date(&today).year(),
                items,
            )
        }
        _ => {
            let start = week_start(&week_anchor);
            let end = shift_days(&start, 6);
            let label = format!(
                "{} – {}{}",
                fmt_short_date(&start),
                fmt_short_date(&end),
                if end >= today { " · 本周" } else { "" }
            );
            let items = workouts
                .iter()
                .filter(|workout| {
                    let date = string(workout, "date");
                    date >= start && date <= end
                })
                .cloned()
                .collect::<Vec<_>>();
            (label, "本周", end >= today, items)
        }
    };
    let count = period_workouts.len();
    let minutes: f64 = period_workouts
        .iter()
        .map(|workout| float(workout, "durationMin"))
        .sum();
    let kcal: f64 = period_workouts
        .iter()
        .map(|workout| float(workout, "kcal"))
        .sum();
    let bars = if view == "week" {
        let start = week_start(&week_anchor);
        (0..7)
            .map(|offset| {
                let date = shift_days(&start, offset);
                let value = period_workouts
                    .iter()
                    .filter(|workout| string(workout, "date") == date)
                    .map(|workout| float(workout, "durationMin"))
                    .sum();
                (weekday_label(&date).to_string(), value, date == today)
            })
            .collect::<Vec<_>>()
    } else if view == "year" {
        let year = parse_date(&year_anchor).year();
        (1..=12)
            .map(|month| {
                let value = period_workouts
                    .iter()
                    .filter(|workout| parse_date(&string(workout, "date")).month() == month as u32)
                    .map(|workout| float(workout, "durationMin"))
                    .sum();
                (
                    month.to_string(),
                    value,
                    year == parse_date(&today).year() && month == parse_date(&today).month() as i64,
                )
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let mut nav = h_flex().items_center().justify_between().child(
        h_flex()
            .items_center()
            .gap_2()
            .child(
                Button::new("records-prev")
                    .secondary()
                    .icon(IconName::ChevronLeft)
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let mut state = ui();
                        match state.records_view.as_str() {
                            "day" => state.day_anchor = shift_days(&state.day_anchor, -1),
                            "year" => state.year_anchor = shift_months(&state.year_anchor, -12),
                            _ => state.week_anchor = shift_days(&state.week_anchor, -7),
                        }
                        cx.notify();
                    })),
            )
            .child(
                div()
                    .text_size(px(14.))
                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                    .child(period_label),
            )
            .child(
                Button::new("records-next")
                    .secondary()
                    .icon(IconName::ChevronRight)
                    .disabled(!at_current)
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let mut state = ui();
                        match state.records_view.as_str() {
                            "day" => state.day_anchor = shift_days(&state.day_anchor, 1),
                            "year" => state.year_anchor = shift_months(&state.year_anchor, 12),
                            _ => state.week_anchor = shift_days(&state.week_anchor, 7),
                        }
                        cx.notify();
                    })),
            ),
    );
    if !at_current {
        nav = nav.child(
            Button::new("records-current")
                .secondary()
                .small()
                .label(current_word)
                .on_click(cx.listener(move |this, _, _, cx| {
                    ui().day_anchor = this.date.clone();
                    ui().week_anchor = this.date.clone();
                    ui().year_anchor = this.date.clone();
                    cx.notify();
                })),
        );
    }
    let mut overview = ui::card(palette).child(nav);
    if !bars.is_empty() {
        overview = overview.child(bars_view(&bars, palette));
    }
    overview = overview.child(ui::divider(palette)).child(
        h_flex()
            .items_center()
            .gap_2()
            .child(
                Icon::new(IconName::Flame)
                    .small()
                    .text_color(rgb(palette.sports)),
            )
            .child(format!(
                "运动 {count} 次 · {} 分钟 · {} 大卡",
                number_text(minutes),
                number_text(kcal)
            )),
    );

    let detail = ui().detail_workout.and_then(|id| {
        workouts
            .iter()
            .find(|workout| int(workout, "id") == id)
            .cloned()
    });
    let mut content = h_flex().items_start().gap_4();
    let mut records_card = ui::card(palette);
    if period_workouts.is_empty() {
        records_card = records_card.child(empty(
            IconName::Dumbbell,
            "这段时间还没有运动记录",
            "去「运动」页开始一次训练吧",
            palette,
        ));
    } else if view == "day" {
        for workout in &period_workouts {
            records_card = records_card.child(render_workout_row(workout, false, palette, cx));
        }
    } else {
        let mut groups: BTreeMap<String, Vec<&Value>> = BTreeMap::new();
        for workout in &period_workouts {
            let key = if view == "year" {
                string(workout, "date")
                    .get(..7)
                    .unwrap_or_default()
                    .to_string()
            } else {
                string(workout, "date")
            };
            groups.entry(key).or_default().push(workout);
        }
        for (key, items) in groups.iter().rev() {
            let label = if view == "year" {
                format!(
                    "{}月",
                    key.get(5..)
                        .and_then(|month| month.parse::<i64>().ok())
                        .unwrap_or(0)
                )
            } else if key == &today {
                "今天".into()
            } else if key == &shift_days(&today, -1) {
                "昨天".into()
            } else {
                fmt_date(key)
            };
            records_card = records_card
                .child(
                    h_flex()
                        .items_baseline()
                        .gap_2()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .text_color(rgb(palette.muted_foreground))
                                .child(label),
                        )
                        .when(view == "year", |row| {
                            row.child(muted_text(format!("{} 次", items.len()), palette))
                        }),
                )
                .children(
                    items
                        .iter()
                        .map(|workout| render_workout_row(workout, false, palette, cx)),
                );
        }
    }
    content = content.child(records_card.flex_1());
    if let Some(workout) = detail {
        content = content.child(
            render_workout_detail(&workout, &value, palette, cx)
                .w(px(340.))
                .flex_none(),
        );
    }
    let mut page = div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::SportsRecords,
            "全部运动记录",
            "",
            palette,
            cx,
            None,
        ))
        .child(
            h_flex()
                .gap_2()
                .children([("day", "日"), ("week", "周"), ("year", "年")].iter().map(
                    |(key, label)| {
                        choice(&format!("records-view-{key}"), label, view == *key).on_click(
                            cx.listener(move |_, _, _, cx| {
                                ui().records_view = (*key).into();
                                cx.notify();
                            }),
                        )
                    },
                )),
        )
        .child(overview)
        .child(content);
    if let Some(id) = ui().delete_workout {
        page = page.child(
            ui::card(palette)
                .child(card_title("删除运动记录", palette))
                .child(muted_text(
                    "删除后这条训练记录与逐组明细一并移除，力量曲线同步重算，且无法恢复",
                    palette,
                ))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("workout-delete-cancel")
                                .secondary()
                                .label("取消")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    ui().delete_workout = None;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("workout-delete-confirm")
                                .danger()
                                .label("确认删除")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    match this.store.sports_delete_workout(id) {
                                        Ok(_) => {
                                            ui().delete_workout = None;
                                            ui().detail_workout = None;
                                            set_notice("记录已删除");
                                            reload(this, cx);
                                        }
                                        Err(error) => {
                                            set_notice(error.to_string());
                                            cx.notify();
                                        }
                                    }
                                })),
                        ),
                ),
        );
    }
    page.child(notice_palette(palette))
}

fn render_workout_row(
    workout: &Value,
    show_date: bool,
    palette: ReinPalette,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let id = int(workout, "id");
    let name = string(workout, "name");
    let label = workout_label(&string(workout, "type"));
    let source = string(workout, "source");
    let date = string(workout, "date");
    let start = optional_int(workout, "startMin");
    let meta = format!(
        "{}{}{}",
        if show_date {
            fmt_date(&date)
        } else {
            String::new()
        },
        if let Some(start) = start {
            format!(" · {}", min_to_hhmm(start))
        } else {
            String::new()
        },
        if show_date {
            format!(" · {label}")
        } else {
            String::new()
        },
    );
    let hr = workout
        .get("hr")
        .and_then(|hr| hr.get("avgBpm"))
        .and_then(Value::as_i64);
    Button::new(format!("workout-row-{id}"))
        .ghost()
        .w_full()
        .p_0()
        .on_click(cx.listener(move |_, _, _, cx| {
            ui().detail_workout = Some(id);
            cx.notify();
        }))
        .child(
            h_flex()
                .items_center()
                .gap_3()
                .py_3()
                .child(
                    div()
                        .w(px(40.))
                        .h(px(40.))
                        .rounded_md()
                        .bg(rgb(palette.sports).alpha(0.14))
                        .text_color(rgb(palette.sports))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(label.chars().next().unwrap_or('运').to_string()),
                )
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .items_center()
                                .gap_2()
                                .child(
                                    div()
                                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                        .child(name),
                                )
                                .when(source == "health_connect", |row| {
                                    row.child(ui::badge(
                                        "手机同步",
                                        palette.surface_tertiary,
                                        palette.muted_foreground,
                                    ))
                                })
                                .when_some(hr, |row, hr| {
                                    row.child(muted_text(format!("心率 {hr}"), palette))
                                }),
                        )
                        .child(muted_text(meta, palette)),
                )
                .child(
                    v_flex()
                        .items_end()
                        .gap_1()
                        .child(format!("{} 千卡", number_text(float(workout, "kcal"))))
                        .child(muted_text(
                            format!("{} 分钟", number_text(float(workout, "durationMin"))),
                            palette,
                        )),
                )
                .child(
                    Button::new(format!("workout-delete-{id}"))
                        .ghost()
                        .icon(IconName::Trash)
                        .accessibility_label("删除记录")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().delete_workout = Some(id);
                            cx.notify();
                        })),
                ),
        )
        .into_any_element()
}

fn render_workout_detail(
    workout: &Value,
    data: &Value,
    palette: ReinPalette,
    cx: &mut Context<ReinApp>,
) -> Div {
    let id = int(workout, "id");
    let session_id = optional_integer_json(workout, "sessionId");
    let session = session_id.and_then(|session_id| {
        array(data, "sessions")
            .iter()
            .find(|session| int(session, "id") == session_id)
            .cloned()
    });
    let sets = array(data, "workoutSets")
        .iter()
        .filter(|set| int(set, "workoutId") == id)
        .collect::<Vec<_>>();
    let mut card = ui::card(palette)
        .child(card_title("运动详情", palette))
        .child(
            div()
                .text_size(px(18.))
                .font_weight(gpui_kit::FontWeight::BOLD)
                .child(string(workout, "name")),
        )
        .child(muted_text(
            format!(
                "{} · {} · {} 分钟 · {} 大卡",
                fmt_date(&string(workout, "date")),
                workout_label(&string(workout, "type")),
                number_text(float(workout, "durationMin")),
                number_text(float(workout, "kcal"))
            ),
            palette,
        ));
    if let Some(note) = optional_string(workout, "note") {
        card = card.child(muted_text(note, palette));
    }
    if !sets.is_empty() {
        card = card.child(
            div()
                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                .child("做组明细"),
        );
        for set in sets {
            card = card.child(muted_text(
                format!(
                    "{} · 第 {} 组 · {}{}{}",
                    string(set, "exerciseName"),
                    int(set, "setNo"),
                    optional_number_json(set, "weightKg")
                        .map(|weight| format!("{}kg", number_text(weight)))
                        .unwrap_or_default(),
                    optional_integer_json(set, "reps")
                        .map(|reps| format!(" × {reps}"))
                        .unwrap_or_default(),
                    optional_integer_json(set, "sec")
                        .map(|sec| format!(" · {sec}s"))
                        .unwrap_or_default(),
                ),
                palette,
            ));
        }
    } else if let Some(session) = session {
        if let Some(points) = session
            .get("state")
            .and_then(|state| state.get("points"))
            .and_then(Value::as_array)
        {
            card = card.child(muted_text(format!("轨迹点 {} 个", points.len()), palette));
        }
    }
    card.child(
        Button::new("workout-detail-close")
            .secondary()
            .label("关闭")
            .on_click(cx.listener(move |_, _, _, cx| {
                ui().detail_workout = None;
                cx.notify();
            })),
    )
}

fn render_focus(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    {
        let mut focus = ui().focus.clone();
        if focus.mode.is_empty() {
            focus.mode = "down".into();
            focus.phase = "focus".into();
            focus.remaining_sec = focus.focus_min * 60;
            focus.phase_total_sec = focus.remaining_sec;
            focus.base_remaining_sec = focus.remaining_sec;
            ui().focus = focus;
        }
    }
    let timer = render_focus_timer(app, &value, window, cx);
    let todos = array(&value, "dayTodos");
    let focus_todo_input = keyed_input(window, cx, "focus-todo-input", "添加今天的待办", "");
    let mut todo_card = ui::card(palette)
        .child(card_title("今日待办", palette))
        .child(
            h_flex()
                .gap_2()
                .child(Input::new(&focus_todo_input).cleanable(true).w_full())
                .child(
                    Button::new("focus-add-todo")
                        .primary()
                        .icon(IconName::Plus)
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let title = focus_todo_input.read(cx).value().to_string();
                            if title.trim().is_empty() {
                                set_notice("待办标题不能为空");
                                cx.notify();
                                return;
                            }
                            match this.store.sports_create_todo(
                                title.trim().to_string(),
                                this.date.clone(),
                                "general".into(),
                            ) {
                                Ok(_) => {
                                    focus_todo_input.update(cx, |input, cx| {
                                        input.set_value("", window, cx);
                                    });
                                    set_notice("已添加待办");
                                    reload(this, cx);
                                }
                                Err(error) => {
                                    set_notice(error.to_string());
                                    cx.notify();
                                }
                            }
                        })),
                ),
        );
    if todos.is_empty() {
        todo_card = todo_card.child(empty(
            IconName::ListTodo,
            "还没有待办",
            "点上方「添加待办」开始，带时间的会出现在下方「今日日程」里",
            palette,
        ));
    } else {
        for todo in todos.iter().take(4) {
            let id = int(todo, "id");
            let done = string(todo, "status") == "done";
            let title = string(todo, "title");
            todo_card =
                todo_card.child(
                    h_flex()
                        .items_center()
                        .gap_3()
                        .child(
                            Button::new(format!("focus-todo-{id}"))
                                .ghost()
                                .icon(if done {
                                    IconName::Check
                                } else {
                                    IconName::Plus
                                })
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.set_todo_done(id, !done, cx)
                                })),
                        )
                        .child(div().flex_1().child(if done {
                            format!("✓ {title}")
                        } else {
                            title
                        }))
                        .child(muted_text(
                            optional_int(todo, "startMin")
                                .map(min_to_hhmm)
                                .unwrap_or_default(),
                            palette,
                        )),
                );
        }
    }
    let scheduled = todos
        .iter()
        .filter(|todo| optional_int(todo, "startMin").is_some())
        .collect::<Vec<_>>();
    let mut schedule = ui::card(palette).child(
        h_flex()
            .items_center()
            .justify_between()
            .child(card_title("今日日程", palette))
            .child(muted_text(format!("{} 个安排", scheduled.len()), palette)),
    );
    if scheduled.is_empty() {
        schedule = schedule.child(muted_text("今天还没有安排带时间的待办", palette));
    } else {
        for todo in scheduled {
            schedule = schedule.child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .w(px(52.))
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(min_to_hhmm(
                                optional_int(todo, "startMin").unwrap_or_default(),
                            )),
                    )
                    .child(ui::divider(palette).w(px(24.)))
                    .child(string(todo, "title")),
            );
        }
    }
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(Route::Focus, "专注", "", palette, cx, None))
        .child(
            h_flex()
                .items_start()
                .gap_4()
                .child(timer.flex_1())
                .child(todo_card.flex_1()),
        )
        .child(schedule)
        .child(notice_palette(palette))
}

fn render_focus_timer(
    app: &mut ReinApp,
    value: &Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Div {
    let palette = app.palette;
    let focus = ui().focus.clone();
    let completed = array(value, "pomodoroToday")
        .iter()
        .filter(|session| bool_value(session, "completed"))
        .count();
    let interrupted = array(value, "pomodoroToday").len() - completed;
    let done_min: f64 = array(value, "pomodoroToday")
        .iter()
        .filter(|session| bool_value(session, "completed"))
        .map(|session| float(session, "focusMin"))
        .sum();
    let interrupted_min: f64 = array(value, "pomodoroToday")
        .iter()
        .filter(|session| !bool_value(session, "completed"))
        .map(|session| float(session, "focusMin"))
        .sum();
    let caption = if !focus.active {
        if focus.mode == "up" {
            "开始专注吧".into()
        } else {
            format!("智能安排 · 共 {} 颗", focus.plan_rounds)
        }
    } else if !focus.running {
        if focus.phase == "break" {
            "休息已暂停".into()
        } else {
            "专注已暂停".into()
        }
    } else if focus.phase == "break" {
        "休息一下".into()
    } else {
        format!("第 {} 颗 / 共 {} 颗", focus.plan_round, focus.plan_rounds)
    };
    let clock = if focus.mode == "up" {
        fmt_clock(focus.up_elapsed_sec)
    } else {
        fmt_clock(focus.remaining_sec)
    };
    let progress = if focus.mode == "up" {
        (focus.up_elapsed_sec % (focus.focus_min.max(1) * 60)) as f64
            / (focus.focus_min.max(1) * 60) as f64
    } else {
        1.0 - focus.remaining_sec.max(0) as f64 / focus.phase_total_sec.max(1) as f64
    };
    let mut card = ui::card(palette)
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(card_title(
                    if focus.mode == "down" {
                        "番茄钟"
                    } else {
                        "正计时"
                    },
                    palette,
                ))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            choice("focus-mode-down", "番茄钟", focus.mode == "down")
                                .disabled(focus.active)
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    if !ui().focus.active {
                                        ui().focus.mode = "down".into();
                                        ui().focus.remaining_sec = ui().focus.focus_min * 60;
                                        ui().focus.phase_total_sec = ui().focus.remaining_sec;
                                        ui().focus.base_remaining_sec = ui().focus.remaining_sec;
                                        cx.notify();
                                    }
                                })),
                        )
                        .child(
                            choice("focus-mode-up", "正计时", focus.mode == "up")
                                .disabled(focus.active)
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    if !ui().focus.active {
                                        ui().focus.mode = "up".into();
                                        ui().focus.up_elapsed_sec = 0;
                                        ui().focus.base_up_sec = 0;
                                        cx.notify();
                                    }
                                })),
                        ),
                ),
        )
        .child(
            v_flex()
                .items_center()
                .gap_3()
                .py_4()
                .child(muted_text(caption, palette))
                .child(
                    div()
                        .text_size(px(42.))
                        .font_weight(gpui_kit::FontWeight::LIGHT)
                        .child(clock),
                )
                .child(ui::progress(
                    progress as f32,
                    if focus.phase == "break" {
                        palette.muted_foreground
                    } else {
                        palette.primary
                    },
                    palette,
                )),
        );
    if !focus.active {
        card = card.child(
            ui::card(palette)
                .child(muted_text(
                    if focus.mode == "up" {
                        "正计时 · 不限时"
                    } else {
                        "今天没有后续安排"
                    },
                    palette,
                ))
                .child(muted_text(
                    format!(
                        "专注 {} 分钟 · 休息 {} 分钟 · 共 {} 颗",
                        focus.focus_min, focus.break_min, focus.plan_rounds
                    ),
                    palette,
                ))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("focus-plan")
                                .secondary()
                                .label("调整安排")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    ui().focus.plan_open = !ui().focus.plan_open;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("focus-start")
                                .primary()
                                .icon(IconName::Play)
                                .label("开始专注")
                                .on_click(cx.listener(move |_, _, _, cx| start_focus(cx))),
                        ),
                ),
        );
    } else {
        card = card.child(
            h_flex()
                .items_center()
                .justify_center()
                .gap_2()
                .child(
                    Button::new("focus-toggle")
                        .primary()
                        .icon(if focus.running {
                            IconName::Pause
                        } else {
                            IconName::Play
                        })
                        .label(if focus.running { "暂停" } else { "继续" })
                        .on_click(cx.listener(move |_, _, _, cx| {
                            let mut focus = ui().focus.clone();
                            focus.running = !focus.running;
                            if focus.running {
                                focus.pause_started_ms = 0;
                                focus.anchor_ms = now_ms();
                                focus.base_remaining_sec = focus.remaining_sec;
                                focus.base_up_sec = focus.up_elapsed_sec;
                            } else {
                                focus.pause_started_ms = now_ms();
                            }
                            ui().focus = focus;
                            cx.notify();
                        })),
                )
                .child(
                    Button::new("focus-end")
                        .secondary()
                        .label("提前结束本阶段")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().focus.end_open = true;
                            cx.notify();
                        })),
                )
                .child(
                    Button::new("focus-giveup")
                        .danger()
                        .label("放弃本轮")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().focus.giveup_open = true;
                            cx.notify();
                        })),
                ),
        );
    }
    card = card.child(
        h_flex()
            .items_center()
            .justify_between()
            .child(muted_text(format!("× {completed} 颗"), palette))
            .child(muted_text(
                format!("完整 {} 段 · {} 分钟", completed, number_text(done_min)),
                palette,
            )),
    );
    if interrupted > 0 {
        card = card.child(muted_text(
            format!(
                "另有 {interrupted} 段中途停下，共 {} 分钟",
                number_text(interrupted_min)
            ),
            palette,
        ));
    }
    if ui().focus.plan_open {
        card = card.child(
            ui::card(palette)
                .child(card_title("安排专注", palette))
                .child(stepper(
                    "focus-minutes",
                    "专注时长",
                    focus.focus_min as f64,
                    "分钟",
                    5.0,
                    120.0,
                    5.0,
                    palette,
                    cx,
                    Rc::new(|delta, _, _| {
                        let mut focus = ui().focus.clone();
                        focus.focus_min = (focus.focus_min as f64 + delta).clamp(5.0, 120.0) as i64;
                        if !focus.active {
                            focus.remaining_sec = focus.focus_min * 60;
                            focus.phase_total_sec = focus.remaining_sec;
                            focus.base_remaining_sec = focus.remaining_sec;
                        }
                        ui().focus = focus;
                    }),
                ))
                .child(stepper(
                    "focus-rounds",
                    "计划颗数",
                    focus.plan_rounds as f64,
                    "颗",
                    1.0,
                    12.0,
                    1.0,
                    palette,
                    cx,
                    Rc::new(|delta, _, _| {
                        ui().focus.plan_rounds =
                            (ui().focus.plan_rounds as f64 + delta).clamp(1.0, 12.0) as i64;
                    }),
                ))
                .child(
                    Button::new("focus-plan-close")
                        .secondary()
                        .label("完成")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            ui().focus.plan_open = false;
                            cx.notify();
                        })),
                ),
        );
    }
    if ui().focus.end_open {
        card = card.child(
            ui::card(palette)
                .child(card_title("结束这一段", palette))
                .child(muted_text(
                    "已投入的时间会按中断段记录；不足 1 分钟不会留下记录。",
                    palette,
                ))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("focus-end-cancel")
                                .secondary()
                                .label("继续专注")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    ui().focus.end_open = false;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("focus-end-confirm")
                                .primary()
                                .label("记录并结束")
                                .on_click(cx.listener(move |this, _, _, cx| end_focus(this, cx))),
                        ),
                ),
        );
    }
    if ui().focus.giveup_open {
        card = card.child(
            ui::card(palette)
                .child(card_title("放弃本轮", palette))
                .child(muted_text("放弃则这一轮不留记录", palette))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("focus-giveup-cancel")
                                .secondary()
                                .label("继续")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    ui().focus.giveup_open = false;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("focus-giveup-confirm")
                                .danger()
                                .label("放弃本轮")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    ui().focus = FocusTimer {
                                        mode: ui().focus.mode.clone(),
                                        phase: "focus".into(),
                                        remaining_sec: ui().focus.focus_min * 60,
                                        phase_total_sec: ui().focus.focus_min * 60,
                                        base_remaining_sec: ui().focus.focus_min * 60,
                                        focus_min: ui().focus.focus_min,
                                        break_min: ui().focus.break_min,
                                        long_break_min: ui().focus.long_break_min,
                                        rounds_before_long_break: ui()
                                            .focus
                                            .rounds_before_long_break,
                                        max_pause_min: ui().focus.max_pause_min,
                                        plan_rounds: ui().focus.plan_rounds,
                                        ..FocusTimer::new()
                                    };
                                    cx.notify();
                                })),
                        ),
                ),
        );
    }
    card
}

fn start_focus(cx: &mut Context<ReinApp>) {
    let mut focus = ui().focus.clone();
    focus.active = true;
    focus.running = true;
    focus.phase = "focus".into();
    focus.plan_round = 1;
    focus.started_at_ms = now_ms();
    focus.anchor_ms = focus.started_at_ms;
    focus.remaining_sec = focus.focus_min.max(1) * 60;
    focus.phase_total_sec = focus.remaining_sec;
    focus.base_remaining_sec = focus.remaining_sec;
    focus.up_elapsed_sec = 0;
    focus.base_up_sec = 0;
    focus.recorded_cycles = 0;
    focus.paused_accum_sec = 0;
    focus.pause_started_ms = 0;
    ui().focus = focus;
    cx.notify();
}

fn end_focus(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let mut focus = ui().focus.clone();
    let current = now_ms();
    if focus.running {
        if focus.mode == "up" {
            focus.up_elapsed_sec =
                focus.base_up_sec + ((current - focus.anchor_ms).max(0) / 1000) as i64;
        } else {
            focus.remaining_sec =
                focus.base_remaining_sec - ((current - focus.anchor_ms).max(0) / 1000) as i64;
        }
    }
    let invested = if focus.mode == "up" {
        focus.up_elapsed_sec
    } else {
        (focus.phase_total_sec - focus.remaining_sec).max(0)
    };
    if focus.phase == "focus" && invested >= 60 {
        let record = focus_record(&focus, false, focus.started_at_ms, current);
        if let Err(error) = app.store.sports_save_pomodoro(record) {
            set_notice(error.to_string());
        }
    }
    focus.active = false;
    focus.running = false;
    focus.end_open = false;
    focus.phase = "focus".into();
    focus.remaining_sec = focus.focus_min.max(1) * 60;
    focus.phase_total_sec = focus.remaining_sec;
    focus.base_remaining_sec = focus.remaining_sec;
    focus.up_elapsed_sec = 0;
    focus.base_up_sec = 0;
    ui().focus = focus;
    set_notice("本阶段已结束");
    reload(app, cx);
}

pub(crate) struct ActiveActivity {
    pub kind: &'static str,
    pub title: String,
    pub timer: String,
    pub paused: bool,
    pub target_route: Route,
}

pub(crate) fn active_activity() -> Option<ActiveActivity> {
    let state = ui();
    if state.course.active {
        return Some(ActiveActivity {
            kind: "course",
            title: if state.course.plan_name.is_empty() {
                "训练中".to_string()
            } else {
                state.course.plan_name.clone()
            },
            timer: fmt_clock(state.course.elapsed_sec),
            paused: state.course.paused,
            target_route: Route::SportsPlanDetail,
        });
    }
    if state.run.phase == "running" || state.run.phase == "paused" {
        return Some(ActiveActivity {
            kind: "run",
            title: "跑步中".to_string(),
            timer: fmt_clock(state.run.elapsed_sec),
            paused: state.run.phase == "paused",
            target_route: Route::SessionRun,
        });
    }
    if state.focus.active {
        let seconds = if state.focus.mode == "up" {
            state.focus.up_elapsed_sec
        } else {
            state.focus.remaining_sec
        };
        let label = match state.focus.phase.as_str() {
            "break" | "long_break" => "休息中",
            _ => "专注中",
        };
        return Some(ActiveActivity {
            kind: "focus",
            title: label.to_string(),
            timer: fmt_clock(seconds),
            paused: !state.focus.running,
            target_route: Route::Focus,
        });
    }
    None
}

pub(crate) fn focus_inspector_live() -> Option<(String, &'static str)> {
    let state = ui();
    if !state.focus.active {
        return None;
    }
    let seconds = if state.focus.mode == "up" {
        state.focus.up_elapsed_sec
    } else {
        state.focus.remaining_sec
    };
    let label = if state.focus.phase == "focus" {
        if state.focus.running { "专注中" } else { "专注已暂停" }
    } else {
        "休息中"
    };
    Some((fmt_clock(seconds), label))
}

pub(crate) fn is_focus_active() -> bool {
    ui().focus.active
}

pub(crate) fn focus_minutes_setting() -> i64 {
    ui().focus.focus_min.max(1)
}

pub(crate) fn start_focus_from_command(cx: &mut Context<ReinApp>) {
    if !ui().focus.active {
        if ui().focus.mode.is_empty() {
            ui().focus.mode = "down".into();
        }
        start_focus(cx);
        ensure_ticker(cx);
    }
}

pub(crate) fn end_focus_from_command(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    if ui().focus.active {
        end_focus(app, cx);
        app.refresh_route_data(cx);
    }
}

pub(crate) fn toggle_active_activity(cx: &mut Context<ReinApp>) {
    let current = now_ms();
    let mut state = ui();
    if state.course.active {
        if state.course.paused {
            state.course.paused = false;
            state.course.anchor_ms = current;
            state.course.base_elapsed_sec = state.course.elapsed_sec;
        } else {
            state.course.paused = true;
            state.course.elapsed_sec =
                state.course.base_elapsed_sec + ((current - state.course.anchor_ms).max(0) / 1000);
            state.course.base_elapsed_sec = state.course.elapsed_sec;
        }
    } else if state.run.phase == "running" {
        state.run.phase = "paused".into();
        state.run.elapsed_sec =
            state.run.base_elapsed_sec + ((current - state.run.anchor_ms).max(0) / 1000);
        state.run.base_elapsed_sec = state.run.elapsed_sec;
    } else if state.run.phase == "paused" {
        state.run.phase = "running".into();
        state.run.anchor_ms = current;
    } else if state.focus.active {
        if state.focus.running {
            state.focus.running = false;
            state.focus.pause_started_ms = current;
            if state.focus.mode == "up" {
                state.focus.up_elapsed_sec = state.focus.base_up_sec
                    + ((current - state.focus.anchor_ms).max(0) / 1000);
                state.focus.base_up_sec = state.focus.up_elapsed_sec;
            } else {
                state.focus.remaining_sec = (state.focus.base_remaining_sec
                    - ((current - state.focus.anchor_ms).max(0) / 1000))
                    .max(0);
                state.focus.base_remaining_sec = state.focus.remaining_sec;
            }
        } else {
            state.focus.running = true;
            if state.focus.pause_started_ms > 0 {
                state.focus.paused_accum_sec +=
                    ((current - state.focus.pause_started_ms).max(0) / 1000) as i64;
                state.focus.pause_started_ms = 0;
            }
            state.focus.anchor_ms = current;
        }
    }
    drop(state);
    ensure_ticker(cx);
    cx.notify();
}

pub(crate) fn open_manual_workout_from_quick_record() {
    let mut state = ui();
    state.manual.open = true;
    if state.manual.workout_type.is_empty() {
        state.manual.workout_type = "run".into();
    }
}

fn render_record(app: &mut ReinApp, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(page_header(
            Route::Record,
            "录音",
            "录完可附加到任意待办",
            palette,
            cx,
            None,
        ))
        .child(
            ui::card(palette).child(
                v_flex()
                    .items_center()
                    .gap_4()
                    .py_6()
                    .child(
                        div()
                            .w(px(86.))
                            .h(px(86.))
                            .rounded_full()
                            .bg(rgb(palette.surface_tertiary))
                            .text_color(rgb(palette.subtle_foreground))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(Icon::new(IconName::Mic).large()),
                    )
                    .child(
                        div()
                            .text_size(px(32.))
                            .font_weight(gpui_kit::FontWeight::BOLD)
                            .child("00:00"),
                    )
                    .child(muted_text(
                        "当前原生页面尚未接入录音设备；录音、回放与附加到待办会在接入后开放。",
                        palette,
                    ))
                    .child(
                        Button::new("record-start")
                            .primary()
                            .icon(IconName::Mic)
                            .label("开始录音")
                            .disabled(true),
                    ),
            ),
        )
        .child(
            ui::card(palette)
                .child(card_title("未归档录音", palette))
                .child(empty(
                    IconName::AudioLines,
                    "未归档录音",
                    "录完的会先留在这里，回放确认后再附加到待办保存。",
                    palette,
                )),
        )
}

fn render_run(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) -> Div {
    let palette = app.palette;
    let value = data(app);
    let active = value.get("activeSession").cloned().unwrap_or(Value::Null);
    if let Some(id) = active.get("id").and_then(Value::as_i64) {
        if ui().run.restored_for != Some(id) {
            if string(&active, "planId") == "__run__" {
                restore_run(&mut ui().run, &active);
            }
        }
    }
    if ui().run.phase.is_empty() {
        ui().run.phase = "ready".into();
        ui().run.goal_kind = "open".into();
    }
    let run = ui().run.clone();
    let weight = value
        .get("weightKg")
        .and_then(Value::as_f64)
        .unwrap_or(70.0);
    let goal_label = match run.goal_kind.as_str() {
        "time" => format!("目标 {} 分钟", run.goal_time_min),
        "distance" => format!("目标 {:.2} km", run.goal_distance_km),
        _ => "自由跑".into(),
    };
    let hero = div()
        .flex_1()
        .min_h(px(220.))
        .bg(rgb(0x111114))
        .text_color(rgb(0xf5f5f7))
        .p_6()
        .flex()
        .flex_col()
        .justify_between()
        .child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    Button::new("run-minimize")
                        .ghost()
                        .icon(IconName::ChevronDown)
                        .label("收起")
                        .on_click(
                            cx.listener(move |this, _, _, cx| this.navigate(Route::Sports, cx)),
                        ),
                )
                .child(muted_text("原生跑步", palette)),
        )
        .child(
            v_flex()
                .items_center()
                .gap_2()
                .child(
                    Icon::new(IconName::SatelliteDish)
                        .large()
                        .text_color(rgb(palette.sports)),
                )
                .child(
                    div()
                        .text_size(px(18.))
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .child(if run.phase == "ready" {
                            "开跑后轨迹将在此描绘"
                        } else {
                            "当前版本未接入 GPS · 按纯计时记录"
                        }),
                )
                .child(muted_text(
                    "结束后可手动补填距离；不会伪装已连接卫星。",
                    palette,
                )),
        );
    let mut body = ui::card(palette);
    let course_conflict = active.get("id").and_then(Value::as_i64).is_some()
        && string(&active, "planId") != "__run__"
        && run.session_id.is_none();
    if course_conflict {
        body = body
            .child(card_title("已有进行中的训练课，请先接续", palette))
            .child(muted_text(
                "不能同时开始跑步；先回到进行中的训练并结束或放弃。",
                palette,
            ))
            .child(
                Button::new("run-course-conflict")
                    .primary()
                    .label("回到运动")
                    .on_click(cx.listener(move |this, _, _, cx| this.navigate(Route::Sports, cx))),
            );
    } else if run.phase == "ready" {
        let mut goals = h_flex().gap_2();
        for (key, label) in [("open", "自由跑"), ("time", "时长"), ("distance", "距离")] {
            goals = goals.child(
                choice(&format!("run-goal-{key}"), label, run.goal_kind == key).on_click(
                    cx.listener(move |_, _, _, cx| {
                        ui().run.goal_kind = key.into();
                        cx.notify();
                    }),
                ),
            );
        }
        body = body.child(
            v_flex()
                .items_center()
                .gap_3()
                .child(muted_text("设定目标", palette))
                .child(goals),
        );
        if run.goal_kind == "time" {
            body = body.child(stepper(
                "run-goal-time",
                "目标时长",
                run.goal_time_min as f64,
                "分钟",
                5.0,
                180.0,
                5.0,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().run.goal_time_min =
                        (ui().run.goal_time_min as f64 + delta).clamp(5.0, 180.0) as i64;
                }),
            ));
        } else if run.goal_kind == "distance" {
            body = body.child(stepper(
                "run-goal-distance",
                "目标距离",
                run.goal_distance_km,
                "公里",
                0.5,
                42.0,
                0.5,
                palette,
                cx,
                Rc::new(|delta, _, _| {
                    ui().run.goal_distance_km =
                        (ui().run.goal_distance_km + delta).clamp(0.5, 42.0);
                }),
            ));
        } else {
            body = body.child(muted_text("不限时长与距离，随时结束并保存", palette));
        }
        body = body.child(muted_text(
            "未授权定位 · 本次按无 GPS 记录，结束后可补填距离",
            palette,
        ));
        body = body.child(
            Button::new("run-start")
                .primary()
                .w_full()
                .icon(IconName::Play)
                .label("开始跑步")
                .on_click(cx.listener(move |this, _, _, cx| start_run(this, cx))),
        );
    } else if run.phase == "running" || run.phase == "paused" {
        let pace = if run.distance_km > 0.05 && run.elapsed_sec > 10 {
            fmt_pace((run.elapsed_sec as f64 / run.distance_km).round() as i64)
        } else {
            "—".into()
        };
        let kcal = if run.distance_km > 0.01 {
            let minutes = (run.elapsed_sec.max(1) as f64 / 60.0).max(1.0);
            let velocity = run.distance_km * 1000.0 / minutes;
            ((0.2 * velocity + 3.5) * weight * minutes / 200.0).round()
        } else {
            (9.8 * 3.5 * weight / 200.0 * (run.elapsed_sec.max(1) as f64 / 60.0)).round()
        };
        body = body
            .child(
                h_flex()
                    .items_baseline()
                    .justify_between()
                    .child(
                        v_flex()
                            .gap_1()
                            .child(
                                div()
                                    .text_size(px(40.))
                                    .font_weight(gpui_kit::FontWeight::BOLD)
                                    .child(if run.distance_km > 0.005 {
                                        format!("{:.2}", run.distance_km)
                                    } else {
                                        "—".into()
                                    }),
                            )
                            .child(muted_text("本次距离 km", palette)),
                    )
                    .child(
                        v_flex()
                            .items_end()
                            .gap_1()
                            .child(
                                div()
                                    .text_size(px(28.))
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(pace),
                            )
                            .child(muted_text("平均配速 /km", palette)),
                    ),
            )
            .child(muted_text(goal_label, palette))
            .child(
                h_flex()
                    .gap_4()
                    .child(metric_cell("时长", fmt_clock(run.elapsed_sec), "", palette))
                    .child(metric_cell("消耗", number_text(kcal), "kcal", palette)),
            )
            .child(muted_text(
                if run.phase == "paused" {
                    "已暂停 · 计时停止"
                } else {
                    "计时中"
                },
                palette,
            ));
        if run.phase == "running" {
            body = body.child(
                Button::new("run-pause")
                    .primary()
                    .w_full()
                    .icon(IconName::Pause)
                    .label("暂停")
                    .on_click(cx.listener(move |_, _, _, cx| pause_run(cx))),
            );
        } else {
            body = body.child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new("run-resume")
                            .primary()
                            .flex_1()
                            .label("继续")
                            .on_click(cx.listener(move |_, _, _, cx| pause_run(cx))),
                    )
                    .child(
                        Button::new("run-finish")
                            .danger()
                            .flex_1()
                            .label("结束并保存")
                            .on_click(cx.listener(move |_, _, _, cx| {
                                ui().run.phase = "summary".into();
                                cx.notify();
                            })),
                    ),
            );
        }
    } else {
        let distance_input = keyed_input(
            window,
            cx,
            "run-summary-distance",
            "未测得，可补填",
            &format!("{:.2}", run.distance_km),
        );
        let effective_distance = distance_input
            .read(cx)
            .value()
            .to_string()
            .parse::<f64>()
            .ok()
            .filter(|value| *value > 0.0)
            .unwrap_or(run.distance_km);
        let pace = if effective_distance > 0.05 {
            fmt_pace((run.elapsed_sec as f64 / effective_distance).round() as i64)
        } else {
            "—".into()
        };
        let minutes = (run.elapsed_sec.max(1) as f64 / 60.0).max(1.0);
        let kcal = if effective_distance > 0.01 {
            let velocity = effective_distance * 1000.0 / minutes;
            ((0.2 * velocity + 3.5) * weight * minutes / 200.0).round()
        } else {
            (9.8 * 3.5 * weight / 200.0 * minutes).round()
        };
        body = body
            .child(
                div()
                    .text_size(px(22.))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .child("跑步完成"),
            )
            .child(muted_text(
                format!("{} · {goal_label}", fmt_date(&app.date)),
                palette,
            ))
            .child(
                h_flex()
                    .gap_4()
                    .child(metric_cell(
                        "总时长",
                        fmt_clock(run.elapsed_sec),
                        "",
                        palette,
                    ))
                    .child(metric_cell(
                        "距离",
                        format!("{effective_distance:.2}"),
                        "km",
                        palette,
                    ))
                    .child(metric_cell("平均配速", pace, "/km", palette))
                    .child(metric_cell("消耗", number_text(kcal), "kcal", palette)),
            )
            .child(input_field("距离（公里）", &distance_input, palette))
            .child(muted_text("GPS 距离已预填，可按实际修正", palette))
            .child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new("run-save")
                            .primary()
                            .flex_1()
                            .label("保存训练")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let raw = distance_input.read(cx).value().to_string();
                                let distance = raw
                                    .parse::<f64>()
                                    .ok()
                                    .filter(|value| *value > 0.0 && *value <= 999.0);
                                if raw.trim().len() > 0 && distance.is_none() {
                                    set_notice("请输入 0 到 999 之间的有效距离");
                                    cx.notify();
                                    return;
                                }
                                save_run(this, distance, cx);
                            })),
                    )
                    .child(
                        Button::new("run-discard")
                            .danger()
                            .flex_1()
                            .label("放弃不保存")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if let Some(id) = ui().run.session_id {
                                    let _ = this.store.sports_abort_session(id);
                                }
                                ui().run = RunTimer {
                                    phase: "ready".into(),
                                    goal_kind: "open".into(),
                                    ..RunTimer::new()
                                };
                                set_notice("已放弃本次跑步");
                                reload(this, cx);
                            })),
                    ),
            );
    }
    body = body.child(notice_palette(palette));
    div()
        .size_full()
        .flex()
        .flex_col()
        .bg(rgb(palette.background))
        .child(hero)
        .child(body)
}

fn start_run(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let mut run = ui().run.clone();
    let started = now_ms();
    run.phase = "running".into();
    run.session_id = None;
    run.started_at_ms = started;
    run.anchor_ms = started;
    run.base_elapsed_sec = 0;
    run.elapsed_sec = 0;
    run.distance_km = 0.0;
    run.last_persist_ms = started;
    let state = run_state(&run);
    match app
        .store
        .sports_start_session("__run__".into(), "户外跑".into(), rfc3339(started), state)
    {
        Ok(id) => {
            run.session_id = Some(id);
            run.restored_for = Some(id);
            ui().run = run;
            set_notice("跑步已开始 · 当前为纯计时模式");
            reload(app, cx);
        }
        Err(error) => {
            set_notice(error.to_string());
            cx.notify();
        }
    }
}

fn pause_run(cx: &mut Context<ReinApp>) {
    let mut run = ui().run.clone();
    if run.phase == "running" {
        run.elapsed_sec = run.base_elapsed_sec + ((now_ms() - run.anchor_ms).max(0) / 1000) as i64;
        run.base_elapsed_sec = run.elapsed_sec;
        run.phase = "paused".into();
    } else {
        run.phase = "running".into();
        run.anchor_ms = now_ms();
    }
    ui().run = run;
    cx.notify();
}

fn save_run(app: &mut ReinApp, manual_km: Option<f64>, cx: &mut Context<ReinApp>) {
    let mut run = ui().run.clone();
    let Some(id) = run.session_id else {
        set_notice("跑步会话不存在");
        cx.notify();
        return;
    };
    if run.phase == "running" {
        run.elapsed_sec = run.base_elapsed_sec + ((now_ms() - run.anchor_ms).max(0) / 1000) as i64;
    }
    let distance = manual_km.or_else(|| {
        if run.distance_km > 0.01 {
            Some(run.distance_km)
        } else {
            None
        }
    });
    let minutes = (run.elapsed_sec.max(1) as f64 / 60.0).round().max(1.0);
    let weight = data(app)
        .get("weightKg")
        .and_then(Value::as_f64)
        .unwrap_or(70.0);
    let kcal = if let Some(distance) = distance {
        let velocity = distance * 1000.0 / minutes;
        ((0.2 * velocity + 3.5) * weight * minutes / 200.0).round()
    } else {
        (9.8 * 3.5 * weight / 200.0 * minutes).round()
    };
    let pace = distance
        .filter(|distance| *distance > 0.05)
        .map(|distance| (run.elapsed_sec as f64 / distance).round() as i64);
    let note = match (distance, pace) {
        (Some(distance), Some(pace)) => format!("{distance:.2} km · 配速 {}", fmt_pace(pace)),
        (Some(distance), None) => format!("{distance:.2} km"),
        _ => "未测得距离".into(),
    };
    let input = json!({
        "id": id,
        "name": "户外跑",
        "workoutType": "run",
        "date": app.date,
        "durationMin": minutes,
        "intensity": pace.map(|pace| if pace <= 330 { "high" } else if pace <= 450 { "moderate" } else { "low" }).unwrap_or("moderate"),
        "kcal": kcal,
        "note": note,
        "sets": [],
    });
    match app.store.sports_finish_session(input) {
        Ok(_) => {
            ui().run = RunTimer {
                phase: "ready".into(),
                goal_kind: "open".into(),
                ..RunTimer::new()
            };
            set_notice("跑步已保存");
            app.navigate(Route::Sports, cx);
            reload(app, cx);
        }
        Err(error) => {
            set_notice(error.to_string());
            cx.notify();
        }
    }
}
