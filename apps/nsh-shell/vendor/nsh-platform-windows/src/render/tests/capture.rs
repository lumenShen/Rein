//! Renderer benchmarks and DPI captures for the opaque clip-layer work
//! (PR #2931): `cargo test --release -p nsh-platform-windows capture -- --ignored --nocapture`.
//!
//! - `bench_clip_frames` times `draw_into` + `Flush` frames of a scroll-heavy
//!   scene (rounded `overflow: hidden` cards with text), whole frames and
//!   multi-rect partial ones.
//! - `capture_dpi_scales` writes `scene_<pct>.png` of the same scene rendered
//!   at 100% / 125% / 150% scale into `NSH_CAPTURE_DIR` (the temp dir by
//!   default).

use std::{sync::Arc, time::Instant};

use nsh_core::{AttributedText, ResolvedTextStyle, TextEngine, TextSpan};
use windows::Win32::Graphics::Direct2D::Common::D2D1_ALPHA_MODE_IGNORE;

use super::*;

/// Window size in DIPs; the pixel size is it times the scale.
const WIN: (f32, f32) = (560.0, 700.0);
/// Rounded `overflow: hidden` cards stacked in the scene.
const CARDS: usize = 22;

/// A target bitmap with `D2D1_ALPHA_MODE_IGNORE`, like a window back buffer.
fn opaque_bitmap(gfx: &Gfx, size: (u32, u32)) -> ID2D1Bitmap1 {
    let props = D2D1_BITMAP_PROPERTIES1 {
        pixelFormat: D2D1_PIXEL_FORMAT {
            format: DXGI_FORMAT_B8G8R8A8_UNORM,
            alphaMode: D2D1_ALPHA_MODE_IGNORE,
        },
        dpiX: 96.0,
        dpiY: 96.0,
        bitmapOptions: D2D1_BITMAP_OPTIONS_TARGET,
        colorContext: std::mem::ManuallyDrop::new(None),
    };
    let size = D2D_SIZE_U {
        width: size.0,
        height: size.1,
    };
    // SAFETY: a COM call on the live context.
    unsafe { gfx.dc.CreateBitmap(size, None, 0, &props) }.unwrap()
}

/// Reads a bitmap's pixels back as BGRA rows.
fn pixels(gfx: &Gfx, bitmap: &ID2D1Bitmap1, size: (u32, u32)) -> Vec<u8> {
    let props = D2D1_BITMAP_PROPERTIES1 {
        pixelFormat: D2D1_PIXEL_FORMAT {
            format: DXGI_FORMAT_B8G8R8A8_UNORM,
            alphaMode: D2D1_ALPHA_MODE_IGNORE,
        },
        dpiX: 96.0,
        dpiY: 96.0,
        bitmapOptions: D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
        colorContext: std::mem::ManuallyDrop::new(None),
    };
    // SAFETY: COM calls on live bitmaps; the mapped memory is copied
    // before `Unmap`.
    unsafe {
        let cpu = gfx
            .dc
            .CreateBitmap(
                D2D_SIZE_U {
                    width: size.0,
                    height: size.1,
                },
                None,
                0,
                &props,
            )
            .unwrap();
        cpu.CopyFromBitmap(None, bitmap, None).unwrap();
        let mapped = cpu.Map(D2D1_MAP_OPTIONS_READ).unwrap();
        let mut out = Vec::with_capacity((size.0 * size.1 * 4) as usize);
        for row in 0..size.1 {
            let start = mapped.bits.add((row * mapped.pitch) as usize);
            out.extend_from_slice(std::slice::from_raw_parts(start, (size.0 * 4) as usize));
        }
        cpu.Unmap().unwrap();
        out
    }
}

fn laid_out(
    engine: &crate::text::DWriteTextEngine,
    s: &str,
    font_size: f32,
    color: Color,
) -> (
    std::sync::Arc<AttributedText>,
    nsh_core::TextLayout,
    Size<Points>,
) {
    let text = Arc::new(AttributedText {
        text: s.into(),
        spans: vec![TextSpan {
            start: 0,
            end: s.encode_utf16().count() as u32,
            style: ResolvedTextStyle {
                font_size: Points(font_size),
                color,
                ..Default::default()
            },
        }],
        ..Default::default()
    });
    let prepared = engine.prepare(&text);
    let measured = engine.measure(&prepared, None);
    let layout = engine.layout(&prepared, measured);
    (text, layout, measured)
}

/// A scroll-heavy scene: a header and `CARDS` rounded `overflow: hidden`
/// cards, each with a small Latin label and a small CJK line.
fn scene() -> Rc<Surface> {
    let surface = Surface::new(Default::default());
    let engine = crate::text::DWriteTextEngine::new(crate::text::ui_family());
    let panel = view(
        Some(&surface.root),
        2,
        ViewKind::View,
        rect(0.0, 0.0, WIN.0, WIN.1),
    );
    panel.state_mut().style.background_color = Color::rgba(246, 246, 248, 255);

    let next_id = std::cell::Cell::new(10 as NodeId);
    let text_view = |parent: &NshView,
                     engine: &crate::text::DWriteTextEngine,
                     s: &str,
                     at: (f32, f32),
                     size: f32,
                     color: Color| {
        let (text, layout, measured) = laid_out(engine, s, size, color);
        let tv = view(
            Some(parent),
            next_id.get(),
            ViewKind::Text,
            rect(at.0, at.1, measured.width.0, measured.height.0),
        );
        next_id.set(next_id.get() + 1);
        crate::text::set(&tv, &text, &layout, Bounds::new(Point::default(), measured));
    };

    text_view(
        &panel,
        &engine,
        "文本渲染 Text Clarity — 100% / 125% / 150%",
        (16.0, 14.0),
        15.0,
        Color::rgba(20, 20, 24, 255),
    );

    let ink = Color::rgba(40, 40, 46, 255);
    let dim = Color::rgba(110, 112, 120, 255);
    for i in 0..CARDS {
        let y = 52.0 + i as f32 * 28.0;
        let card = view(
            Some(&panel),
            next_id.get(),
            ViewKind::View,
            rect(12.0, y, WIN.0 - 24.0, 24.0),
        );
        next_id.set(next_id.get() + 1);
        {
            let mut s = card.state_mut();
            s.style.background_color = Color::rgba(255, 255, 255, 255);
            s.style.border_radius = Points(8.0);
            s.style.overflow_hidden = true;
            s.style.borders.widths = Edges::all(Points(1.0));
            s.style.borders.colors = [Color::rgba(0, 0, 0, 26); 4];
        }
        text_view(
            &card,
            &engine,
            &format!("{i:02} The quick brown fox 0123456789"),
            (10.0, 4.0),
            10.0,
            ink,
        );
        text_view(
            &card,
            &engine,
            &format!("小字号中文渲染效果 sample {i}"),
            (292.0, 4.0),
            10.0,
            dim,
        );
    }
    surface
}

/// Resizes `surface` to `WIN` DIPs at `scale` pixels per point and returns
/// the pixel size.
fn sized(surface: &Rc<Surface>, scale: f32) -> (u32, u32) {
    let pixels = (
        (WIN.0 * scale).round() as u32,
        (WIN.1 * scale).round() as u32,
    );
    surface.resized(pixels, scale);
    pixels
}

fn draw_frame(
    surface: &Rc<Surface>,
    gfx: &Gfx,
    back: &ID2D1Bitmap1,
    scale: f32,
    areas: Option<&[D2D_RECT_F]>,
) {
    draw_into(surface, gfx, back, scale, false, None, areas, None).unwrap();
    // A frame's commands are queued at EndDraw; a Flush inside a fresh
    // frame pushes them through, so the timing covers the rasterization.
    // SAFETY: COM calls bracketed by BeginDraw/EndDraw.
    unsafe {
        gfx.dc.BeginDraw();
        gfx.dc.Flush(None, None).unwrap();
        gfx.dc.EndDraw(None, None).unwrap();
    }
}

fn report(name: &str, times: &mut [f64]) {
    times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mean = times.iter().sum::<f64>() / times.len() as f64;
    let p50 = times[times.len() / 2];
    let p95 = times[(times.len() * 95) / 100];
    eprintln!(
        "{name}: mean {mean:.3} ms, p50 {p50:.3} ms, p95 {p95:.3} ms ({} frames, {:.1} fps)",
        times.len(),
        1000.0 / mean
    );
}

/// Frame-time of a scroll-heavy scene with one rounded clip layer per card.
#[test]
#[ignore = "benchmark"]
fn bench_clip_frames() {
    let Ok(gfx) = gfx::get() else {
        return;
    };
    let scale: f32 = std::env::var("NSH_BENCH_SCALE")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1.25);
    let frames: usize = std::env::var("NSH_BENCH_FRAMES")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(240);
    let surface = scene();
    let pixels = sized(&surface, scale);
    let back = opaque_bitmap(&gfx, pixels);

    // Whole frames (a scroll that redrew everything).
    draw_frame(&surface, &gfx, &back, scale, None);
    let mut whole = Vec::with_capacity(frames);
    for _ in 0..frames {
        let t = Instant::now();
        draw_frame(&surface, &gfx, &back, scale, None);
        whole.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    report(&format!("whole frame, scale {scale}"), &mut whole);

    // Partial frames of two areas (a scroll's damage), clipped through one
    // multi-rect layer.
    let (w, h) = (pixels.0 as f32, pixels.1 as f32);
    let areas = [
        rect_f(0.0, h * 0.2, w, h * 0.35),
        rect_f(0.0, h * 0.7, w, h * 0.3),
    ];
    draw_frame(&surface, &gfx, &back, scale, Some(&areas));
    let mut partial = Vec::with_capacity(frames);
    for _ in 0..frames {
        let t = Instant::now();
        draw_frame(&surface, &gfx, &back, scale, Some(&areas));
        partial.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    report(&format!("partial frame, scale {scale}"), &mut partial);
}

/// PNGs of the scene at 100% / 125% / 150% scale, into `NSH_CAPTURE_DIR`.
#[test]
#[ignore = "captures images"]
fn capture_dpi_scales() {
    let Ok(gfx) = gfx::get() else {
        return;
    };
    let dir = std::env::var("NSH_CAPTURE_DIR")
        .unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    std::fs::create_dir_all(&dir).unwrap();
    for pct in [100u32, 125, 150] {
        let scale = pct as f32 / 100.0;
        let surface = scene();
        let pixels = sized(&surface, scale);
        let back = opaque_bitmap(&gfx, pixels);
        draw_frame(&surface, &gfx, &back, scale, None);
        let bgra = self::pixels(&gfx, &back, pixels);
        let mut rgba = bgra.clone();
        for px in rgba.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
        }
        let path = format!("{dir}/scene_{pct}.png");
        image::save_buffer(
            &path,
            &rgba,
            pixels.0,
            pixels.1,
            image::ExtendedColorType::Rgba8,
        )
        .unwrap();
        eprintln!("wrote {path}");
    }
}

/// Synchronously waits for the D3D11 immediate context to finish all submitted GPU work.
fn gpu_finish(gfx: &Gfx) {
    use windows::Win32::Graphics::Direct3D11::{D3D11_QUERY_DESC, D3D11_QUERY_EVENT};
    unsafe {
        if let Ok(ctx) = gfx.d3d.GetImmediateContext() {
            let desc = D3D11_QUERY_DESC {
                Query: D3D11_QUERY_EVENT,
                MiscFlags: 0,
            };
            let mut query = None;
            if gfx.d3d.CreateQuery(&desc, Some(&mut query)).is_ok()
                && let Some(query) = query
            {
                ctx.End(&query);
                ctx.Flush();
                let mut done = 0u32;
                while ctx
                    .GetData(
                        &query,
                        Some((&mut done as *mut u32).cast()),
                        std::mem::size_of::<u32>() as u32,
                        0,
                    )
                    .is_err()
                    || done == 0
                {
                    std::hint::spin_loop();
                }
            }
        }
    }
}

fn d3d11_adapter_info(gfx: &Gfx) -> String {
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    let Ok(dxgi) = gfx.d3d.cast::<IDXGIDevice>() else {
        return "unknown".into();
    };
    let Ok(adapter) = (unsafe { dxgi.GetAdapter() }) else {
        return "unknown".into();
    };
    let Ok(desc) = (unsafe { adapter.GetDesc() }) else {
        return "unknown".into();
    };
    let end = desc
        .Description
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(desc.Description.len());
    let name = String::from_utf16_lossy(&desc.Description[..end]);
    format!(
        "{name} (LUID={:#x}:{:#x})",
        desc.AdapterLuid.HighPart, desc.AdapterLuid.LowPart
    )
}

/// Comprehensive backdrop & glass refraction GPU+CPU benchmark matching Rein's narrow mobile-layout UI.
#[test]
#[ignore = "benchmark"]
fn bench_backdrop_perf() {
    use nsh_core::{
        Effects, Filter,
        shader::{Shader, ShaderLayer, ShaderRole, UniformValue},
    };

    let Ok(gfx) = gfx::get() else {
        return;
    };
    // Keep one surface alive across sub-benchmarks so dropping a sub-scene's Surface
    // does not trigger `gfx::release_thread_resources()` and invalidate `gfx` / `back`.
    let _keep_gfx = Surface::new(Default::default());
    eprintln!("=== Rein Backdrop & Glass Refraction Benchmark ===");
    eprintln!("D3D11 adapter: {}", d3d11_adapter_info(&gfx));

    let scale: f32 = std::env::var("NSH_BENCH_SCALE")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(2.0);
    let frames: usize = std::env::var("NSH_BENCH_FRAMES")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(60);
    let win = (390.0f32, 844.0f32);
    let px = (
        (win.0 * scale).round() as u32,
        (win.1 * scale).round() as u32,
    );
    eprintln!("Viewport: {}x{} DIP @ {}x = {}x{} px ({frames} frames)", win.0, win.1, scale, px.0, px.1);

    let engine = crate::text::DWriteTextEngine::new(crate::text::ui_family());

    // Helper: build scrolling scene with 14 cards + 6 floating chrome surfaces
    let build_scene = |mode: &str, divisor: u32, panel_blur: bool| -> (Rc<Surface>, NshView, Vec<NshView>) {
        let surface = Surface::new(Default::default());
        surface.resized(px, scale);
        let root_bg = view(Some(&surface.root), 2, ViewKind::View, rect(0.0, 0.0, win.0, win.1));
        root_bg.state_mut().style.background_color = Color::rgba(234, 243, 255, 255);

        let list = view(Some(&root_bg), 3, ViewKind::View, rect(0.0, 0.0, win.0, win.1));
        let mut nid = 100u32;
        let accents = [
            Color::rgba(0, 120, 240, 255),
            Color::rgba(38, 191, 77, 255),
            Color::rgba(255, 141, 40, 255),
            Color::rgba(168, 85, 247, 255),
        ];
        for i in 0..14 {
            let y = 50.0 + i as f32 * 64.0;
            let card = view(Some(&list), nid, ViewKind::View, rect(16.0, y, win.0 - 32.0, 56.0));
            nid += 1;
            {
                let mut s = card.state_mut();
                s.style.background_color = if panel_blur {
                    Color::rgba(248, 248, 248, 184)
                } else {
                    Color::rgba(255, 255, 255, 232)
                };
                s.style.border_radius = Points(16.0);
                if panel_blur {
                    let r = (18.0 / divisor as f32).round().max(2.0);
                    s.style.effects = Some(Arc::new(Effects {
                        backdrop_filters: vec![Filter::Saturate(1.8), Filter::Blur(Points(r))],
                        ..Default::default()
                    }));
                }
            }
            let badge = view(Some(&card), nid, ViewKind::View, rect(12.0, 12.0, 32.0, 32.0));
            nid += 1;
            {
                let mut bs = badge.state_mut();
                bs.style.border_radius = Points(10.0);
                bs.style.background_color = accents[i % accents.len()];
            }
            let (text, layout, measured) = laid_out(
                &engine,
                &format!("日程卡片 #{i:02} · 写架构方案与性能基准"),
                14.0,
                Color::rgba(20, 20, 24, 255),
            );
            let tv = view(
                Some(&card),
                nid,
                ViewKind::Text,
                rect(54.0, 16.0, measured.width.0, measured.height.0),
            );
            nid += 1;
            crate::text::set(&tv, &text, &layout, Bounds::new(Point::default(), measured));
        }

        // 6 floating glass chrome elements (matching Toolbar + AiDock + TabBar)
        let specs: &[(f32, f32, f32, f32, f32, f32, f32)] = &[
            // (x, y, w, h, corner_r, base_blur, refract)
            (16.0, 8.0, 38.0, 38.0, 19.0, 20.0, 7.0),
            (62.0, 8.0, 160.0, 38.0, 19.0, 24.0, 9.0),
            (336.0, 8.0, 38.0, 38.0, 19.0, 20.0, 7.0),
            (16.0, 694.0, 358.0, 62.0, 31.0, 24.0, 9.0),
            (16.0, 766.0, 288.0, 62.0, 31.0, 24.0, 9.0),
            (312.0, 766.0, 62.0, 62.0, 31.0, 20.0, 7.0),
        ];

        let wgsl_src = include_str!("../../../../../src/lib/glassShader.ts");
        let wgsl_start = wgsl_src.find("struct Uniforms {").expect("WGSL start");
        let wgsl_end = wgsl_src[wgsl_start..].find("`;").expect("WGSL end") + wgsl_start;
        let wgsl = &wgsl_src[wgsl_start..wgsl_end];
        let compiled = if mode.starts_with("high") {
            Some(Shader::compile(wgsl).expect("compile glass WGSL"))
        } else {
            None
        };

        let mut shader_views = Vec::new();
        for &(x, y, w, h, cr, base_blur, refract) in specs {
            let v = if compiled.is_some() {
                let id = nid;
                nid += 1;
                surface.mounter.borrow_mut().apply(
                    &surface,
                    &nsh_core::MountItem::Create {
                        id,
                        kind: ViewKind::View,
                    },
                );
                let v = surface.view(id).expect("mounted view");
                v.insert_before(&root_bg, None);
                v.state_mut().frame = rect(x, y, w, h);
                v
            } else {
                let v = view(Some(&root_bg), nid, ViewKind::View, rect(x, y, w, h));
                nid += 1;
                v
            };
            {
                let mut s = v.state_mut();
                s.style.border_radius = Points(cr);
                match mode {
                    "low" => {
                        s.style.background_color = Color::rgba(244, 245, 247, 255);
                    }
                    "medium" => {
                        let r = (base_blur / divisor as f32).round().max(2.0);
                        s.style.background_color = Color::rgba(248, 248, 248, 184);
                        s.style.effects = Some(Arc::new(Effects {
                            backdrop_filters: vec![Filter::Saturate(1.8), Filter::Blur(Points(r))],
                            ..Default::default()
                        }));
                    }
                    "high_effect" | "high_fill" => {
                        s.style.background_color = Color::TRANSPARENT;
                    }
                    _ => {}
                }
            }
            if let Some(shader) = &compiled {
                let taps = match divisor {
                    1 => 12.0,
                    2 => 8.0,
                    _ => 5.0,
                };
                let render_scale = match divisor {
                    1 => 1.0f32,
                    2 => 0.5f32,
                    _ => 0.35f32,
                };
                let raw_blur = (base_blur / divisor as f32).round().max(2.0);
                let blur = (raw_blur * 0.42).round().clamp(2.0, 10.0);
                let aberration = 0.1f32;
                let max_off = ((blur + refract) * (1.0 + aberration) + 2.0).ceil();
                let values: Vec<(Arc<str>, UniformValue)> = vec![
                    ("tint".into(), UniformValue::Color(Color::rgba(248, 248, 248, 107))),
                    ("solid".into(), UniformValue::Color(Color::rgba(244, 245, 247, 255))),
                    ("press".into(), UniformValue::Color(Color::rgba(120, 120, 128, 41))),
                    ("rimTop".into(), UniformValue::Color(Color::rgba(255, 255, 255, 184))),
                    ("rimBottom".into(), UniformValue::Color(Color::rgba(0, 0, 0, 26))),
                    ("sheen".into(), UniformValue::Color(Color::rgba(255, 255, 255, 148))),
                    ("radius".into(), UniformValue::Number(cr)),
                    ("blur".into(), UniformValue::Number(blur)),
                    ("refract".into(), UniformValue::Number(refract)),
                    ("aberration".into(), UniformValue::Number(aberration)),
                    ("taps".into(), UniformValue::Number(taps)),
                    ("pressAmount".into(), UniformValue::Number(0.0)),
                    ("dark".into(), UniformValue::Number(0.0)),
                ];
                let mut layer = ShaderLayer::new(shader.clone(), &values, &mut Vec::new());
                if mode == "high_effect" {
                    layer = layer.with_role(ShaderRole::Effect).with_overflow(Points(max_off));
                } else {
                    layer = layer
                        .with_role(ShaderRole::Fill)
                        .with_render_scale(render_scale);
                }
                crate::shader::set(&surface, &v, Some(Arc::new(layer)));
                shader_views.push(v);
            }
        }
        (surface, list, shader_views)
    };

    let back = opaque_bitmap(&gfx, px);

    let run_bench = |label: &str, mode: &str, divisor: u32, panel_blur: bool| {
        let (surface, list, shader_views) = build_scene(mode, divisor, panel_blur);
        if !shader_views.is_empty() {
            assert!(surface.wait_for_shader_renderer(), "GPU shader renderer required");
            let renderer = surface.shader_renderer().expect("renderer");
            for sv in &shader_views {
                crate::shader::attach_renderer_for_test(&surface, sv, &renderer);
            }
            // Warmup pipeline compilation and shader surfaces
            draw_into(&surface, &gfx, &back, scale, false, None, None, None).unwrap();
            for sv in &shader_views {
                crate::shader::render_now_for_test(sv, scale);
            }
            renderer.wait_for_pipelines(std::time::Duration::from_secs(5));
            let mut last_serial = 0u64;
            for i in 0..10 {
                list.state_mut().shift.1 = -((i as f32 * 5.0) % 120.0);
                crate::shader::reveal();
                draw_into(&surface, &gfx, &back, scale, false, None, None, None).unwrap();
                for sv in &shader_views {
                    let (_, s, _, _) = crate::shader::render_now_for_test(sv, scale);
                    last_serial = last_serial.max(s);
                }
                gpu_finish(&gfx);
            }
            assert!(
                last_serial > 0,
                "[{label}] shader never produced a frame! benchmark invalid"
            );
            let using_shared = shader_views
                .first()
                .is_some_and(crate::shader::uses_shared_surface_for_test);
            let using_shared_in = shader_views
                .first()
                .is_some_and(crate::shader::uses_shared_input_for_test);
            eprintln!(
                "  [{label}] shared_out={using_shared}, shared_in={using_shared_in} (warmup serial={last_serial})"
            );
        } else {
            for _ in 0..5 {
                draw_into(&surface, &gfx, &back, scale, false, None, None, None).unwrap();
                gpu_finish(&gfx);
            }
        }

        let mut times = Vec::with_capacity(frames);
        let mut draw_times = Vec::with_capacity(frames);
        let mut shader_times = Vec::with_capacity(frames);
        let mut produced = 0u64;
        let mut max_serial = 0u64;
        for f in 0..frames {
            // Scroll content every frame so backdrop genuinely changes every frame
            list.state_mut().shift.1 = -(((f + 10) as f32 * 3.0) % 120.0);
            let t = Instant::now();
            crate::shader::reveal();
            draw_into(&surface, &gfx, &back, scale, false, None, None, None).unwrap();
            let after_draw = t.elapsed().as_secs_f64() * 1000.0;
            if !shader_views.is_empty() {
                for sv in &shader_views {
                    let (fresh, s, _, _) = crate::shader::render_now_for_test(sv, scale);
                    if fresh {
                        produced += 1;
                    }
                    max_serial = max_serial.max(s);
                }
            }
            let after_shader = t.elapsed().as_secs_f64() * 1000.0 - after_draw;
            gpu_finish(&gfx);
            let total = t.elapsed().as_secs_f64() * 1000.0;
            draw_times.push(after_draw);
            shader_times.push(after_shader);
            times.push(total);
        }
        report(label, &mut times);
        if !shader_views.is_empty() {
            let draw_mean = draw_times.iter().sum::<f64>() / draw_times.len() as f64;
            let sh_mean = shader_times.iter().sum::<f64>() / shader_times.len() as f64;
            eprintln!(
                "    breakdown: draw_into(incl take_backdrop)={draw_mean:.3} ms, wgpu_render={sh_mean:.3} ms, collected={produced}, max_serial={max_serial}"
            );
        }
        if let Ok(dir) = std::env::var("NSH_CAPTURE_DIR") {
            let slug = label
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect::<String>();
            std::fs::create_dir_all(&dir).unwrap();
            let bgra = self::pixels(&gfx, &back, px);
            let mut rgba = bgra;
            for p in rgba.as_chunks_mut::<4>().0 {
                p.swap(0, 2);
                p[3] = 255;
            }
            let path = format!("{dir}/glass_{slug}.png");
            image::save_buffer(&path, &rgba, px.0, px.1, image::ExtendedColorType::Rgba8).unwrap();
            eprintln!("    saved visual capture: {path}");
        }
    };

    run_bench("low (opaque, 6 floating)", "low", 1, false);
    run_bench("medium (6 floating, 1x)", "medium", 1, false);
    run_bench("medium (6 floating, 2x)", "medium", 2, false);
    run_bench("medium (6 floating, 4x)", "medium", 4, false);
    run_bench("medium (6 floating + 14 panel cards, 1x)", "medium", 1, true);
    run_bench("high (Shader Fill+renderScale 6 floating, 1x)", "high_fill", 1, false);
    run_bench("high (Shader Fill+renderScale 6 floating, 2x)", "high_fill", 2, false);
    run_bench("high (Shader Fill+renderScale 6 floating, 4x)", "high_fill", 4, false);
    run_bench("high (legacy ShaderEffect 6 floating, 1x)", "high_effect", 1, false);

    // Desktop Wide 1280×800 @ 1.5x = 1920×1200 px (Rail backdrop + 6 floating glass)
    let wide_win = (1280.0f32, 800.0f32);
    let wide_scale = 1.5f32;
    let wide_px = (
        (wide_win.0 * wide_scale).round() as u32,
        (wide_win.1 * wide_scale).round() as u32,
    );
    let wide_back = opaque_bitmap(&gfx, wide_px);
    eprintln!(
        "\nDesktop Wide Viewport: {}x{} DIP @ {}x = {}x{} px ({frames} frames)",
        wide_win.0, wide_win.1, wide_scale, wide_px.0, wide_px.1
    );
    let wgsl_src = include_str!("../../../../../src/lib/glassShader.ts");
    let wgsl_start = wgsl_src.find("struct Uniforms {").expect("WGSL start");
    let wgsl_end = wgsl_src[wgsl_start..].find("`;").expect("WGSL end") + wgsl_start;
    let wide_compiled = Shader::compile(&wgsl_src[wgsl_start..wgsl_end]).expect("compile WGSL");
    for (wlabel, wmode, wdiv) in [
        ("wide medium (Rail + 6 floating, 1x)", "medium", 1u32),
        ("wide high (Rail + 6 Shader Fill, 1x)", "high_fill", 1u32),
        ("wide high (Rail + 6 Shader Fill, 2x)", "high_fill", 2u32),
    ] {
        let surface = Surface::new(Default::default());
        surface.resized(wide_px, wide_scale);
        let root_bg = view(
            Some(&surface.root),
            2,
            ViewKind::View,
            rect(0.0, 0.0, wide_win.0, wide_win.1),
        );
        root_bg.state_mut().style.background_color = Color::rgba(234, 243, 255, 255);
        let list = view(
            Some(&root_bg),
            3,
            ViewKind::View,
            rect(240.0, 0.0, wide_win.0 - 240.0, wide_win.1),
        );
        let mut nid = 100u32;
        for i in 0..16 {
            let card = view(
                Some(&list),
                nid,
                ViewKind::View,
                rect(24.0, 40.0 + i as f32 * 56.0, 480.0, 48.0),
            );
            nid += 1;
            card.state_mut().style.border_radius = Points(14.0);
            card.state_mut().style.background_color = Color::rgba(255, 255, 255, 232);
        }
        // Left Rail with backdropFilter (matches Rail.tsx)
        let rail = view(
            Some(&root_bg),
            nid,
            ViewKind::View,
            rect(0.0, 0.0, 224.0, wide_win.1),
        );
        nid += 1;
        {
            let mut rs = rail.state_mut();
            rs.style.background_color = Color::rgba(248, 248, 248, 184);
            let r = (20.0 / wdiv as f32).round().max(2.0);
            rs.style.effects = Some(Arc::new(Effects {
                backdrop_filters: vec![Filter::Saturate(1.8), Filter::Blur(Points(r))],
                ..Default::default()
            }));
        }
        let wide_specs: &[(f32, f32, f32, f32, f32, f32, f32)] = &[
            (256.0, 12.0, 38.0, 38.0, 19.0, 20.0, 7.0),
            (304.0, 12.0, 200.0, 38.0, 19.0, 24.0, 9.0),
            (1224.0, 12.0, 38.0, 38.0, 19.0, 20.0, 7.0),
            (256.0, 720.0, 520.0, 62.0, 31.0, 24.0, 9.0),
            (800.0, 720.0, 380.0, 62.0, 31.0, 24.0, 9.0),
            (1196.0, 720.0, 62.0, 62.0, 31.0, 20.0, 7.0),
        ];
        let mut sviews = Vec::new();
        for &(x, y, w, h, cr, base_blur, refract) in wide_specs {
            let v = if wmode == "high_fill" {
                let id = nid;
                nid += 1;
                surface.mounter.borrow_mut().apply(
                    &surface,
                    &nsh_core::MountItem::Create {
                        id,
                        kind: ViewKind::View,
                    },
                );
                let v = surface.view(id).expect("mounted view");
                v.insert_before(&root_bg, None);
                v.state_mut().frame = rect(x, y, w, h);
                v
            } else {
                let v = view(Some(&root_bg), nid, ViewKind::View, rect(x, y, w, h));
                nid += 1;
                v
            };
            {
                let mut s = v.state_mut();
                s.style.border_radius = Points(cr);
                if wmode == "medium" {
                    let r = (base_blur / wdiv as f32).round().max(2.0);
                    s.style.background_color = Color::rgba(248, 248, 248, 184);
                    s.style.effects = Some(Arc::new(Effects {
                        backdrop_filters: vec![Filter::Saturate(1.8), Filter::Blur(Points(r))],
                        ..Default::default()
                    }));
                } else {
                    s.style.background_color = Color::TRANSPARENT;
                }
            }
            if wmode == "high_fill" {
                let taps = match wdiv {
                    1 => 12.0,
                    2 => 8.0,
                    _ => 5.0,
                };
                let rs = match wdiv {
                    1 => 1.0f32,
                    2 => 0.5f32,
                    _ => 0.35f32,
                };
                let raw_blur = (base_blur / wdiv as f32).round().max(2.0);
                let blur = (raw_blur * 0.42).round().clamp(2.0, 10.0);
                let values: Vec<(Arc<str>, UniformValue)> = vec![
                    ("tint".into(), UniformValue::Color(Color::rgba(248, 248, 248, 107))),
                    ("solid".into(), UniformValue::Color(Color::rgba(244, 245, 247, 255))),
                    ("press".into(), UniformValue::Color(Color::rgba(120, 120, 128, 41))),
                    ("rimTop".into(), UniformValue::Color(Color::rgba(255, 255, 255, 184))),
                    ("rimBottom".into(), UniformValue::Color(Color::rgba(0, 0, 0, 26))),
                    ("sheen".into(), UniformValue::Color(Color::rgba(255, 255, 255, 148))),
                    ("radius".into(), UniformValue::Number(cr)),
                    ("blur".into(), UniformValue::Number(blur)),
                    ("refract".into(), UniformValue::Number(refract)),
                    ("aberration".into(), UniformValue::Number(0.1)),
                    ("taps".into(), UniformValue::Number(taps)),
                    ("pressAmount".into(), UniformValue::Number(0.0)),
                    ("dark".into(), UniformValue::Number(0.0)),
                ];
                let layer = ShaderLayer::new(wide_compiled.clone(), &values, &mut Vec::new())
                    .with_role(ShaderRole::Fill)
                    .with_render_scale(rs);
                crate::shader::set(&surface, &v, Some(Arc::new(layer)));
                sviews.push(v);
            }
        }
        if !sviews.is_empty() {
            assert!(surface.wait_for_shader_renderer());
            let renderer = surface.shader_renderer().expect("renderer");
            for sv in &sviews {
                crate::shader::attach_renderer_for_test(&surface, sv, &renderer);
            }
            draw_into(&surface, &gfx, &wide_back, wide_scale, false, None, None, None).unwrap();
            for sv in &sviews {
                crate::shader::render_now_for_test(sv, wide_scale);
            }
            renderer.wait_for_pipelines(std::time::Duration::from_secs(5));
            for i in 0..8 {
                list.state_mut().shift.1 = -((i as f32 * 5.0) % 120.0);
                crate::shader::reveal();
                draw_into(&surface, &gfx, &wide_back, wide_scale, false, None, None, None).unwrap();
                for sv in &sviews {
                    crate::shader::render_now_for_test(sv, wide_scale);
                }
                gpu_finish(&gfx);
            }
        } else {
            for _ in 0..5 {
                draw_into(&surface, &gfx, &wide_back, wide_scale, false, None, None, None).unwrap();
                gpu_finish(&gfx);
            }
        }
        let mut times = Vec::with_capacity(frames);
        for f in 0..frames {
            list.state_mut().shift.1 = -(((f + 10) as f32 * 3.0) % 120.0);
            let t = Instant::now();
            crate::shader::reveal();
            draw_into(&surface, &gfx, &wide_back, wide_scale, false, None, None, None).unwrap();
            for sv in &sviews {
                crate::shader::render_now_for_test(sv, wide_scale);
            }
            gpu_finish(&gfx);
            times.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        report(wlabel, &mut times);
    }
}
