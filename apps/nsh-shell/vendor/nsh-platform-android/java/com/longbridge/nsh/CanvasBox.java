package com.longbridge.nsh;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.os.Build;
import android.util.LruCache;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * `<canvas>`: replays a drawing (`encode.rs` `canvas`) in {@link #onDraw} with its {@link CanvasPainter}.
 *
 * <p>Small static drawings with no animated slots or external images (such as Lucide icons
 * rendered via {@code <Canvas>} + {@code Path2D}) are shelf-packed once into a shared
 * density-exact {@link IconAtlas} bitmap (1 OpenGL texture for all icons!), eliminating both
 * per-frame Skia {@code DrawAtlasPathOp} / {@code PathStencilCoverOp} path-atlas passes and
 * per-icon {@code glBindTexture} / {@code glTexParameteri} texture thrashing.
 */
@SuppressLint("ViewConstructor")
final class CanvasBox extends Box {
    private static final int MAX_ATLAS_ITEM = 128;
    private static final int MAX_CACHE_SIDE = 256;

    private static final class CacheKey {
        final int hash;
        final int[] code;
        final Object[] objects;
        final int w, h;
        final int densityBits;

        CacheKey(int drawingHash, int[] code, Object[] objects, int w, int h, float density) {
            this.code = code;
            this.objects = objects;
            this.w = w;
            this.h = h;
            this.densityBits = Float.floatToIntBits(density);
            int hh = drawingHash;
            hh = hh * 31 + w;
            hh = hh * 31 + h;
            hh = hh * 31 + densityBits;
            this.hash = hh;
        }

        @Override
        public int hashCode() {
            return hash;
        }

        @Override
        public boolean equals(Object obj) {
            if (this == obj) return true;
            if (!(obj instanceof CacheKey)) return false;
            CacheKey o = (CacheKey) obj;
            return hash == o.hash && w == o.w && h == o.h && densityBits == o.densityBits
                    && Arrays.equals(code, o.code) && Arrays.equals(objects, o.objects);
        }
    }

    /** Shelf-packed 1024x512 RGBA8888 texture atlas shared by all static icons (UI thread only). */
    private static final class AtlasSlot {
        final Bitmap page;
        final Rect src;
        final int gen;

        AtlasSlot(Bitmap page, Rect src, int gen) {
            this.page = page;
            this.src = src;
            this.gen = gen;
        }
    }

    private static final class AtlasPage {
        static final int W = 1024, H = 512, PAD = 1;
        final Bitmap bitmap = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
        final Canvas canvas = new Canvas(bitmap);
        int curX = PAD, curY = PAD, rowH = 0;

        Rect alloc(int w, int h) {
            if (curX + w + PAD > W) {
                curX = PAD;
                curY += rowH + PAD;
                rowH = 0;
            }
            if (curY + h + PAD > H) return null;
            Rect r = new Rect(curX, curY, curX + w, curY + h);
            curX += w + PAD;
            if (h > rowH) rowH = h;
            return r;
        }
    }

    private static final int MAX_ATLAS_PAGES = 2;
    private static final ArrayList<AtlasPage> ATLAS_PAGES = new ArrayList<>(MAX_ATLAS_PAGES);
    private static final HashMap<CacheKey, AtlasSlot> ATLAS_MAP = new HashMap<>(128);
    private static int atlasGen = 1;

    private static final LruCache<CacheKey, Bitmap> STATIC_CACHE =
            new LruCache<CacheKey, Bitmap>(2 << 20) {
                @Override
                protected int sizeOf(CacheKey key, Bitmap value) {
                    return value.getByteCount();
                }
            };

    static void clearCaches() {
        atlasGen++;
        ATLAS_MAP.clear();
        ATLAS_PAGES.clear();
        STATIC_CACHE.evictAll();
    }

    private static AtlasSlot atlasGetOrCreate(
            CacheKey key, CanvasPainter painter, int w, int h, float density) {
        AtlasSlot existing = ATLAS_MAP.get(key);
        if (existing != null) return existing;
        Rect rect = null;
        AtlasPage page = null;
        for (int i = 0; i < ATLAS_PAGES.size(); i++) {
            AtlasPage p = ATLAS_PAGES.get(i);
            rect = p.alloc(w, h);
            if (rect != null) {
                page = p;
                break;
            }
        }
        if (rect == null) {
            if (ATLAS_PAGES.size() >= MAX_ATLAS_PAGES) {
                // Atlas full: reset cleanly to keep memory strictly bounded at 4 MB.
                atlasGen++;
                ATLAS_MAP.clear();
                ATLAS_PAGES.clear();
            }
            page = new AtlasPage();
            ATLAS_PAGES.add(page);
            rect = page.alloc(w, h);
            if (rect == null) return null;
        }
        int saved = page.canvas.save();
        page.canvas.clipRect(rect);
        page.canvas.translate(rect.left, rect.top);
        painter.paint(page.canvas, w, h, density);
        page.canvas.restoreToCount(saved);
        AtlasSlot slot = new AtlasSlot(page.bitmap, rect, atlasGen);
        ATLAS_MAP.put(key, slot);
        return slot;
    }

    private final CanvasPainter painter = new CanvasPainter();
    private final Set<String> wanted = new LinkedHashSet<>();
    private AtlasSlot cachedSlot;
    private Bitmap cachedBitmap;
    private int cachedW, cachedH;
    private float cachedDensity;
    private final Rect dstRect = new Rect();

    boolean hasImage(String uri) {
        return painter.images.containsKey(uri);
    }

    void imageReady(String uri, Images.Image image) {
        if (wanted.contains(uri)) {
            painter.putImage(uri, image);
            invalidate();
        }
    }

    void releaseImages() {
        wanted.clear();
        painter.keepImages(wanted);
    }

    CanvasBox(Context context, Mounter mounter, int id) {
        super(context, mounter, id);
        setWillNotDraw(false);
    }

    /**
     * Android 8 draws no shadow layers of shapes on a hardware canvas, so there a drawing that sets a shadow is
     * replayed in software into this bitmap, then drawn as a bitmap.
     */
    private Bitmap software;

    /** Sets the drawing; returns the URIs of the images it draws. */
    Set<String> setDrawing(int[] code, Object[] objects) {
        wanted.clear();
        wanted.addAll(painter.setDrawing(code, objects));
        painter.keepImages(wanted);
        cachedSlot = null;
        cachedBitmap = null;
        // The painter clips the drawing to the box.
        invalidateInside();
        return wanted;
    }

    void setSlot(int slot, float value) {
        painter.hasSlots = true;
        cachedSlot = null;
        cachedBitmap = null;
        if (painter.setSlot(slot, value)) invalidateInside();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (painter.isEmpty()) return;
        int w = getWidth(), h = getHeight();
        if (w <= 0 || h <= 0) return;
        float density = mounter.density;
        if (!painter.hasSlots && wanted.isEmpty()) {
            if (w <= MAX_ATLAS_ITEM && h <= MAX_ATLAS_ITEM) {
                AtlasSlot slot = cachedSlot;
                if (slot == null || slot.gen != atlasGen || cachedW != w || cachedH != h
                        || cachedDensity != density) {
                    CacheKey key = new CacheKey(
                            painter.drawingHash, painter.rawCode(), painter.rawObjects(), w, h, density);
                    slot = atlasGetOrCreate(key, painter, w, h, density);
                    cachedSlot = slot;
                    cachedW = w;
                    cachedH = h;
                    cachedDensity = density;
                }
                if (slot != null) {
                    dstRect.set(0, 0, w, h);
                    canvas.drawBitmap(slot.page, slot.src, dstRect, null);
                    return;
                }
            } else if (w <= MAX_CACHE_SIDE && h <= MAX_CACHE_SIDE) {
                Bitmap bmp = cachedBitmap;
                if (bmp == null || cachedW != w || cachedH != h || cachedDensity != density) {
                    CacheKey key = new CacheKey(
                            painter.drawingHash, painter.rawCode(), painter.rawObjects(), w, h, density);
                    bmp = STATIC_CACHE.get(key);
                    if (bmp == null) {
                        bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                        painter.paint(new Canvas(bmp), w, h, density);
                        STATIC_CACHE.put(key, bmp);
                    }
                    cachedBitmap = bmp;
                    cachedW = w;
                    cachedH = h;
                    cachedDensity = density;
                }
                canvas.drawBitmap(bmp, 0, 0, null);
                return;
            }
        }
        if (painter.hasShadow && Build.VERSION.SDK_INT < 28 && canvas.isHardwareAccelerated()) {
            if (software == null || software.getWidth() != w || software.getHeight() != h) {
                software = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            } else {
                software.eraseColor(0);
            }
            painter.paint(new Canvas(software), w, h, density);
            canvas.drawBitmap(software, 0, 0, null);
            return;
        }
        painter.paint(canvas, w, h, density);
    }

    @Override
    protected void onDetachedFromWindow() {
        super.onDetachedFromWindow();
        software = null;
        cachedSlot = null;
        cachedBitmap = null;
    }
}
