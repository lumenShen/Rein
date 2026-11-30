mod app;
mod pages;
mod route;
mod theme;
mod ui;

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context as _, Result};
use chrono::Local;
use gpui_component::TitleBar;
use gpui_kit::{AppContext as _, WindowAppearance, WindowBounds, WindowOptions, px, size};
use rein_lib::native::NativeStore;

use app::ReinApp;

fn main() {
    if let Err(error) = run() {
        eprintln!("Rein 原生启动失败：{error:#}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let store = Arc::new(NativeStore::open_at(&data_dir()?)?);
    let today = Local::now().date_naive().format("%Y-%m-%d").to_string();
    let initial_shell = store.shell_state(&today).ok();
    let initial_route = std::env::var("REIN_NATIVE_ROUTE")
        .ok()
        .and_then(|path| route::Route::from_path(&path))
        .unwrap_or(route::Route::Home);

    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| {
            gpui_kit::init(cx);
            let system_dark = matches!(cx.window_appearance(), WindowAppearance::Dark);
            let saved_theme = initial_shell
                .as_ref()
                .and_then(|state| state["appearance"]["theme"].as_str())
                .unwrap_or("system");
            let dark = match saved_theme {
                "dark" => true,
                "light" => false,
                _ => system_dark,
            };
            let saved_motion = initial_shell
                .as_ref()
                .and_then(|state| state["appearance"]["motion"].as_str())
                .unwrap_or("default");
            theme::apply(dark, cx);
            theme::apply_motion(saved_motion, cx);
            ReinApp::bind_keys(cx);

            let options = WindowOptions {
                window_bounds: Some(WindowBounds::centered(None, size(px(1280.), px(820.)), cx)),
                window_min_size: Some(size(px(900.), px(640.))),
                app_id: Some("com.gozaoo.rein".into()),
                ..TitleBar::window_options()
            };
            let (_, view) = gpui_kit::open_window(options, cx, |window, cx| {
                cx.new(|cx| {
                    let mut app = ReinApp::new(
                        store.clone(),
                        today.clone(),
                        dark,
                        saved_theme.to_string(),
                        initial_shell.clone(),
                        window,
                        cx,
                    );
                    if app.is_route_allowed(initial_route) {
                        app.route = initial_route;
                    }
                    app
                })
            })
            .expect("Failed to open Rein native window");
            cx.set_global(app::ActionBridge {
                view: view.downgrade(),
            });
            view.update(cx, |view, cx| {
                view.load_today(cx);
                view.load_shell_state(cx);
            });
            cx.activate(true);
        });
    Ok(())
}

fn data_dir() -> Result<PathBuf> {
    if let Some(raw) = std::env::var_os("REIN_DATA_DIR") {
        let raw = raw.to_string_lossy();
        let raw = raw.trim();
        if !raw.is_empty() {
            let mut dir = PathBuf::from(raw);
            if !dir.is_absolute() {
                dir = std::env::current_dir()?.join(dir);
            }
            std::fs::create_dir_all(&dir)
                .with_context(|| format!("无法创建 REIN_DATA_DIR：{}", dir.display()))?;
            return Ok(dir);
        }
    }
    let dir = dirs::data_dir()
        .context("无法定位系统数据目录")?
        .join("com.gozaoo.rein");
    Ok(dir)
}
