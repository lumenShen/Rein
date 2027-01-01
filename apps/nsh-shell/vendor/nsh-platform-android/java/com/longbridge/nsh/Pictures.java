package com.longbridge.nsh;

import android.annotation.TargetApi;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.HardwareRenderer;
import android.graphics.Picture;
import android.graphics.PixelFormat;
import android.graphics.PorterDuff;
import android.graphics.RecordingCanvas;
import android.graphics.RenderNode;
import android.hardware.HardwareBuffer;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.View;
import java.nio.ByteBuffer;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Pictures of what views draw, for the shaders that read them (`sample_content`,
 * `sample_backdrop`, `sample_from`, `sample_to`; API 29+).
 *
 * <p>For downscaled backdrop providers ({@link #takeAsync}), captures use a
 * zero-RenderThread-contention fast path whenever everything behind the provider
 * in its bounds can draw into a software {@link Picture}: the UI thread records
 * only the clip-culled views intersecting the strip (~0.1–0.2 ms, no
 * {@code syncAndDraw} / {@code postAndWait}), and a dedicated worker thread
 * rasterizes the tiny strip (e.g. 305×64 / 305×186 px) into a reused
 * {@code ARGB_8888} bitmap before posting pixels back to the main thread for
 * {@link Native#shaderInput}. When a hardware-only view (WebView, Video,
 * TextureView, SurfaceView, animated drawable, or layered effect) intersects
 * the provider, capture falls back seamlessly to an offscreen
 * {@link HardwareRenderer} driven by {@code FrameRenderRequest.setFrameCommitCallback}.
 */
@TargetApi(29)
final class Pictures {
    /** Draws the picture (in pixels, from its top-left). */
    interface Drawing {
        void draw(Canvas canvas);
    }

    /** Takes the rows (`stride` bytes apart; valid only during the call). */
    interface Sink {
        void take(ByteBuffer pixels, int width, int height, int stride);
    }

    /** Whether pictures can be taken here. */
    static boolean supported() {
        return android.os.Build.VERSION.SDK_INT >= 29;
    }

    private final RenderNode node = new RenderNode("nsh-picture");
    private HardwareRenderer renderer;
    private boolean rendererStarted;
    private ImageReader reader;
    private int width, height;

    /** Shared background worker thread for all async backdrop rasterizers (avoids per-provider threads). */
    private static HandlerThread sharedWorkerThread;
    private static Handler sharedWorkerHandler;

    private static synchronized Handler sharedWorker() {
        if (sharedWorkerHandler == null) {
            sharedWorkerThread = new HandlerThread("nsh-picture-in");
            sharedWorkerThread.start();
            sharedWorkerHandler = new Handler(sharedWorkerThread.getLooper());
        }
        return sharedWorkerHandler;
    }

    // Async provider state
    private volatile long handle;
    private volatile int shaderInputId, shaderInputKind;
    private volatile boolean asyncMode;
    private volatile Runnable onFrameReady;
    private volatile Runnable onPending;
    private final AtomicBoolean pictureInFlight = new AtomicBoolean();
    private volatile boolean picturePending;
    private boolean lastObserved;
    private Handler callbackHandler;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ConcurrentLinkedQueue<ByteBuffer> pool = new ConcurrentLinkedQueue<>();
    private volatile int asyncGen;

    /** Per-worker software raster cache (owned exclusively by the callbackThread that uses it). */
    private static final class SwRaster {
        Bitmap bitmap;
        Canvas canvas;
        int w, h;

        Bitmap ensure(int width, int height) {
            if (bitmap == null || w != width || h != height) {
                if (bitmap != null) bitmap.recycle();
                bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                canvas = new Canvas(bitmap);
                w = width;
                h = height;
            }
            return bitmap;
        }

        void release() {
            if (bitmap != null) {
                bitmap.recycle();
                bitmap = null;
                canvas = null;
                w = h = 0;
            }
        }
    }
    private SwRaster swRaster;

    private final Executor frameExecutor = r -> {
        Handler h = callbackHandler;
        if (h != null) h.post(r);
    };
    private final Runnable commitCallback = this::handleCommittedFrame;

    /** `drawing` at `width` × `height` px, handed to `sink`; false where it could not be taken. */
    boolean take(int width, int height, Drawing drawing, Sink sink) {
        if (width <= 0 || height <= 0) return false;
        node.setPosition(0, 0, width, height);
        RecordingCanvas canvas = node.beginRecording(width, height);
        try {
            drawing.draw(canvas);
        } finally {
            node.endRecording();
        }
        try {
            if (asyncMode || reader == null || this.width != width || this.height != height) {
                release();
                ensureHardware(width, height, false);
            }
            renderer.createRenderRequest().setWaitForPresent(true).syncAndDraw();
            Image image = reader.acquireLatestImage();
            if (image == null) return false;
            try {
                Image.Plane plane = image.getPlanes()[0];
                sink.take(plane.getBuffer(), width, height, plane.getRowStride());
            } finally {
                image.close();
            }
            return true;
        } catch (RuntimeException e) {
            android.util.Log.w("nsh", "shader: no picture: " + e.getMessage());
            release();
            return false;
        }
    }

    /**
     * Non-blocking capture for downscaled backdrop providers.
     * Uses the software Picture + worker-thread raster path when no hardware-only view
     * intersects {@code view}'s bounds, avoiding all RenderThread / GPU / {@code postAndWait}
     * contention with the 120 Hz main window. Falls back to {@link HardwareRenderer} with
     * {@code FrameRenderRequest.setFrameCommitCallback} whenever needed.
     */
    boolean hasPending() {
        return picturePending;
    }

    boolean lastCaptureObserved() {
        return lastObserved;
    }

    boolean takeAsync(View view, int margin, int width, int height, float scale,
            long handle, int viewId, int input, Runnable onFrameReady, Runnable onPending) {
        if (width <= 0 || height <= 0 || handle == 0) return false;
        this.handle = handle;
        this.onFrameReady = onFrameReady;
        this.onPending = onPending;
        this.shaderInputId = viewId;
        this.shaderInputKind = input;

        if (!asyncMode || this.width != width || this.height != height) {
            release();
            asyncGen++;
            asyncMode = true;
            this.width = width;
            this.height = height;
            callbackHandler = sharedWorker();
            swRaster = new SwRaster();
        }

        if (!pictureInFlight.compareAndSet(false, true)) {
            picturePending = true;
            return true;
        }

        Picture pic = new Picture();
        Canvas c = pic.beginRecording(width, height);
        boolean swOk;
        try {
            if (scale != 1f) c.scale(scale, scale);
            if (margin != 0) c.translate(margin, margin);
            swOk = Backdrop.behindCulledSoftware(c, view, margin);
        } finally {
            pic.endRecording();
        }
        lastObserved = swOk && Backdrop.isCoveredByBox(view);
        if (swOk) {
            final int gen = asyncGen;
            final int outW = width, outH = height;
            final SwRaster raster = swRaster;
            Handler worker = callbackHandler;
            if (worker == null || raster == null) {
                pictureInFlight.set(false);
                return false;
            }
            worker.post(() -> rasterizePictureOnWorker(raster, pic, outW, outH, gen));
            return true;
        }

        // Hardware fallback: offscreen HardwareRenderer + setFrameCommitCallback.
        try {
            if (reader == null || renderer == null) {
                ensureHardware(width, height, true);
            }
            node.setPosition(0, 0, width, height);
            RecordingCanvas canvas = node.beginRecording(width, height);
            try {
                if (scale != 1f) canvas.scale(scale, scale);
                if (margin != 0) canvas.translate(margin, margin);
                Backdrop.behindCulled(canvas, view);
            } finally {
                node.endRecording();
            }
            renderer.setContentRoot(node);
            renderer.createRenderRequest()
                    .setWaitForPresent(false)
                    .setFrameCommitCallback(frameExecutor, commitCallback)
                    .syncAndDraw();
            return true;
        } catch (RuntimeException e) {
            android.util.Log.w("nsh", "shader: async hw picture failed: " + e.getMessage());
            pictureInFlight.set(false);
            return false;
        }
    }

    private void ensureHardware(int w, int h, boolean start) {
        reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2,
                HardwareBuffer.USAGE_CPU_READ_OFTEN | HardwareBuffer.USAGE_GPU_COLOR_OUTPUT);
        renderer = new HardwareRenderer();
        renderer.setOpaque(false);
        renderer.setSurface(reader.getSurface());
        renderer.setContentRoot(node);
        if (start) {
            renderer.start();
            rendererStarted = true;
        } else {
            rendererStarted = false;
        }
        this.width = w;
        this.height = h;
    }

    private void rasterizePictureOnWorker(SwRaster raster, Picture pic, int w, int h, int gen) {
        if (gen != asyncGen || !asyncMode) {
            finishFrame(null, 0, 0, gen);
            return;
        }
        ByteBuffer tight = null;
        try {
            Bitmap bmp = raster.ensure(w, h);
            raster.canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR);
            raster.canvas.drawPicture(pic);
            int bytes = w * h * 4;
            tight = acquireBuffer(bytes);
            tight.clear();
            tight.limit(bytes);
            bmp.copyPixelsToBuffer(tight);
            tight.flip();
        } catch (RuntimeException e) {
            if (tight != null) {
                pool.offer(tight);
                tight = null;
            }
            android.util.Log.w("nsh", "shader: sw picture failed: " + e.getMessage());
        }
        finishFrame(tight, w, h, gen);
    }

    private void handleCommittedFrame() {
        final int gen = asyncGen;
        ImageReader r = reader;
        if (r == null || gen != asyncGen || !asyncMode) {
            finishFrame(null, 0, 0, gen);
            return;
        }
        Image image;
        try {
            image = r.acquireLatestImage();
        } catch (RuntimeException e) {
            finishFrame(null, 0, 0, gen);
            return;
        }
        if (image == null) {
            finishFrame(null, 0, 0, gen);
            return;
        }
        ByteBuffer tight = null;
        final int w, h;
        try {
            w = image.getWidth();
            h = image.getHeight();
            int bytes = w * h * 4;
            tight = acquireBuffer(bytes);
            tight.clear();
            Image.Plane plane = image.getPlanes()[0];
            ByteBuffer buf = plane.getBuffer();
            int stride = plane.getRowStride(), rowBytes = w * 4;
            if (stride == rowBytes) {
                buf.limit(Math.min(buf.capacity(), bytes));
                buf.position(0);
                tight.put(buf);
            } else {
                for (int y = 0; y < h; y++) {
                    int pos = y * stride;
                    if (pos + rowBytes > buf.capacity()) break;
                    buf.limit(pos + rowBytes).position(pos);
                    tight.put(buf);
                }
            }
            tight.flip();
        } catch (RuntimeException e) {
            if (tight != null) {
                pool.offer(tight);
                tight = null;
            }
            finishFrame(null, 0, 0, gen);
            return;
        } finally {
            image.close();
        }
        finishFrame(tight, w, h, gen);
    }

    private ByteBuffer acquireBuffer(int bytes) {
        ByteBuffer buf = pool.poll();
        while (buf != null && buf.capacity() < bytes) {
            buf = pool.poll();
        }
        return buf != null ? buf : ByteBuffer.allocateDirect(bytes);
    }

    private void finishFrame(final ByteBuffer tight, final int w, final int h, final int gen) {
        final long handleNow = handle;
        final int iid = shaderInputId, ikind = shaderInputKind;
        mainHandler.post(() -> {
            boolean runPending = false;
            try {
                if (gen == asyncGen && asyncMode && tight != null && handleNow != 0) {
                    boolean wf = Native.shaderInput(handleNow, iid, ikind, tight, w, h, w * 4);
                    if (wf) {
                        Runnable cb = onFrameReady;
                        if (cb != null) cb.run();
                    }
                }
            } finally {
                if (tight != null && pool.size() < 4) pool.offer(tight);
                if (gen == asyncGen) {
                    pictureInFlight.set(false);
                    if (picturePending && asyncMode) {
                        picturePending = false;
                        runPending = true;
                    }
                }
            }
            if (runPending) {
                Runnable pending = onPending;
                if (pending != null) pending.run();
            }
        });
    }

    /** Frees the reader, renderer, and software bitmap cache (shared worker stays alive). */
    void release() {
        asyncGen++;
        asyncMode = false;
        lastObserved = false;
        pictureInFlight.set(false);
        picturePending = false;
        Handler h = callbackHandler;
        SwRaster oldRaster = swRaster;
        callbackHandler = null;
        swRaster = null;
        if (h != null && oldRaster != null) {
            h.post(oldRaster::release);
        }
        if (renderer != null) {
            if (rendererStarted) renderer.stop();
            rendererStarted = false;
            renderer.destroy();
            renderer = null;
        }
        if (reader != null) {
            reader.close();
            reader = null;
        }
        pool.clear();
        this.width = 0;
        this.height = 0;
    }

    /**
     * Draws what lies behind `view` (`Backdrop.behindCulled`: the window's deepest
     * opaque ancestor down to it), `view`'s top-left at the origin.
     */
    static void drawBehind(Canvas canvas, View view) {
        Backdrop.behindCulled(canvas, view);
    }

    /**
     * Draws `views` one over the other where they are, from `base`'s top-left
     * (a dialog's window and the app's view may sit apart on the screen).
     */
    static void drawViews(Canvas canvas, View base, View... views) {
        int[] origin = new int[2], at = new int[2];
        base.getLocationOnScreen(origin);
        for (View v : views) {
            if (v == null || v.getWidth() <= 0) continue;
            v.getLocationOnScreen(at);
            int saved = canvas.save();
            canvas.translate(at[0] - origin[0], at[1] - origin[1]);
            v.draw(canvas);
            canvas.restoreToCount(saved);
        }
    }
}
