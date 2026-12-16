package dev.rein.run;

import android.content.Context;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;

import java.util.ArrayList;
import java.util.Locale;

/**
 * 跑步后台提示音：节拍器、间歇/语音提示音、系统 TTS。
 *
 * 不依赖 WebView JS 定时器：节拍器在独立 HandlerThread 上用 postAtTime 精确排程
 * （按微秒级时间轴累积间隔，避免逐拍漂移）。所有调用失败都静默降级，不影响跑步记录。
 */
public final class RunAudio {
    private static HandlerThread thread;
    private static Handler handler;
    private static ToneGenerator tone;

    private static int bpm = 180;
    private static int beatsPerBar = 4;
    private static int beatIndex = 0;
    private static double nextBeatUptimeMs = 0.0;

    private static TextToSpeech tts;
    private static boolean ttsReady = false;
    private static String pendingSpeech = null;
    private static final ArrayList<Runnable> intervalRunnables = new ArrayList<>();

    private RunAudio() {}

    private static synchronized void ensureTone() {
        if (handler != null && tone != null) {
            return;
        }
        try {
            if (thread == null) {
                thread = new HandlerThread("rein-run-audio");
                thread.start();
            }
            handler = new Handler(thread.getLooper());
            tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 85);
        } catch (Throwable error) {
            handler = null;
            tone = null;
        }
    }

    private static final Runnable beatRunnable = new Runnable() {
        @Override
        public void run() {
            synchronized (RunAudio.class) {
                if (handler == null || tone == null) {
                    return;
                }
                boolean accent = beatIndex == 0;
                try {
                    tone.startTone(
                            accent ? ToneGenerator.TONE_PROP_ACK : ToneGenerator.TONE_PROP_BEEP,
                            accent ? 70 : 45);
                } catch (Throwable ignored) {
                    // 音频设备不可用时保持节拍调度但不崩溃。
                }
                beatIndex = (beatIndex + 1) % Math.max(1, beatsPerBar);
                double periodMs = 60_000.0 / Math.max(30, Math.min(240, bpm));
                nextBeatUptimeMs += periodMs;
                long now = SystemClock.uptimeMillis();
                if (nextBeatUptimeMs < now) {
                    // 系统卡顿时重新对齐，避免积压后连发。
                    nextBeatUptimeMs = now + periodMs;
                }
                handler.postAtTime(this, (long) Math.ceil(nextBeatUptimeMs));
            }
        }
    };

    public static synchronized boolean startMetronome(int bpmIn, int beatsIn) {
        ensureTone();
        if (handler == null || tone == null) {
            return false;
        }
        bpm = Math.max(30, Math.min(240, bpmIn));
        beatsPerBar = Math.max(1, Math.min(8, beatsIn));
        beatIndex = 0;
        handler.removeCallbacks(beatRunnable);
        nextBeatUptimeMs = SystemClock.uptimeMillis();
        handler.postAtTime(beatRunnable, (long) nextBeatUptimeMs);
        return true;
    }

    public static synchronized void stopMetronome() {
        if (handler != null) {
            handler.removeCallbacks(beatRunnable);
        }
    }

    public static synchronized boolean playCue(String kind, float volume) {
        ensureTone();
        if (tone == null) {
            return false;
        }
        String key = kind == null ? "alert" : kind;
        int toneType;
        int durationMs;
        switch (key) {
            case "accent":
                toneType = ToneGenerator.TONE_PROP_ACK;
                durationMs = 70;
                break;
            case "beat":
                toneType = ToneGenerator.TONE_PROP_BEEP;
                durationMs = 45;
                break;
            case "countdown":
                toneType = ToneGenerator.TONE_PROP_BEEP2;
                durationMs = 80;
                break;
            case "finish":
                toneType = ToneGenerator.TONE_PROP_PROMPT;
                durationMs = 220;
                break;
            case "alert":
            default:
                toneType = ToneGenerator.TONE_PROP_ACK;
                durationMs = 130;
                break;
        }
        try {
            tone.startTone(toneType, durationMs);
            return true;
        } catch (Throwable error) {
            return false;
        }
    }

    /**
     * 后台循环/热身训练：按 epoch 毫秒绝对时间排程一次提示（提示音 + 可选 TTS）。
     * 调度在独立 HandlerThread 上，不依赖 WebView JS 定时器。
     */
    public static synchronized boolean scheduleCue(
            long atEpochMs, String kind, String text, Context context) {
        ensureTone();
        if (handler == null) {
            return false;
        }
        final String cueKind = kind == null ? "alert" : kind;
        final String cueText = text;
        final Context appContext = context == null ? null : context.getApplicationContext();
        long delayMs = Math.max(0L, atEpochMs - System.currentTimeMillis());
        Runnable runnable = new Runnable() {
            @Override
            public void run() {
                playCue(cueKind, 0.85f);
                if (cueText != null && !cueText.isEmpty() && appContext != null) {
                    speak(appContext, cueText);
                }
            }
        };
        intervalRunnables.add(runnable);
        handler.postDelayed(runnable, delayMs);
        return true;
    }

    /** 取消所有尚未触发的循环/训练提示。 */
    public static synchronized void cancelInterval() {
        if (handler != null) {
            for (Runnable runnable : intervalRunnables) {
                handler.removeCallbacks(runnable);
            }
        }
        intervalRunnables.clear();
    }

    private static synchronized void ensureTts(Context context) {
        if (tts != null) {
            return;
        }
        try {
            Context app = context.getApplicationContext();
            tts = new TextToSpeech(app, new TextToSpeech.OnInitListener() {
                @Override
                public void onInit(int status) {
                    synchronized (RunAudio.class) {
                        if (status != TextToSpeech.SUCCESS) {
                            ttsReady = false;
                            return;
                        }
                        ttsReady = true;
                        try {
                            int zh = tts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                            if (zh == TextToSpeech.LANG_MISSING_DATA
                                    || zh == TextToSpeech.LANG_NOT_SUPPORTED) {
                                tts.setLanguage(Locale.getDefault());
                            }
                        } catch (Throwable ignored) {
                            // 语言设置失败时沿用系统默认。
                        }
                        if (pendingSpeech != null) {
                            String text = pendingSpeech;
                            pendingSpeech = null;
                            try {
                                tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "rein-run");
                            } catch (Throwable ignored) {
                                // 忽略 TTS 失败。
                            }
                        }
                    }
                }
            });
        } catch (Throwable error) {
            tts = null;
            ttsReady = false;
        }
    }

    public static synchronized boolean speak(Context context, String text) {
        if (text == null) {
            return false;
        }
        String trimmed = text.trim();
        if (trimmed.isEmpty()) {
            return false;
        }
        ensureTts(context);
        if (tts == null) {
            return false;
        }
        if (!ttsReady) {
            pendingSpeech = trimmed;
            return true;
        }
        try {
            return tts.speak(trimmed, TextToSpeech.QUEUE_ADD, null, "rein-run") == TextToSpeech.SUCCESS;
        } catch (Throwable error) {
            return false;
        }
    }
}
