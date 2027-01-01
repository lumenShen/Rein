package com.longbridge.nsh;

import android.annotation.TargetApi;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.RecordingCanvas;
import android.graphics.RenderEffect;
import android.graphics.RenderNode;
import android.graphics.Shader;
import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.widget.HorizontalScrollView;
import android.widget.ScrollView;

/**
 * `backdrop-filter: blur()` (API 31+): before every frame what lies behind
 * the view is recorded into a render node (display lists only, nothing is
 * rasterized here): from the window's root down to the view, each
 * ancestor's background and the siblings drawn before the next ancestor.
 * The view, its children and everything above it stay out (recording the
 * whole window would make the node contain the view, which draws the
 * node). The node blurs, and the view's background draws it clipped to its
 * shape, under its own background and children, as CSS does.
 *
 * <p>Recording traverses containers recursively with clip-rect culling
 * ({@link #drawSubtree}) and skips {@link #onlyBlurs} descendants at every
 * depth, so a thin top/bottom blur strip records only the handful of views
 * that intersect it (never off-screen pager pages, scrolled-past rows, or
 * nested edge blurs). On API 33+, sibling progressive-blur stacks
 * ({@link ProgressiveBlur}) collapse N masked blur layers into a single
 * two-pass AGSL {@link RenderEffect} with zero {@code saveLayer} masks.
 */
@TargetApi(31)
final class Backdrop implements ViewTreeObserver.OnPreDrawListener, View.OnAttachStateChangeListener {
    /** Recording a backdrop (nested backdrops do not record meanwhile, nor ripples into a picture: {@link Ripple}). */
    static boolean recording;
    /** The backdrops in windows, which invalidations in the same window mark ({@link #changed}). */
    private static final java.util.ArrayList<Backdrop> attached = new java.util.ArrayList<>();
    /** The box invalidating for a change inside its bounds ({@link Box#invalidateInside}), or null. */
    static View inside;
    private static final Rect changedRect = new Rect();

    private final View view;
    /** The root of the window the view is attached to, which only its invalidations reach. */
    private View window;
    final RenderNode node = new RenderNode("nsh-backdrop");
    private float blurPx;
    /** The node's size, of the view's: its blur's deviation is at most {@link #SIGMA}. */
    private float scale = 1;
    /** The largest deviation Skia's GPU blur blurs by without scaling its input down (px). */
    private static final float SIGMA = 4;
    private final int[] at = new int[2], rootAt = new int[2];
    private final Rect visible = new Rect();
    private java.util.Set<WebBox> webViews = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
    private java.util.Set<WebBox> sampledWebViews = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
    /**
     * Whether something that may show in the backdrop changed since it was
     * recorded. Only a recording that starts inside a box ({@link #observed})
     * can rely on it: invalidations above the outermost box reach no box.
     */
    private boolean stale = true;
    /** Whether the last recording started below the window's outermost box. */
    private boolean observed;
    /**
     * Where changes show in the last recording: the view's visible box in the
     * window's root, widened by the blur's radius, which reaches it from
     * there. And what it was taken at: the view's place and size in the
     * window, its scale and the group it started at.
     */
    private final Rect recorded = new Rect();
    private final int[] recordedAt = new int[4];
    private View recordedFrom;
    private float recordedScale;
    /** Whether the last recording went through a picture (no render nodes of the window in it). */
    private boolean pictured;
    /** Whether something behind it had changed at the pre-draw before (it may be animating). */
    private boolean wasStale;
    /** How long drawing the last picture took, in nanoseconds. */
    private long pictureNanos;
    /**
     * Progressive-blur stack collapse state (API 33+, {@link ProgressiveBlur}):
     * 0 = standalone slice, 1 = collapsed stack leader (draws all slices in 1 effect, handles mask),
     * 2 = collapsed stack follower (no-op draw, skips mask saveLayer).
     */
    private int collapsedMode;
    /** Cached API 33+ {@link ProgressiveBlur.Cached} held as Object for pre-33 class verification safety. */
    private Object progressiveCache;
    /** Cached API 33+ {@link ProgressiveBlur.Stack} and its layout signature to skip per-frame stack scans. */
    private Object progressiveStackCache;
    private ViewGroup progressiveParent;
    private int progressiveChildCount = -1;
    private int progressiveL, progressiveT, progressiveW, progressiveH;
    /** Reusable ancestor chain (UI thread only, avoids per-frame ArrayList allocation). */
    private final java.util.ArrayList<View> chainScratch = new java.util.ArrayList<>(16);
    /** Set during {@link #behind} if {@link #drawLeaf} drew a ViewGroup with children (may reference child RenderNodes). */
    private static boolean referencedChildNode;
    private static final ThreadLocal<java.util.ArrayList<View>> staticChainScratch =
            ThreadLocal.withInitial(() -> new java.util.ArrayList<>(16));
    private static final ThreadLocal<int[]> locScratchA = ThreadLocal.withInitial(() -> new int[2]);
    private static final ThreadLocal<int[]> locScratchB = ThreadLocal.withInitial(() -> new int[2]);
    /**
     * Shared background recording fallback for API 31–32 or non-collapsible identical-geometry
     * pure blur stacks.
     */
    private static final class SharedSlice {
        View root, parent, from;
        int x, y, w, h;
        long pass = Long.MIN_VALUE;
        boolean webBacked;
        boolean pictured;
        final RenderNode node = new RenderNode("nsh-backdrop-shared");

        SharedSlice() {
            node.setPivotX(0);
            node.setPivotY(0);
        }

        boolean same(View r, View p, View f, int[] at, int width, int height) {
            return !webBacked && root == r && parent == p && from == f && x == at[0] && y == at[1]
                    && w == width && h == height;
        }
    }
    private static final java.util.ArrayList<SharedSlice> sharedPool = new java.util.ArrayList<>();
    private static final java.util.Set<ViewTreeObserver> sharedObservers =
            java.util.Collections.newSetFromMap(new java.util.WeakHashMap<>());
    private static long sharedPass;
    private static final ViewTreeObserver.OnPreDrawListener sharedReset =
            new ViewTreeObserver.OnPreDrawListener() {
                @Override
                public boolean onPreDraw() {
                    sharedPass++;
                    for (int i = sharedPool.size() - 1; i >= 0; i--) {
                        if (sharedPool.get(i).pass < sharedPass - 2) sharedPool.remove(i);
                    }
                    while (sharedPool.size() > 32) sharedPool.remove(0);
                    return true;
                }
            };
    private SharedSlice sharedSlice;

    /** Scratch objects for clip-culled recursive traversal (UI thread only, zero per-view allocs). */
    private static final ThreadLocal<Rect> clipScratch = ThreadLocal.withInitial(Rect::new);
    private static final ThreadLocal<Rect> boundsScratch = ThreadLocal.withInitial(Rect::new);
    private static final ThreadLocal<Path> pathScratch = ThreadLocal.withInitial(Path::new);
    private static final ThreadLocal<Matrix> invMatrixScratch = ThreadLocal.withInitial(Matrix::new);
    private static final ThreadLocal<RectF> rectFScratch = ThreadLocal.withInitial(RectF::new);
    private static final ThreadLocal<float[]> matrixValsScratch = ThreadLocal.withInitial(() -> new float[9]);

    /** A picture slower than this to draw is not drawn again on every frame ({@link #onPreDraw}). */
    private static final long COSTLY = 2_000_000;
    /** Frames recorded into the node in a row because a picture was costly, and how many before one is tried again. */
    private int costlyFrames;
    private static final int RETRY = 30;

    Backdrop(View view) {
        this.view = view;
        node.setPivotX(0);
        node.setPivotY(0);
        view.addOnAttachStateChangeListener(this);
        if (view.isAttachedToWindow()) onViewAttachedToWindow(view);
    }

    float blurPx() {
        return blurPx;
    }

    /** Whether this backdrop handles its view's {@code maskImage} internally (skipping {@link Decor#drawMasked}). */
    boolean handlesMask() {
        return collapsedMode != 0;
    }

    void setBlur(float px) {
        if (px == blurPx) return;
        blurPx = px;
        stale = true;
        progressiveCache = null;
        progressiveStackCache = null;
        progressiveParent = null;
        markSiblingBackdropsStale();
        if (collapsedMode == 0) applySingleEffect();
        view.invalidate();
    }

    private void applySingleEffect() {
        // The deviation of a blur radius, as hwui converts it (`Blur::convertRadiusToSigma`).
        float sigma = 0.57735f * blurPx + 0.5f;
        scale = blurPx > 0 && sigma > SIGMA ? SIGMA / sigma : 1;
        float radius = scale < 1 ? (SIGMA - 0.5f) / 0.57735f : blurPx;
        node.setRenderEffect(blurPx > 0 ? RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP) : null);
    }

    private void markSiblingBackdropsStale() {
        if (!(view.getParent() instanceof ViewGroup)) return;
        ViewGroup parent = (ViewGroup) view.getParent();
        for (int i = 0; i < parent.getChildCount(); i++) {
            View sibling = parent.getChildAt(i);
            if (sibling == view) continue;
            Decor d = Decor.of(sibling);
            if (d != null && d.backdrop != null) {
                d.backdrop.stale = true;
                d.backdrop.progressiveCache = null;
                d.backdrop.progressiveStackCache = null;
                d.backdrop.progressiveParent = null;
            }
        }
    }

    /** Stops recording (the view no longer blurs its backdrop). */
    void release() {
        attached.remove(this);
        view.removeOnAttachStateChangeListener(this);
        view.getViewTreeObserver().removeOnPreDrawListener(this);
        boolean wasCollapsed = collapsedMode != 0;
        collapsedMode = 0;
        progressiveCache = null;
        progressiveStackCache = null;
        progressiveParent = null;
        sharedSlice = null;
        node.discardDisplayList();
        releaseWebViews();
        if (wasCollapsed) markSiblingBackdropsStale();
    }

    @Override
    public void onViewAttachedToWindow(View v) {
        ensureSharedObserver(v.getRootView());
        v.getViewTreeObserver().addOnPreDrawListener(this);
        window = v.getRootView();
        if (!attached.contains(this)) attached.add(this);
        stale = true;
        progressiveCache = null;
        progressiveStackCache = null;
        progressiveParent = null;
        markSiblingBackdropsStale();
    }

    @Override
    public void onViewDetachedFromWindow(View v) {
        v.getViewTreeObserver().removeOnPreDrawListener(this);
        attached.remove(this);
        window = null;
        boolean wasCollapsed = collapsedMode != 0;
        collapsedMode = 0;
        progressiveCache = null;
        progressiveStackCache = null;
        progressiveParent = null;
        sharedSlice = null;
        node.discardDisplayList();
        releaseWebViews();
        if (wasCollapsed) markSiblingBackdropsStale();
    }

    /** Registers the pass counter before the first Backdrop listener on this root's VTO. */
    private static void ensureSharedObserver(View root) {
        ViewTreeObserver vto = root.getViewTreeObserver();
        if (!sharedObservers.contains(vto)) {
            vto.addOnPreDrawListener(sharedReset);
            sharedObservers.add(vto);
        }
    }

    /**
     * Something in a window of boxes invalidated (`target`, a descendant of
     * its outermost box `outer`, or `outer` itself is not reported): each
     * backdrop it may show in records again before its next frame.
     */
    static void changed(View outer, View target) {
        boolean anyBackdrop = !attached.isEmpty();
        boolean anyBox = Box.hasBackdropWatchers();
        if (!anyBackdrop && !anyBox) return;
        boolean bounded = target == inside && target.getGlobalVisibleRect(changedRect);
        if (target == inside && !bounded) return; // Nothing of it is on screen.
        View window = outer.getRootView();
        if (anyBackdrop) {
            for (int i = 0; i < attached.size(); i++) {
                Backdrop backdrop = attached.get(i);
                if (backdrop.collapsedMode == 2) continue;
                if (backdrop.stale || backdrop.window != window || target != backdrop.view && within(target, backdrop.view, outer)) continue;
                if (!bounded || Rect.intersects(changedRect, backdrop.recorded)) backdrop.stale = true;
            }
        }
        if (anyBox) {
            Box.backdropChanged(window, outer, target, bounded, changedRect);
        }
    }

    /** Whether `view` is a descendant of `group`, both under `outer`. */
    static boolean within(View view, View group, View outer) {
        for (android.view.ViewParent p = view.getParent(); p instanceof View; p = p.getParent()) {
            if (p == group) return true;
            if (p == outer) return false;
        }
        return false;
    }

    /** Whether invalidations behind {@code target} are guaranteed to pass through a {@link Box}. */
    static boolean isCoveredByBox(View target) {
        View root = target.getRootView();
        if (!(root instanceof ViewGroup) || root == target) return false;
        java.util.ArrayList<View> chain = staticChainScratch.get();
        chain.clear();
        for (View v = target; v != null; v = v.getParent() instanceof View ? (View) v.getParent() : null) {
            chain.add(v);
        }
        java.util.Collections.reverse(chain);
        if (chain.get(0) != root) return false;
        int from = coveredFromView(target, chain);
        return from > 0 && chain.get(from) instanceof Box && chain.get(from - 1) instanceof Box;
    }

    @Override
    public boolean onPreDraw() {
        if (recording) return true;
        int w = view.getWidth(), h = view.getHeight();
        // Fast path for collapsed progressive-blur followers (zero alloc, zero tree walk).
        if (collapsedMode == 2 && w > 0 && h > 0
                && view.getParent() == progressiveParent && progressiveParent != null
                && progressiveParent.getChildCount() == progressiveChildCount
                && view.getLeft() == progressiveL && view.getTop() == progressiveT
                && w == progressiveW && h == progressiveH
                && view.getVisibility() == View.VISIBLE && view.getAlpha() == 1f) {
            return true;
        }
        View root = view.getRootView();
        if (!(root instanceof ViewGroup) || root == view || w == 0 || h == 0) {
            releaseWebViews();
            return true;
        }
        // The chain from the root down to the view.
        java.util.ArrayList<View> chain = chainScratch;
        chain.clear();
        for (View v = view; v != null; v = v.getParent() instanceof View ? (View) v.getParent() : null) {
            chain.add(v);
        }
        java.util.Collections.reverse(chain);
        if (chain.get(0) != root) {
            releaseWebViews();
            return true;
        }
        ensureSharedObserver(root);
        // Off screen (a pager's other pages, a drawer slid out), the node would still be drawn into
        // its layer and blurred on every frame.
        if (!view.isShown() || !view.getGlobalVisibleRect(visible)) {
            node.discardDisplayList();
            releaseWebViews();
            return true;
        }

        // API 33+: collapse identical-geometry linear-masked progressive blur stacks (e.g. GradualBlur)
        // into a single RenderNode with a two-pass AGSL RenderEffect and zero saveLayer masks.
        if (Build.VERSION.SDK_INT >= 33 && handleProgressiveStack(chain, root, w, h)) {
            return true;
        }
        // Restore standalone effect if previously collapsed.
        if (collapsedMode != 0) {
            collapsedMode = 0;
            progressiveCache = null;
            progressiveStackCache = null;
            progressiveParent = null;
            applySingleEffect();
            view.invalidate();
        }

        view.getLocationInWindow(at);
        root.getLocationInWindow(rootAt);
        int from = coveredFrom(chain);
        View start = chain.get(from);
        boolean observed = from > 0 && start instanceof Box && chain.get(from - 1) instanceof Box;
        boolean animating = stale && wasStale && pictureNanos > COSTLY && costlyFrames < RETRY;
        costlyFrames = animating ? costlyFrames + 1 : 0;
        wasStale = stale;
        if (pictured && observed && this.observed && !stale && node.hasDisplayList() && start == recordedFrom
                && scale == recordedScale && recordedAt[0] == at[0] && recordedAt[1] == at[1]
                && recordedAt[2] == w && recordedAt[3] == h) {
            return true;
        }
        int sw = Math.max(1, (int) Math.ceil(w * scale)), sh = Math.max(1, (int) Math.ceil(h * scale));
        int reach = (int) Math.ceil(blurPx) + 1;
        recorded.set(visible);
        recorded.inset(-reach, -reach);

        if (onlyBlurs(view)) {
            View parent = chain.get(chain.size() - 2);
            SharedSlice entry = null;
            for (int i = 0; i < sharedPool.size(); i++) {
                SharedSlice s = sharedPool.get(i);
                if (s.same(root, parent, start, at, w, h)) {
                    entry = s;
                    break;
                }
            }
            if (entry == null) {
                entry = new SharedSlice();
                entry.root = root;
                entry.parent = parent;
                entry.from = start;
                entry.x = at[0];
                entry.y = at[1];
                entry.w = w;
                entry.h = h;
                entry.node.setPosition(0, 0, w, h);
                sharedPool.add(entry);
            }
            if (entry.pass != sharedPass) {
                long started = System.nanoTime();
                sampledWebViews.clear();
                boolean usePic = !animating && !needsHardwareInChain(chain, from, view,
                        at[0] - rootAt[0] - reach, at[1] - rootAt[1] - reach,
                        at[0] - rootAt[0] + w + reach, at[1] - rootAt[1] + h + reach);
                if (usePic) {
                    android.graphics.Picture pic = new android.graphics.Picture();
                    record(pic.beginRecording(w, h), chain, from, w, h, w, h, null);
                    pic.endRecording();
                    RecordingCanvas sc = entry.node.beginRecording(w, h);
                    try {
                        sc.drawPicture(pic);
                    } finally {
                        entry.node.endRecording();
                    }
                    entry.pictured = true;
                } else {
                    RecordingCanvas sc = entry.node.beginRecording(w, h);
                    try {
                        record(sc, chain, from, w, h, w, h, this);
                    } finally {
                        entry.node.endRecording();
                    }
                    entry.pictured = false;
                }
                pictureNanos = System.nanoTime() - started;
                if (!sampledWebViews.isEmpty()) {
                    entry.webBacked = true;
                    entry.node.discardDisplayList();
                } else {
                    entry.pass = sharedPass;
                }
            }
            if (!entry.webBacked) {
                boolean had = node.hasDisplayList();
                node.setPosition(0, 0, sw, sh);
                node.setScaleX((float) w / sw);
                node.setScaleY((float) h / sh);
                if (sharedSlice != entry || !had || recordedAt[0] != at[0] || recordedAt[1] != at[1]
                        || recordedAt[2] != w || recordedAt[3] != h) {
                    RecordingCanvas canvas = node.beginRecording(sw, sh);
                    try {
                        canvas.scale((float) sw / w, (float) sh / h);
                        canvas.drawRenderNode(entry.node);
                    } finally {
                        node.endRecording();
                    }
                    sharedSlice = entry;
                }
                pictured = entry.pictured;
                this.observed = observed;
                stale = false;
                recordedAt[0] = at[0];
                recordedAt[1] = at[1];
                recordedAt[2] = w;
                recordedAt[3] = h;
                recordedFrom = start;
                recordedScale = scale;
                releaseWebViews();
                if (!had) view.invalidate();
                return true;
            }
            sharedSlice = null;
        }
        recordStandalone(chain, from, start, observed, animating, scale, sw, sh, w, h, reach);
        return true;
    }

    /** API 33+ progressive blur stack collapse; returns true if handled as leader or follower. */
    @TargetApi(33)
    private boolean handleProgressiveStack(java.util.ArrayList<View> chain, View root, int w, int h) {
        ViewGroup parent = view.getParent() instanceof ViewGroup ? (ViewGroup) view.getParent() : null;
        int l = view.getLeft(), t = view.getTop();
        int childCount = parent != null ? parent.getChildCount() : -1;
        boolean geomSame = parent != null && parent == progressiveParent && childCount == progressiveChildCount
                && l == progressiveL && t == progressiveT && w == progressiveW && h == progressiveH
                && view.getVisibility() == View.VISIBLE && view.getAlpha() == 1f;
        ProgressiveBlur.Stack stack;
        if (geomSame && progressiveStackCache != null) {
            stack = (ProgressiveBlur.Stack) progressiveStackCache;
        } else {
            stack = ProgressiveBlur.findStack(view);
            if (stack == null) {
                progressiveStackCache = null;
                progressiveParent = null;
                return false;
            }
            progressiveStackCache = stack;
            progressiveParent = parent;
            progressiveChildCount = childCount;
            progressiveL = l;
            progressiveT = t;
            progressiveW = w;
            progressiveH = h;
        }
        if (!stack.isLeader()) {
            boolean flip = collapsedMode != 2;
            collapsedMode = 2;
            progressiveCache = null;
            sharedSlice = null;
            stale = false;
            node.discardDisplayList();
            releaseWebViews();
            if (flip) view.invalidate();
            return true;
        }

        float effScale = stack.scale;
        int sw = Math.max(1, (int) Math.ceil(w * effScale));
        int sh = Math.max(1, (int) Math.ceil(h * effScale));
        ProgressiveBlur.Cached prev = (ProgressiveBlur.Cached) progressiveCache;
        ProgressiveBlur.Cached next = (geomSame && prev != null && prev.sw == sw && prev.sh == sh)
                ? prev
                : ProgressiveBlur.buildOrReuse(prev, stack, sw, sh, w, h);
        if (next == null) return false;

        boolean modeFlip = collapsedMode != 1;
        boolean effectChanged = modeFlip || prev != next;
        collapsedMode = 1;
        progressiveCache = next;
        if (effectChanged) {
            node.setRenderEffect(next.effect);
            if (modeFlip) view.invalidate();
        }

        view.getLocationInWindow(at);
        root.getLocationInWindow(rootAt);
        int from = coveredFrom(chain);
        View start = chain.get(from);
        boolean observed = from > 0 && start instanceof Box && chain.get(from - 1) instanceof Box;
        if (!effectChanged && pictured && observed && this.observed && !stale && node.hasDisplayList()
                && start == recordedFrom && effScale == recordedScale
                && recordedAt[0] == at[0] && recordedAt[1] == at[1]
                && recordedAt[2] == w && recordedAt[3] == h) {
            return true;
        }
        int reach = (int) Math.ceil(stack.maxBlurPx) + 1;
        recorded.set(visible);
        recorded.inset(-reach, -reach);
        recordStandalone(chain, from, start, observed, false, effScale, sw, sh, w, h, reach);
        return true;
    }

    private void recordStandalone(java.util.ArrayList<View> chain, int from, View start, boolean observed,
            boolean animating, float effScale, int sw, int sh, int w, int h, int reach) {
        node.setPosition(0, 0, sw, sh);
        node.setScaleX((float) w / sw);
        node.setScaleY((float) h / sh);
        boolean had = node.hasDisplayList();
        sharedSlice = null;
        // Direct hardware RecordingCanvas recording through clip-culled drawSubtree:
        // containers never invoke ViewGroup.drawChild, so pure leaf strips reference zero
        // window RenderNodes (keeping `!stale` caching valid) while avoiding both the
        // `needsHardwareInChain` walk and the double Picture -> drawPicture replay.
        referencedChildNode = false;
        RecordingCanvas canvas = node.beginRecording(sw, sh);
        try {
            record(canvas, chain, from, sw, sh, w, h, this);
        } finally {
            node.endRecording();
        }
        pictured = !referencedChildNode && sampledWebViews.isEmpty();
        this.observed = observed;
        stale = false;
        recordedAt[0] = at[0];
        recordedAt[1] = at[1];
        recordedAt[2] = w;
        recordedAt[3] = h;
        recordedFrom = start;
        recordedScale = effScale;
        for (WebBox web : webViews) {
            if (!sampledWebViews.contains(web)) web.releaseCaptureLayer();
        }
        java.util.Set<WebBox> previous = webViews;
        webViews = sampledWebViews;
        sampledWebViews = previous;
        sampledWebViews.clear();
        if (!had) view.invalidate();
    }

    /**
     * Draws what is behind the view into `canvas` (`sw` by `sh`), the window
     * moved so the view's place is at the origin. `capture`, when non-null,
     * samples the WebViews it draws (a render node's recording only).
     */
    private void record(Canvas canvas, java.util.List<View> chain, int from, int sw, int sh, int w, int h,
            Backdrop capture) {
        canvas.scale((float) sw / w, (float) sh / h);
        canvas.translate(rootAt[0] - at[0], rootAt[1] - at[1]);
        float cL = at[0] - rootAt[0];
        float cT = at[1] - rootAt[1];
        float cR = cL + w;
        float cB = cT + h;
        recording = true;
        try {
            behind(canvas, chain, 0, capture, from, view, false, cL, cT, cR, cB);
        } finally {
            recording = false;
        }
    }

    /**
     * Whether any view drawn behind {@code target} intersecting {@code target}'s bounds (expanded by
     * {@code margin}) cannot be rasterized in a software {@link android.graphics.Picture}
     * (WebView, Video, TextureView, SurfaceView, animated Drawable, render effect/layer, ripple, or
     * non-blur-only backdrop). Used by both {@link Backdrop} and {@link Pictures}.
     */
    static boolean needsHardwareBehind(View target, int margin) {
        View root = target.getRootView();
        if (!(root instanceof ViewGroup) || root == target) return false;
        java.util.ArrayList<View> chain = staticChainScratch.get();
        chain.clear();
        for (View v = target; v != null; v = v.getParent() instanceof View ? (View) v.getParent() : null) {
            chain.add(v);
        }
        java.util.Collections.reverse(chain);
        if (chain.get(0) != root) return false;
        int[] tAt = locScratchA.get(), rAt = locScratchB.get();
        target.getLocationInWindow(tAt);
        root.getLocationInWindow(rAt);
        int from = coveredFromView(target, chain);
        float cL = tAt[0] - rAt[0] - margin;
        float cT = tAt[1] - rAt[1] - margin;
        float cR = tAt[0] - rAt[0] + target.getWidth() + margin;
        float cB = tAt[1] - rAt[1] + target.getHeight() + margin;
        return needsHardwareInChain(chain, from, target, cL, cT, cR, cB);
    }

    /** Clip-culled hardware-requirement check along {@code chain} starting at {@code from}. */
    private static boolean needsHardwareInChain(java.util.List<View> chain, int from, View self,
            float cL, float cT, float cR, float cB) {
        for (int depth = 0; depth + 1 < chain.size(); depth++) {
            ViewGroup group = (ViewGroup) chain.get(depth);
            View next = chain.get(depth + 1);
            if (depth >= from) {
                for (int i = 0; i < group.getChildCount(); i++) {
                    View child = group.getChildAt(i);
                    if (child == next) break;
                    if (child.getVisibility() != View.VISIBLE || child.getAlpha() <= 0f || onlyBlurs(child)) continue;
                    if (needsHardwareSubtree(child, self, group.getScrollX(), group.getScrollY(), cL, cT, cR, cB)) {
                        return true;
                    }
                }
            }
            // Transform clip rect into `next`'s local coordinate space.
            float dx = next.getLeft() - group.getScrollX();
            float dy = next.getTop() - group.getScrollY();
            cL -= dx;
            cT -= dy;
            cR -= dx;
            cB -= dy;
            Matrix m = next.getMatrix();
            if (!m.isIdentity()) {
                Matrix inv = invMatrixScratch.get();
                if (!m.invert(inv)) return true;
                RectF r = rectFScratch.get();
                r.set(cL, cT, cR, cB);
                inv.mapRect(r);
                cL = r.left;
                cT = r.top;
                cR = r.right;
                cB = r.bottom;
            }
        }
        return false;
    }

    /** Clip-culled recursive check of {@code v} against clip rect {@code (cL, cT, cR, cB)} in its parent's space. */
    private static boolean needsHardwareSubtree(View v, View self, int parentScrollX, int parentScrollY,
            float pCL, float pCT, float pCR, float pCB) {
        float dx = v.getLeft() - parentScrollX;
        float dy = v.getTop() - parentScrollY;
        float cL = pCL - dx, cT = pCT - dy, cR = pCR - dx, cB = pCB - dy;
        Matrix m = v.getMatrix();
        if (!m.isIdentity()) {
            Matrix inv = invMatrixScratch.get();
            if (!m.invert(inv)) return true;
            RectF r = rectFScratch.get();
            r.set(cL, cT, cR, cB);
            inv.mapRect(r);
            cL = r.left;
            cT = r.top;
            cR = r.right;
            cB = r.bottom;
        }
        if (outsideLocalRect(v, cL, cT, cR, cB)) return false;
        if (v instanceof WebBox || v instanceof VideoBox || v instanceof android.view.TextureView
                || v instanceof android.view.SurfaceView || Effects.layered(v)) {
            return true;
        }
        if (v != self && v.getBackground() instanceof Decor && ((Decor) v.getBackground()).backdrop != null) {
            return true;
        }
        if (Ripple.animatingIn(v)) return true;
        if (v instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) v;
            if (clipsChildrenToBounds(v)) {
                cL = Math.max(cL, 0f);
                cT = Math.max(cT, 0f);
                cR = Math.min(cR, v.getWidth());
                cB = Math.min(cB, v.getHeight());
                if (cL >= cR || cT >= cB) return false;
            }
            int sx = group.getScrollX(), sy = group.getScrollY();
            for (int i = 0; i < group.getChildCount(); i++) {
                View child = group.getChildAt(i);
                if (child.getVisibility() != View.VISIBLE || child.getAlpha() <= 0f || onlyBlurs(child)) continue;
                if (needsHardwareSubtree(child, self, sx, sy, cL, cT, cR, cB)) return true;
            }
        }
        return false;
    }

    /** A WebView's functor must draw once, at its own size, before a filtered layer samples it. */
    private void sampleWebViews(View source) {
        if (source.getVisibility() != View.VISIBLE) return;
        if (source instanceof WebBox) {
            WebBox web = (WebBox) source;
            if (sampledWebViews.add(web) && !webViews.contains(web)) web.retainCaptureLayer();
        } else if (source instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) source;
            for (int i = 0; i < group.getChildCount(); i++) sampleWebViews(group.getChildAt(i));
        }
    }

    private void releaseWebViews() {
        for (WebBox web : webViews) web.releaseCaptureLayer();
        webViews.clear();
    }

    /** Draws what `chain[depth]` (a group, in its own space) shows behind `chain[depth + 1]`. */
    static void behind(Canvas canvas, java.util.List<View> chain, int depth) {
        Rect clip = clipScratch.get();
        float cL, cT, cR, cB;
        if (canvas.getClipBounds(clip)) {
            cL = clip.left;
            cT = clip.top;
            cR = clip.right;
            cB = clip.bottom;
        } else {
            cL = -1e7f;
            cT = -1e7f;
            cR = 1e7f;
            cB = 1e7f;
        }
        behind(canvas, chain, depth, null, 0, null, false, cL, cT, cR, cB);
    }

    /** Draws what lies behind {@code target} into {@code canvas}, starting from the deepest opaque ancestor. */
    static void behindCulled(Canvas canvas, View target) {
        behindCulledInternal(canvas, target, 0, false, false);
    }

    /**
     * Single-pass software-safe backdrop recording for {@link Pictures#takeAsync}: records
     * only views intersecting {@code target} (expanded by {@code margin}) into {@code canvas},
     * aborting immediately and returning {@code false} if any intersecting view requires
     * hardware rendering (avoiding a separate {@link #needsHardwareBehind} pre-walk).
     */
    static boolean behindCulledSoftware(Canvas canvas, View target, int margin) {
        return behindCulledInternal(canvas, target, margin, true, true);
    }

    private static boolean behindCulledInternal(Canvas canvas, View target, int margin,
            boolean useTargetBounds, boolean softwareOnly) {
        View root = target.getRootView();
        if (!(root instanceof ViewGroup) || root == target) return true;
        java.util.ArrayList<View> chain = staticChainScratch.get();
        chain.clear();
        for (View v = target; v != null; v = v.getParent() instanceof View ? (View) v.getParent() : null) {
            chain.add(v);
        }
        java.util.Collections.reverse(chain);
        if (chain.get(0) != root) return true;
        int[] tAt = locScratchA.get(), rAt = locScratchB.get();
        target.getLocationInWindow(tAt);
        root.getLocationInWindow(rAt);
        int from = coveredFromView(target, chain);
        float cL, cT, cR, cB;
        if (useTargetBounds) {
            cL = tAt[0] - rAt[0] - margin;
            cT = tAt[1] - rAt[1] - margin;
            cR = tAt[0] - rAt[0] + target.getWidth() + margin;
            cB = tAt[1] - rAt[1] + target.getHeight() + margin;
        } else {
            Rect clip = clipScratch.get();
            if (canvas.getClipBounds(clip)) {
                cL = clip.left - (rAt[0] - tAt[0]);
                cT = clip.top - (rAt[1] - tAt[1]);
                cR = clip.right - (rAt[0] - tAt[0]);
                cB = clip.bottom - (rAt[1] - tAt[1]);
            } else {
                cL = tAt[0] - rAt[0] - margin;
                cT = tAt[1] - rAt[1] - margin;
                cR = tAt[0] - rAt[0] + target.getWidth() + margin;
                cB = tAt[1] - rAt[1] + target.getHeight() + margin;
            }
        }
        int saved = canvas.save();
        canvas.translate(rAt[0] - tAt[0], rAt[1] - tAt[1]);
        boolean prev = recording;
        recording = true;
        boolean ok;
        try {
            ok = behind(canvas, chain, 0, null, from, target, softwareOnly, cL, cT, cR, cB);
        } finally {
            recording = prev;
        }
        canvas.restoreToCount(saved);
        return ok;
    }

    /**
     * As {@link #behind(Canvas, java.util.List, int)}, drawing nothing of the
     * groups above `chain[from]`: only their offsets and transforms, down to it,
     * with zero-JNI float-rect clip culling.
     */
    private static boolean behind(Canvas canvas, java.util.List<View> chain, int depth, Backdrop capture,
            int from, View self, boolean softwareOnly, float cL, float cT, float cR, float cB) {
        ViewGroup group = (ViewGroup) chain.get(depth);
        View next = chain.get(depth + 1);
        if (depth >= from) drawBackground(canvas, group);
        int sx = group.getScrollX(), sy = group.getScrollY();
        int count = group.getChildCount();
        for (int i = 0; i < count; i++) {
            View child = group.getChildAt(i);
            if (child != next && (depth < from || child.getVisibility() != View.VISIBLE
                    || child.getAlpha() <= 0f || onlyBlurs(child))) {
                continue;
            }
            float dx = child.getLeft() - sx;
            float dy = child.getTop() - sy;
            float chL = cL - dx, chT = cT - dy, chR = cR - dx, chB = cB - dy;
            Matrix m = child.getMatrix();
            boolean hasMatrix = !m.isIdentity();
            if (hasMatrix) {
                Matrix inv = invMatrixScratch.get();
                if (!m.invert(inv)) {
                    if (child == next) return !softwareOnly;
                    continue;
                }
                RectF r = rectFScratch.get();
                r.set(chL, chT, chR, chB);
                inv.mapRect(r);
                chL = r.left;
                chT = r.top;
                chR = r.right;
                chB = r.bottom;
            }
            if (child == next) {
                int save = canvas.save();
                canvas.translate(dx, dy);
                if (hasMatrix) canvas.concat(m);
                if (child.getAlpha() < 1f) canvas.saveLayerAlpha(null, Math.round(child.getAlpha() * 255));
                boolean ok = true;
                if (depth + 2 < chain.size()) {
                    ok = behind(canvas, chain, depth + 1, capture, from, self, softwareOnly, chL, chT, chR, chB);
                }
                canvas.restoreToCount(save);
                return ok;
            }
            if (outsideLocalRect(child, chL, chT, chR, chB)) continue;
            int save = canvas.save();
            canvas.translate(dx, dy);
            if (hasMatrix) canvas.concat(m);
            boolean ok = drawSubtree(canvas, child, capture, self, softwareOnly, chL, chT, chR, chB);
            canvas.restoreToCount(save);
            if (!ok) return false;
        }
        return true;
    }

    /** Whether {@code v} itself requires hardware rendering when captured for {@link Pictures#takeAsync}. */
    private static boolean requiresHardwareView(View v, View self) {
        if (v instanceof WebBox || v instanceof VideoBox || v instanceof android.view.TextureView
                || v instanceof android.view.SurfaceView || Effects.layered(v)) {
            return true;
        }
        if (v != self && v.getBackground() instanceof Decor && ((Decor) v.getBackground()).backdrop != null) {
            return true;
        }
        return Ripple.animatingIn(v);
    }

    /**
     * Recursively draws {@code v} (already translated and matrix-transformed into {@code canvas})
     * using pure float-rect clip culling (zero JNI {@code getClipBounds} / {@code save} for
     * off-screen subtrees) and skipping {@link #onlyBlurs} descendants at every depth.
     */
    private static boolean drawSubtree(Canvas canvas, View v, Backdrop capture, View self,
            boolean softwareOnly, float cL, float cT, float cR, float cB) {
        if (softwareOnly && requiresHardwareView(v, self)) return false;
        if (v.getAlpha() < 1f || Effects.layered(v)) {
            if (softwareOnly && v instanceof ViewGroup
                    && subtreeRequiresHardware((ViewGroup) v, self, cL, cT, cR, cB)) {
                return false;
            }
            drawLeaf(canvas, v, capture);
            return true;
        }
        Class<?> cls = v.getClass();
        if (cls == Box.class || cls == ScrollBox.Content.class) {
            Box box = (Box) v;
            int childCount = box.getChildCount();
            if (childCount == 0 || box.hasShader() || box.getForeground() != null
                    || box.decor.masks.length > 0 || box.decor.clipPath != null) {
                if (softwareOnly && childCount > 0
                        && subtreeRequiresHardware(box, self, cL, cT, cR, cB)) {
                    return false;
                }
                drawLeaf(canvas, v, capture);
                return true;
            }
            drawBackground(canvas, box);
            int clipSave = -1;
            if (box.clip || box.getClipToOutline()) {
                float nL = Math.max(cL, 0f), nT = Math.max(cT, 0f);
                float nR = Math.min(cR, box.getWidth()), nB = Math.min(cB, box.getHeight());
                if (nL >= nR || nT >= nB) return true;
                cL = nL;
                cT = nT;
                cR = nR;
                cB = nB;
                clipSave = canvas.save();
                if (box.decor.rounded()) {
                    Rect b = boundsScratch.get();
                    b.set(0, 0, box.getWidth(), box.getHeight());
                    float inset = box.decor.hasBorder() && box.decor.uniformBorder() ? box.decor.borderWidths[0] : 0f;
                    canvas.clipPath(box.decor.shape(b, inset, pathScratch.get()));
                } else {
                    canvas.clipRect(0, 0, box.getWidth(), box.getHeight());
                }
            }
            boolean ok = drawChildrenCulled(canvas, box, capture, self, softwareOnly, cL, cT, cR, cB);
            if (clipSave >= 0) canvas.restoreToCount(clipSave);
            return ok;
        }
        if (v instanceof ScrollBox) {
            ScrollBox sb = (ScrollBox) v;
            if (sb.decor.clipPath != null || sb.decor.masks.length > 0 || sb.getForeground() != null) {
                if (softwareOnly && subtreeRequiresHardware(sb, self, cL, cT, cR, cB)) return false;
                drawLeaf(canvas, v, capture);
                return true;
            }
            drawBackground(canvas, sb);
            float nL = Math.max(cL, 0f), nT = Math.max(cT, 0f);
            float nR = Math.min(cR, sb.getWidth()), nB = Math.min(cB, sb.getHeight());
            if (nL >= nR || nT >= nB) return true;
            int clipSave = canvas.save();
            if (sb.decor.rounded()) {
                Rect b = boundsScratch.get();
                b.set(0, 0, sb.getWidth(), sb.getHeight());
                canvas.clipPath(sb.decor.shape(b, 0f, pathScratch.get()));
            } else {
                canvas.clipRect(0, 0, sb.getWidth(), sb.getHeight());
            }
            boolean ok = drawChildrenCulled(canvas, sb, capture, self, softwareOnly, nL, nT, nR, nB);
            canvas.restoreToCount(clipSave);
            return ok;
        }
        if (v instanceof ScrollView || v instanceof HorizontalScrollView) {
            ViewGroup sv = (ViewGroup) v;
            drawBackground(canvas, sv);
            float bL = sv.getClipToPadding() ? sv.getPaddingLeft() : 0f;
            float bT = sv.getClipToPadding() ? sv.getPaddingTop() : 0f;
            float bR = sv.getClipToPadding() ? sv.getWidth() - sv.getPaddingRight() : sv.getWidth();
            float bB = sv.getClipToPadding() ? sv.getHeight() - sv.getPaddingBottom() : sv.getHeight();
            float nL = Math.max(cL, bL), nT = Math.max(cT, bT);
            float nR = Math.min(cR, bR), nB = Math.min(cB, bB);
            if (nL >= nR || nT >= nB) return true;
            int clipSave = canvas.save();
            canvas.clipRect(bL, bT, bR, bB);
            boolean ok = drawChildrenCulled(canvas, sv, capture, self, softwareOnly, nL, nT, nR, nB);
            canvas.restoreToCount(clipSave);
            return ok;
        }
        if (v instanceof StackBox) {
            StackBox st = (StackBox) v;
            if (st.decor.clipPath != null || st.decor.masks.length > 0 || st.getForeground() != null) {
                if (softwareOnly && subtreeRequiresHardware(st, self, cL, cT, cR, cB)) return false;
                drawLeaf(canvas, v, capture);
                return true;
            }
            drawBackground(canvas, st);
            int clipSave = -1;
            if (st.getClipChildren() || st.getClipToOutline()) {
                float nL = Math.max(cL, 0f), nT = Math.max(cT, 0f);
                float nR = Math.min(cR, st.getWidth()), nB = Math.min(cB, st.getHeight());
                if (nL >= nR || nT >= nB) return true;
                cL = nL;
                cT = nT;
                cR = nR;
                cB = nB;
                clipSave = canvas.save();
                if (st.decor.rounded()) {
                    Rect b = boundsScratch.get();
                    b.set(0, 0, st.getWidth(), st.getHeight());
                    canvas.clipPath(st.decor.shape(b, 0f, pathScratch.get()));
                } else {
                    canvas.clipRect(0, 0, st.getWidth(), st.getHeight());
                }
            }
            boolean ok = drawChildrenCulled(canvas, st, capture, self, softwareOnly, cL, cT, cR, cB);
            if (clipSave >= 0) canvas.restoreToCount(clipSave);
            return ok;
        }
        if (v instanceof StackBox.ScreenBox && v.getForeground() == null) {
            ViewGroup sg = (ViewGroup) v;
            drawBackground(canvas, sg);
            return drawChildrenCulled(canvas, sg, capture, self, softwareOnly, cL, cT, cR, cB);
        }
        if (softwareOnly && v instanceof ViewGroup
                && subtreeRequiresHardware((ViewGroup) v, self, cL, cT, cR, cB)) {
            return false;
        }
        drawLeaf(canvas, v, capture);
        return true;
    }

    private static boolean drawChildrenCulled(Canvas canvas, ViewGroup group, Backdrop capture, View self,
            boolean softwareOnly, float cL, float cT, float cR, float cB) {
        int sx = group.getScrollX(), sy = group.getScrollY();
        int childCount = group.getChildCount();
        for (int i = 0; i < childCount; i++) {
            View child = group.getChildAt(i);
            if (child.getVisibility() != View.VISIBLE || child.getAlpha() <= 0f || onlyBlurs(child)) continue;
            float dx = child.getLeft() - sx;
            float dy = child.getTop() - sy;
            float chL = cL - dx, chT = cT - dy, chR = cR - dx, chB = cB - dy;
            Matrix m = child.getMatrix();
            boolean hasMatrix = !m.isIdentity();
            if (hasMatrix) {
                Matrix inv = invMatrixScratch.get();
                if (!m.invert(inv)) continue;
                RectF r = rectFScratch.get();
                r.set(chL, chT, chR, chB);
                inv.mapRect(r);
                chL = r.left;
                chT = r.top;
                chR = r.right;
                chB = r.bottom;
            }
            if (outsideLocalRect(child, chL, chT, chR, chB)) continue;
            int cs = canvas.save();
            canvas.translate(dx, dy);
            if (hasMatrix) canvas.concat(m);
            boolean ok = drawSubtree(canvas, child, capture, self, softwareOnly, chL, chT, chR, chB);
            canvas.restoreToCount(cs);
            if (!ok) return false;
        }
        return true;
    }

    private static boolean subtreeRequiresHardware(ViewGroup group, View self,
            float cL, float cT, float cR, float cB) {
        int sx = group.getScrollX(), sy = group.getScrollY();
        for (int i = 0; i < group.getChildCount(); i++) {
            View child = group.getChildAt(i);
            if (child.getVisibility() != View.VISIBLE || child.getAlpha() <= 0f || onlyBlurs(child)) continue;
            if (needsHardwareSubtree(child, self, sx, sy, cL, cT, cR, cB)) return true;
        }
        return false;
    }

    private static void drawBackground(Canvas canvas, View v) {
        android.graphics.drawable.Drawable background = v.getBackground();
        if (background == null) return;
        if (background instanceof Decor && !((Decor) background).hasAnyDecoration()) return;
        Rect bounds = background.getBounds();
        if (bounds.left != 0 || bounds.top != 0 || bounds.width() != v.getWidth()
                || bounds.height() != v.getHeight()) {
            background.setBounds(0, 0, v.getWidth(), v.getHeight());
        }
        background.draw(canvas);
    }

    private static void drawLeaf(Canvas canvas, View v, Backdrop capture) {
        if (v instanceof ViewGroup && ((ViewGroup) v).getChildCount() > 0) referencedChildNode = true;
        if (capture != null) capture.sampleWebViews(v);
        boolean layer = v.getAlpha() < 1f;
        int save = layer ? canvas.saveLayerAlpha(null, Math.round(v.getAlpha() * 255)) : -1;
        // `View.draw` leaves out the child's render node and with it its outline clip (`Decor.drawClipped`).
        Decor.drawnWithoutNode = v;
        try {
            if (v instanceof TextBox) ((TextBox) v).drawForBackdrop(canvas);
            else if (v instanceof ImageBox && !canvas.isHardwareAccelerated()) ((ImageBox) v).drawForBackdrop(canvas);
            else v.draw(canvas);
        } finally {
            Decor.drawnWithoutNode = null;
        }
        if (save >= 0) canvas.restoreToCount(save);
    }

    private static boolean clipsChildrenToBounds(View v) {
        if (v instanceof ScrollView || v instanceof HorizontalScrollView || v instanceof ScrollBox) return true;
        return v instanceof Box && (((Box) v).clip || v.getClipToOutline());
    }

    /** Whether {@code v}'s visual extent (including overflow/shadows) misses the current canvas clip. */
    private static boolean outsideClip(Canvas canvas, View v) {
        Rect clip = clipScratch.get();
        if (!canvas.getClipBounds(clip)) return false;
        return outsideLocalRect(v, clip.left, clip.top, clip.right, clip.bottom);
    }

    /** Whether {@code v}'s visual extent in its own local coordinates misses {@code [cL, cT, cR, cB]}. */
    private static boolean outsideLocalRect(View v, float cL, float cT, float cR, float cB) {
        int w = v.getWidth(), h = v.getHeight();
        if (w <= 0 || h <= 0) return true;
        float minX = 0f, minY = 0f, maxX = w, maxY = h;
        if (v instanceof Box) {
            Box box = (Box) v;
            if (!box.clip && box.overflow != null) {
                minX = Math.min(minX, box.overflow.left);
                minY = Math.min(minY, box.overflow.top);
                maxX = Math.max(maxX, box.overflow.right);
                maxY = Math.max(maxY, box.overflow.bottom);
            }
            if (box.hasShader() && box.shaderOverflow > 0) {
                float m = box.shaderOverflow;
                minX -= m;
                minY -= m;
                maxX += m;
                maxY += m;
            }
        }
        float margin = v instanceof TextBox ? 16f : 0f;
        Decor d = Decor.of(v);
        if (d != null) {
            if (d.hasOuterShadows()) margin = Math.max(margin, 64f);
            if (d.outlineWidth > 0f) margin = Math.max(margin, d.outlineWidth + Math.max(0f, d.outlineOffset) + 2f);
        }
        return cR <= minX - margin || cB <= minY - margin || cL >= maxX + margin || cT >= maxY + margin;
    }

    private int coveredFrom(java.util.List<View> chain) {
        return coveredFromView(view, chain);
    }

    /**
     * The deepest group of `chain` whose background hides everything drawn
     * before it where `target` is, or 0.
     */
    private static int coveredFromView(View target, java.util.List<View> chain) {
        int last = chain.size() - 1;
        for (View v : chain) {
            if (!movesOnly(v.getMatrix())) return 0;
        }
        RectF box = rectFScratch.get();
        box.set(0, 0, target.getWidth(), target.getHeight());
        int covered = 0;
        for (int k = last - 1; k >= 1; k--) {
            View child = chain.get(k + 1);
            ViewGroup group = (ViewGroup) chain.get(k);
            box.offset(child.getLeft() - group.getScrollX() + child.getTranslationX(),
                    child.getTop() - group.getScrollY() + child.getTranslationY());
            if (box.left >= 0 && box.top >= 0 && box.right <= group.getWidth() && box.bottom <= group.getHeight()
                    && opaque(group)) {
                covered = k;
                break;
            }
        }
        for (int k = 0; k <= covered; k++) {
            if (chain.get(k).getAlpha() < 1) return 0;
        }
        return covered;
    }

    /** Whether `matrix` only moves (a translation, or nothing). */
    private static boolean movesOnly(Matrix matrix) {
        if (matrix.isIdentity()) return true;
        float[] m = matrixValsScratch.get();
        matrix.getValues(m);
        return m[Matrix.MSCALE_X] == 1 && m[Matrix.MSCALE_Y] == 1
                && m[Matrix.MSKEW_X] == 0 && m[Matrix.MSKEW_Y] == 0
                && m[Matrix.MPERSP_0] == 0 && m[Matrix.MPERSP_1] == 0
                && m[Matrix.MPERSP_2] == 1;
    }

    /** Whether `view`'s background paints every pixel of its box opaquely (and nothing clips it). */
    static boolean opaque(View view) {
        android.graphics.drawable.Drawable background = view.getBackground();
        if (background instanceof android.graphics.drawable.ColorDrawable) {
            return android.graphics.Color.alpha(((android.graphics.drawable.ColorDrawable) background).getColor()) == 255
                    && background.getColorFilter() == null;
        }
        if (background instanceof Decor && view instanceof Box) {
            Decor decor = (Decor) background;
            return Decor.Color.alpha(decor.fill) == 255 && !decor.rounded() && decor.masks.length == 0
                    && decor.clipPath == null;
        }
        return false;
    }

    /**
     * Whether `view` draws nothing but its own blurred backdrop (a layer of a
     * progressive blur).
     */
    static boolean onlyBlurs(View view) {
        if (view.getClass() != Box.class || !(view.getBackground() instanceof Decor)) return false;
        Box box = (Box) view;
        return ((Decor) view.getBackground()).onlyBackdrop() && box.getChildCount() == 0
                && !box.hasShader() && view.getForeground() == null;
    }

    /** Draws the blurred backdrop (the caller clips to the view's shape). */
    void draw(Canvas canvas) {
        if (collapsedMode == 2) return;
        if (canvas.isHardwareAccelerated() && node.hasDisplayList()) canvas.drawRenderNode(node);
    }
}
