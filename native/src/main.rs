mod app;
mod theme;

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context as _, Result};
use chrono::Local;
use gpui_kit::{
    AppContext as _, TitlebarOptions, WindowAppearance, WindowBounds, WindowOptions, px, size,
};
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

    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| {
            gpui_kit::init(cx);
            let dark = matches!(cx.window_appearance(), WindowAppearance::Dark);
            theme::apply(dark, cx);
            ReinApp::bind_keys(cx);

            let options = WindowOptions {
                window_bounds: Some(WindowBounds::centered(None, size(px(1200.), px(800.)), cx)),
                window_min_size: Some(size(px(900.), px(640.))),
                titlebar: Some(TitlebarOptions {
                    title: Some("Rein · GPUI Kit 迁移原型".into()),
                    appears_transparent: false,
                    ..Default::default()
                }),
                app_id: Some("com.gozaoo.rein.gpui".into()),
                ..Default::default()
            };
            let (_, view) = gpui_kit::open_window(options, cx, |window, cx| {
                cx.new(|cx| ReinApp::new(store.clone(), today.clone(), dark, window, cx))
            })
            .expect("Failed to open Rein native window");
            cx.set_global(app::ActionBridge {
                view: view.downgrade(),
            });
            view.update(cx, |view, cx| view.load_today(cx));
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
