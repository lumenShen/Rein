//! Shader views: the layer [`MountItem::Shader`](nsh_core::MountItem)
//! mounts on a view, rendered by `nsh_engine::shader` on the UI thread next to the
//! animator and shown by `Box.java` as a bitmap under the view's children,
//! clipped to its rounded box as a background is.
//!
//! The layer stays here, by view id: `encode.rs` only tells Java which views
//! show a shader (`SHADER`), and Java reports their size in pixels
//! (`Native.shaderSize`). The GPU device is opened the first time a shader
//! is mounted on the `NshView` and kept across app loads. The animated slots
//! are written from the animation graph whenever its outputs are read
//! ([`crate::animation::UiAnimation::outputs`]), which also keeps the
//! `Choreographer` ticking while a shader view has a frame to render or
//! collect ([`ShaderView::wants_frame`]); each tick renders them, and a frame
//! that comes back crosses to Java once (`NshView.shaderFrame`), which copies
//! it into the view's bitmap. Before rendering, a tick asks Java once which
//! of the views with a frame due can be seen (`NshView.shadersInSight`): one
//! out of sight (a page under another, scrolled out of its scroll view)
//! renders nothing, and the ticks go on until it shows again.
//!
//! Effects, transitions and shaders reading what is behind them take
//! pictures Java makes (`Pictures.java`: the children, the backdrop, the
//! window, rendered by a `HardwareRenderer` into an `ImageReader`) and hands
//! over with `Native.shaderInput`. Java takes the children's and the
//! surface's only after they changed (`Box.java`'s `stale`), so they go to
//! the GPU as they come; a backdrop is taken before every window frame, and
//! one equal to the last is dropped ([`compared`]). Each frame says whether
//! it replaces the view's children (an effect always, a transition while it
//! runs): Java then draws the frame where the children were.
//!
//! A page's or a dialog's `transitionShader`
//! ([`MountItem::NavShader`](nsh_core::MountItem)) runs under the id of the
//! stack or the dialog it plays in (`Native.navTransition`), over its lower
//! side (`from`) and its upper side (`to`), each pictured once when it
//! starts: the view's transition clock moves `nsh.progress` from 0 to 1 as a
//! page or a dialog comes, from 1 to 0 as it goes
//! ([`ShaderView::start_transition_backwards`]). Java hears of it when a
//! frame comes back, which replaces what it covers, and once when its clock
//! ends, with a frame that does not: until the first frame comes back, what
//! it covers shows as it is, and a change no frame came back for by then
//! takes its own motion (`NavTransition.java`). A change that starts while
//! one runs ends that one first (`Native.navTransitionEnd`); when the user
//! asks for less motion none runs ([`through_shader`]).
//!
//! Without a device (`Renderer::new` is `None`) shader views show their
//! background and children: an effect gets no frames, a transition starts
//! no run, and a page or a dialog comes and goes with its own animation.

use std::{
    hash::{Hash, Hasher},
    sync::Arc,
    time::{Duration, Instant},
};

use jni::{
    objects::{JObject, JValue},
    signature::{Primitive, ReturnType},
};
use nsh_core::{
    NavShader,
    geometry::{Points, size},
    shader::{ShaderInput, ShaderLayer},
};
use nsh_engine::shader::{Frame, PixelFormat, Renderer, ShaderView};
use rustc_hash::FxHashMap;

use crate::java::{java, with_env};

/// The shader views of one `NshView` and the GPU device they render with.
#[derive(Default)]
pub(crate) struct Shaders {
    /// Opened the first time a shader is mounted (`Some(None)`: there is
    /// no device, and shader views show nothing of their own).
    renderer: Option<Option<Renderer>>,
    views: FxHashMap<u32, ShaderView>,
    /// The `TextureView` windows fill shaders present to, by view id
    /// ([`Shaders::set_window`]); after `views`, whose surfaces go first.
    windows: FxHashMap<u32, NativeWindow>,
    /// What Java was last told of each view: whether frames replace the
    /// children, and the hash of its last backdrop ([`compared`]).
    told: FxHashMap<u32, (bool, u64)>,
    /// The pages' and dialogs' `transitionShader`s, by page or dialog id.
    nav: FxHashMap<u32, NavShader>,
    /// The running page and dialog transitions (by stack or dialog id),
    /// whose views are dropped once they end.
    navs: FxHashMap<u32, NavRun>,
    /// The engine was told there is no device ([`Shaders::take_unavailable`]).
    told_unavailable: bool,
    /// The views asked about each frame ([`out_of_sight`]), kept for the
    /// allocation.
    asked: Vec<i32>,
    /// Reusable scratch buffer for 2×2 SWAR downsampling of downscaled backdrop
    /// shader inputs (zero per-frame heap allocation on the Android UI thread).
    backdrop_scratch: Vec<u8>,
}

/// A page or a dialog coming or going: when its view's transition clock
/// started, and for how long it runs.
struct NavRun {
    start: Instant,
    duration: Duration,
}

impl NavRun {
    /// Whether it ran its course at `now`.
    fn ended(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.start) >= self.duration
    }
}

/// Whether a page or a dialog with a `transitionShader` comes or goes
/// through it: not when the user asks for less motion, where it takes its
/// own animation as the system's animator scale makes it (none at once).
pub(crate) fn through_shader(has_shader: bool, reduce_motion: bool) -> bool {
    has_shader && !reduce_motion
}

/// Whether `len` bytes hold `height` rows of `width` RGBA pixels `stride`
/// bytes apart. The last row needs only its pixels, as the engine's own
/// check takes it: an `ImageReader`'s plane leaves the padding of its last
/// row out, so pictures of widths whose rows are padded fit.
pub(crate) fn picture_fits(len: usize, width: u32, height: u32, stride: u32) -> bool {
    let row = u64::from(width) * 4;
    width > 0
        && height > 0
        && u64::from(stride) >= row
        && len as u64 >= u64::from(stride) * u64::from(height - 1) + row
}

/// Whether a picture of `input` is compared with the last one before it
/// goes to the GPU. A backdrop is pictured before every window frame, so
/// one that did not change is dropped; the others come only after what
/// they show changed, and a pass over each of them would be for nothing.
fn compared(input: ShaderInput) -> bool {
    input == ShaderInput::Backdrop
}

/// Fast strided 64-bit word hash for Android backdrop change detection.
/// Reads every 4th row / 16-byte stride (plus the last pixel) to cut UI-thread
/// CPU cost by ~16–30× on 3× DPR screens while still detecting scroll/content changes.
fn fast_backdrop_hash(pixels: &[u8], w: u32, h: u32, stride: u32) -> u64 {
    let mut hasher = rustc_hash::FxHasher::default();
    (w, h, stride).hash(&mut hasher);
    if !picture_fits(pixels.len(), w, h, stride) {
        pixels.len().hash(&mut hasher);
        return hasher.finish() | 1;
    }
    let row_bytes = (w as usize) * 4;
    let stride_usize = stride as usize;
    let step_y = if h >= 32 { 4 } else { 1 };
    let step_x = if row_bytes >= 64 { 16 } else { 4 };
    let mut y = 0usize;
    while y < h as usize {
        let row_start = y * stride_usize;
        let row = &pixels[row_start..row_start + row_bytes];
        let mut x = 0usize;
        while x + 8 <= row_bytes {
            let word = u64::from_ne_bytes(row[x..x + 8].try_into().unwrap());
            word.hash(&mut hasher);
            x += step_x;
        }
        if row_bytes >= 4 {
            let tail = u32::from_ne_bytes(row[row_bytes - 4..row_bytes].try_into().unwrap());
            tail.hash(&mut hasher);
        }
        y += step_y;
    }
    // Always include the bottom-right corner pixel to catch single-edge updates.
    let last_start = (h as usize - 1) * stride_usize + row_bytes - 4;
    let last = u32::from_ne_bytes(pixels[last_start..last_start + 4].try_into().unwrap());
    last.hash(&mut hasher);
    hasher.finish() | 1
}

/// Branchless SWAR average of two packed RGBA8888 `u32` pixels (overflow-free).
#[inline(always)]
fn swar_avg2(a: u32, b: u32) -> u32 {
    (((a ^ b) >> 1) & 0x7f7f_7f7f) + (a & b)
}

/// Downsamples an RGBA8888 backdrop buffer by 2×2 into `dst` using branchless SWAR,
/// cutting GPU upload bandwidth and mobile texture-cache footprint by 4× while
/// pre-filtering high-frequency text for blur/refraction shaders.
fn downsample_2x2_rgba(pixels: &[u8], w: u32, h: u32, stride: u32, dst: &mut Vec<u8>) -> (u32, u32) {
    let dw = (w / 2).max(1);
    let dh = (h / 2).max(1);
    let out_len = (dw as usize) * (dh as usize) * 4;
    dst.clear();
    dst.resize(out_len, 0);
    let stride_usize = stride as usize;
    let dst_row_bytes = (dw as usize) * 4;
    for y in 0..dh as usize {
        let r0 = (2 * y) * stride_usize;
        let r1 = (2 * y + 1) * stride_usize;
        let out_row = &mut dst[y * dst_row_bytes..(y + 1) * dst_row_bytes];
        for x in 0..dw as usize {
            let sx = x * 8;
            let p00 = u32::from_ne_bytes(pixels[r0 + sx..r0 + sx + 4].try_into().unwrap());
            let p01 = u32::from_ne_bytes(pixels[r0 + sx + 4..r0 + sx + 8].try_into().unwrap());
            let p10 = u32::from_ne_bytes(pixels[r1 + sx..r1 + sx + 4].try_into().unwrap());
            let p11 = u32::from_ne_bytes(pixels[r1 + sx + 4..r1 + sx + 8].try_into().unwrap());
            let avg = swar_avg2(swar_avg2(p00, p01), swar_avg2(p10, p11));
            out_row[x * 4..x * 4 + 4].copy_from_slice(&avg.to_ne_bytes());
        }
    }
    (dw, dh)
}

/// Marker comments `src/lib/glassCapture.ts` / `GlassSurface` add to a shader's
/// WGSL on Android narrow screens (see `docs/performance.md` §17).
///
/// Reading the backdrop makes Java take a picture of what is behind the view
/// before every window frame (`Pictures.java`, `HardwareRenderer.syncAndDraw`
/// + `ImageReader` + CPU read-back), one picture per shader view. A screen of
/// floating glass has 6–10 of them, so each frame waited on 6–10 GPU
/// round-trips and read the same content back that often: 27–39 ms of
/// UI-thread time for 4–7 ms of GPU work.
///
/// A *provider* is one transparent shader view per screen region that keeps
/// reading the backdrop (Java takes its picture once). *Consumers* are the
/// chrome glass views whose backdrop Java is told not to picture (`encode.rs`
/// removes the `Backdrop` bit from their input mask); the provider's picture
/// serves them all: [`Shaders::provide_backdrop`] cuts each consumer's
/// rectangle out of it and feeds it through the same hash / 2×2 downsample /
/// upload as [`Shaders::input`]. One picture per provider per frame instead of
/// one per glass surface; the shaders and their quality are unchanged.
const CAPTURE_PROVIDER_MARK: &str = "nsh:capture-provider";
const CAPTURE_CONSUMER_MARK: &str = "nsh:capture-consumer";

fn reads_backdrop(layer: &ShaderLayer) -> bool {
    layer
        .shader
        .inputs()
        .iter()
        .any(|input| input == ShaderInput::Backdrop)
}

/// Extracts the optional `:group` scope following `marker` on the same line:
/// - `// nsh:capture-provider` -> `Some("")` (default shell group)
/// - `// nsh:capture-provider:exercise-library` -> `Some("exercise-library")`
/// - marker absent -> `None`
fn extract_capture_group<'a>(source: &'a str, marker: &str) -> Option<&'a str> {
    let idx = source.find(marker)?;
    let rest = &source[idx + marker.len()..];
    let line = rest.split(['\r', '\n']).next().unwrap_or("");
    if let Some(after_colon) = line.strip_prefix(':') {
        Some(after_colon.split_whitespace().next().unwrap_or(""))
    } else {
        Some("")
    }
}

pub(crate) fn capture_provider_group(layer: &ShaderLayer) -> Option<&str> {
    reads_backdrop(layer)
        .then(|| extract_capture_group(layer.shader.source(), CAPTURE_PROVIDER_MARK))
        .flatten()
}

pub(crate) fn capture_consumer_group(layer: &ShaderLayer) -> Option<&str> {
    reads_backdrop(layer)
        .then(|| extract_capture_group(layer.shader.source(), CAPTURE_CONSUMER_MARK))
        .flatten()
}

pub(crate) fn is_capture_provider(layer: &ShaderLayer) -> bool {
    capture_provider_group(layer).is_some()
}

pub(crate) fn is_capture_consumer(layer: &ShaderLayer) -> bool {
    capture_consumer_group(layer).is_some()
}

/// Whether Java should capture this shader's backdrop directly at `layer.render_scale`
/// (skipping full-res 1.0x capture and Rust's CPU 2x2 downsample):
/// applies to capture providers AND standalone downscaled backdrop-only shaders
/// (every `GlassSurface` on Android high tier, which samples backdrop by normalized UV).
pub(crate) fn uses_scaled_backdrop_capture(layer: &ShaderLayer) -> bool {
    !is_capture_consumer(layer)
        && reads_backdrop(layer)
        && layer
            .shader
            .inputs()
            .iter()
            .all(|input| input == ShaderInput::Backdrop)
        && layer.render_scale < 0.999
}

/// [`fast_backdrop_hash`] over a rectangle inside a larger picture.
fn fast_backdrop_hash_rect(
    pixels: &[u8],
    stride: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
) -> u64 {
    let mut hasher = rustc_hash::FxHasher::default();
    (w, h, stride, x, y).hash(&mut hasher);
    let row_bytes = (w as usize) * 4;
    let stride_usize = stride as usize;
    let x0 = x as usize * 4;
    let step_y = if h >= 32 { 4 } else { 1 };
    let step_x = if row_bytes >= 64 { 16 } else { 4 };
    let mut yy = 0usize;
    while yy < h as usize {
        let row_start = (y as usize + yy) * stride_usize + x0;
        let row = &pixels[row_start..row_start + row_bytes];
        let mut xx = 0usize;
        while xx + 8 <= row_bytes {
            let word = u64::from_ne_bytes(row[xx..xx + 8].try_into().unwrap());
            word.hash(&mut hasher);
            xx += step_x;
        }
        if row_bytes >= 4 {
            let tail = u32::from_ne_bytes(row[row_bytes - 4..row_bytes].try_into().unwrap());
            tail.hash(&mut hasher);
        }
        yy += step_y;
    }
    // Always include the bottom-right corner pixel to catch single-edge updates.
    let last_start = (y as usize + h as usize - 1) * stride_usize + x0 + row_bytes - 4;
    let last = u32::from_ne_bytes(pixels[last_start..last_start + 4].try_into().unwrap());
    last.hash(&mut hasher);
    hasher.finish() | 1
}

/// Copies a rectangle out of a larger picture into a tight buffer.
fn copy_rect(pixels: &[u8], stride: u32, x: u32, y: u32, w: u32, h: u32, dst: &mut Vec<u8>) {
    let row_bytes = (w as usize) * 4;
    let stride_usize = stride as usize;
    dst.clear();
    dst.resize(row_bytes * h as usize, 0);
    for row in 0..h as usize {
        let src = (y as usize + row) * stride_usize + x as usize * 4;
        dst[row * row_bytes..(row + 1) * row_bytes].copy_from_slice(&pixels[src..src + row_bytes]);
    }
}

/// [`downsample_2x2_rgba`] over a rectangle inside a larger picture.
fn downsample_2x2_rect(
    pixels: &[u8],
    stride: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    dst: &mut Vec<u8>,
) -> (u32, u32) {
    let dw = (w / 2).max(1);
    let dh = (h / 2).max(1);
    let stride_usize = stride as usize;
    let x0 = x as usize * 4;
    let dst_row_bytes = (dw as usize) * 4;
    dst.clear();
    dst.resize(dst_row_bytes * dh as usize, 0);
    for yy in 0..dh as usize {
        let r0 = (y as usize + 2 * yy) * stride_usize + x0;
        let r1 = (y as usize + 2 * yy + 1) * stride_usize + x0;
        let out_row = &mut dst[yy * dst_row_bytes..(yy + 1) * dst_row_bytes];
        for xx in 0..dw as usize {
            let sx = xx * 8;
            let p00 = u32::from_ne_bytes(pixels[r0 + sx..r0 + sx + 4].try_into().unwrap());
            let p01 = u32::from_ne_bytes(pixels[r0 + sx + 4..r0 + sx + 8].try_into().unwrap());
            let p10 = u32::from_ne_bytes(pixels[r1 + sx..r1 + sx + 4].try_into().unwrap());
            let p11 = u32::from_ne_bytes(pixels[r1 + sx + 4..r1 + sx + 8].try_into().unwrap());
            let avg = swar_avg2(swar_avg2(p00, p01), swar_avg2(p10, p11));
            out_row[xx * 4..xx * 4 + 4].copy_from_slice(&avg.to_ne_bytes());
        }
    }
    (dw, dh)
}

impl Shaders {
    /// Whether view `id` is a shared-backdrop consumer (debug check).
    pub(crate) fn is_consumer(&self, id: u32) -> bool {
        self.views
            .get(&id)
            .and_then(ShaderView::layer)
            .is_some_and(|layer| is_capture_consumer(layer))
    }

    /// Whether view `id` is the transparent capture provider of its window.
    pub(crate) fn is_provider(&self, id: u32) -> bool {
        self.views
            .get(&id)
            .and_then(ShaderView::layer)
            .is_some_and(|layer| is_capture_provider(layer))
    }

    /// A capture provider's backdrop picture arrived: cut out every consumer
    /// view's rectangle and feed it to that view's backdrop input (same hash,
    /// 2×2 downsample and upload as [`Shaders::input`]). One Java capture per
    /// provider per frame serves all consumers painted above it.
    pub(crate) fn provide_backdrop(
        &mut self,
        provider: u32,
        picture: Option<(&[u8], u32, u32, u32)>,
        nsh_view: &JObject<'_>,
        density: f32,
    ) {
        let Some((pixels, w, h, stride)) = picture else {
            return;
        };
        if !picture_fits(pixels.len(), w, h, stride) || density <= 0.0 {
            return;
        }
        let Some((provider_scale, provider_group)) = self
            .views
            .get(&provider)
            .and_then(ShaderView::layer)
            .and_then(|layer| {
                let group = capture_provider_group(layer)?.to_owned();
                Some(((layer.overflow.0 * density).round() as i32, group))
            })
        else {
            return;
        };
        let consumer_ids: Vec<u32> = self
            .views
            .iter()
            .filter(|entry| {
                *entry.0 != provider
                    && entry
                        .1
                        .layer()
                        .and_then(|layer| capture_consumer_group(layer))
                        == Some(provider_group.as_str())
            })
            .map(|entry| *entry.0)
            .collect();
        if consumer_ids.is_empty() {
            return;
        }
        // Fetch provider + every consumer window rect in ONE batched JNI call
        // instead of 6 JNI calls + int[2] allocation per consumer.
        let mut rect_ids = Vec::with_capacity(1 + consumer_ids.len());
        rect_ids.push(provider as i32);
        rect_ids.extend(consumer_ids.iter().map(|&id| id as i32));
        let rects = shader_rects(nsh_view, &rect_ids);
        if rects.len() < 4 {
            return;
        }
        let (provider_x, provider_y, provider_w, provider_h) =
            (rects[0], rects[1], rects[2], rects[3]);
        if provider_w <= 0 || provider_h <= 0 {
            return;
        }
        let origin_x = provider_x - provider_scale;
        let origin_y = provider_y - provider_scale;
        // `picture` was captured at `cap_scale` of physical px (see `encode.rs`).
        let cap_scale = self
            .views
            .get(&provider)
            .and_then(ShaderView::layer)
            .map_or(1.0, |layer| layer.render_scale.clamp(0.05, 1.0));
        // Use the larger of the exact physical provider bounds and the reconstructed
        // scaled picture bounds so full-width consumers on non-multiple-of-4 screen
        // widths are not off-by-1 skipped (`px0..px1` / `py0..py1` still clamp to `w`/`h`).
        let pic_logical_w = i64::from(provider_w + 2 * provider_scale)
            .max((w as f32 / cap_scale).round() as i64);
        let pic_logical_h = i64::from(provider_h + 2 * provider_scale)
            .max((h as f32 / cap_scale).round() as i64);
        let candidates = consumer_ids.len();
        let mut served = 0usize;
        let mut skipped = 0usize;
        let Some(Some(renderer)) = &self.renderer else {
            return;
        };
        for (idx, id) in consumer_ids.into_iter().enumerate() {
            let off = (idx + 1) * 4;
            if off + 3 >= rects.len() {
                skipped += 1;
                continue;
            }
            let (cx, cy, cw, ch) = (rects[off], rects[off + 1], rects[off + 2], rects[off + 3]);
            if cw <= 0 || ch <= 0 {
                skipped += 1;
                continue;
            }
            let Some(view) = self.views.get(&id) else {
                continue;
            };
            let Some(layer) = view.layer() else {
                continue;
            };
            let margin = (layer.overflow.0 * density).round() as i32;
            let rx = cx - margin - origin_x;
            let ry = cy - margin - origin_y;
            let rw = (cw + 2 * margin).max(0) as u32;
            let rh = (ch + 2 * margin).max(0) as u32;
            if rx < 0 || ry < 0 || rw == 0 || rh == 0 {
                skipped += 1;
                continue;
            }
            let (rx, ry) = (rx as u32, ry as u32);
            if i64::from(rx) + i64::from(rw) > pic_logical_w
                || i64::from(ry) + i64::from(rh) > pic_logical_h
            {
                skipped += 1;
                continue;
            }
            // Map the logical rect into the (already downscaled) provider picture.
            let px0 = (((rx as f32) * cap_scale).floor() as i64).clamp(0, w as i64 - 1) as u32;
            let py0 = (((ry as f32) * cap_scale).floor() as i64).clamp(0, h as i64 - 1) as u32;
            let px1 = ((((rx + rw) as f32) * cap_scale).round() as i64).clamp(px0 as i64 + 1, w as i64) as u32;
            let py1 = ((((ry + rh) as f32) * cap_scale).round() as i64).clamp(py0 as i64 + 1, h as i64) as u32;
            let pw = px1 - px0;
            let ph = py1 - py0;
            let hash = fast_backdrop_hash_rect(pixels, stride, px0, py0, pw, ph);
            let told = &mut self.told.entry(id).or_default().1;
            if *told == hash {
                continue;
            }
            *told = hash;
            let Some(view) = self.views.get_mut(&id) else {
                continue;
            };
            // The provider picture is already rendered at `render_scale` on the GPU;
            // copy the sub-rect directly without a second CPU 2x2 downsample.
            copy_rect(pixels, stride, px0, py0, pw, ph, &mut self.backdrop_scratch);
            view.set_input(
                renderer,
                ShaderInput::Backdrop,
                Some((&self.backdrop_scratch, pw, ph, pw * 4)),
            );
            served += 1;
        }
        static PROVIDE_FRAMES: std::sync::atomic::AtomicU32 =
            std::sync::atomic::AtomicU32::new(0);
        let frame = PROVIDE_FRAMES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if frame % 240 == 0 {
            log::warn!(
                "[glass] provider {provider} group={provider_group:?} pic {w}x{h} consumers={candidates} served={served} skipped={skipped}"
            );
        }
    }

    /// Forgets every view (a new app runs), keeping the device. Java drops
    /// the frames they left itself (`NshView.endShaders`).
    pub(crate) fn clear(&mut self) {
        #[cfg(target_os = "android")]
        if !self.windows.is_empty()
            && let Some(Some(renderer)) = &self.renderer
        {
            renderer.flush_submissions();
        }
        self.views.clear();
        self.windows.clear();
        self.told.clear();
        self.nav.clear();
        self.navs.clear();
        self.told_unavailable = false;
    }

    /// `true` once, after the device was looked for and there is none: the
    /// engine is to be told (`shadersAvailable()` turns false).
    pub(crate) fn take_unavailable(&mut self) -> bool {
        let unavailable = matches!(self.renderer, Some(None)) && !self.told_unavailable;
        self.told_unavailable |= unavailable;
        unavailable
    }

    fn renderer(&mut self) -> Option<&Renderer> {
        // Android's ARGB_8888 is R, G, B, A in memory, premultiplied.
        self.renderer
            .get_or_insert_with(|| Renderer::new(PixelFormat::Rgba))
            .as_ref()
    }

    /// Page or dialog `id`'s `transitionShader` (`None`: its animation).
    pub(crate) fn set_nav(&mut self, id: u32, shader: Option<NavShader>) {
        match shader {
            Some(s) => {
                self.nav.insert(id, s);
            }
            None => {
                self.nav.remove(&id);
            }
        }
    }

    /// Picture `input` of view `id`: `height` rows of `width` premultiplied
    /// RGBA pixels, `stride` bytes apart; a backdrop is dropped when it is
    /// the last one ([`compared`]).
    pub(crate) fn input(
        &mut self,
        id: u32,
        input: ShaderInput,
        picture: Option<(&[u8], u32, u32, u32)>,
    ) {
        if !self.views.contains_key(&id) || self.renderer().is_none() {
            return;
        }
        if compared(input) {
            let hash = picture.map_or(0, |(pixels, w, h, stride)| {
                fast_backdrop_hash(pixels, w, h, stride)
            });
            let told = &mut self.told.entry(id).or_default().1;
            if *told == hash {
                return;
            }
            *told = hash;
        }
        if let (Some(Some(renderer)), Some(view)) = (&self.renderer, self.views.get_mut(&id)) {
            if input == ShaderInput::Backdrop
                && let Some((pixels, w, h, stride)) = picture
                && w >= 64
                && h >= 64
                && picture_fits(pixels.len(), w, h, stride)
                && view
                    .layer()
                    .is_some_and(|l| l.render_scale <= 0.65 && !uses_scaled_backdrop_capture(l))
            {
                let (dw, dh) =
                    downsample_2x2_rgba(pixels, w, h, stride, &mut self.backdrop_scratch);
                view.set_input(
                    renderer,
                    input,
                    Some((&self.backdrop_scratch, dw, dh, dw * 4)),
                );
            } else {
                view.set_input(renderer, input, picture);
            }
        }
    }

    /// View `id`'s transition starts (its `from` picture came first);
    /// whether it runs. Without a device none does: its children show as
    /// they are.
    pub(crate) fn start_transition(&mut self, id: u32, duration: Duration) -> bool {
        if self.renderer().is_none() {
            return false;
        }
        let Some(view) = self.views.get_mut(&id).filter(|v| v.layer().is_some()) else {
            return false;
        };
        view.start_transition(duration, Instant::now());
        view.has_transition()
    }

    /// A page or a dialog comes or goes (`reverse`) through `page`'s
    /// `transitionShader` over the view `key` (the stack or the dialog) of
    /// `width` × `height` pixels at `density`: `from` is its lower side (the
    /// page under it, the window without the dialog), `to` its upper side
    /// (each `(pixels, stride)` at that size), uploaded once. Whether it
    /// runs: not without a device or when the user asks for less motion
    /// (`reduce_motion`), so the page or the dialog comes with its own
    /// animation. One still running over `key` ended first (Java ends it
    /// before it takes the pictures); one left is replaced.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn nav_transition(
        &mut self,
        key: u32,
        page: u32,
        size_px: (i32, i32),
        density: f32,
        from: (&[u8], u32),
        to: (&[u8], u32),
        reverse: bool,
        reduce_motion: bool,
    ) -> bool {
        let shader = self.nav.get(&page).cloned();
        if !through_shader(shader.is_some(), reduce_motion) {
            return false;
        }
        let Some(nav) = shader else {
            return false;
        };
        self.end_nav(key);
        self.renderer();
        let Some(Some(renderer)) = &self.renderer else {
            return false;
        };
        // The pictures cover the host's box.
        let layer = (*nav.layer).clone().with_overflow(Points::ZERO);
        let (w, h) = (size_px.0.max(0) as u32, size_px.1.max(0) as u32);
        let mut view = ShaderView::default();
        view.set_layer(Some(Arc::new(layer)));
        let d = density.max(f32::MIN_POSITIVE);
        view.set_size(size(Points(w as f32 / d), Points(h as f32 / d)), d);
        view.set_input(renderer, ShaderInput::From, Some((from.0, w, h, from.1)));
        view.set_input(renderer, ShaderInput::To, Some((to.0, w, h, to.1)));
        let run = start_nav(&mut view, nav.duration, reverse, Instant::now());
        self.views.insert(key, view);
        self.navs.insert(key, run);
        true
    }

    /// The page or dialog transition over `key` ends at once (another
    /// change starts, or Java drops it): no more frames are rendered for
    /// it, and none is sent.
    pub(crate) fn end_nav(&mut self, key: u32) {
        if self.navs.remove(&key).is_some() {
            self.views.remove(&key);
            self.told.remove(&key);
        }
    }

    /// Mounts `layer` on view `id` (`None`: it shows nothing of its own).
    pub(crate) fn set(&mut self, id: u32, layer: Option<Arc<ShaderLayer>>) {
        if layer.is_none() && !self.views.contains_key(&id) {
            return;
        }
        if layer.is_some() {
            self.renderer();
        }
        if layer.is_none() {
            self.told.remove(&id);
        }
        self.views.entry(id).or_default().set_layer(layer);
    }

    /// View `id` is `width` × `height` pixels at `density` pixels per point
    /// (Java reports it before the layer arrives, so this may come first).
    pub(crate) fn resized(&mut self, id: u32, width: i32, height: i32, density: f32) {
        let density = density.max(f32::MIN_POSITIVE);
        let change = self.views.entry(id).or_default().update_size(
            size(
                Points(width.max(0) as f32 / density),
                Points(height.max(0) as f32 / density),
            ),
            density,
        );
        if matches!(change, nsh_engine::shader::SizeChange::Collapsed) {
            self.told.remove(&id);
        }
    }

    /// View `id`'s frames are presented to `window` (its `TextureView`'s),
    /// or read back again (`None`); whether they are presented to it.
    pub(crate) fn set_window(&mut self, id: u32, window: Option<NativeWindow>) -> bool {
        self.renderer();
        if window.is_none() && !self.views.contains_key(&id) {
            self.windows.remove(&id);
            return false;
        }
        let Some(Some(renderer)) = &self.renderer else {
            return false;
        };
        let view = self.views.entry(id).or_default();
        let on = match &window {
            // SAFETY: the window is kept in `windows` until the view lets
            // go of it (below, `delete`, `clear`).
            Some(w) => unsafe { view.show_on_window(renderer, Some(w.0)) },
            None => {
                // SAFETY: no window.
                unsafe { view.show_on_window(renderer, None) };
                false
            }
        };
        match window.filter(|_| on) {
            Some(w) => {
                self.windows.insert(id, w);
            }
            None => {
                self.windows.remove(&id);
            }
        }
        on
    }

    /// View `id` is gone.
    pub(crate) fn delete(&mut self, id: u32) {
        #[cfg(target_os = "android")]
        if self.windows.contains_key(&id)
            && let Some(Some(renderer)) = &self.renderer
        {
            renderer.flush_submissions();
        }
        self.views.remove(&id);
        self.windows.remove(&id);
        self.told.remove(&id);
        self.nav.remove(&id);
        self.navs.remove(&id);
    }

    /// Whether view `id` shows (or showed) a shader: its animated values are
    /// written here, never sent to Java.
    pub(crate) fn contains(&self, id: u32) -> bool {
        self.views.contains_key(&id)
    }

    /// The views, to write their animated slots.
    pub(crate) fn views_mut(&mut self) -> impl Iterator<Item = (u32, &mut ShaderView)> {
        self.views.iter_mut().map(|(&id, view)| (id, view))
    }
}

impl Drop for Shaders {
    fn drop(&mut self) {
        #[cfg(target_os = "android")]
        if !self.windows.is_empty()
            && let Some(Some(renderer)) = &self.renderer
        {
            renderer.flush_submissions();
        }
    }
}

impl Shaders {

    /// Whether a view has a frame to render or collect.
    pub(crate) fn wants_frame(&self) -> bool {
        matches!(self.renderer, Some(Some(_)))
            && (!self.navs.is_empty()
                || self.views.values().any(|view| {
                    !view.layer().is_some_and(|l| is_capture_provider(l)) && view.wants_frame()
                }))
    }

    /// One `Choreographer` frame: renders the views that have a frame due,
    /// hands those that came back to `nsh_view` (the `NshView`); whether
    /// one wants another frame.
    pub(crate) fn render(
        &mut self,
        nsh_view: &JObject<'_>,
        refusals: &mut Vec<(u32, u64, bool)>,
    ) -> bool {
        let Some(Some(renderer)) = &self.renderer else {
            return false;
        };
        let now = Instant::now();
        let mut more = false;
        let mut ended = Vec::new();
        // The views that have a frame to render, asked at once whether they
        // can be seen: one out of sight renders nothing until it shows again.
        self.asked.clear();
        self.asked.extend(
            (self.views.iter())
                .filter(|(id, view)| {
                    !self.navs.contains_key(id)
                        && !view.layer().is_some_and(|l| is_capture_provider(l))
                        && view.wants_frame()
                })
                .map(|(&id, _)| id as i32),
        );
        let hidden = out_of_sight(nsh_view, &self.asked);
        #[cfg(target_os = "android")]
        renderer.begin_batch();
        for (&id, view) in &mut self.views {
            if let Some(run) = self.navs.get(&id) {
                // A page or a dialog: frames while its clock runs, and one
                // that replaces nothing when it ends (Java settles it, or
                // runs its own motion if no frame came back). Until the
                // first frame comes back, what it covers shows as it is, so
                // an empty frame is never taken for its end.
                if run.ended(now) {
                    deliver(nsh_view, id, &Frame::default(), false, 0.0);
                    ended.push(id);
                    continue;
                }
                if view.wants_frame() && view.render(renderer, now) && view.frame().width > 0 {
                    deliver(nsh_view, id, view.frame(), true, view.overflow().0);
                }
                more = true;
                continue;
            }
            // Transparent capture providers only feed consumers via `provide_backdrop`;
            // they never render or present a frame of their own.
            if view.layer().is_some_and(|l| is_capture_provider(l)) {
                continue;
            }
            // Out of sight (out of the window, hidden, or clipped away by
            // an ancestor: scrolled out of its scroll view): not rendered.
            // It still wants frames, so the ticks go on and it renders once
            // it shows again.
            if hidden.contains(&id) {
                more |= view.wants_frame();
                continue;
            }
            // Until its pictures came, the children show as they are.
            let replaces = view.replaces_children(now) && pictured(view);
            let told = self.told.entry(id).or_default();
            let flipped = told.0 != replaces;
            told.0 = replaces;
            let fresh = view.wants_frame()
                && view.render_with_refusal(renderer, now, &mut |revision| {
                    refusals.push((id, revision, false));
                });
            if let Some(revision) = view.take_first_frame() {
                refusals.push((id, revision, true));
            }
            // Presented to its window: Java has nothing to copy or draw.
            if (fresh && !view.on_window()) || flipped {
                let frame = view.frame();
                deliver(
                    nsh_view,
                    id,
                    frame,
                    replaces && frame.width > 0,
                    view.overflow().0,
                );
            }
            more |= view.wants_frame();
        }
        #[cfg(target_os = "android")]
        renderer.end_batch();
        for id in ended {
            self.end_nav(id);
        }
        more
    }
}

/// An `ANativeWindow` acquired from a `Surface`, released when dropped.
pub(crate) struct NativeWindow(std::ptr::NonNull<std::ffi::c_void>);

// SAFETY: an `ANativeWindow` reference may be released on any thread; it is
// only used on the UI thread.
unsafe impl Send for NativeWindow {}

#[cfg(target_os = "android")]
#[link(name = "android")]
unsafe extern "C" {
    fn ANativeWindow_fromSurface(
        env: *mut jni::sys::JNIEnv,
        surface: jni::sys::jobject,
    ) -> *mut std::ffi::c_void;
    fn ANativeWindow_release(window: *mut std::ffi::c_void);
}

impl NativeWindow {
    /// The window of `surface` (an `android.view.Surface`), acquired.
    #[cfg(target_os = "android")]
    pub(crate) fn from_surface(env: &jni::JNIEnv<'_>, surface: &JObject<'_>) -> Option<Self> {
        // SAFETY: a live env and a live `Surface` reference.
        let window = unsafe { ANativeWindow_fromSurface(env.get_raw(), surface.as_raw()) };
        std::ptr::NonNull::new(window).map(Self)
    }
}

impl Drop for NativeWindow {
    fn drop(&mut self) {
        // SAFETY: acquired by `ANativeWindow_fromSurface`, released once.
        #[cfg(target_os = "android")]
        unsafe {
            ANativeWindow_release(self.0.as_ptr())
        };
    }
}

/// Starts `view`'s transition clock for a page or a dialog that comes
/// (`nsh.progress` from 0 to 1) or goes (`reverse`: from 1 to 0), `duration`
/// long from `now`.
fn start_nav(view: &mut ShaderView, duration: Duration, reverse: bool, now: Instant) -> NavRun {
    if reverse {
        view.start_transition_backwards(duration, now);
    } else {
        view.start_transition(duration, now);
    }
    NavRun {
        start: now,
        duration,
    }
}

/// Whether `view` has the pictures of what it replaces (its children's or
/// a transition's sides) that its shader reads.
fn pictured(view: &ShaderView) -> bool {
    view.layer().is_some_and(|layer| {
        layer
            .shader
            .inputs()
            .iter()
            .filter(|&i| i != ShaderInput::Backdrop)
            .all(|i| view.has_input(i))
    })
}

/// The views of `ids` that cannot be seen (`NshView.shadersInSight`): one
/// call for all of them, each frame.
fn out_of_sight(nsh_view: &JObject<'_>, ids: &[i32]) -> Vec<u32> {
    if ids.is_empty() {
        return Vec::new();
    }
    with_env(|env| {
        let array = env.new_int_array(ids.len() as i32)?;
        env.set_int_array_region(&array, 0, ids)?;
        // SAFETY: matches the signature checked in `java::init`.
        let shown = unsafe {
            env.call_method_unchecked(
                nsh_view,
                java().view_shaders_in_sight,
                ReturnType::Array,
                &[JValue::Object(&array).as_jni()],
            )
        }?
        .l()?;
        let shown = jni::objects::JBooleanArray::from(shown);
        let mut flags = vec![0u8; ids.len()];
        env.get_boolean_array_region(&shown, 0, &mut flags)?;
        Ok(ids
            .iter()
            .zip(flags)
            .filter(|&(_, shown)| shown == 0)
            .map(|(&id, _)| id as u32)
            .collect())
    })
}

/// Batched window rectangles `[x0, y0, w0, h0, ...]` in pixels for `ids`
/// (`NshView.shaderRects(int[])`): one JNI call per provider capture.
fn shader_rects(nsh_view: &JObject<'_>, ids: &[i32]) -> Vec<i32> {
    if ids.is_empty() {
        return Vec::new();
    }
    with_env(|env| {
        let array = env.new_int_array(ids.len() as i32)?;
        env.set_int_array_region(&array, 0, ids)?;
        // SAFETY: matches the signature checked in `java::init`.
        let packed = unsafe {
            env.call_method_unchecked(
                nsh_view,
                java().view_shader_rects,
                ReturnType::Array,
                &[JValue::Object(&array).as_jni()],
            )
        }?
        .l()?;
        let packed = jni::objects::JIntArray::from(packed);
        let len = env.get_array_length(&packed)? as usize;
        let mut out = vec![0i32; len];
        if len > 0 {
            env.get_int_array_region(&packed, 0, &mut out)?;
        }
        Ok(out)
    })
}

/// `NshView.shaderFrame(id, pixels, width, height, replaces, overflow)`:
/// Java copies the pixels into the view's bitmap (null pixels: an empty
/// frame); `replaces` says whether it shows instead of the children,
/// `overflow` how far beyond the box it reaches, in points.
fn deliver(nsh_view: &JObject<'_>, id: u32, frame: &Frame, replaces: bool, overflow: f32) {
    let pixels = frame.tight();
    let (width, height) = (frame.width as i32, frame.height as i32);
    with_env(|env| {
        let buffer = if width > 0 && height > 0 && !pixels.is_empty() {
            // SAFETY: `pixels` is a live, non-empty allocation of this
            // length that outlives the call below; Java only reads it, and
            // copies it out before `shaderFrame` returns without keeping
            // the buffer.
            JObject::from(unsafe {
                env.new_direct_byte_buffer(pixels.as_ptr().cast_mut(), pixels.len())
            }?)
        } else {
            JObject::null()
        };
        // SAFETY: matches the signature checked in `java::init`.
        unsafe {
            env.call_method_unchecked(
                nsh_view,
                java().view_shader_frame,
                ReturnType::Primitive(Primitive::Void),
                &[
                    JValue::Int(id as i32).as_jni(),
                    JValue::Object(&buffer).as_jni(),
                    JValue::Int(width).as_jni(),
                    JValue::Int(height).as_jni(),
                    JValue::Bool(replaces.into()).as_jni(),
                    JValue::Float(overflow).as_jni(),
                ],
            )
        }
        .map(|_| ())
    });
}

#[cfg(test)]
mod tests {
    use nsh_core::shader::{Shader, ShaderRole};

    use super::*;

    /// A page's or a dialog's transition view, from its lower side to its
    /// upper one.
    fn nav_view() -> ShaderView {
        let source = "fn shade(uv: vec2f) -> vec4f { return mix(sample_from(uv), sample_to(uv), nsh.progress); }";
        let layer = ShaderLayer::new(
            Shader::compile(source).expect("a shader"),
            &[],
            &mut Vec::new(),
        )
        .with_role(ShaderRole::Transition);
        let mut view = ShaderView::default();
        view.set_layer(Some(Arc::new(layer)));
        view
    }

    #[test]
    fn a_picture_fits_without_its_last_rows_padding() {
        // Three pixels a row (12 bytes), rows 16 bytes apart: the last one
        // ends at its pixels, as an `ImageReader`'s plane does.
        assert!(picture_fits(16 * 3 + 12, 3, 4, 16));
        assert!(picture_fits(16 * 4, 3, 4, 16));
        assert!(
            !picture_fits(16 * 3 + 11, 3, 4, 16),
            "the last row cut short"
        );
        assert!(
            !picture_fits(1024, 3, 4, 8),
            "rows shorter than their pixels"
        );
        assert!(!picture_fits(1024, 0, 4, 16));
        assert!(!picture_fits(1024, 3, 0, 16));
    }

    #[test]
    fn less_motion_keeps_pages_and_dialogs_off_their_shader() {
        assert!(through_shader(true, false));
        assert!(!through_shader(true, true), "their own reduced motion");
        assert!(
            !through_shader(false, false),
            "no shader: their own animation"
        );
    }

    #[test]
    fn only_backdrops_are_compared_with_the_last_picture() {
        assert!(compared(ShaderInput::Backdrop));
        for input in [ShaderInput::Content, ShaderInput::From, ShaderInput::To] {
            assert!(!compared(input), "{input:?} comes only after a change");
        }
    }

    #[test]
    fn a_page_change_runs_on_its_views_transition_clock_both_ways() {
        let now = Instant::now();
        let duration = Duration::from_millis(350);
        // A push or a presentation, then a pop or a dismissal (backwards).
        for reverse in [false, true] {
            let mut view = nav_view();
            let run = start_nav(&mut view, duration, reverse, now);
            assert!(view.wants_frame(), "{reverse}: frames while it runs");
            assert!(view.transitioning(now + duration / 2), "{reverse}");
            assert!(!run.ended(now + duration / 2), "{reverse}");
            assert!(run.ended(now + duration), "{reverse}");
            assert!(
                !view.transitioning(now + duration),
                "{reverse}: its clock ended"
            );
        }
    }

    #[test]
    fn an_interrupted_page_change_renders_no_more_frames() {
        let mut shaders = Shaders::default();
        // A stack's key (`NavTransition.java`: its id with the top bit),
        // and a shader view's id.
        let (key, other) = ((1 << 31) | 6, 8);
        let mut view = nav_view();
        let run = start_nav(&mut view, Duration::from_millis(350), false, Instant::now());
        shaders.views.insert(key, view);
        shaders.navs.insert(key, run);
        shaders.views.insert(other, nav_view());
        shaders.end_nav(key);
        assert!(!shaders.contains(key), "its view goes");
        assert!(shaders.navs.is_empty(), "its clock goes");
        // A key that runs no page change leaves the view of that id alone.
        shaders.end_nav(other);
        assert!(shaders.contains(other));
        // A new app: every change goes.
        let mut view = nav_view();
        let run = start_nav(&mut view, Duration::from_millis(350), true, Instant::now());
        shaders.views.insert(key, view);
        shaders.navs.insert(key, run);
        shaders.clear();
        assert!(shaders.navs.is_empty() && !shaders.contains(key));
    }

    #[test]
    fn lone_idle_transition_starts_even_when_from_input_wants_no_frame() {
        let mut shaders = Shaders::default();
        if shaders.renderer().is_none() {
            return;
        }
        let Some(crossfade) = nsh_core::shader::crossfade() else {
            return;
        };
        let layer = Arc::new(
            ShaderLayer::new(crossfade, &[], &mut Vec::new()).with_role(ShaderRole::Transition),
        );
        shaders.set(1, Some(layer));
        shaders.resized(1, 32, 32, 1.0);
        // Uploading From to the lone idle transition does not schedule a frame
        // until start_transition runs; Box.java must not treat that as a failed capture.
        let px = [255u8, 0, 0, 255];
        shaders.input(1, ShaderInput::From, Some((&px, 1, 1, 4)));
        assert!(!shaders.wants_frame());
        assert!(shaders.start_transition(1, Duration::from_secs(1)));
        assert!(shaders.wants_frame());

        // Collapsing retires the running transition and refuses new starts.
        shaders.resized(1, 0, 32, 1.0);
        assert!(!shaders.wants_frame());
        assert!(!shaders.start_transition(1, Duration::from_secs(1)));
    }

    #[test]
    fn fast_hash_detects_content_changes_and_stays_nonzero() {
        let (w, h, stride) = (64u32, 64u32, 64u32 * 4);
        let mut buf = vec![0x20u8; (h * stride) as usize];
        let h1 = fast_backdrop_hash(&buf, w, h, stride);
        assert_ne!(h1, 0);
        assert_eq!(h1, fast_backdrop_hash(&buf, w, h, stride));
        // Mutating a sampled pixel changes the hash.
        buf[0] = 0xff;
        assert_ne!(fast_backdrop_hash(&buf, w, h, stride), h1);
        // Mutating only the bottom-right corner also changes the hash.
        buf[0] = 0x20;
        let last = buf.len() - 4;
        buf[last] = 0xee;
        assert_ne!(fast_backdrop_hash(&buf, w, h, stride), h1);
    }

    #[test]
    fn swar_downsample_averages_2x2_blocks_accurately() {
        let (w, h, stride) = (4u32, 4u32, 20u32); // padded stride
        let mut src = vec![0u8; (h * stride) as usize];
        // Top-left 2×2 block: (100, 200, 50, 255) uniform -> stays (100, 200, 50, 255).
        for y in 0..2 {
            for x in 0..2 {
                let i = y * stride as usize + x * 4;
                src[i..i + 4].copy_from_slice(&[100, 200, 50, 255]);
            }
        }
        // Top-right 2×2 block: checkerboard 0 and 200 -> averages to ~100.
        for y in 0..2 {
            for x in 2..4 {
                let i = y * stride as usize + x * 4;
                let v = if (x + y) % 2 == 0 { 0 } else { 200 };
                src[i..i + 4].copy_from_slice(&[v, v, v, 255]);
            }
        }
        let mut dst = Vec::new();
        let (dw, dh) = downsample_2x2_rgba(&src, w, h, stride, &mut dst);
        assert_eq!((dw, dh), (2, 2));
        assert_eq!(&dst[0..4], &[100, 200, 50, 255]);
        assert_eq!(&dst[4..8], &[100, 100, 100, 255]);
    }

    #[test]
    fn extract_capture_group_parses_default_and_scoped_markers() {
        assert_eq!(
            extract_capture_group("// nsh:capture-provider\nfn shade() {}", CAPTURE_PROVIDER_MARK),
            Some("")
        );
        assert_eq!(
            extract_capture_group(
                "// nsh:capture-provider:exercise-library\nfn shade() {}",
                CAPTURE_PROVIDER_MARK,
            ),
            Some("exercise-library")
        );
        assert_eq!(
            extract_capture_group(
                "fn shade() {}\n// nsh:capture-consumer:exercise-library\r\n",
                CAPTURE_CONSUMER_MARK,
            ),
            Some("exercise-library")
        );
        assert_eq!(
            extract_capture_group(
                "fn shade() {}\n// nsh:capture-consumer\n",
                CAPTURE_CONSUMER_MARK,
            ),
            Some("")
        );
        assert_eq!(
            extract_capture_group("fn shade() {}", CAPTURE_CONSUMER_MARK),
            None
        );
        // Trailing whitespace or comment text after group does not pollute group name.
        assert_eq!(
            extract_capture_group(
                "// nsh:capture-provider:exercise-library   extra\n",
                CAPTURE_PROVIDER_MARK,
            ),
            Some("exercise-library")
        );
    }
}
