package com.longbridge.nsh;

import android.annotation.TargetApi;
import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.RenderEffect;
import android.graphics.RuntimeShader;
import android.graphics.Shader;
import android.view.View;
import android.view.ViewGroup;

/**
 * Collapses a sibling stack of identical-geometry, linear-masked progressive blur
 * layers (e.g. {@code GradualBlur} with 5 stacked {@code backdropFilter: blur} +
 * {@code maskImage} views) into a single two-pass separable AGSL {@link RenderEffect}
 * on API 33+.
 *
 * <p>Mathematically equivalent to compositing each slice over the unblurred backdrop
 * bottom-to-top: at every normalized coordinate {@code t} along the linear mask axis,
 * the exact Porter-Duff SRC_OVER stack yields total opacity {@code alpha(t)} and
 * effective variance {@code sigma_eff(t)^2 = sum_k w_k(t) * sigma_k^2 / alpha(t)}.
 * Both are baked into a 64x1 linear-interpolated LUT bound via {@code setInputBuffer}
 * (no sRGB gamma distortion), turning N separate HWUI offscreen backdrop layers +
 * 2N blur passes + N {@code saveLayer} DST_IN mask passes into 1 backdrop layer +
 * 2 lightweight 1D Gaussian passes with zero {@code saveLayer}.
 */
@TargetApi(33)
final class ProgressiveBlur {
    private static final int LUT_SIZE = 64;
    /**
     * Max scaled sigma handled by the 4-pair bilinear 1D Gaussian kernel (reaches +-8px,
     * >= 3.2*sigma -> > 99.86% Gaussian mass). Snaps to exact 0.5x downsampling when
     * maxSigma is in (MAX_SIGMA, 2*MAX_SIGMA], cutting GPU pixel work 4x with ~0.25/255 error.
     */
    static final float MAX_SIGMA = 2.5f;

    private static final String H_AGSL =
            "uniform shader in_src;\n"
            + "uniform shader u_lut;\n"
            + "uniform float2 u_size;\n"
            + "uniform float2 u_axis;\n"
            + "uniform float u_bias;\n"
            + "uniform float u_maxSigma;\n"
            + "half4 main(float2 coord) {\n"
            + "  float2 lo = float2(0.5);\n"
            + "  float2 hi = max(lo, u_size - float2(0.5));\n"
            + "  float2 c = clamp(coord, lo, hi);\n"
            + "  float t = clamp(dot(coord, u_axis) + u_bias, 0.0, 1.0);\n"
            + "  half4 lut = u_lut.eval(float2(t * 63.0 + 0.5, 0.5));\n"
            + "  float sigma = float(lut.r) * u_maxSigma;\n"
            + "  if (sigma <= 0.15) return in_src.eval(c);\n"
            + "  float inv2s2 = 0.5 / (sigma * sigma);\n"
            + "  float step1 = exp(-inv2s2);\n"
            + "  float step2 = step1 * step1;\n"
            + "  float ratio = step1;\n"
            + "  float w = 1.0;\n"
            + "  half4 acc = in_src.eval(c);\n"
            + "  float wsum = 1.0;\n"
            + "  for (int k = 1; k <= 4; k++) {\n"
            + "    w *= ratio; ratio *= step2; float w1 = w;\n"
            + "    w *= ratio; ratio *= step2; float w2 = w;\n"
            + "    float wp = w1 + w2;\n"
            + "    if (wp < 0.004) break;\n"
            + "    float off = float(2 * k - 1) + (w2 / wp);\n"
            + "    float2 d = float2(off, 0.0);\n"
            + "    acc += (in_src.eval(clamp(coord + d, lo, hi)) + in_src.eval(clamp(coord - d, lo, hi))) * half(wp);\n"
            + "    wsum += 2.0 * wp;\n"
            + "  }\n"
            + "  return acc * half(1.0 / wsum);\n"
            + "}\n";

    private static final String V_AGSL =
            "uniform shader in_src;\n"
            + "uniform shader u_lut;\n"
            + "uniform float2 u_size;\n"
            + "uniform float2 u_axis;\n"
            + "uniform float u_bias;\n"
            + "uniform float u_maxSigma;\n"
            + "half4 main(float2 coord) {\n"
            + "  float t = clamp(dot(coord, u_axis) + u_bias, 0.0, 1.0);\n"
            + "  half4 lut = u_lut.eval(float2(t * 63.0 + 0.5, 0.5));\n"
            + "  float alpha = float(lut.g);\n"
            + "  if (alpha <= 0.002) return half4(0.0);\n"
            + "  float2 lo = float2(0.5);\n"
            + "  float2 hi = max(lo, u_size - float2(0.5));\n"
            + "  float2 c = clamp(coord, lo, hi);\n"
            + "  float sigma = float(lut.r) * u_maxSigma;\n"
            + "  if (sigma <= 0.15) return in_src.eval(c) * half(alpha);\n"
            + "  float inv2s2 = 0.5 / (sigma * sigma);\n"
            + "  float step1 = exp(-inv2s2);\n"
            + "  float step2 = step1 * step1;\n"
            + "  float ratio = step1;\n"
            + "  float w = 1.0;\n"
            + "  half4 acc = in_src.eval(c);\n"
            + "  float wsum = 1.0;\n"
            + "  for (int k = 1; k <= 4; k++) {\n"
            + "    w *= ratio; ratio *= step2; float w1 = w;\n"
            + "    w *= ratio; ratio *= step2; float w2 = w;\n"
            + "    float wp = w1 + w2;\n"
            + "    if (wp < 0.004) break;\n"
            + "    float off = float(2 * k - 1) + (w2 / wp);\n"
            + "    float2 d = float2(0.0, off);\n"
            + "    acc += (in_src.eval(clamp(coord + d, lo, hi)) + in_src.eval(clamp(coord - d, lo, hi))) * half(wp);\n"
            + "    wsum += 2.0 * wp;\n"
            + "  }\n"
            + "  return acc * half(alpha / wsum);\n"
            + "}\n";

    /** Contiguous sibling stack descriptor returned by {@link #findStack(View)}. */
    static final class Stack {
        final ViewGroup parent;
        final int start, end; // inclusive child indices
        final int selfIndex;
        final float maxBlurPx;
        final float scale;
        final float angleDeg;

        Stack(ViewGroup parent, int start, int end, int selfIndex, float maxBlurPx, float scale, float angleDeg) {
            this.parent = parent;
            this.start = start;
            this.end = end;
            this.selfIndex = selfIndex;
            this.maxBlurPx = maxBlurPx;
            this.scale = scale;
            this.angleDeg = angleDeg;
        }

        boolean isLeader() {
            return selfIndex == start;
        }
    }

    /** Cached effect instance on the leader {@link Backdrop}. */
    static final class Cached {
        final long key;
        final int sw, sh;
        final RenderEffect effect;

        Cached(long key, int sw, int sh, RenderEffect effect) {
            this.key = key;
            this.sw = sw;
            this.sh = sh;
            this.effect = effect;
        }
    }

    private ProgressiveBlur() {}

    /** Whether {@code v} is a single linear-masked blur-only slice eligible for stack collapse. */
    private static boolean isSlice(View v) {
        if (v.getVisibility() != View.VISIBLE || v.getAlpha() != 1f || !v.getMatrix().isIdentity()) return false;
        if (!Backdrop.onlyBlurs(v)) return false;
        Decor d = (Decor) v.getBackground();
        if (d.backdrop == null || d.backdrop.blurPx() <= 0f) return false;
        if (d.rounded() || d.clipPath != null || d.masks.length != 1) return false;
        Decor.Gradient g = d.masks[0];
        return (g.kind == 0 || g.kind == 1) && !g.repeating && g.colors != null && g.colors.length >= 2;
    }

    private static float resolveAngle(Decor.Gradient g, float w, float h) {
        if (g.kind == 1) {
            float a = (float) Math.toDegrees(Math.atan2(h, w));
            return g.right ? (g.bottom ? 90f + a : 90f - a) : (g.bottom ? 270f - a : 270f + a);
        }
        return g.angle;
    }

    private static float normAngle(float deg) {
        float a = deg % 360f;
        return a < 0f ? a + 360f : a;
    }

    /**
     * Finds the maximal contiguous run of identical-geometry, same-axis progressive-blur
     * siblings containing {@code view}, or {@code null} when fewer than 2 slices qualify.
     */
    static Stack findStack(View view) {
        if (!isSlice(view)) return null;
        if (!(view.getParent() instanceof ViewGroup)) return null;
        ViewGroup parent = (ViewGroup) view.getParent();
        int n = parent.getChildCount();
        if (n < 2) return null;
        int self = -1;
        for (int i = 0; i < n; i++) {
            if (parent.getChildAt(i) == view) {
                self = i;
                break;
            }
        }
        if (self < 0) return null;
        int l = view.getLeft(), t = view.getTop(), w = view.getWidth(), h = view.getHeight();
        if (w <= 0 || h <= 0) return null;
        float angle = normAngle(resolveAngle(((Decor) view.getBackground()).masks[0], w, h));

        int start = self, end = self;
        while (start > 0 && matches(parent.getChildAt(start - 1), l, t, w, h, angle)) start--;
        while (end + 1 < n && matches(parent.getChildAt(end + 1), l, t, w, h, angle)) end++;
        if (end - start + 1 < 2 || end - start + 1 > 16) return null;

        float maxBlur = 0f;
        for (int i = start; i <= end; i++) {
            float b = ((Decor) parent.getChildAt(i).getBackground()).backdrop.blurPx();
            if (b > maxBlur) maxBlur = b;
        }
        float maxSigma = 0.57735f * maxBlur + 0.5f;
        float scale;
        if (maxSigma <= MAX_SIGMA) {
            scale = 1f;
        } else if (maxSigma * 0.5f <= MAX_SIGMA) {
            scale = 0.5f;
        } else {
            scale = MAX_SIGMA / maxSigma;
        }
        return new Stack(parent, start, end, self, maxBlur, scale, angle);
    }

    private static boolean matches(View v, int l, int t, int w, int h, float angle) {
        if (!isSlice(v)) return false;
        if (v.getLeft() != l || v.getTop() != t || v.getWidth() != w || v.getHeight() != h) return false;
        float a = normAngle(resolveAngle(((Decor) v.getBackground()).masks[0], w, h));
        float diff = Math.abs(a - angle);
        return diff < 0.25f || Math.abs(diff - 360f) < 0.25f;
    }

    /** Stable fingerprint of the stack's blur radii and mask stops at {@code (sw, sh)}. */
    static long key(Stack stack, int sw, int sh, int w, int h) {
        long hash = 1469598103934665603L;
        hash = mix(hash, sw);
        hash = mix(hash, sh);
        hash = mix(hash, stack.end - stack.start + 1);
        hash = mix(hash, Float.floatToIntBits(stack.angleDeg));
        double rad = Math.toRadians(stack.angleDeg);
        float lenFull = (float) (Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)));
        for (int i = stack.start; i <= stack.end; i++) {
            Decor d = (Decor) stack.parent.getChildAt(i).getBackground();
            hash = mix(hash, Float.floatToIntBits(d.backdrop.blurPx()));
            Decor.Gradient g = d.masks[0];
            g.place(lenFull, 1f);
            int[] cols = g.drawnColors;
            float[] pos = g.drawnPositions;
            hash = mix(hash, cols.length);
            for (int k = 0; k < cols.length; k++) {
                hash = mix(hash, cols[k] >>> 24);
                hash = mix(hash, Float.floatToIntBits(pos[k]));
            }
        }
        return hash;
    }

    private static long mix(long h, int v) {
        h ^= (v & 0xffffffffL);
        return h * 1099511628211L;
    }

    /** Evaluates the alpha channel (0..1) of linear mask gradient {@code g} at {@code t} in [0, 1]. */
    private static float maskAlpha(Decor.Gradient g, float t) {
        int[] cols = g.drawnColors;
        float[] pos = g.drawnPositions;
        int n = cols.length;
        if (n == 0) return 0f;
        if (t <= pos[0]) return (cols[0] >>> 24) / 255f;
        if (t >= pos[n - 1]) return (cols[n - 1] >>> 24) / 255f;
        for (int i = 0; i + 1 < n; i++) {
            if (t <= pos[i + 1]) {
                float a0 = (cols[i] >>> 24) / 255f;
                float a1 = (cols[i + 1] >>> 24) / 255f;
                float span = pos[i + 1] - pos[i];
                if (span <= 1e-6f) return a1;
                return a0 + (a1 - a0) * ((t - pos[i]) / span);
            }
        }
        return (cols[n - 1] >>> 24) / 255f;
    }

    /** Builds or returns the cached chained H+V AGSL {@link RenderEffect} for {@code stack}. */
    static Cached buildOrReuse(Cached existing, Stack stack, int sw, int sh, int w, int h) {
        long k = key(stack, sw, sh, w, h);
        if (existing != null && existing.key == k && existing.sw == sw && existing.sh == sh) {
            return existing;
        }
        try {
            int count = stack.end - stack.start + 1;
            double rad = Math.toRadians(stack.angleDeg);
            float sin = (float) Math.sin(rad), cos = (float) Math.cos(rad);
            float lenFull = Math.max(1e-3f, Math.abs(w * sin) + Math.abs(h * cos));
            float lenScaled = Math.max(1e-3f, Math.abs(sw * sin) + Math.abs(sh * cos));
            float ax = sin / lenScaled;
            float ay = -cos / lenScaled;
            float bias = 0.5f - 0.5f * (sw * ax + sh * ay);

            Decor.Gradient[] masks = new Decor.Gradient[count];
            float[] sigmas = new float[count];
            float maxSigmaScaled = 0f;
            for (int i = 0; i < count; i++) {
                Decor d = (Decor) stack.parent.getChildAt(stack.start + i).getBackground();
                masks[i] = d.masks[0];
                masks[i].place(lenFull, 1f);
                // Convert CSS blur radius to Skia sigma, then scale into the node's pixel space.
                float s = (0.57735f * d.backdrop.blurPx() + 0.5f) * stack.scale;
                sigmas[i] = s;
                if (s > maxSigmaScaled) maxSigmaScaled = s;
            }
            if (maxSigmaScaled <= 1e-4f) return null;

            float[] lutSigma = new float[LUT_SIZE];
            float[] lutAlpha = new float[LUT_SIZE];
            int firstActive = -1;
            for (int j = 0; j < LUT_SIZE; j++) {
                float t = j / (float) (LUT_SIZE - 1);
                float rem = 1f;
                float sigmaSqSum = 0f;
                for (int i = count - 1; i >= 0; i--) {
                    float a = maskAlpha(masks[i], t);
                    float wi = rem * a;
                    rem *= (1f - a);
                    sigmaSqSum += wi * sigmas[i] * sigmas[i];
                }
                float totalAlpha = Math.max(0f, Math.min(1f, 1f - rem));
                lutAlpha[j] = totalAlpha;
                if (totalAlpha > 1e-4f) {
                    lutSigma[j] = (float) Math.sqrt(sigmaSqSum / totalAlpha);
                    if (firstActive < 0) firstActive = j;
                }
            }
            // Extend sigma across zero-alpha edges so H-pass blurs smoothly right up to the ramp start.
            if (firstActive >= 0) {
                for (int j = 0; j < firstActive; j++) lutSigma[j] = lutSigma[firstActive];
                for (int j = firstActive + 1; j < LUT_SIZE; j++) {
                    if (lutAlpha[j] <= 1e-4f) lutSigma[j] = lutSigma[j - 1];
                }
            }

            int[] pixels = new int[LUT_SIZE];
            for (int j = 0; j < LUT_SIZE; j++) {
                int r = Math.max(0, Math.min(255, Math.round((lutSigma[j] / maxSigmaScaled) * 255f)));
                int g = Math.max(0, Math.min(255, Math.round(lutAlpha[j] * 255f)));
                pixels[j] = 0xff000000 | (r << 16) | (g << 8);
            }
            Bitmap lutBitmap = Bitmap.createBitmap(pixels, LUT_SIZE, 1, Bitmap.Config.ARGB_8888);
            BitmapShader lutShader = new BitmapShader(lutBitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
            lutShader.setFilterMode(BitmapShader.FILTER_MODE_LINEAR);

            RuntimeShader hShader = new RuntimeShader(H_AGSL);
            hShader.setInputBuffer("u_lut", lutShader);
            hShader.setFloatUniform("u_size", (float) sw, (float) sh);
            hShader.setFloatUniform("u_axis", ax, ay);
            hShader.setFloatUniform("u_bias", bias);
            hShader.setFloatUniform("u_maxSigma", maxSigmaScaled);

            RuntimeShader vShader = new RuntimeShader(V_AGSL);
            vShader.setInputBuffer("u_lut", lutShader);
            vShader.setFloatUniform("u_size", (float) sw, (float) sh);
            vShader.setFloatUniform("u_axis", ax, ay);
            vShader.setFloatUniform("u_bias", bias);
            vShader.setFloatUniform("u_maxSigma", maxSigmaScaled);

            RenderEffect hEffect = RenderEffect.createRuntimeShaderEffect(hShader, "in_src");
            RenderEffect vEffect = RenderEffect.createRuntimeShaderEffect(vShader, "in_src");
            RenderEffect chain = RenderEffect.createChainEffect(vEffect, hEffect);
            return new Cached(k, sw, sh, chain);
        } catch (RuntimeException e) {
            android.util.Log.w("nsh", "progressive blur fallback: " + e.getMessage());
            return null;
        }
    }
}
