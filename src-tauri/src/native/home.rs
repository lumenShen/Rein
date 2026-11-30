use std::collections::{BTreeMap, BTreeSet};

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, Timelike};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::error::{ReinError, Result};
use crate::modules::nutrition::commands::daily_summary_on;
use crate::modules::nutrition::models::{BodyMetric, DailyTargets};
use crate::modules::nutrition::{ensure_found, load_profile};
use crate::modules::program::commands::program_list_on;
use crate::modules::todo::commands::{
    create_todo_on, delete_todo_on_as_of, get_todo_on, list_all_todos_on, sync_recurrences_on,
    update_todo_on,
};
use crate::modules::todo::models::Todo;
use crate::state::AppState;

use super::NativeStore;

const RECIPE_JSON: &str = include_str!("../../../resources/recipe_templates.json");
const FOOD_COLS: &str = "id, name, category, kcal, protein, carb, fat, fiber, sugar, sodium_mg, \
     potassium_mg, calcium_mg, iron_mg, zinc_mg, magnesium_mg, vit_a_ug, vit_c_mg, vit_d_ug, \
     vit_e_mg, vit_b12_ug, folate_ug, default_unit";

pub(crate) fn load(state: &AppState, date: &str) -> Result<Value> {
    let conn = state.db.lock();
    load_on(&conn, date)
}

fn load_on(conn: &Connection, date: &str) -> Result<Value> {
    let today = parse_date(date)?;
    sync_recurrences_on(conn, date)?;
    crate::modules::campus::commands::auto_complete_past_courses(conn)?;

    let profile = ensure_found(load_profile(conn))?;
    let calc = load_calc_params(conn, &profile)?;
    let courses = load_courses(conn)?;
    let summary = daily_summary_on(conn, date)?;
    let todos = list_all_todos_on(conn)?;
    let metrics = load_metrics(conn, 365)?;
    let foods = load_foods(conn)?;
    let recipes = load_recipes(conn, &profile, &foods)?;
    let meals = load_meals(conn, date, date)?;
    let programs = load_programs(conn, date, &todos)?;
    let active_program = programs
        .as_array()
        .and_then(|items| items.iter().find(|item| item["status"] == "active"))
        .cloned();
    let week = build_week(conn, date, &todos)?;
    let home = build_home(conn, date, &profile, &summary, &meals, &todos, &metrics)?;
    let checks = build_checks(&meals);
    let micros = build_micros(&serde_json::to_value(&summary.intake)?);
    let shopping = active_program
        .as_ref()
        .map(|program| build_shopping(conn, date, program, &foods))
        .transpose()?
        .unwrap_or_else(
            || json!({ "rows": [], "totalDays": 0, "aiDays": 0, "templateDays": 0, "range": "" }),
        );
    let mut active_program = active_program;
    if let Some(program) = active_program.as_mut() {
        let cached: Option<String> = conn
            .query_row(
                "SELECT meals_json FROM program_meals WHERE program_id = ?1 AND date = ?2",
                rusqlite::params![program["id"].as_i64().unwrap_or(0), date],
                |row| row.get(0),
            )
            .optional()?;
        let has_cached_meals = cached
            .as_ref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .is_some_and(|value| value.as_array().is_some_and(|items| !items.is_empty()));
        let day = program["blob"]["days"]
            .as_array()
            .and_then(|days| days.iter().find(|day| s(day, "date") == date))
            .cloned();
        let meals = cached
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .filter(|value| value.as_array().is_some_and(|items| !items.is_empty()))
            .or_else(|| day.as_ref().and_then(|day| day["meals"].clone().into()));
        program["today"] = day.unwrap_or(Value::Null);
        program["todayMeals"] = meals.unwrap_or_else(|| json!([]));
        let source = if has_cached_meals {
            "ai"
        } else if program["todayMeals"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
        {
            "template"
        } else {
            "none"
        };
        program["todayMealsSource"] = json!(source);
    }

    Ok(json!({
        "date": date,
        "profile": profile,
        "calc": calc,
        "courses": courses,
        "summary": summary,
        "todos": todos,
        "metrics": metrics,
        "foods": foods,
        "recipes": recipes,
        "meals": meals,
        "checks": checks,
        "micros": micros,
        "programs": programs,
        "activeProgram": active_program,
        "week": week,
        "home": home,
        "shopping": shopping,
        "weekStart": week_start(&today).format("%Y-%m-%d").to_string(),
    }))
}

fn parse_date(date: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| ReinError::Message("日期应为 YYYY-MM-DD".into()))
}

fn date_str(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn add_days(date: NaiveDate, days: i64) -> NaiveDate {
    date + Duration::days(days)
}

fn week_start(date: &NaiveDate) -> NaiveDate {
    *date - Duration::days(date.weekday().num_days_from_monday() as i64)
}

fn f(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn i(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn ip(value: &Value, path: &str) -> i64 {
    path.split('.')
        .fold(value, |value, key| &value[key])
        .as_i64()
        .unwrap_or(0)
}

fn s<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn rounded(value: f64) -> i64 {
    value.round() as i64
}

fn load_metrics(conn: &Connection, limit: i64) -> Result<Vec<BodyMetric>> {
    let mut stmt = conn.prepare(
        "SELECT id, date, weight_kg, height_cm, created_at FROM body_metrics \
         ORDER BY date DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |row| {
        Ok(BodyMetric {
            id: row.get(0)?,
            date: row.get(1)?,
            weight_kg: row.get(2)?,
            height_cm: row.get(3)?,
            created_at: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn load_foods(conn: &Connection) -> Result<Vec<Value>> {
    let sql = format!("SELECT {FOOD_COLS} FROM foods ORDER BY id");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query_map([], |row| {
        Ok(json!({
            "id": row.get::<_, i64>(0)?,
            "name": row.get::<_, String>(1)?,
            "category": row.get::<_, Option<String>>(2)?,
            "kcal": row.get::<_, f64>(3)?,
            "protein": row.get::<_, f64>(4)?,
            "carb": row.get::<_, f64>(5)?,
            "fat": row.get::<_, f64>(6)?,
            "fiber": row.get::<_, f64>(7)?,
            "sugar": row.get::<_, f64>(8)?,
            "sodiumMg": row.get::<_, f64>(9)?,
            "potassiumMg": row.get::<_, f64>(10)?,
            "calciumMg": row.get::<_, f64>(11)?,
            "ironMg": row.get::<_, f64>(12)?,
            "zincMg": row.get::<_, f64>(13)?,
            "magnesiumMg": row.get::<_, f64>(14)?,
            "vitAUg": row.get::<_, f64>(15)?,
            "vitCMg": row.get::<_, f64>(16)?,
            "vitDUg": row.get::<_, f64>(17)?,
            "vitEMg": row.get::<_, f64>(18)?,
            "vitB12Ug": row.get::<_, f64>(19)?,
            "folateUg": row.get::<_, f64>(20)?,
            "defaultUnit": row.get::<_, Option<String>>(21)?,
            "units": [],
        }))
    })?;
    let mut foods = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut units =
        conn.prepare("SELECT food_id, name, grams FROM food_units ORDER BY food_id, id")?;
    let unit_rows = units.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            json!({ "name": row.get::<_, String>(1)?, "grams": row.get::<_, f64>(2)? }),
        ))
    })?;
    for unit in unit_rows {
        let (food_id, unit) = unit?;
        if let Some(food) = foods.iter_mut().find(|food| i(food, "id") == food_id) {
            food["units"]
                .as_array_mut()
                .expect("units array")
                .push(unit);
        }
    }
    Ok(foods)
}

fn load_meals(conn: &Connection, from: &str, to: &str) -> Result<Vec<Value>> {
    let sql = format!(
        "SELECT ml.id, ml.food_id, ml.date, ml.meal_type, ml.quantity_mode, ml.grams, ml.units, \
         ml.unit_name, ml.source, ml.note, ml.created_at, f.name, f.category, f.kcal \
         FROM meal_logs ml JOIN foods f ON f.id = ml.food_id \
         WHERE ml.date BETWEEN ?1 AND ?2 ORDER BY ml.date, ml.created_at, ml.id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([from, to], |row| {
        let kcal = row.get::<_, f64>(13)? * row.get::<_, f64>(5)? / 100.0;
        Ok(json!({
            "id": row.get::<_, i64>(0)?,
            "foodId": row.get::<_, i64>(1)?,
            "date": row.get::<_, String>(2)?,
            "mealType": row.get::<_, String>(3)?,
            "quantityMode": row.get::<_, String>(4)?,
            "grams": row.get::<_, f64>(5)?,
            "units": row.get::<_, Option<f64>>(6)?,
            "unitName": row.get::<_, Option<String>>(7)?,
            "source": row.get::<_, String>(8)?,
            "note": row.get::<_, Option<String>>(9)?,
            "createdAt": row.get::<_, String>(10)?,
            "name": row.get::<_, String>(11)?,
            "category": row.get::<_, Option<String>>(12)?,
            "kcal": rounded(kcal),
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn load_recipes(
    conn: &Connection,
    profile: &crate::modules::nutrition::models::Profile,
    foods: &[Value],
) -> Result<Vec<Value>> {
    let seed: Value = serde_json::from_str(RECIPE_JSON)?;
    let mut prefs = BTreeMap::new();
    let mut stmt = conn.prepare("SELECT recipe_id, rating FROM recipe_prefs")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (id, rating) = row?;
        prefs.insert(id, rating);
    }
    let restrictions: Vec<String> = profile
        .diet_restrictions
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect();
    let mut recipes = seed["recipes"].as_array().cloned().unwrap_or_default();
    for recipe in &mut recipes {
        let restricted = recipe_restricted(recipe, &restrictions);
        let id = s(recipe, "id").to_string();
        recipe["restricted"] = json!(restricted);
        recipe["rating"] = json!(prefs.get(&id).copied().unwrap_or(0));
        let mut resolved = Vec::new();
        if let Some(items) = recipe["items"].as_array() {
            for item in items {
                let name = item["food"].as_str().unwrap_or("");
                let food_id = foods
                    .iter()
                    .find(|food| s(food, "name") == name)
                    .map(|food| i(food, "id"));
                resolved.push(json!({ "foodId": food_id, "name": name }));
            }
        }
        recipe["resolvedItems"] = json!(resolved);
    }
    Ok(recipes)
}

fn recipe_restricted(recipe: &Value, restrictions: &[String]) -> bool {
    restrictions.iter().any(|keyword| {
        let hit = |text: &str| text.contains(keyword) || keyword.contains(text);
        recipe["allergens"]
            .as_array()
            .is_some_and(|items| items.iter().filter_map(Value::as_str).any(hit))
            || recipe["items"].as_array().is_some_and(|items| {
                items
                    .iter()
                    .filter_map(|item| item["food"].as_str())
                    .any(hit)
            })
    })
}

fn build_checks(meals: &[Value]) -> Value {
    let groups = [
        ("主食", &["主食"][..]),
        ("优质蛋白", &["肉蛋", "水产", "豆制品"][..]),
        ("蔬菜", &["蔬菜"][..]),
        ("水果", &["水果"][..]),
        ("奶制品", &["奶类"][..]),
        ("坚果", &["坚果"][..]),
    ];
    let checks: Vec<Value> = groups
        .iter()
        .map(|(label, categories)| {
            let done = meals.iter().any(|meal| {
                meal["category"]
                    .as_str()
                    .is_some_and(|category| categories.contains(&category))
            });
            json!({ "label": label, "done": done })
        })
        .collect();
    let done = checks
        .iter()
        .filter(|check| check["done"].as_bool() == Some(true))
        .count();
    json!({ "items": checks, "done": done, "total": checks.len() })
}

fn build_micros(intake: &serde_json::Value) -> Vec<Value> {
    let defs = [
        (
            "fiber",
            "膳食纤维",
            "g",
            25.0,
            false,
            "促进肠道蠕动、延缓血糖上升、增强饱腹感；来源：全谷物、蔬菜、豆类。",
        ),
        (
            "sugar",
            "添加糖",
            "g",
            25.0,
            true,
            "游离糖建议每日不超过约 50g，控制在 25g 内更佳；含糖饮料是主要来源。",
        ),
        (
            "sodiumMg",
            "钠",
            "mg",
            1500.0,
            true,
            "维持电解质平衡，出汗后需补充；过量与高血压相关，食盐是主要来源。",
        ),
        (
            "potassiumMg",
            "钾",
            "mg",
            2000.0,
            false,
            "参与神经肌肉兴奋与电解质平衡，有助于稳定血压；来源：新鲜蔬果、薯类。",
        ),
        (
            "calciumMg",
            "钙",
            "mg",
            800.0,
            false,
            "骨骼与牙齿的主要构成，配合维生素 D 吸收更好；来源：奶类、豆制品、绿叶菜。",
        ),
        (
            "ironMg",
            "铁",
            "mg",
            15.0,
            false,
            "血红蛋白合成的核心原料，缺乏易疲劳贫血；来源：红肉、动物肝、血制品。",
        ),
        (
            "zincMg",
            "锌",
            "mg",
            12.5,
            false,
            "支持免疫功能与伤口愈合、维持味觉；来源：贝类海产、瘦肉、坚果。",
        ),
        (
            "magnesiumMg",
            "镁",
            "mg",
            330.0,
            false,
            "参与 300+ 种酶促反应与能量代谢，帮助肌肉放松；来源：粗粮、坚果、绿叶菜。",
        ),
        (
            "vitAUg",
            "维生素A",
            "μg",
            750.0,
            false,
            "维护夜间视力与皮肤黏膜健康；来源：动物肝脏、蛋黄、深色蔬果。",
        ),
        (
            "vitCMg",
            "维生素C",
            "mg",
            100.0,
            false,
            "抗氧化、促进铁吸收与胶原合成；来源：新鲜蔬菜与水果。",
        ),
        (
            "vitDUg",
            "维生素D",
            "μg",
            10.0,
            false,
            "促进钙吸收、维护骨骼健康；主要靠日晒合成，食物中海鱼、蛋黄含量较高。",
        ),
        (
            "vitEMg",
            "维生素E",
            "mg",
            14.0,
            false,
            "重要脂溶性抗氧化剂，保护细胞膜；来源：植物油、坚果、牛油果。",
        ),
        (
            "vitB12Ug",
            "维生素B12",
            "μg",
            2.4,
            false,
            "神经系统与红细胞生成所必需，几乎只存在于动物性食物；素食者需关注。",
        ),
        (
            "folateUg",
            "叶酸",
            "μg",
            400.0,
            false,
            "参与细胞分裂与红细胞成熟；来源：深绿叶菜、豆类、动物肝。",
        ),
    ];
    defs.iter()
        .map(|(key, label, unit, dri, limit, desc)| {
            let raw = f(intake, key);
            json!({
                "key": key,
                "label": label,
                "unit": unit,
                "dri": dri,
                "isLimit": limit,
                "desc": desc,
                "value": (raw * 10.0).round() / 10.0,
                "pct": rounded(raw / dri * 100.0).min(100),
                "over": *limit && raw > *dri,
            })
        })
        .collect()
}

fn build_week(conn: &Connection, date: &str, todos: &[Todo]) -> Result<Value> {
    let today = parse_date(date)?;
    let start = week_start(&today);
    let days: Vec<Value> = (0..7)
        .map(|offset| {
            let day = add_days(start, offset);
            let key = date_str(day);
            let items: Vec<&Todo> = todos
                .iter()
                .filter(|todo| todo.date.as_deref() == Some(key.as_str()))
                .collect();
            let done = items.iter().filter(|todo| todo.status == "done").count();
            let label = ["一", "二", "三", "四", "五", "六", "日"][offset as usize];
            json!({
                "date": key,
                "label": label,
                "total": items.len(),
                "done": done,
                "todos": items,
            })
        })
        .collect();
    let total: usize = days
        .iter()
        .map(|day| day["total"].as_u64().unwrap_or(0) as usize)
        .sum();
    let done: usize = days
        .iter()
        .map(|day| day["done"].as_u64().unwrap_or(0) as usize)
        .sum();
    let mut insight = "本周节奏平稳，保持住。".to_string();
    let mut worst: Option<(usize, f64)> = None;
    for (index, day) in days.iter().enumerate() {
        let day_total = day["total"].as_u64().unwrap_or(0);
        let day_done = day["done"].as_u64().unwrap_or(0);
        if s(day, "date") >= date || day_total == 0 {
            continue;
        }
        let ratio = day_done as f64 / day_total as f64;
        if worst.map_or(true, |(_, current)| ratio < current) {
            worst = Some((index, ratio));
        }
    }
    if let Some((index, ratio)) = worst {
        if ratio < 0.5 {
            insight = format!(
                "周{}完成率只有 {}% — 下周这天少排一点，或把难事挪到上午。",
                days[index]["label"],
                rounded(ratio * 100.0)
            );
        }
    } else if total == 0 {
        insight = "本周还没有记录，安排几件小事试试。".into();
    }
    let _ = conn;
    Ok(json!({
        "start": date_str(start),
        "end": date_str(add_days(start, 6)),
        "days": days,
        "total": total,
        "done": done,
        "ratio": if total == 0 { 0.0 } else { done as f64 / total as f64 },
        "insight": insight,
    }))
}

fn build_home(
    conn: &Connection,
    date: &str,
    profile: &crate::modules::nutrition::models::Profile,
    summary: &crate::modules::nutrition::models::DailySummary,
    meals: &[Value],
    todos: &[Todo],
    metrics: &[BodyMetric],
) -> Result<Value> {
    let month = &date[..7];
    let expense: i64 = conn.query_row(
        "SELECT COALESCE(SUM(amount_cents), 0) FROM ledger_entries WHERE kind = 'expense' AND date LIKE ?1",
        [format!("{month}%")],
        |row| row.get(0),
    )?;
    let budget: i64 = conn.query_row(
        "SELECT monthly_budget_cents FROM ledger_settings WHERE id = 1",
        [],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT category, SUM(amount_cents) AS total FROM ledger_entries \
         WHERE kind = 'expense' AND date LIKE ?1 GROUP BY category ORDER BY total DESC LIMIT 2",
    )?;
    let categories: Vec<Value> = stmt
        .query_map([format!("{month}%")], |row| {
            Ok(json!({ "category": row.get::<_, String>(0)?, "amountCents": row.get::<_, i64>(1)? }))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut workout_stmt = conn.prepare(
        "SELECT id, name, date, start_min, duration_min, kcal, source FROM workouts \
         WHERE date BETWEEN ?1 AND ?2 ORDER BY date, start_min, id",
    )?;
    let workouts: Vec<Value> = workout_stmt
        .query_map(
            [
                week_start(&parse_date(date)?)
                    .format("%Y-%m-%d")
                    .to_string(),
                date.to_string(),
            ],
            |row| {
                Ok(json!({
                    "id": row.get::<_, i64>(0)?,
                    "name": row.get::<_, String>(1)?,
                    "date": row.get::<_, String>(2)?,
                    "startMin": row.get::<_, Option<i64>>(3)?,
                    "durationMin": row.get::<_, f64>(4)?,
                    "kcal": row.get::<_, f64>(5)?,
                    "source": row.get::<_, String>(6)?,
                }))
            },
        )?
        .collect::<rusqlite::Result<_>>()?;
    let week_minutes: f64 = workouts
        .iter()
        .map(|workout| f(workout, "durationMin"))
        .sum();
    let focus_minutes: f64 = conn.query_row(
        "SELECT COALESCE(SUM(focus_min), 0) FROM pomodoro_sessions WHERE substr(started_at, 1, 10) = ?1 AND completed = 1",
        [date],
        |row| row.get(0),
    )?;
    let focus_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pomodoro_sessions WHERE substr(started_at, 1, 10) = ?1 AND completed = 1",
        [date],
        |row| row.get(0),
    )?;
    let mut events: Vec<Value> = Vec::new();
    if let Some(metric) = metrics.iter().find(|metric| metric.date == date) {
        if let Some(weight) = metric.weight_kg {
            let previous = metrics
                .iter()
                .find(|item| item.date.as_str() < date && item.weight_kg.is_some());
            let delta = previous
                .and_then(|item| item.weight_kg)
                .map(|value| weight - value);
            events.push(json!({
                "key": "weight", "min": 0, "label": format!("晨重 {weight:.1} kg"),
                "sub": delta.map(|delta| format!("较前次 {} {:.1} kg", if delta >= 0.0 { "↑" } else { "↓" }, delta.abs())).unwrap_or_default(),
                "value": null, "color": "primary", "icon": "scale", "done": false, "planned": false,
            }));
        }
    }
    for meal in meals {
        events.push(json!({
            "key": format!("meal-{}", meal["id"]),
            "min": local_minute(s(meal, "createdAt")),
            "label": meal["name"],
            "sub": format!("{} · {} g", meal_label(s(meal, "mealType")), meal["grams"].as_f64().unwrap_or(0.0).round()),
            "value": format!("{} kcal", meal["kcal"].as_i64().unwrap_or(0)),
            "color": "nutrition", "icon": "meal", "done": false, "planned": false,
        }));
    }
    for workout in workouts.iter().filter(|workout| s(workout, "date") == date) {
        events.push(json!({
            "key": format!("workout-{}", workout["id"]),
            "min": workout["startMin"], "label": workout["name"],
            "sub": format!("运动 · {} 分钟", f(workout, "durationMin").round()),
            "value": format!("{} kcal", f(workout, "kcal").round()), "color": "sports", "icon": "workout",
            "done": false, "planned": false, "source": workout["source"],
        }));
    }
    let mut session_stmt = conn.prepare(
        "SELECT id, started_at, focus_min FROM pomodoro_sessions WHERE substr(started_at, 1, 10) = ?1 ORDER BY started_at",
    )?;
    let sessions: Vec<Value> = session_stmt
        .query_map([date], |row| {
            Ok(json!({ "id": row.get::<_, i64>(0)?, "startedAt": row.get::<_, String>(1)?, "focusMin": row.get::<_, f64>(2)? }))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for session in &sessions {
        events.push(json!({
            "key": format!("pomo-{}", session["id"]), "min": local_minute(s(session, "startedAt")),
            "label": "番茄 · 专注", "sub": format!("{} 分钟", f(session, "focusMin").round()),
            "value": null, "color": "primary", "icon": "timer", "done": false, "planned": false,
        }));
    }
    let mut ledger_stmt = conn.prepare(
        "SELECT id, kind, category, amount_cents, note, created_at FROM ledger_entries WHERE date = ?1 ORDER BY created_at, id",
    )?;
    let entries: Vec<Value> = ledger_stmt
        .query_map([date], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?, "kind": row.get::<_, String>(1)?, "category": row.get::<_, String>(2)?,
                "amountCents": row.get::<_, i64>(3)?, "note": row.get::<_, Option<String>>(4)?, "createdAt": row.get::<_, String>(5)?,
            }))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for entry in &entries {
        let income = s(entry, "kind") == "income";
        events.push(json!({
            "key": format!("ledger-{}", entry["id"]), "min": local_minute(s(entry, "createdAt")),
            "label": ledger_label(s(entry, "category")), "sub": entry["note"].as_str().unwrap_or(if income { "收入" } else { "支出" }),
            "value": format!("{}{}¥{}", if income { "+" } else { "-" }, if income { "" } else { "" }, cents_text(i(entry, "amountCents"))),
            "color": if income { "success" } else { "ledger" }, "icon": "ledger", "done": false, "planned": false,
        }));
    }
    for todo in todos
        .iter()
        .filter(|todo| todo.date.as_deref() == Some(date) && todo.start_min.is_some())
    {
        events.push(json!({
            "key": format!("todo-{}", todo.id), "min": todo.start_min, "label": todo.title,
            "sub": format!("{}{}", todo_category_label(&todo.category), todo.duration_min.map(|minutes| format!(" · 约 {minutes} 分钟")).unwrap_or_default()),
            "value": null, "color": "campus", "icon": "todo", "done": todo.status == "done", "planned": false,
        }));
    }
    events.sort_by_key(|event| event["min"].as_i64().unwrap_or(9999));
    let weight_alert = weight_alert(metrics, &profile.goal, profile.weight_kg, date);
    let meal_chips = ["breakfast", "lunch", "dinner", "snack"]
        .iter()
        .map(|kind| {
            let items: Vec<&Value> = meals.iter().filter(|meal| s(meal, "mealType") == *kind).collect();
            json!({ "type": kind, "label": meal_label(kind), "count": items.len(), "kcal": items.iter().map(|meal| i(meal, "kcal")).sum::<i64>() })
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "ledger": {
            "expenseCents": expense,
            "budgetCents": budget,
            "budgetPct": if budget > 0 { rounded(expense as f64 / budget as f64 * 100.0).min(100) } else { 0 },
            "categories": categories,
        },
        "workouts": workouts,
        "weekWorkoutCount": workouts.len(),
        "weekMinutes": week_minutes.round(),
        "focusMinutes": focus_minutes.round(),
        "focusCount": focus_count,
        "mealChips": meal_chips,
        "events": events,
        "weightAlert": weight_alert,
        "todayKcal": summary.intake.kcal.round(),
    }))
}

fn local_minute(raw: &str) -> Option<i64> {
    let parsed = chrono::DateTime::parse_from_rfc3339(raw)
        .map(|value| value.naive_local())
        .or_else(|_| NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S").map(|value| value))
        .or_else(|_| NaiveDateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S").map(|value| value))
        .ok()?;
    Some(parsed.hour() as i64 * 60 + parsed.minute() as i64)
}

fn meal_label(kind: &str) -> &'static str {
    match kind {
        "breakfast" => "早餐",
        "lunch" => "午餐",
        "dinner" => "晚餐",
        _ => "加餐",
    }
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

fn cents_text(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.abs();
    let whole = abs / 100;
    let fraction = abs % 100;
    if fraction == 0 {
        format!("{sign}{whole}")
    } else if fraction % 10 == 0 {
        format!("{sign}{whole}.{}", fraction / 10)
    } else {
        format!("{sign}{whole}.{fraction:02}")
    }
}

fn weight_alert(
    metrics: &[BodyMetric],
    goal: &str,
    reference: Option<f64>,
    date: &str,
) -> Option<Value> {
    let today = parse_date(date).ok()?;
    let mut points: Vec<(NaiveDate, f64)> = metrics
        .iter()
        .filter_map(|metric| {
            metric
                .weight_kg
                .and_then(|weight| parse_date(&metric.date).ok().map(|date| (date, weight)))
        })
        .collect();
    points.sort_by_key(|point| point.0);
    if points.len() > 8 {
        points = points.split_off(points.len() - 8);
    }
    if points.len() < 4 {
        return None;
    }
    let days = (points.last()?.0 - points[0].0).num_days();
    if days < 10 {
        return None;
    }
    let weekly = (points.last()?.1 - points[0].1) / days as f64 * 7.0;
    let mid = points.len() / 2;
    let rate = |slice: &[(NaiveDate, f64)]| {
        let span = (slice.last()?.0 - slice[0].0).num_days();
        if span <= 0 {
            None
        } else {
            Some((slice.last()?.1 - slice[0].1) / span as f64 * 7.0)
        }
    };
    let early = rate(&points[..=mid]);
    let late = rate(&points[mid..]);
    let continuous = matches!((early, late), (Some(a), Some(b)) if a.signum() == b.signum() && b.signum() != 0.0);
    let mut weights: Vec<f64> = points.iter().map(|point| point.1).collect();
    weights.sort_by(|a, b| a.total_cmp(b));
    let median = if weights.len() % 2 == 1 {
        weights[weights.len() / 2]
    } else {
        (weights[weights.len() / 2 - 1] + weights[weights.len() / 2]) / 2.0
    };
    let reference = reference.unwrap_or(median);
    let rate_text = format!(
        "{}{:.1}",
        if weekly > 0.0 { "+" } else { "" },
        (weekly * 2.0).round() / 2.0
    );
    let total_change = (points.last()?.1 - points[0].1).abs();
    let reason = match goal {
        "cut" if continuous && weekly > 0.5 => Some(format!("近 {days} 天体重反向上升（周趋势 {rate_text} kg），与减脂目标相反 —— 先核对这几天的记录，再决定要不要收热量")),
        "cut" if continuous && weekly < -0.011 * reference => Some(format!("近 {days} 天掉秤过快（周趋势 {rate_text} kg），建议收小缺口或复查记录")),
        "cut" if total_change < 0.3 => Some(format!("体重近 {days} 天几乎不动，可能存在停滞，建议复盘调整")),
        "bulk" if continuous && weekly < -0.3 => Some(format!("近 {days} 天体重反向下降（周趋势 {rate_text} kg），与增肌目标相反 —— 先核对这几天的记录，再决定要不要加盈余")),
        "bulk" if continuous && weekly > 0.012 * reference => Some(format!("近 {days} 天增重过快（周趋势 {rate_text} kg），建议控制盈余")),
        "bulk" if total_change < 0.3 => Some(format!("体重近 {days} 天几乎不动，增肌停滞，建议复盘调整")),
        "keep" if continuous && weekly.abs() > 0.008 * reference => Some(format!("近 {days} 天体重波动偏大（周趋势 {rate_text} kg）")),
        _ => None,
    };
    reason.map(|reason| json!({ "reason": reason, "today": today.to_string() }))
}

fn load_programs(conn: &Connection, date: &str, todos: &[Todo]) -> Result<Value> {
    let records = program_list_on(conn)?;
    let mut values = Vec::new();
    for record in records {
        let blob: Value = serde_json::from_str(&record.params_json).unwrap_or(Value::Null);
        let valid = blob["params"].is_object() && blob["days"].is_array();
        let adjustments: Value =
            serde_json::from_str(&record.adjustments_json).unwrap_or_else(|_| json!([]));
        let mut item = json!({
            "id": record.id,
            "goal": record.goal,
            "tier": record.tier,
            "status": record.status,
            "version": record.version,
            "weeks": record.weeks,
            "createdAt": record.created_at,
            "activatedAt": record.activated_at,
            "updatedAt": record.updated_at,
            "adjustments": adjustments,
            "blobError": if valid { "" } else { "方案数据损坏，无法解析" },
        });
        if valid {
            let status = program_status(&item, &blob, date);
            let report = build_report(conn, &item, &blob, date, todos)?;
            let wrapup = build_wrapup(conn, &item, &blob, date, &report)?;
            item["blob"] = json!(blob);
            item["programStatus"] = status;
            item["report"] = report;
            item["wrapup"] = wrapup;
        }
        values.push(item);
    }
    Ok(json!(values))
}

fn program_status(record: &Value, blob: &Value, date: &str) -> Value {
    let Some(days) = blob["days"].as_array() else {
        return Value::Null;
    };
    let Some(start) = days
        .first()
        .and_then(|day| s(day, "date").parse::<NaiveDate>().ok())
    else {
        return Value::Null;
    };
    let Some(end) = days
        .last()
        .and_then(|day| s(day, "date").parse::<NaiveDate>().ok())
    else {
        return Value::Null;
    };
    let today = parse_date(date).unwrap_or(start);
    let total = days.len().max(1) as i64;
    let passed = (today - start).num_days() + 1;
    let clamped = passed.clamp(0, total);
    let weeks = i(record, "weeks").max(1);
    let week = (((today - start).num_days().max(0) / 7) + 1).min(weeks);
    json!({
        "startDate": date_str(start),
        "endDate": date_str(end),
        "ended": end < today,
        "upcoming": start > today,
        "week": week,
        "weeks": weeks,
        "progress": clamped as f64 / total as f64,
    })
}

fn build_report(
    conn: &Connection,
    record: &Value,
    blob: &Value,
    _date: &str,
    todos: &[Todo],
) -> Result<Value> {
    let days = blob["days"].as_array().cloned().unwrap_or_default();
    let Some(start) = days
        .first()
        .and_then(|day| s(day, "date").parse::<NaiveDate>().ok())
    else {
        return Ok(Value::Null);
    };
    let end = days
        .last()
        .and_then(|day| s(day, "date").parse::<NaiveDate>().ok())
        .unwrap_or(start);
    let start_text = date_str(start);
    let end_text = date_str(end);
    let id = i(record, "id");
    let mine: Vec<&Todo> = todos
        .iter()
        .filter(|todo| todo.program_id == Some(id))
        .collect();
    let schedule_done = mine.iter().filter(|todo| todo.status == "done").count();
    let planned: Vec<NaiveDate> = days
        .iter()
        .filter(|day| {
            day["rest"].as_bool() != Some(true)
                && day["courseId"]
                    .as_str()
                    .is_some_and(|value| !value.is_empty())
        })
        .filter_map(|day| s(day, "date").parse::<NaiveDate>().ok())
        .filter(|day| *day >= start && *day <= end)
        .collect();
    let mut actual = conn.query_row(
        "SELECT COUNT(*), COUNT(DISTINCT date), COALESCE(SUM(CASE WHEN session_id IS NOT NULL THEN 1 ELSE 0 END), 0), \
         COALESCE(SUM(duration_min), 0), COALESCE(SUM(kcal), 0) FROM workouts WHERE date BETWEEN ?1 AND ?2",
        [&start_text, &end_text],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, f64>(3)?, row.get::<_, f64>(4)?)),
    )?;
    actual.3 = actual.3.round();
    actual.4 = actual.4.round();
    let recorded_days: i64 = conn.query_row(
        "SELECT COUNT(DISTINCT ml.date) FROM meal_logs ml JOIN foods f ON f.id = ml.food_id WHERE ml.date BETWEEN ?1 AND ?2",
        [&start_text, &end_text],
        |row| row.get(0),
    )?;
    let intake_sum: f64 = conn.query_row(
        "SELECT COALESCE(SUM(f.kcal * ml.grams / 100.0), 0) FROM meal_logs ml JOIN foods f ON f.id = ml.food_id WHERE ml.date BETWEEN ?1 AND ?2",
        [&start_text, &end_text],
        |row| row.get(0),
    )?;
    let metrics = load_metrics(conn, 1000)?;
    let mut weights: Vec<f64> = metrics
        .iter()
        .filter(|metric| metric.date >= start_text && metric.date <= end_text)
        .filter_map(|metric| metric.weight_kg)
        .collect();
    weights.reverse();
    let weight_delta = if weights.len() >= 2 {
        json!(((weights.last().unwrap() - weights[0]) * 10.0).round() / 10.0)
    } else {
        Value::Null
    };
    let record_dates: BTreeSet<String> = todos
        .iter()
        .filter(|todo| {
            todo.program_id == Some(id) && todo.category == "workout" && todo.status == "done"
        })
        .filter_map(|todo| todo.date.clone())
        .collect();
    let workout_dates: BTreeSet<String> = conn
        .prepare("SELECT DISTINCT date FROM workouts WHERE date BETWEEN ?1 AND ?2")?
        .query_map([&start_text, &end_text], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?;
    let planned_keys: BTreeSet<String> = planned.iter().map(|date| date_str(*date)).collect();
    let done = planned_keys
        .iter()
        .filter(|date| record_dates.contains(*date) || workout_dates.contains(*date))
        .count();
    let mut trained: BTreeSet<String> = workout_dates
        .into_iter()
        .filter(|date| date >= &start_text && date <= &end_text)
        .collect();
    trained.extend(
        todos
            .iter()
            .filter(|todo| {
                todo.program_id == Some(id)
                    && todo.status == "done"
                    && todo.date.as_deref().is_some_and(|date| {
                        date >= start_text.as_str() && date <= end_text.as_str()
                    })
            })
            .filter_map(|todo| todo.date.clone()),
    );
    let mut streak = 0i64;
    let mut best = 0i64;
    let mut previous: Option<NaiveDate> = None;
    for date in &trained {
        let Ok(day) = parse_date(date) else { continue };
        if previous.is_some_and(|previous| day == previous + Duration::days(1)) {
            streak += 1;
        } else {
            streak = 1;
        }
        best = best.max(streak);
        previous = Some(day);
    }
    Ok(json!({
        "startDate": start_text,
        "endDate": end_text,
        "spanDays": (end - start).num_days() + 1,
        "plannedDays": days.len(),
        "targetKcal": rounded(blob["params"]["targets"]["kcal"].as_f64().unwrap_or(0.0)),
        "adjustmentsCount": record["adjustments"].as_array().map_or(0, Vec::len),
        "schedule": { "planned": mine.len(), "done": schedule_done },
        "training": { "planned": planned_keys.len(), "done": done },
        "actual": { "count": actual.0, "days": actual.1, "sessions": actual.2, "minutes": actual.3, "kcal": actual.4 },
        "trainedDates": trained,
        "avgIntake": if recorded_days > 0 { json!(rounded(intake_sum / recorded_days as f64)) } else { Value::Null },
        "recordedDays": recorded_days,
        "weightDeltaKg": weight_delta,
        "streakDays": best,
    }))
}

fn build_wrapup(
    conn: &Connection,
    record: &Value,
    blob: &Value,
    _date: &str,
    report: &Value,
) -> Result<Value> {
    if report.is_null() {
        return Ok(Value::Null);
    }
    let start = parse_date(s(report, "startDate"))?;
    let end = parse_date(s(report, "endDate"))?;
    let before_from = date_str(add_days(start, -7));
    let before_to = date_str(add_days(start, -1));
    let before_meals = load_meals(conn, &before_from, &before_to)?;
    let mut before_days = BTreeSet::new();
    let mut before_intake = 0i64;
    for meal in &before_meals {
        before_days.insert(s(meal, "date").to_string());
        before_intake += i(meal, "kcal");
    }
    let before_workouts: i64 = conn.query_row(
        "SELECT COUNT(*) FROM workouts WHERE date BETWEEN ?1 AND ?2",
        [&before_from, &before_to],
        |row| row.get(0),
    )?;
    let metrics = load_metrics(conn, 1000)?;
    let mut weights: Vec<f64> = metrics
        .iter()
        .filter(|metric| {
            metric.date.as_str() >= s(report, "startDate")
                && metric.date.as_str() <= s(report, "endDate")
        })
        .filter_map(|metric| metric.weight_kg)
        .collect();
    weights.reverse();
    let weight_before = weights.first().copied();
    let weight_after = weights.last().copied();
    let span = (end - start).num_days() + 1;
    let completion = if ip(report, "training.planned") > 0 {
        json!(ip(report, "training.done") as f64 / ip(report, "training.planned") as f64)
    } else {
        Value::Null
    };
    let rate = completion.as_f64().unwrap_or(0.7);
    let next_tier = if completion.is_null() || rate < 0.6 {
        "conservative"
    } else if rate < 0.85 {
        "balanced"
    } else {
        "aggressive"
    };
    let rate_text = percent_text(ip(report, "training.done"), ip(report, "training.planned"));
    let next_text = if completion.is_null() {
        "这份方案没有计划训练日，下一期建议从保守档起步，先把「完成」建立起来。".to_string()
    } else if rate < 0.6 {
        format!(
            "训练完成率 {rate_text} 是唯一短板。下一期降为 {}档但保证完成，比高配只做一半更有效。",
            tier_label(next_tier)
        )
    } else if rate < 0.85 {
        format!(
            "训练完成率 {rate_text}，节奏可以稳住。下一期维持 {}档，在执行质量上做提升。",
            tier_label(next_tier)
        )
    } else {
        format!(
            "训练完成率 {rate_text}，执行力有富余。下一期可以上 {}档试试更高的目标。",
            tier_label(next_tier)
        )
    };
    let mut badges = Vec::new();
    let streak = i(report, "streakDays");
    if streak >= 3 {
        badges.push(json!({ "title": format!("连续打卡 {streak} 天"), "sub": "最长一段未间断的执行", "icon": "flame" }));
    }
    let recorded = i(report, "recordedDays");
    let planned_days = i(report, "plannedDays");
    if recorded > 0 && planned_days > 0 && recorded as f64 / planned_days as f64 >= 0.8 {
        badges.push(json!({ "title": format!("饮食记录 {recorded} 天"), "sub": format!("记录率 {}%，数据完整是复盘的前提", rounded(recorded as f64 / planned_days as f64 * 100.0)), "icon": "meal" }));
    }
    let sessions = ip(report, "actual.sessions");
    if sessions >= 3 {
        badges.push(json!({ "title": format!("跟课训练 {sessions} 次"), "sub": "沉浸训练课完整走下来的次数", "icon": "workout" }));
    }
    let training_rate = if ip(report, "training.planned") > 0 {
        ip(report, "training.done") as f64 / ip(report, "training.planned") as f64
    } else {
        0.0
    };
    if ip(report, "training.planned") > 0 && training_rate >= 0.9 {
        badges.push(json!({ "title": format!("训练完成率 {}%", rounded(training_rate * 100.0)), "sub": format!("{}/{} 次全部兑现", ip(report, "training.done"), ip(report, "training.planned")), "icon": "target" }));
    } else if let Some(delta) = report["weightDeltaKg"].as_f64() {
        if delta != 0.0 {
            let good = (s(record, "goal") == "cut" && delta < 0.0)
                || (s(record, "goal") == "bulk" && delta > 0.0)
                || s(record, "goal") == "keep";
            if good {
                badges.push(json!({ "title": format!("体重变化 {}{}kg", if delta > 0.0 { "+" } else { "" }, delta), "sub": "朝目标方向真实移动了", "icon": "scale" }));
            }
        }
    }
    let hero_title = match completion.as_f64() {
        None => "你坚持下来了",
        Some(value) if value >= 0.9 => "几乎全部兑现",
        Some(value) if value >= 0.6 => "走完了大半",
        _ => "先把它跑完",
    };
    let day_count = blob["days"]
        .as_array()
        .map_or(i(record, "weeks") * 7, |days| days.len() as i64);
    Ok(json!({
        "record": record,
        "subtitle": format!("{day_count} 天 · {} · {}档", goal_label(s(record, "goal")), tier_label(s(record, "tier"))),
        "heroTitle": hero_title,
        "completion": completion,
        "completionText": completion.as_f64().map(|value| format!("{}%", rounded(value * 100.0))).unwrap_or_else(|| "—".into()),
        "report": report,
        "compare": {
            "weight": { "before": weight_before, "after": weight_after },
            "intake": {
                "before": if before_days.is_empty() { Value::Null } else { json!(rounded(before_intake as f64 / before_days.len() as f64)) },
                "after": report["avgIntake"],
            },
            "trainingFreq": {
                "before": before_workouts,
                "after": ((ip(report, "actual.count") as f64 / (span.max(1) as f64 / 7.0)) * 10.0).round() / 10.0,
            },
        },
        "badges": badges,
        "nextTier": next_tier,
        "nextTierText": next_text,
        "days": day_count,
        "version": i(record, "version"),
        "isActive": s(record, "status") == "active",
    }))
}

fn percent_text(done: i64, planned: i64) -> String {
    if planned == 0 {
        "—".into()
    } else {
        format!("{}%", rounded(done as f64 / planned as f64 * 100.0))
    }
}

fn build_shopping(
    conn: &Connection,
    date: &str,
    program: &Value,
    foods: &[Value],
) -> Result<Value> {
    let Some(blob) = program.get("blob") else {
        return Ok(
            json!({ "rows": [], "totalDays": 0, "aiDays": 0, "templateDays": 0, "range": "" }),
        );
    };
    let Some(days) = blob["days"].as_array() else {
        return Ok(
            json!({ "rows": [], "totalDays": 0, "aiDays": 0, "templateDays": 0, "range": "" }),
        );
    };
    let today = parse_date(date)?;
    let end = days
        .last()
        .and_then(|day| s(day, "date").parse::<NaiveDate>().ok())
        .unwrap_or(today);
    let to = add_days(today, 6).min(end);
    if to < today {
        return Ok(
            json!({ "rows": [], "totalDays": 0, "aiDays": 0, "templateDays": 0, "range": "", "ended": true }),
        );
    }
    let id = i(program, "id");
    let mut ai_days = BTreeMap::new();
    let mut stmt = conn.prepare("SELECT date, meals_json FROM program_meals WHERE program_id = ?1 AND date BETWEEN ?2 AND ?3 ORDER BY date")?;
    let rows = stmt.query_map(
        rusqlite::params![id, date_str(today), date_str(to)],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    for row in rows {
        let (day, raw) = row?;
        if let Ok(value) = serde_json::from_str::<Value>(&raw) {
            if value.as_array().is_some_and(|items| !items.is_empty()) {
                ai_days.insert(day, value);
            }
        }
    }
    let mut accs: BTreeMap<String, Value> = BTreeMap::new();
    let mut template_days = 0i64;
    let mut cursor = today;
    while cursor <= to {
        let key = date_str(cursor);
        let day = days.iter().find(|day| s(day, "date") == key);
        let ai = ai_days.get(&key);
        if ai.is_none() {
            template_days += 1;
        }
        if let Some(meals) = ai
            .and_then(Value::as_array)
            .or_else(|| day.and_then(|day| day["meals"].as_array()))
        {
            for meal in meals {
                if let Some(items) = meal["items"].as_array() {
                    for item in items {
                        if let Some(text) = item.as_str() {
                            add_shopping_item(&mut accs, &key, parse_template_item(text), foods);
                        } else if item.is_object() {
                            let label = s(item, "label").trim().to_string();
                            let food_id = item["foodId"].as_i64();
                            let grams = item["grams"].as_f64();
                            add_shopping_item(
                                &mut accs,
                                &key,
                                (label, grams, None, None, food_id),
                                foods,
                            );
                        }
                    }
                }
            }
        }
        cursor += Duration::days(1);
    }
    let checks: BTreeSet<String> = conn
        .prepare("SELECT item_key FROM shopping_checks")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?;
    let order = [
        "蔬菜",
        "水果",
        "肉蛋",
        "水产",
        "豆制品",
        "主食",
        "奶类",
        "坚果",
        "油脂",
        "调味品",
        "饮品",
        "零食",
        "加工食品",
        "其他",
    ];
    let mut rows: Vec<Value> = accs.into_values().collect();
    for row in &mut rows {
        let key = s(row, "key").to_string();
        row["checked"] = json!(checks.contains(&key));
    }
    rows.sort_by(|a, b| {
        let category_order = |value: &Value| {
            let category = s(value, "category");
            order
                .iter()
                .position(|item| *item == category)
                .unwrap_or(order.len() - 1)
        };
        category_order(a)
            .cmp(&category_order(b))
            .then_with(|| f(b, "totalGrams").total_cmp(&f(a, "totalGrams")))
            .then_with(|| s(a, "label").cmp(s(b, "label")))
    });
    let total_days = (to - today).num_days() + 1;
    Ok(json!({
        "rows": rows,
        "totalDays": total_days,
        "aiDays": ai_days.len(),
        "templateDays": template_days,
        "range": format!("{} – {}", date_str(today), date_str(to)),
        "ended": false,
    }))
}

fn number_after_label(text: &str, aliases: &[&str]) -> Option<f64> {
    for alias in aliases {
        let mut offset = 0;
        while let Some(relative) = text[offset..].find(alias) {
            let start = offset + relative + alias.len();
            let tail = &text[start..];
            let mut number = String::new();
            for character in tail.chars() {
                if character.is_ascii_digit()
                    || character == '.'
                    || ((number.is_empty() || number.ends_with('.'))
                        && (character == '-' || character == '+'))
                {
                    number.push(character);
                } else if number.is_empty()
                    && (character.is_whitespace()
                        || matches!(
                            character,
                            '到' | '至'
                                | '为'
                                | '调'
                                | '降'
                                | '提'
                                | '高'
                                | '减'
                                | '加'
                                | '：'
                                | ':'
                        ))
                {
                    continue;
                } else {
                    break;
                }
            }
            if let Ok(value) = number.parse::<f64>() {
                if value.is_finite() && value >= 0.0 {
                    return Some(value);
                }
            }
            offset = start;
        }
    }
    None
}

fn parse_template_item(
    text: &str,
) -> (
    String,
    Option<f64>,
    Option<f64>,
    Option<String>,
    Option<i64>,
) {
    let text = text.trim();
    if let Some(index) = text.rfind(' ') {
        let (label, amount) = text.split_at(index);
        let amount = amount.trim();
        if let Some(grams) = amount
            .strip_suffix('g')
            .and_then(|value| value.parse::<f64>().ok())
        {
            return (label.trim().to_string(), Some(grams), None, None, None);
        }
        let digits: String = amount
            .chars()
            .take_while(|character| character.is_ascii_digit() || *character == '.')
            .collect();
        if !digits.is_empty() {
            let unit: String = amount.chars().skip(digits.chars().count()).collect();
            if let Ok(count) = digits.parse::<f64>() {
                return (
                    label.trim().to_string(),
                    None,
                    Some(count),
                    Some(unit),
                    None,
                );
            }
        }
    }
    (text.to_string(), None, None, None, None)
}

fn add_shopping_item(
    accs: &mut BTreeMap<String, Value>,
    date: &str,
    item: (
        String,
        Option<f64>,
        Option<f64>,
        Option<String>,
        Option<i64>,
    ),
    foods: &[Value],
) {
    let (label, grams, count, unit, food_id) = item;
    if label.is_empty() {
        return;
    }
    let key = if let Some(grams) = grams {
        if let Some(id) = food_id.filter(|id| *id > 0) {
            format!("f:{id}")
        } else {
            format!("n:{}", label.to_lowercase())
        }
    } else {
        format!(
            "n:{}|u:{}",
            label.to_lowercase(),
            unit.clone().unwrap_or_default()
        )
    };
    let entry = accs.entry(key.clone()).or_insert_with(|| {
        json!({
            "key": key, "label": label, "foodId": food_id, "category": "其他",
            "totalGrams": null, "totalCount": null, "unit": unit, "days": 0, "lastDate": "",
        })
    });
    if entry["lastDate"].as_str() != Some(date) {
        let days = i(entry, "days") + 1;
        entry["days"] = json!(days);
        entry["lastDate"] = json!(date);
    }
    if let Some(grams) = grams {
        let total = f(entry, "totalGrams") + grams;
        entry["totalGrams"] = json!(total);
    }
    if let Some(count) = count {
        let total = f(entry, "totalCount") + count;
        entry["totalCount"] = json!(total);
    }
    let category = food_id
        .and_then(|id| foods.iter().find(|food| i(food, "id") == id))
        .or_else(|| {
            foods
                .iter()
                .find(|food| s(food, "name").to_lowercase() == label.to_lowercase())
        })
        .and_then(|food| food["category"].as_str())
        .unwrap_or("其他");
    entry["category"] = json!(category);
}

fn calc_targets(
    sex: &str,
    age: i64,
    height: f64,
    weight: f64,
    activity: &str,
    goal: &str,
    delta: f64,
    protein_per_kg: f64,
) -> Value {
    let bmr = rounded(
        10.0 * weight + 6.25 * height - 5.0 * age as f64 + if sex == "male" { 5.0 } else { -161.0 },
    );
    let factor = match activity {
        "sedentary" => 1.2,
        "moderate" => 1.55,
        "active" => 1.725,
        _ => 1.375,
    };
    let tdee = rounded(bmr as f64 * factor);
    let kcal = ((tdee as f64 + delta) / 10.0).round() * 10.0;
    let kcal = kcal.max(1200.0);
    let protein = rounded(weight * protein_per_kg);
    let fat = rounded(kcal * 0.25 / 9.0);
    let carb = ((kcal - protein as f64 * 4.0 - fat as f64 * 9.0) / 4.0)
        .round()
        .max(50.0);
    json!({
        "bmr": bmr,
        "tdee": tdee,
        "targets": {
            "kcal": kcal, "protein": protein, "carb": carb, "fat": fat,
            "sodiumMg": 1500.0, "waterMl": (weight * 30.0 / 100.0).round() * 100.0,
        },
    })
}

fn profile_calc(profile: &crate::modules::nutrition::models::Profile) -> Option<Value> {
    let birthday = parse_date(profile.birthday.as_deref()?).ok()?;
    let today = chrono::Local::now().date_naive();
    let age = (today - birthday).num_days() / 365;
    Some(calc_targets(
        profile.sex.as_deref()?,
        age,
        profile.height_cm?,
        profile.weight_kg?,
        &profile.activity_level,
        &profile.goal,
        match profile.goal.as_str() {
            "cut" => -400.0,
            "bulk" => 300.0,
            _ => 0.0,
        },
        match profile.goal.as_str() {
            "cut" => 1.8,
            "bulk" => 1.6,
            _ => 1.2,
        },
    ))
}

fn update_targets(conn: &Connection, targets: &DailyTargets) -> Result<()> {
    conn.execute(
        "UPDATE profile SET target_kcal = ?1, target_protein = ?2, target_carb = ?3, target_fat = ?4, target_sodium_mg = ?5, target_water_ml = ?6 WHERE id = 1",
        rusqlite::params![targets.kcal, targets.protein, targets.carb, targets.fat, targets.sodium_mg, targets.water_ml],
    )?;
    Ok(())
}

fn read_targets(value: &Value) -> Result<DailyTargets> {
    let targets: DailyTargets = serde_json::from_value(value.clone())?;
    if [
        targets.kcal,
        targets.protein,
        targets.carb,
        targets.fat,
        targets.sodium_mg,
        targets.water_ml,
    ]
    .iter()
    .any(|value| !value.is_finite() || *value < 0.0)
    {
        return Err(ReinError::Message("每日目标必须是非负有限数值".into()));
    }
    Ok(targets)
}

fn write_calc_params(conn: &Connection, params: &Value) -> Result<()> {
    conn.execute(
        "UPDATE calc_params SET sex = ?1, age = ?2, height_cm = ?3, weight_kg = ?4, activity_level = ?5, goal = ?6, saved_at = datetime('now') WHERE id = 1",
        rusqlite::params![
            params["sex"].as_str(), params["age"].as_i64(), params["heightCm"].as_f64(),
            params["weightKg"].as_f64(), params["activityLevel"].as_str().unwrap_or("light"),
            params["goal"].as_str().unwrap_or("keep")
        ],
    )?;
    Ok(())
}

fn load_calc_params(
    conn: &Connection,
    profile: &crate::modules::nutrition::models::Profile,
) -> Result<Value> {
    let saved: Option<(Option<String>, Option<i64>, Option<f64>, Option<f64>, String, String, Option<String>)> = conn
        .query_row("SELECT sex, age, height_cm, weight_kg, activity_level, goal, saved_at FROM calc_params WHERE id = 1", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?))
        })
        .optional()?;
    if let Some((sex, age, height, weight, activity, goal, saved_at)) = saved {
        if saved_at.is_some() {
            return Ok(json!({
                "sex": sex, "age": age, "heightCm": height, "weightKg": weight,
                "activityLevel": activity, "goal": goal, "savedAt": saved_at,
            }));
        }
    }
    Ok(json!({
        "sex": profile.sex, "age": profile.birthday.as_deref().and_then(|date| parse_date(date).ok()).map(|date| ((chrono::Local::now().date_naive() - date).num_days() / 365)),
        "heightCm": profile.height_cm, "weightKg": profile.weight_kg,
        "activityLevel": profile.activity_level, "goal": profile.goal, "savedAt": null,
    }))
}

fn build_program_drafts(conn: &Connection, date: &str, setup: &Value) -> Result<Value> {
    let mut profile = ensure_found(load_profile(conn))?;
    let days = setup["trainingDays"]
        .as_i64()
        .unwrap_or(profile.training_days_per_week.unwrap_or(4))
        .clamp(0, 7);
    let equipment = setup["equipment"]
        .as_str()
        .unwrap_or(profile.equipment.as_deref().unwrap_or("gym"))
        .to_string();
    let slots: Vec<String> = setup["slots"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let restrictions: Vec<String> = setup["restrictions"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty())
                .collect()
        })
        .unwrap_or_default();
    profile.training_days_per_week = Some(days);
    profile.equipment = Some(equipment.clone());
    profile.preferred_time_slots = if slots.is_empty() {
        None
    } else {
        Some(slots.clone())
    };
    profile.diet_restrictions = if restrictions.is_empty() {
        None
    } else {
        Some(restrictions.clone())
    };
    conn.execute(
        "UPDATE profile SET training_days_per_week = ?1, equipment = ?2, preferred_time_slots = ?3, diet_restrictions = ?4 WHERE id = 1",
        rusqlite::params![days, equipment, serde_json::to_string(&slots)?, serde_json::to_string(&restrictions)?],
    )?;
    let today = parse_date(date)?;
    let start = match setup["startMode"].as_str().unwrap_or("next") {
        "today" => today,
        "tomorrow" => add_days(today, 1),
        _ => add_days(week_start(&today), 7),
    };
    let first_course = setup["firstCourseId"]
        .as_str()
        .filter(|value| !value.is_empty());
    let template = week_template(&equipment, days);
    let phase = first_course
        .and_then(|id| phase_for_course(&template, id))
        .unwrap_or(0);
    let courses = load_courses(conn)?;
    let recipes: Value = serde_json::from_str(RECIPE_JSON)?;
    let recipes = recipes["recipes"].as_array().cloned().unwrap_or_default();
    let mut prefs = BTreeMap::new();
    let mut pref_stmt = conn.prepare("SELECT recipe_id, rating FROM recipe_prefs")?;
    for row in pref_stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })? {
        let (id, rating) = row?;
        prefs.insert(id, rating);
    }
    let liked: BTreeSet<String> = prefs
        .iter()
        .filter(|(_, rating)| **rating == 1)
        .map(|(id, _)| id.clone())
        .collect();
    let disliked: BTreeSet<String> = prefs
        .iter()
        .filter(|(_, rating)| **rating == -1)
        .map(|(id, _)| id.clone())
        .collect();
    let banned: BTreeSet<String> = recipes
        .iter()
        .filter(|recipe| recipe_restricted(recipe, &restrictions))
        .map(|recipe| s(recipe, "id").to_string())
        .collect();
    let body = profile_calc(&profile);
    let mut issues = Vec::new();
    if profile.sex.is_none() {
        issues.push("性别未填写");
    }
    if profile
        .birthday
        .as_deref()
        .and_then(|value| parse_date(value).ok())
        .is_none()
    {
        issues.push("生日未填写或无效");
    }
    if profile.height_cm.is_none() {
        issues.push("身高未填写");
    }
    if profile.weight_kg.is_none() {
        issues.push("体重未填写");
    }
    let specs = [
        (
            "conservative",
            "保守",
            "小缺口慢进度，3 练 3 餐，容易坚持",
            (-300.0, -50.0, 200.0),
            (1.6, 1.2, 1.6),
            3,
            3,
        ),
        (
            "balanced",
            "均衡",
            "标准缺口节奏，4 练 4 餐，多数人的选择",
            (-400.0, 0.0, 300.0),
            (1.8, 1.3, 1.7),
            4,
            4,
        ),
        (
            "aggressive",
            "进取",
            "大缺口高频次，5 练 5 餐，需要较强执行力",
            (-500.0, 50.0, 400.0),
            (2.0, 1.5, 1.8),
            5,
            5,
        ),
    ];
    let mut drafts = Vec::new();
    for (tier, label, desc, deltas, proteins, meals_count, default_days) in specs {
        let delta = match profile.goal.as_str() {
            "cut" => deltas.0,
            "bulk" => deltas.2,
            _ => deltas.1,
        };
        let protein = match profile.goal.as_str() {
            "cut" => proteins.0,
            "bulk" => proteins.2,
            _ => proteins.1,
        };
        let training_days = profile
            .training_days_per_week
            .unwrap_or(default_days)
            .min(7);
        let template = week_template(&equipment, training_days);
        let target = if let Some(body) = &body {
            calc_targets(
                s(body, "sex"),
                i(body, "age") as i64,
                body["heightCm"].as_f64().unwrap_or(0.0),
                body["weightKg"].as_f64().unwrap_or(0.0),
                &profile.activity_level,
                &profile.goal,
                delta,
                protein,
            )
        } else {
            json!({ "bmr": 0, "tdee": 0, "targets": { "kcal": 2000, "protein": 100, "carb": 220, "fat": 60, "sodiumMg": 1500, "waterMl": 2000 } })
        };
        let mut plan_days = Vec::new();
        if body.is_some() {
            for index in 0..28i64 {
                let course_id = template[(phase as usize + index as usize) % 7];
                let course =
                    course_id.and_then(|id| courses.iter().find(|course| s(course, "id") == id));
                let rest = course.is_none();
                let day_date = add_days(start, index);
                let meals = build_day_meals(
                    &target,
                    meals_count,
                    index as usize,
                    &recipes,
                    &liked,
                    &disliked,
                    &banned,
                );
                let mut rules = Vec::new();
                if rest {
                    rules.push("休息日 · 以散步拉伸为主，不做大强度训练".to_string());
                } else {
                    rules.push("训练日 · 碳水集中在练前练后两餐".to_string());
                    rules.push("练后 30 分钟内补充蛋白质 + 快碳".to_string());
                }
                if !restrictions.is_empty() {
                    rules.push(format!("忌口：不吃{}", restrictions.join("、")));
                }
                rules.push("睡前 3 小时停止进食，保证 7 小时以上睡眠".to_string());
                plan_days.push(json!({
                    "date": date_str(day_date), "dayIndex": index, "rest": rest,
                    "courseId": course.map(|course| course["id"].clone()).unwrap_or(Value::Null),
                    "courseName": course.map(|course| course["name"].clone()).unwrap_or(Value::Null),
                    "courseDurationMin": course.and_then(|course| course["estDurationMin"].as_i64()),
                    "meals": meals, "rules": rules,
                }));
            }
        }
        drafts.push(json!({
            "goal": profile.goal, "tier": tier, "tierLabel": label, "tierDesc": desc,
            "weeks": 4, "startDate": date_str(start), "feasible": body.is_some(),
            "issues": issues, "notes": [],
            "params": {
                "kcalDelta": delta, "proteinPerKg": protein, "targets": target["targets"],
                "bmr": target["bmr"], "tdee": target["tdee"], "mealsCount": meals_count,
                "trainingDays": training_days, "weekTemplateId": template_id(&equipment, training_days),
                "equipment": equipment, "phase": phase,
            },
            "days": plan_days,
        }));
    }
    Ok(json!({
        "drafts": drafts,
        "startDate": date_str(start),
        "phase": phase,
        "courseOptions": template.iter().filter_map(|id| id.and_then(|id| courses.iter().find(|course| s(course, "id") == id))).cloned().collect::<Vec<_>>(),
        "calc": load_calc_params(conn, &profile)?,
        "profile": profile,
    }))
}

fn load_courses(conn: &Connection) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, equipment, est_duration_min FROM workout_plans ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(json!({
            "id": row.get::<_, String>(0)?, "name": row.get::<_, String>(1)?,
            "equipment": row.get::<_, Option<String>>(2)?, "estDurationMin": row.get::<_, Option<i64>>(3)?,
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn week_template(equipment: &str, days: i64) -> [Option<&'static str>; 7] {
    if days <= 0 {
        return [None; 7];
    }
    let base: [Option<&str>; 7] = if equipment == "home" {
        [
            Some("home-fullbody"),
            None,
            Some("home-upper"),
            None,
            Some("home-lower"),
            None,
            None,
        ]
    } else {
        [
            Some("gym-fullbody"),
            None,
            Some("gym-fullbody"),
            None,
            Some("gym-fullbody"),
            None,
            None,
        ]
    };
    let full: [Option<&str>; 7] = match (equipment == "home", days) {
        (false, 4) => [
            Some("gym-upper"),
            Some("gym-lower"),
            None,
            Some("gym-upper"),
            Some("gym-lower"),
            None,
            None,
        ],
        (false, 5) => [
            Some("ppl-push"),
            Some("ppl-pull"),
            Some("ppl-legs"),
            None,
            Some("gym-upper"),
            Some("gym-lower"),
            None,
        ],
        (false, 6) => [
            Some("ppl-push"),
            Some("ppl-pull"),
            Some("ppl-legs"),
            Some("gym-upper"),
            Some("gym-lower"),
            Some("core"),
            None,
        ],
        (false, 7) => [
            Some("ppl-push"),
            Some("ppl-pull"),
            Some("ppl-legs"),
            Some("gym-upper"),
            Some("gym-lower"),
            Some("home-hiit"),
            Some("core"),
        ],
        (true, 4) => [
            Some("home-fullbody"),
            Some("home-upper"),
            None,
            Some("home-lower"),
            None,
            Some("home-hiit"),
            None,
        ],
        (true, 5) => [
            Some("home-fullbody"),
            Some("home-upper"),
            Some("home-lower"),
            None,
            Some("home-hiit"),
            Some("core"),
            None,
        ],
        (true, 6) => [
            Some("home-fullbody"),
            Some("home-upper"),
            Some("home-lower"),
            Some("home-hiit"),
            Some("home-fullbody"),
            Some("core"),
            None,
        ],
        (true, 7) => [
            Some("home-fullbody"),
            Some("home-upper"),
            Some("home-lower"),
            Some("home-hiit"),
            Some("home-upper"),
            Some("home-lower"),
            Some("core"),
        ],
        _ => base,
    };
    let count = full.iter().filter(|item| item.is_some()).count();
    if count == days as usize {
        return full;
    }
    let mut result = [None; 7];
    let mut kept = 0;
    for (index, course) in full.iter().enumerate() {
        if course.is_some() {
            if kept < days as usize {
                result[index] = *course;
                kept += 1;
            } else {
                result[index] = None;
            }
        }
    }
    result
}

fn template_id(equipment: &str, days: i64) -> String {
    if days <= 0 {
        "rest-only".into()
    } else if equipment == "home" {
        format!("home-{}", days)
    } else {
        format!("gym-{}", days)
    }
}

fn phase_for_course(template: &[Option<&str>; 7], course: &str) -> Option<usize> {
    let mut best: Option<(usize, usize)> = None;
    for phase in 0..7 {
        for offset in 0..7 {
            if template[(phase + offset) % 7] == Some(course) {
                if best.map_or(true, |(_, current)| offset < current) {
                    best = Some((phase, offset));
                }
                break;
            }
            if template[(phase + offset) % 7].is_some() {
                break;
            }
        }
    }
    best.map(|(phase, _)| phase)
}

fn build_day_meals(
    target: &Value,
    meals_count: i64,
    day_index: usize,
    recipes: &[Value],
    liked: &BTreeSet<String>,
    disliked: &BTreeSet<String>,
    banned: &BTreeSet<String>,
) -> Vec<Value> {
    let layout: &[(&str, &str, f64)] = match meals_count {
        4 => &[
            ("breakfast", "早餐", 0.25),
            ("lunch", "午餐", 0.33),
            ("snack", "下午加餐", 0.12),
            ("dinner", "晚餐", 0.30),
        ],
        5 => &[
            ("breakfast", "早餐", 0.23),
            ("snack", "上午加餐", 0.09),
            ("lunch", "午餐", 0.31),
            ("snack", "下午加餐", 0.09),
            ("dinner", "晚餐", 0.28),
        ],
        _ => &[
            ("breakfast", "早餐", 0.27),
            ("lunch", "午餐", 0.38),
            ("dinner", "晚餐", 0.35),
        ],
    };
    let daily = f(&target["targets"], "kcal");
    layout.iter().enumerate().map(|(index, (meal_type, slot, share))| {
        let target_kcal = daily * share;
        let pool: Vec<&Value> = recipes.iter().filter(|recipe| s(recipe, "mealType") == *meal_type).collect();
        let allowed: Vec<&Value> = {
            let not_disliked: Vec<&Value> = pool.iter().copied().filter(|recipe| !disliked.contains(s(recipe, "id"))).collect();
            if not_disliked.is_empty() { pool.clone() } else { not_disliked }
        };
        let mut ranked = allowed.clone();
        ranked.sort_by(|a, b| {
            let liked_a = liked.contains(s(a, "id")) as i64;
            let liked_b = liked.contains(s(b, "id")) as i64;
            liked_a.cmp(&liked_b).then_with(|| (f(a, "baseKcal") - target_kcal).total_cmp(&(f(b, "baseKcal") - target_kcal)))
        });
        let top: Vec<&Value> = ranked.iter().take(3).copied().collect();
        let mut recipe = top[(day_index + index) % top.len().max(1)];
        if banned.contains(s(recipe, "id")) {
            let alternatives: Vec<&Value> = recipes.iter().filter(|recipe| s(recipe, "mealType") == *meal_type && !banned.contains(s(recipe, "id")) && !disliked.contains(s(recipe, "id"))).collect();
            if let Some(alternative) = alternatives.iter().min_by(|a, b| (f(a, "baseKcal") - target_kcal).total_cmp(&(f(b, "baseKcal") - target_kcal))) {
                recipe = alternative;
            }
        }
        let scale = (target_kcal / f(recipe, "baseKcal").max(1.0)).clamp(0.6, 1.8);
        let items: Vec<String> = recipe["items"].as_array().map(|items| items.iter().map(|item| {
            let name = item["food"].as_str().unwrap_or("");
            if let Some(grams) = item["grams"].as_f64() {
                format!("{name} {}g", (grams * scale / 5.0).round() * 5.0)
            } else {
                let count = ((item["count"].as_f64().unwrap_or(1.0) * scale * 2.0).round() / 2.0).max(0.5);
                format!("{name} {}{}", if count.fract() == 0.0 { format!("{count:.0}") } else { format!("{count:.1}") }, item["unit"].as_str().unwrap_or(""))
            }
        }).collect()).unwrap_or_default();
        json!({
            "mealType": meal_type, "slot": slot, "name": recipe["name"], "items": items,
            "kcal": rounded(f(recipe, "baseKcal") * scale), "protein": rounded(f(recipe, "baseProtein") * scale),
            "carb": rounded(f(recipe, "baseCarb") * scale), "fat": rounded(f(recipe, "baseFat") * scale),
        })
    }).collect()
}

fn schedule_todos(
    conn: &Connection,
    program_id: i64,
    from: &str,
    blob: &Value,
    profile: &crate::modules::nutrition::models::Profile,
) -> Result<()> {
    conn.execute("DELETE FROM todos WHERE program_id = ?1 AND date IS NOT NULL AND date >= ?2 AND status != 'done'", rusqlite::params![program_id, from])?;
    let start_min = profile
        .preferred_time_slots
        .as_ref()
        .and_then(|slots| {
            if slots.iter().any(|slot| slot == "evening") {
                Some(18 * 60)
            } else if slots.iter().any(|slot| slot == "noon") {
                Some(12 * 60)
            } else if slots.iter().any(|slot| slot == "morning") {
                Some(6 * 60 + 30)
            } else {
                Some(18 * 60)
            }
        })
        .unwrap_or(18 * 60);
    let mut stmt = conn.prepare(
        "INSERT INTO todos (title, notes, date, start_min, duration_min, category, priority, program_id, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, 'workout', 1, ?6, datetime('now'))",
    )?;
    if let Some(days) = blob["days"].as_array() {
        for day in days {
            if day["rest"].as_bool() == Some(true)
                || day["courseId"].as_str().map_or(true, str::is_empty)
                || day["courseName"].as_str().map_or(true, str::is_empty)
            {
                continue;
            }
            let date = s(day, "date");
            if date < from {
                continue;
            }
            let notes = day["rules"]
                .as_array()
                .map(|rules| {
                    rules
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("；")
                })
                .unwrap_or_default();
            stmt.execute(rusqlite::params![
                format!("方案·{}", s(day, "courseName")),
                notes,
                date,
                start_min,
                day["courseDurationMin"].as_i64().unwrap_or(45),
                program_id
            ])?;
        }
    }
    Ok(())
}

impl NativeStore {
    pub fn save_targets(&self, targets: Value) -> Result<Value> {
        let targets = read_targets(&targets)?;
        let conn = self.state.db.lock();
        update_targets(&conn, &targets)?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn adopt_target_plan(&self, params: Value, targets: Value) -> Result<Value> {
        let targets = read_targets(&targets)?;
        let conn = self.state.db.lock();
        conn.execute(
            "UPDATE profile SET sex = ?1, height_cm = ?2, weight_kg = ?3, activity_level = ?4, goal = ?5, target_kcal = ?6, target_protein = ?7, target_carb = ?8, target_fat = ?9, target_sodium_mg = ?10, target_water_ml = ?11 WHERE id = 1",
            rusqlite::params![params["sex"].as_str(), params["heightCm"].as_f64(), params["weightKg"].as_f64(), params["activityLevel"].as_str().unwrap_or("light"), params["goal"].as_str().unwrap_or("keep"), targets.kcal, targets.protein, targets.carb, targets.fat, targets.sodium_mg, targets.water_ml],
        )?;
        write_calc_params(&conn, &params)?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn save_calc_params(&self, params: Value) -> Result<Value> {
        let conn = self.state.db.lock();
        write_calc_params(&conn, &params)?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn record_body_metric(
        &self,
        date: String,
        weight_kg: f64,
        height_cm: f64,
    ) -> Result<Value> {
        parse_date(&date)?;
        if (!weight_kg.is_finite() || weight_kg <= 0.0)
            && (!height_cm.is_finite() || height_cm <= 0.0)
        {
            return Err(ReinError::Message("体重与身高至少填写一项".into()));
        }
        let conn = self.state.db.lock();
        conn.execute(
            "INSERT INTO body_metrics (date, weight_kg, height_cm, created_at, updated_at) VALUES (?1, ?2, ?3, datetime('now'), datetime('now')) \
             ON CONFLICT(date) DO UPDATE SET weight_kg = COALESCE(excluded.weight_kg, weight_kg), height_cm = COALESCE(excluded.height_cm, height_cm), updated_at = datetime('now')",
            rusqlite::params![date, (weight_kg > 0.0).then_some(weight_kg), (height_cm > 0.0).then_some(height_cm)],
        )?;
        conn.execute("UPDATE profile SET weight_kg = COALESCE(?1, weight_kg), height_cm = COALESCE(?2, height_cm) WHERE id = 1", rusqlite::params![(weight_kg > 0.0).then_some(weight_kg), (height_cm > 0.0).then_some(height_cm)])?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn log_meal(
        &self,
        food_id: i64,
        date: String,
        meal_type: String,
        grams: f64,
        note: Option<String>,
    ) -> Result<Value> {
        parse_date(&date)?;
        if !grams.is_finite() || grams <= 0.0 {
            return Err(ReinError::Message("克重必须大于 0".into()));
        }
        if !["breakfast", "lunch", "dinner", "snack"].contains(&meal_type.as_str()) {
            return Err(ReinError::Message("餐次无效".into()));
        }
        let conn = self.state.db.lock();
        let exists: bool = conn
            .query_row("SELECT 1 FROM foods WHERE id = ?1", [food_id], |_| Ok(true))
            .optional()?
            .is_some();
        if !exists {
            return Err(ReinError::Message("食物不存在".into()));
        }
        conn.execute(
            "INSERT INTO meal_logs (food_id, date, meal_type, quantity_mode, grams, source, note, created_at) VALUES (?1, ?2, ?3, 'grams', ?4, 'native', ?5, datetime('now'))",
            rusqlite::params![food_id, date, meal_type, grams, note],
        )?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn set_recipe_pref(&self, recipe_id: String, rating: i64) -> Result<Value> {
        if ![-1, 0, 1].contains(&rating) {
            return Err(ReinError::Message("食谱偏好应为喜欢、不喜欢或清除".into()));
        }
        let conn = self.state.db.lock();
        if rating == 0 {
            conn.execute(
                "DELETE FROM recipe_prefs WHERE recipe_id = ?1",
                [&recipe_id],
            )?;
        } else {
            conn.execute("INSERT INTO recipe_prefs (recipe_id, rating, updated_at) VALUES (?1, ?2, datetime('now')) ON CONFLICT(recipe_id) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at", rusqlite::params![recipe_id, rating])?;
        }
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn set_shopping_check(&self, key: String, checked: bool) -> Result<Value> {
        let conn = self.state.db.lock();
        if checked {
            conn.execute("INSERT INTO shopping_checks (item_key, checked_at) VALUES (?1, datetime('now')) ON CONFLICT(item_key) DO UPDATE SET checked_at = excluded.checked_at", [&key])?;
        } else {
            conn.execute("DELETE FROM shopping_checks WHERE item_key = ?1", [&key])?;
        }
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn clear_shopping_checks(&self) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute("DELETE FROM shopping_checks", [])?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn generate_program_drafts(&self, date: String, setup: Value) -> Result<Value> {
        parse_date(&date)?;
        let conn = self.state.db.lock();
        let drafts = build_program_drafts(&conn, &date, &setup)?;
        drop(conn);
        Ok(json!({ "drafts": drafts }))
    }

    pub fn generate_menu_preview(
        &self,
        date: String,
        meals_count: i64,
        rotation: i64,
    ) -> Result<Value> {
        parse_date(&date)?;
        let conn = self.state.db.lock();
        let profile = ensure_found(load_profile(&conn))?;
        let calc =
            profile_calc(&profile).unwrap_or_else(|| json!({ "targets": profile.targets.clone() }));
        let recipes: Value = serde_json::from_str(RECIPE_JSON)?;
        let recipes = recipes["recipes"].as_array().cloned().unwrap_or_default();
        let restrictions = profile.diet_restrictions.clone().unwrap_or_default();
        let banned: BTreeSet<String> = recipes
            .iter()
            .filter(|recipe| recipe_restricted(recipe, &restrictions))
            .map(|recipe| s(recipe, "id").to_string())
            .collect();
        let mut prefs = BTreeMap::new();
        let mut stmt = conn.prepare("SELECT recipe_id, rating FROM recipe_prefs")?;
        for row in stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })? {
            let (id, rating) = row?;
            prefs.insert(id, rating);
        }
        let liked = prefs
            .iter()
            .filter(|(_, rating)| **rating == 1)
            .map(|(id, _)| id.clone())
            .collect();
        let disliked = prefs
            .iter()
            .filter(|(_, rating)| **rating == -1)
            .map(|(id, _)| id.clone())
            .collect();
        let meals = build_day_meals(
            &calc,
            meals_count.clamp(3, 5),
            rotation.max(0) as usize,
            &recipes,
            &liked,
            &disliked,
            &banned,
        );
        let total = |key: &str| meals.iter().map(|meal| f(meal, key)).sum::<f64>();
        drop(stmt);
        drop(conn);
        Ok(json!({
            "meals": meals,
            "total": { "kcal": total("kcal").round(), "protein": total("protein").round(), "carb": total("carb").round(), "fat": total("fat").round() },
            "warnings": if restrictions.is_empty() { vec![] } else { vec![format!("已避开忌口：{}", restrictions.join("、"))] },
            "source": "template",
        }))
    }

    pub fn propose_target_adjustment(&self, text: String, current: Value) -> Result<Value> {
        let text = text.trim();
        if text.is_empty() {
            return Err(ReinError::Message("请先描述想调整的目标".into()));
        }
        let mut next = current.clone();
        let mut changes = Vec::new();
        for (key, label, unit, aliases) in [
            ("kcal", "能量", "大卡", &["能量", "热量", "大卡"][..]),
            ("protein", "蛋白质", "g", &["蛋白质", "蛋白"][..]),
            ("carb", "碳水", "g", &["碳水", "碳水化合物"][..]),
            ("fat", "脂肪", "g", &["脂肪"][..]),
            ("sodiumMg", "钠", "mg", &["钠"][..]),
            ("waterMl", "饮水", "ml", &["饮水", "喝水"][..]),
        ] {
            if !aliases.iter().any(|alias| text.contains(alias)) {
                continue;
            }
            let Some(value) = number_after_label(text, aliases) else {
                continue;
            };
            let before = f(&current, key);
            if (before - value).abs() < 0.01 {
                continue;
            }
            next[key] = json!(value);
            changes.push(
                json!({ "field": key, "label": label, "from": before, "to": value, "unit": unit }),
            );
        }
        if changes.is_empty() {
            return Err(ReinError::Message(
                "没有识别到可调整的数值，请带上单位，例如「能量降到 1800 大卡」".into(),
            ));
        }
        Ok(
            json!({ "reply": format!("已识别 {} 项目标变化，确认后才会写入。", changes.len()), "changes": changes, "targets": next, "source": "local" }),
        )
    }

    pub fn move_todos_to_today(&self, date: String, ids: Vec<i64>) -> Result<Value> {
        parse_date(&date)?;
        let conn = self.state.db.lock();
        for id in ids {
            if let Some(mut todo) = get_todo_on(&conn, id)? {
                if todo.course_session_id.is_none() {
                    let was_undated = todo.date.is_none();
                    todo.date = Some(date.clone());
                    if was_undated && todo.rec_key.is_some() {
                        todo.start_min = None;
                    }
                    update_todo_on(&conn, &todo)?;
                }
            }
        }
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn delete_body_metric(&self, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute("DELETE FROM body_metrics WHERE id = ?1", [id])?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn activate_program(&self, date: String, draft: Value) -> Result<Value> {
        parse_date(&date)?;
        if draft["feasible"].as_bool() != Some(true) {
            return Err(ReinError::Message("身体数据不完整，无法启用方案".into()));
        }
        let blob = json!({ "params": draft["params"], "days": draft["days"] });
        let conn = self.state.db.lock();
        conn.execute_batch("BEGIN")?;
        let result = (|| {
            conn.execute("UPDATE programs SET status = 'archived', updated_at = datetime('now') WHERE status = 'active'", [])?;
            conn.execute("DELETE FROM todos WHERE program_id IN (SELECT id FROM programs WHERE status = 'archived') AND date IS NOT NULL AND date >= ?1 AND status != 'done'", [&date])?;
            conn.execute(
                "INSERT INTO programs (goal, tier, status, version, weeks, params_json, adjustments_json, created_at, activated_at, updated_at) VALUES (?1, ?2, 'active', 1, 4, ?3, '[]', datetime('now'), datetime('now'), datetime('now'))",
                rusqlite::params![s(&draft, "goal"), s(&draft, "tier"), serde_json::to_string(&blob)?],
            )?;
            let id = conn.last_insert_rowid();
            let profile = ensure_found(load_profile(&conn))?;
            schedule_todos(&conn, id, s(&draft, "startDate"), &blob, &profile)?;
            let targets = read_targets(&blob["params"]["targets"])?;
            update_targets(&conn, &targets)?;
            Ok(id)
        })();
        match result {
            Ok(_) => conn.execute_batch("COMMIT")?,
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
        drop(conn);
        load(&self.state, &date)
    }

    pub fn adjust_program(
        &self,
        date: String,
        id: i64,
        kcal_delta: f64,
        protein_per_kg: f64,
        training_days: i64,
        summary: String,
    ) -> Result<Value> {
        parse_date(&date)?;
        let conn = self.state.db.lock();
        let record = crate::modules::program::commands::program_get_active_on(&conn)?
            .ok_or_else(|| ReinError::Message("没有生效中的方案".into()))?;
        if record.id != id {
            return Err(ReinError::Message("方案已变化，请刷新后重试".into()));
        }
        let mut blob: Value = serde_json::from_str(&record.params_json)?;
        let profile = ensure_found(load_profile(&conn))?;
        let Some(body) = profile_calc(&profile) else {
            return Err(ReinError::Message(
                "缺少身体数据（性别/生日/身高/体重），无法重算目标".into(),
            ));
        };
        let days = training_days.clamp(0, profile.training_days_per_week.unwrap_or(7).min(7));
        let target = calc_targets(
            s(&body, "sex"),
            i(&body, "age"),
            f(&body, "heightCm"),
            f(&body, "weightKg"),
            &profile.activity_level,
            &profile.goal,
            kcal_delta.clamp(-800.0, 600.0),
            protein_per_kg.clamp(1.0, 2.4),
        );
        let old_params = blob["params"].clone();
        let old_days = blob["days"].as_array().cloned().unwrap_or_default();
        let old_start = old_days
            .first()
            .and_then(|day| s(day, "date").parse::<NaiveDate>().ok());
        let old_end = old_days
            .last()
            .and_then(|day| s(day, "date").parse::<NaiveDate>().ok());
        let from = parse_date(&date)?;
        let new_template_id =
            template_id(blob["params"]["equipment"].as_str().unwrap_or("gym"), days);
        let phase = if new_template_id == old_params["weekTemplateId"].as_str().unwrap_or("") {
            old_start
                .map(|start| ((i(&old_params, "phase") + (from - start).num_days()) % 7 + 7) % 7)
                .unwrap_or(0)
        } else {
            0
        };
        let past: Vec<Value> = old_days
            .iter()
            .filter(|day| s(day, "date") < date.as_str())
            .cloned()
            .collect();
        let mut future = Vec::new();
        if let Some(end) = old_end {
            let equipment = blob["params"]["equipment"].as_str().unwrap_or("gym");
            let template = week_template(equipment, days);
            let courses = load_courses(&conn)?;
            let recipes: Value = serde_json::from_str(RECIPE_JSON)?;
            let recipes = recipes["recipes"].as_array().cloned().unwrap_or_default();
            let restrictions = profile.diet_restrictions.clone().unwrap_or_default();
            let banned: BTreeSet<String> = recipes
                .iter()
                .filter(|recipe| recipe_restricted(recipe, &restrictions))
                .map(|recipe| s(recipe, "id").to_string())
                .collect();
            let mut prefs = BTreeMap::new();
            let mut pref_stmt = conn.prepare("SELECT recipe_id, rating FROM recipe_prefs")?;
            for row in pref_stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })? {
                let (id, rating) = row?;
                prefs.insert(id, rating);
            }
            let liked = prefs
                .iter()
                .filter(|(_, rating)| **rating == 1)
                .map(|(id, _)| id.clone())
                .collect();
            let disliked = prefs
                .iter()
                .filter(|(_, rating)| **rating == -1)
                .map(|(id, _)| id.clone())
                .collect();
            let mut cursor = from;
            while cursor <= end {
                let index = (cursor - from).num_days() as usize;
                let course_id = template[(phase as usize + index) % 7];
                let course =
                    course_id.and_then(|id| courses.iter().find(|course| s(course, "id") == id));
                let rest = course.is_none();
                let meals_count = i(&blob["params"], "mealsCount");
                let meals = build_day_meals(
                    &target,
                    meals_count,
                    index,
                    &recipes,
                    &liked,
                    &disliked,
                    &banned,
                );
                future.push(json!({
                    "date": date_str(cursor), "dayIndex": past.len() + index, "rest": rest,
                    "courseId": course.map(|course| course["id"].clone()).unwrap_or(Value::Null),
                    "courseName": course.map(|course| course["name"].clone()).unwrap_or(Value::Null),
                    "courseDurationMin": course.and_then(|course| course["estDurationMin"].as_i64()),
                    "meals": meals, "rules": if rest { vec!["休息日 · 以散步拉伸为主，不做大强度训练"] } else { vec!["训练日 · 碳水集中在练前练后两餐", "练后 30 分钟内补充蛋白质 + 快碳"] },
                }));
                cursor += Duration::days(1);
            }
        }
        let mut all_days = past;
        all_days.extend(future);
        blob["params"]["kcalDelta"] = json!(kcal_delta.clamp(-800.0, 600.0));
        blob["params"]["proteinPerKg"] = json!(protein_per_kg.clamp(1.0, 2.4));
        blob["params"]["trainingDays"] = json!(days);
        blob["params"]["targets"] = target["targets"].clone();
        blob["params"]["bmr"] = target["bmr"].clone();
        blob["params"]["tdee"] = target["tdee"].clone();
        blob["params"]["weekTemplateId"] = json!(new_template_id);
        blob["params"]["phase"] = json!(phase);
        blob["days"] = json!(all_days);
        let mut adjustments: Vec<Value> =
            serde_json::from_str(&record.adjustments_json).unwrap_or_else(|_| Vec::new());
        adjustments.push(json!({
            "version": record.version + 1, "at": chrono::Utc::now().to_rfc3339(),
            "summary": if summary.trim().is_empty() { "手动调整".to_string() } else { summary.trim().to_string() },
            "source": "manual",
            "changes": [
                { "field": "kcalDelta", "label": "每日热量偏移", "before": format!("{}{} 大卡", if f(&old_params, "kcalDelta") > 0.0 { "+" } else { "" }, f(&old_params, "kcalDelta")), "after": format!("{}{} 大卡", if kcal_delta > 0.0 { "+" } else { "" }, kcal_delta.clamp(-800.0, 600.0)) },
                { "field": "proteinPerKg", "label": "蛋白质配比", "before": format!("{:.1} g/kg", f(&old_params, "proteinPerKg")), "after": format!("{:.1} g/kg", protein_per_kg.clamp(1.0, 2.4)) },
                { "field": "trainingDays", "label": "每周训练天数", "before": format!("{} 天", i(&old_params, "trainingDays")), "after": format!("{days} 天") },
            ],
        }));
        conn.execute("UPDATE programs SET params_json = ?1, adjustments_json = ?2, version = version + 1, updated_at = datetime('now') WHERE id = ?3", rusqlite::params![serde_json::to_string(&blob)?, serde_json::to_string(&adjustments)?, id])?;
        conn.execute(
            "DELETE FROM program_meals WHERE program_id = ?1 AND date >= ?2",
            rusqlite::params![id, date],
        )?;
        schedule_todos(&conn, id, &date, &blob, &profile)?;
        let targets = read_targets(&blob["params"]["targets"])?;
        update_targets(&conn, &targets)?;
        drop(conn);
        load(&self.state, &date)
    }

    pub fn archive_program(&self, date: String, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute_batch("BEGIN")?;
        let result = (|| {
            conn.execute("UPDATE programs SET status = 'archived', updated_at = datetime('now') WHERE id = ?1", [id])?;
            conn.execute("DELETE FROM todos WHERE program_id = ?1 AND date IS NOT NULL AND date >= ?2 AND status != 'done'", rusqlite::params![id, date])?;
            let profile = ensure_found(load_profile(&conn))?;
            if let Some(calc) = profile_calc(&profile) {
                let targets = read_targets(&calc["targets"])?;
                update_targets(&conn, &targets)?;
            }
            Ok(())
        })();
        match result {
            Ok(()) => conn.execute_batch("COMMIT")?,
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
        drop(conn);
        load(&self.state, &date)
    }

    pub fn delete_program(&self, date: String, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute_batch("BEGIN")?;
        let result = (|| {
            conn.execute(
                "DELETE FROM todos WHERE program_id = ?1 AND status != 'done'",
                [id],
            )?;
            conn.execute(
                "UPDATE todos SET program_id = NULL WHERE program_id = ?1",
                [id],
            )?;
            conn.execute("DELETE FROM programs WHERE id = ?1", [id])?;
            let profile = ensure_found(load_profile(&conn))?;
            if let Some(calc) = profile_calc(&profile) {
                let targets = read_targets(&calc["targets"])?;
                update_targets(&conn, &targets)?;
            }
            Ok(())
        })();
        match result {
            Ok(()) => conn.execute_batch("COMMIT")?,
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
        drop(conn);
        load(&self.state, &date)
    }

    pub fn update_todo_fields(
        &self,
        id: i64,
        date: Option<String>,
        start_min: Option<i64>,
        duration_min: Option<i64>,
        title: String,
    ) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut todo = get_todo_on(&conn, id)?
            .ok_or_else(|| ReinError::Message("待办不存在或已被删除".into()))?;
        if todo.course_session_id.is_some() {
            return Err(ReinError::Message("课表派生的待办由系统自动完成".into()));
        }
        if let Some(date) = date {
            todo.date = Some(date);
        }
        todo.start_min = start_min;
        todo.duration_min = duration_min;
        if !title.trim().is_empty() {
            todo.title = title.trim().to_string();
        }
        update_todo_on(&conn, &todo)?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn update_todo_detail(&self, id: i64, patch: serde_json::Value) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut todo = get_todo_on(&conn, id)?
            .ok_or_else(|| ReinError::Message("待办不存在或已被删除".into()))?;
        if todo.course_session_id.is_some() {
            return Err(ReinError::Message("课表派生的待办由系统自动完成".into()));
        }
        if let Some(title) = patch.get("title").and_then(serde_json::Value::as_str) {
            if !title.trim().is_empty() {
                todo.title = title.trim().to_string();
            }
        }
        if let Some(date) = patch.get("date").and_then(serde_json::Value::as_str) {
            todo.date = Some(date.to_string());
        }
        if patch.get("startMin").is_some() {
            todo.start_min = patch.get("startMin").and_then(serde_json::Value::as_i64);
        }
        if patch.get("durationMin").is_some() {
            todo.duration_min = patch.get("durationMin").and_then(serde_json::Value::as_i64);
        }
        if patch.get("notes").is_some() {
            todo.notes = patch
                .get("notes")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|notes| !notes.is_empty())
                .map(str::to_string);
        }
        if let Some(category) = patch.get("category").and_then(serde_json::Value::as_str) {
            todo.category = category.to_string();
        }
        if let Some(priority) = patch.get("priority").and_then(serde_json::Value::as_i64) {
            todo.priority = priority;
        }
        if patch.get("subtasks").is_some() {
            todo.subtasks = serde_json::from_value(patch["subtasks"].clone())?;
        }
        if patch.get("recRule").is_some() {
            todo.rec_rule = serde_json::from_value(patch["recRule"].clone())?;
        }
        update_todo_on(&conn, &todo)?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    pub fn delete_todo_native(&self, id: i64) -> Result<Value> {
        let date = self.native_date();
        let conn = self.state.db.lock();
        delete_todo_on_as_of(&conn, id, &date)?;
        drop(conn);
        load(&self.state, &date)
    }

    pub fn create_scheduled_todo(
        &self,
        title: String,
        date: String,
        start_min: Option<i64>,
        duration_min: Option<i64>,
        category: String,
    ) -> Result<Value> {
        let date = parse_date(&date)?.format("%Y-%m-%d").to_string();
        let conn = self.state.db.lock();
        create_todo_on(
            &conn,
            title,
            None,
            Some(date),
            start_min,
            duration_min,
            Some(category),
            None,
            None,
            None,
            None,
        )?;
        drop(conn);
        load(&self.state, &self.native_date())
    }

    fn native_date(&self) -> String {
        chrono::Local::now()
            .date_naive()
            .format("%Y-%m-%d")
            .to_string()
    }
}
