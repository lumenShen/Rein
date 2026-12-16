// 跑步页专属配置面板：右上角设置入口打开，包含
// 节拍器 / 语音音频提醒 / 组间、热身循环器 / 轨迹工具。
// 所有后台/持续采样开关下都明确提示权限、常驻通知与耗电影响。

import { Picker, Scroll, Storage, Text, View, computed, effect, signal } from "nsh";
import { Input } from "nsh/base";
import type { JSX } from "nsh";
import { Icon } from "../Icon";
import {
  RUN_TOOL_CONFIG_STORAGE_KEY,
  RUN_TOOL_CONFIG_DEFAULT,
  parseRunToolConfig,
  serializeRunToolConfig,
  type RunToolConfig,
} from "../../lib/runPrefs";
import {
  clampBpm,
  createMetronomeState,
  planBeats,
  setMetronomeBpm,
  startMetronome,
  setMetronomeTimeSignature,
  stopMetronome,
  tapTempo,
  type MetronomeState,
  type PlannedBeat,
} from "../../lib/tools/metronome";
import {
  INTERVAL_PRESETS,
  buildIntervalCues,
  createIntervalSession,
  currentStep,
  pause as pauseIntervalSession,
  remainingSeconds,
  resume as resumeIntervalSession,
  skip as skipIntervalStep,
  start as startIntervalSession,
  tick as tickIntervalSession,
  totalProgress,
  type IntervalEvent,
  type IntervalSession,
} from "../../lib/tools/interval";
import {
  buildRunAlerts,
  normalizeAlertSettings,
  parseCadenceTarget,
  parseHeartRateTarget,
  parsePaceTarget,
  type AlertSettings,
} from "../../lib/tools/alerts";
import {
  cancelNativeIntervalCues,
  disposeRunSounds,
  playCue,
  playHaptic,
  primeRunSounds,
  scheduleNativeIntervalCues,
  speakRunAlert,
  startNativeMetronome,
  stopNativeMetronome,
} from "../../lib/runAudio";
import { buildGpx, parseGpx, trackSummaryForTools } from "../../lib/gpx";
import type { RunPoint } from "../../lib/run";
import { runBridge } from "../../host/run";
import { focusRing, METRICS, palette } from "../../theme";
import { DrawerGrabber, createDrawerDrag, sheetSurface } from "../Drawer";
import { createPresence } from "../../lib/motionRuntime";

export interface RunToolsSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly phase: "ready" | "running" | "paused" | "summary";
  readonly points: readonly RunPoint[];
  readonly distanceM: number;
  readonly paceSPerKm: number | null;
  readonly autoPaused: boolean;
  readonly bpm: number | null | undefined;
  readonly cadenceSpm: number | null;
  readonly onClose: () => void;
  readonly onNotice?: (text: string) => void;
  readonly onReplayTrack?: (track: readonly RunPoint[], name: string) => void;
}

type ToolsView = "root" | "metronome" | "voice" | "interval" | "track";

function Switch(props: {
  readonly on: boolean;
  readonly label: string;
  readonly testID: string;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <View
      role="switch"
      testID={props.testID}
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.on }}
      onPress={() => props.onPress()}
      style={{
        width: 42,
        height: 26,
        borderRadius: 13,
        padding: 2,
        backgroundColor: props.on ? c().success : c().fill4,
        alignItems: props.on ? "flex-end" : "flex-start",
        flexShrink: 0,
      }}
    >
      <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: "#fff" }} />
    </View>
  );
}

function cardStyle() {
  const c = palette();
  return {
    padding: 12,
    borderRadius: 14,
    backgroundColor: c.panelBg,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
  } as const;
}

function smallButton(bg: string, fg: string) {
  return {
    height: 32,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: 16,
    backgroundColor: bg,
    alignItems: "center",
    justifyContent: "center",
  } as const;
}

function formatSeconds(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function presetTotalSec(steps: readonly { readonly durationSec: number }[]): number {
  let total = 0;
  for (const step of steps) total += step.durationSec;
  return total;
}

type SubAlertKey = "kmSplit" | "pace" | "heartRate" | "autoPause" | "cadence";

export function RunToolsSheet(props: RunToolsSheetProps): JSX.Element {
  const c = () => palette();
  const view = signal<ToolsView>("root");
  const config = signal<RunToolConfig>(RUN_TOOL_CONFIG_DEFAULT);
  let configTouched = false;

  const updateConfig = (patch: Partial<RunToolConfig>) => {
    configTouched = true;
    const next: RunToolConfig = { ...config(), ...patch };
    config.set(next);
    void Storage.setItem(RUN_TOOL_CONFIG_STORAGE_KEY, serializeRunToolConfig(next)).catch(
      (error: unknown) => {
        console.log(`保存跑步工具设置失败：${String(error)}`);
      },
    );
  };

  // ── 节拍器 ──────────────────────────────────────────────────────────────
  const metroState = signal<MetronomeState>(createMetronomeState({ bpm: 180 }));
  const lastBeatIndex = signal(-1);
  let metroTimer: ReturnType<typeof setInterval> | null = null;
  let metroQueue: PlannedBeat[] = [];
  let metroPlanUntil = 0;
  let metroRunId = 0;
  let metroNativeActive = false;
  let metroNativePending = false;
  let tapTimes: number[] = [];
  const tapCount = signal(0);

  const stopMetroTimer = () => {
    if (metroTimer !== null) {
      clearInterval(metroTimer);
      metroTimer = null;
    }
    metroQueue = [];
  };

  const syncNativeMetronome = () => {
    const st = metroState();
    if (!st.running) {
      metroRunId += 1;
      metroNativeActive = false;
      metroNativePending = false;
      void stopNativeMetronome();
      return;
    }
    metroRunId += 1;
    const runId = metroRunId;
    metroNativeActive = false;
    metroNativePending = true;
    void startNativeMetronome(st.bpm, st.beatsPerBar).then((ok) => {
      if (runId !== metroRunId || !metroState().running) return;
      metroNativePending = false;
      metroNativeActive = ok;
    });
  };

  const metroPump = () => {
    const st = metroState();
    if (!st.running) return;
    const now = Date.now();
    if (metroPlanUntil <= 0 || now - metroPlanUntil > 500) {
      metroPlanUntil = now;
      metroQueue = [];
    }
    const until = now + 120;
    if (until > metroPlanUntil) {
      for (const beat of planBeats(st, metroPlanUntil, until)) {
        metroQueue.push(beat);
      }
      metroPlanUntil = until;
    }
    while (metroQueue.length > 0) {
      const next = metroQueue[0];
      if (next.atMs > now + 10) break;
      metroQueue.shift();
      if (next.atMs >= now - 120) {
        lastBeatIndex.set(next.beatIndex);
        if (!metroNativeActive && !metroNativePending) {
          void playCue(next.accent ? "accent" : "beat", 0.72, next.accent ? "medium" : null);
        }
      }
    }
  };

  const startMetro = () => {
    stopMetroTimer();
    void primeRunSounds();
    const now = Date.now();
    const base = setMetronomeBpm(metroState(), config().metronomeBpm);
    metroState.set(startMetronome(base, now));
    metroQueue = [];
    metroPlanUntil = now;
    metroTimer = setInterval(metroPump, 20);
    syncNativeMetronome();
    updateConfig({ metronome: true });
  };

  const stopMetro = () => {
    stopMetroTimer();
    metroState.set(stopMetronome(metroState()));
    metroRunId += 1;
    metroNativeActive = false;
    metroNativePending = false;
    void stopNativeMetronome();
    updateConfig({ metronome: false });
  };

  const toggleMetro = () => {
    if (metroState().running) {
      stopMetro();
    } else {
      startMetro();
    }
  };

  const applyBpm = (raw: number) => {
    const nextBpm = clampBpm(raw);
    if (nextBpm === null) return;
    const st = metroState();
    const now = Date.now();
    const nextState = st.running ? setMetronomeBpm(st, nextBpm, now) : setMetronomeBpm(st, nextBpm);
    metroState.set(nextState);
    if (st.running) {
      metroQueue = [];
      metroPlanUntil = now;
      syncNativeMetronome();
    }
    updateConfig({ metronomeBpm: nextBpm });
  };

  const applyTimeSignature = (beatsPerBar: 3 | 4) => {
    const wasRunning = metroState().running;
    const now = Date.now();
    const next = setMetronomeTimeSignature(metroState(), beatsPerBar);
    metroState.set(wasRunning ? { ...next, startMs: now } : next);
    if (wasRunning) {
      metroQueue = [];
      metroPlanUntil = now;
      syncNativeMetronome();
    }
  };

  const handleTapTempo = () => {
    const now = Date.now();
    tapTimes = [...tapTimes.slice(-7), now];
    tapCount.set(tapTimes.length);
    const bpm = tapTempo(tapTimes);
    if (bpm !== null) applyBpm(bpm);
  };

  // ── 语音/音频提醒 ────────────────────────────────────────────────────────
  const subAlerts = signal({
    kmSplit: true,
    pace: true,
    heartRate: true,
    autoPause: true,
    cadence: true,
  });
  const toggleSubAlert = (key: SubAlertKey) => {
    subAlerts.set({ ...subAlerts(), [key]: !subAlerts()[key] });
  };
  const VOICE_TARGET_STORAGE_KEY = "rein.run.voiceTargets.v1";
  const voiceTargets = signal({ pace: "", hr: "", cadence: "" });
  const parsedTargets = computed(() => ({
    pace: parsePaceTarget(voiceTargets().pace),
    hr: parseHeartRateTarget(voiceTargets().hr),
    cadence: parseCadenceTarget(voiceTargets().cadence),
  }));
  effect(() => {
    void Storage.getItem(VOICE_TARGET_STORAGE_KEY).then((raw) => {
      if (raw === null || raw.length === 0) return;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const pick = (key: string) =>
          typeof parsed[key] === "string" ? (parsed[key] as string) : "";
        voiceTargets.set({ pace: pick("pace"), hr: pick("hr"), cadence: pick("cadence") });
      } catch {
        // 无效存储忽略，保持空目标。
      }
    });
  });
  const updateVoiceTarget = (key: "pace" | "hr" | "cadence", value: string) => {
    const next = { ...voiceTargets(), [key]: value };
    voiceTargets.set(next);
    void Storage.setItem(VOICE_TARGET_STORAGE_KEY, JSON.stringify(next));
  };
  let alertCooldowns: Record<string, number> = {};
  let lastAnnouncedKm = 0;
  let previousAutoPaused = false;

  // 每次跑步快照变化时评估一次提醒；不发假数据，缺字段由纯函数忽略。
  effect(() => {
    const settings = config();
    const phase = props.phase;
    const distanceM = props.distanceM;
    const pace = props.paceSPerKm;
    const autoPaused = props.autoPaused;
    const liveBpm = props.bpm;
    const cadence = props.cadenceSpm;
    const subs = subAlerts();
    const targets = parsedTargets();
    if (!settings.voiceAlerts || (phase !== "running" && phase !== "paused")) {
      previousAutoPaused = autoPaused;
      return;
    }
    const alertSettings: AlertSettings = normalizeAlertSettings({
      enabled: true,
      volume: 0.8,
      kmSplit: subs.kmSplit,
      pace: subs.pace,
      heartRate: subs.heartRate,
      autoPause: subs.autoPause,
      cadence: subs.cadence,
    });
    if (distanceM < 50 && pace === null && liveBpm === null && cadence === null && !autoPaused) {
      previousAutoPaused = autoPaused;
      return;
    }
    const result = buildRunAlerts({
      settings: alertSettings,
      nowMs: Date.now(),
      distanceM,
      lastAnnouncedKm,
      paceSPerKm: pace,
      targetPaceSPerKm: targets.pace,
      bpm: liveBpm ?? null,
      targetHeartRateBpm: targets.hr,
      autoPaused,
      previousAutoPaused,
      cadenceSpm: cadence,
      targetCadenceSpm: targets.cadence,
      cooldowns: alertCooldowns,
    });
    alertCooldowns = { ...result.cooldowns };
    for (const alert of result.alerts) {
      if (alert.kind === "kmSplit") {
        lastAnnouncedKm = Math.max(lastAnnouncedKm, Math.floor(distanceM / 1_000));
      }
      void playCue("alert", alert.volume, alert.priority === "high" ? "warning" : "light");
      void speakRunAlert(alert.text);
      props.onNotice?.(alert.text);
    }
    previousAutoPaused = autoPaused;
  });

  // ── 组间 / 热身循环器 ────────────────────────────────────────────────────
  const intervalSession = signal<IntervalSession | null>(null);
  const intervalNow = signal(Date.now());
  let intervalTimer: ReturnType<typeof setInterval> | null = null;
  let intervalRunId = 0;
  let nativeIntervalActive = false;

  const stopIntervalTimer = () => {
    if (intervalTimer !== null) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
  };

  const scheduleNativeInterval = (session: IntervalSession, nowMs: number) => {
    intervalRunId += 1;
    const runId = intervalRunId;
    nativeIntervalActive = false;
    const cues = buildIntervalCues(session, nowMs);
    if (cues.length === 0) return;
    void scheduleNativeIntervalCues(cues).then((ok) => {
      if (runId !== intervalRunId) return;
      nativeIntervalActive = ok;
    });
  };

  const cancelNativeInterval = () => {
    intervalRunId += 1;
    nativeIntervalActive = false;
    void cancelNativeIntervalCues();
  };

  const handleIntervalEvents = (events: readonly IntervalEvent[]) => {
    for (const event of events) {
      if (event.type === "StepChanged") {
        const roundText = event.rounds > 1 ? ` · 第 ${event.round}/${event.rounds} 轮` : "";
        const message = `${event.label}${roundText}`;
        if (!nativeIntervalActive) {
          void playCue(event.stepType === "rest" ? "beat" : "accent", 0.82, "medium");
          void speakRunAlert(message);
        }
        props.onNotice?.(message);
      } else if (event.type === "Countdown3") {
        if (!nativeIntervalActive) {
          void playCue("countdown", 0.55, "light");
        }
      } else if (event.type === "Finished") {
        cancelNativeInterval();
        void playCue("finish", 0.9, "success");
        void speakRunAlert("循环训练完成");
        props.onNotice?.("循环训练完成");
      }
    }
  };

  const intervalTick = () => {
    const session = intervalSession();
    if (session === null) {
      stopIntervalTimer();
      return;
    }
    const now = Date.now();
    intervalNow.set(now);
    const result = tickIntervalSession(session, now);
    intervalSession.set(result.session);
    handleIntervalEvents(result.events);
    if (result.session.status !== "running") stopIntervalTimer();
  };

  const selectedPreset = () =>
    INTERVAL_PRESETS.find((plan) => plan.id === config().intervalPreset) ?? INTERVAL_PRESETS[0];

  const resetInterval = () => {
    stopIntervalTimer();
    cancelNativeInterval();
    intervalSession.set(null);
    intervalNow.set(Date.now());
  };

  const selectPreset = (id: string) => {
    updateConfig({ intervalPreset: id });
    resetInterval();
  };

  const startOrResumeInterval = () => {
    void primeRunSounds();
    const now = Date.now();
    let session = intervalSession();
    if (session === null || session.status === "finished") {
      session = createIntervalSession(selectedPreset(), now);
      if (session === null) return;
      session = startIntervalSession(session, now);
    } else if (session.status === "paused") {
      session = resumeIntervalSession(session, now);
    } else if (session.status === "idle") {
      session = startIntervalSession(session, now);
    }
    intervalSession.set(session);
    intervalNow.set(now);
    updateConfig({ intervalRunner: true });
    stopIntervalTimer();
    intervalTimer = setInterval(intervalTick, 200);
    scheduleNativeInterval(session, now);
    const snap = currentStep(session, now);
    if (snap !== null) props.onNotice?.(`开始：${snap.label} · ${snap.remainingSec}s`);
  };

  const pauseInterval = () => {
    const session = intervalSession();
    if (session === null || session.status !== "running") return;
    const now = Date.now();
    intervalNow.set(now);
    intervalSession.set(pauseIntervalSession(session, now));
    stopIntervalTimer();
    cancelNativeInterval();
  };

  const skipCurrentInterval = () => {
    const session = intervalSession();
    if (session === null) return;
    const now = Date.now();
    cancelNativeInterval();
    const next = skipIntervalStep(session, now);
    intervalSession.set(next);
    intervalNow.set(now);
    if (next.status === "finished") {
      stopIntervalTimer();
      void playCue("finish", 0.9, "success");
      void speakRunAlert("循环训练完成");
      props.onNotice?.("循环训练完成");
    } else {
      if (next.status === "running") {
        scheduleNativeInterval(next, now);
      }
      void playHaptic("light");
    }
  };

  const toggleIntervalTool = () => {
    const next = !config().intervalRunner;
    updateConfig({ intervalRunner: next });
    if (!next) {
      resetInterval();
    } else {
      view.set("interval");
    }
  };

  // ── 轨迹工具 ─────────────────────────────────────────────────────────────
  const gpxPreview = signal(false);
  const gpxPath = signal<string | null>(null);
  const gpxError = signal<string | null>(null);
  const exportingGpx = signal(false);
  const importingGpx = signal(false);
  const importedName = signal("");
  const importedPoints = signal<RunPoint[] | null>(null);
  const importError = signal<string | null>(null);
  const trackInfo = computed(() => trackSummaryForTools(props.points));
  const importedInfo = computed(() => {
    const points = importedPoints();
    return points === null ? null : trackSummaryForTools(points);
  });

  const formatTrackDistance = (distanceM: number) =>
    distanceM >= 1000 ? `${(distanceM / 1000).toFixed(2)} km` : `${Math.round(distanceM)} m`;

  const importGpxFile = () => {
    importingGpx.set(true);
    importError.set(null);
    void Picker.pickFiles({
      multiple: false,
      filters: [{ name: "GPX 轨迹", extensions: ["gpx"] }],
      maxSize: 5 * 1024 * 1024,
    })
      .then(async (files) => {
        const picked = files[0];
        if (picked === undefined) {
          importingGpx.set(false);
          return;
        }
        if (picked.status !== "read" || picked.file === null) {
          importingGpx.set(false);
          importError.set("文件过大或无法读取");
          return;
        }
        const xml = await picked.file.text();
        const parsed = parseGpx(xml);
        if (parsed.length === 0) {
          importingGpx.set(false);
          importError.set("没有找到有效 trkpt 轨迹点");
          return;
        }
        const points: RunPoint[] = parsed.map((point) => ({
          tMs: point.tMs,
          lat: point.lat,
          lon: point.lon,
          altM: point.altM,
        }));
        importedPoints.set(points);
        importedName.set(picked.name);
        importingGpx.set(false);
        props.onNotice?.(`已导入 ${picked.name}：${points.length} 个轨迹点`);
      })
      .catch((error: unknown) => {
        importingGpx.set(false);
        importError.set(`导入失败：${String(error)}`);
      });
  };

  const exportGpxFile = () => {
    const bridge = runBridge();
    if (bridge?.exportGpx === undefined) {
      gpxPath.set(null);
      gpxError.set("当前环境没有原生轨迹存储，无法导出文件");
      return;
    }
    exportingGpx.set(true);
    gpxError.set(null);
    void bridge
      .exportGpx()
      .then((result) => {
        exportingGpx.set(false);
        if (result.path !== null) {
          gpxPath.set(result.path);
          gpxError.set(null);
          props.onNotice?.(`已导出 GPX：${result.path}`);
        } else {
          gpxPath.set(null);
          gpxError.set(result.error ?? "GPX 导出失败");
        }
      })
      .catch((error: unknown) => {
        exportingGpx.set(false);
        gpxPath.set(null);
        gpxError.set(`GPX 导出失败：${String(error)}`);
      });
  };

  // 初始化：读回持久化配置；页面销毁时清理计时器与音频资源。
  effect(() => {
    let alive = true;
    void Storage.getItem(RUN_TOOL_CONFIG_STORAGE_KEY)
      .then((raw) => {
        if (!alive || configTouched) return;
        const loaded = parseRunToolConfig(raw);
        config.set(loaded);
        metroState.set(createMetronomeState({ bpm: loaded.metronomeBpm }));
      })
      .catch((error: unknown) => {
        console.log(`读取跑步工具设置失败：${String(error)}`);
      });
    return () => {
      alive = false;
      stopMetroTimer();
      stopIntervalTimer();
      void cancelNativeIntervalCues();
      void stopNativeMetronome();
      disposeRunSounds();
    };
  });

  const currentInterval = () => {
    const session = intervalSession();
    if (session === null) return null;
    return currentStep(session, intervalNow());
  };
  const intervalProgress = () => {
    const session = intervalSession();
    if (session === null) return null;
    return totalProgress(session, intervalNow());
  };
  const intervalRemaining = () => {
    const session = intervalSession();
    if (session === null) return 0;
    return remainingSeconds(session, intervalNow());
  };

  const closeAll = () => {
    view.set("root");
    props.onClose();
  };

  const sheetHeight = () => (props.narrow ? "82%" : "86%");
  // 与动作详情 / 心率抽屉同一套底部 Sheet 规范：抓手 + 下拉关闭 + 内缩 8 + 大圆角。
  const drag = createDrawerDrag({ onDismiss: closeAll });
  // 进出场统一走 `sheet` 层：从底部升起 32 pt + 淡入，遮罩跟着淡。
  const presence = createPresence({ open: () => props.open, kind: "sheet", anchor: "bottom" });

  return (
    <View
      testID="run-tools-sheet"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        zIndex: 30,
        // 收回的那 200 ms 里整棵树还要在（`If` 里面才卸载），所以 display 跟的是
        // `presence.mounted()` 而不是目标态。
        display: presence.mounted() ? "flex" : "none",
      }}
    >
      {/* 遮罩：点击关闭；不透明度跟进出场进度一起走 */}
      <View focusVisibleStyle={focusRing()}
        role="button"
        accessibilityLabel="关闭跑步设置"
        onPress={closeAll}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          backgroundColor: c().sheetScrim,
          opacity: presence.scrimStyle().opacity,
        }}
      />
      <If when={presence.mounted()}>
        <View
          testID="run-tools-panel"
          class="flex-col"
          onLayout={drag.onLayout}
          style={[{
            position: "absolute",
            right: props.narrow ? 8 : 16,
            left: props.narrow ? 8 : undefined,
            bottom: props.narrow ? 8 : 16,
            width: props.narrow ? undefined : 460,
            height: sheetHeight(),
            // 与其它底部抽屉同一份材质（sheetBg + sheetShadow），不再硬编码阴影。
            ...sheetSurface(),
            borderRadius: METRICS.sheetRadius,
            overflow: "hidden",
          }, drag.panelStyle(), presence.panelStyle()]}
        >
          <DrawerGrabber drag={drag} testID="run-tools-grabber" />
          {/* Header */}
          <View
            class="flex-row items-center"
            style={{
              paddingLeft: 16,
              paddingRight: 12,
              paddingTop: 14,
              paddingBottom: 10,
              gap: 8,
              borderBottomWidth: 0.5,
              borderBottomColor: c().separator,
              flexShrink: 0,
            }}
          >
            <If when={view() !== "root"}>
              <View hitSlop={6} focusVisibleStyle={focusRing()}
                role="button"
                testID="run-tools-back"
                accessibilityLabel="返回跑步设置"
                onPress={() => view.set("root")}
                class="items-center justify-center"
                style={{ width: 32, height: 32, borderRadius: 16 }}
                hoverStyle={{ backgroundColor: c().fill3 }}
              >
                <Icon name="chevL" size={16} color={c().label1} />
              </View>
            </If>
            <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600" }}>
                {view() === "root"
                  ? "跑步设置"
                  : view() === "metronome"
                    ? "节拍器"
                    : view() === "voice"
                      ? "语音音频提醒"
                      : view() === "interval"
                        ? "组间 / 热身循环器"
                        : "轨迹工具"}
              </Text>
              <Text style={{ color: c().label3, fontSize: 10.5 }}>
                {view() === "root" ? "专属配置 · 仅影响跑步页与录音" : "修改即时生效并本地保存"}
              </Text>
            </View>
            <View hitSlop={6} focusVisibleStyle={focusRing()}
              role="button"
              testID="run-tools-close"
              accessibilityLabel="关闭跑步设置"
              onPress={closeAll}
              class="items-center justify-center"
              style={{ width: 32, height: 32, borderRadius: 16 }}
              hoverStyle={{ backgroundColor: c().fill3 }}
            >
              <Icon name="x" size={16} color={c().label2} />
            </View>
          </View>

          <Scroll
            scrollbar={false}
            style={{ flex: 1, minHeight: 0 }}
            contentStyle={{ paddingLeft: 16, paddingRight: 16, paddingTop: 12, paddingBottom: 24, gap: 10 }}
          >
            {/* ────────────── 根目录：四个功能入口 ────────────── */}
            <If when={view() === "root"}>
              {/* 节拍器 */}
              <View style={[cardStyle(), { gap: 8 }]}>
                <View class="flex-row items-center" style={{ gap: 10 }}>
                  <View
                    class="items-center justify-center"
                    style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: c().accentSoft }}
                  >
                    <Icon name="timer" size={18} color={c().accent} />
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-tool-metronome-open"
                    accessibilityLabel="打开节拍器"
                    onPress={() => view.set("metronome")}
                    class="flex-col"
                    style={{ flex: 1, minWidth: 0, gap: 1 }}
                  >
                    <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
                      节拍器
                    </Text>
                    <Text style={{ color: c().label3, fontSize: 11 }}>
                      {metroState().running
                        ? `运行中 · ${metroState().bpm} BPM · 点击调整`
                        : `${config().metronomeBpm} BPM · 跑步步频 / 动作节奏`}
                    </Text>
                  </View>
                  <Switch
                    on={metroState().running}
                    label="节拍器开关"
                    testID="run-tool-metronome-switch"
                    onPress={toggleMetro}
                  />
                </View>
                <If when={metroState().running}>
                  <Text style={{ color: c().warningText, fontSize: 10.5 }}>
                    后台提醒：将使用音频/运动传感器与常驻通知，耗电会增加；关闭即停止。
                  </Text>
                </If>
              </View>

              {/* 语音音频提醒 */}
              <View style={[cardStyle(), { gap: 8 }]}>
                <View class="flex-row items-center" style={{ gap: 10 }}>
                  <View
                    class="items-center justify-center"
                    style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: c().successSoft }}
                  >
                    <Icon name="activity" size={18} color={c().success} />
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-tool-voice-open"
                    accessibilityLabel="打开语音音频提醒"
                    onPress={() => view.set("voice")}
                    class="flex-col"
                    style={{ flex: 1, minWidth: 0, gap: 1 }}
                  >
                    <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
                      语音音频提醒
                    </Text>
                    <Text style={{ color: c().label3, fontSize: 11 }}>
                      每公里 / 配速 / 心率 / 自动暂停 / 步频
                    </Text>
                  </View>
                  <Switch
                    on={config().voiceAlerts}
                    label="语音音频提醒开关"
                    testID="run-tool-voice-switch"
                    onPress={() => {
                      const next = !config().voiceAlerts;
                      updateConfig({ voiceAlerts: next });
                      if (next) void primeRunSounds();
                    }}
                  />
                </View>
                <If when={config().voiceAlerts}>
                  <Text style={{ color: c().warningText, fontSize: 10.5 }}>
                    后台提醒：跑步中会通过提示音/震动与文字提示播报；需要通知权限，耗电会增加。
                  </Text>
                </If>
              </View>

              {/* 组间、热身循环器 */}
              <View style={[cardStyle(), { gap: 8 }]}>
                <View class="flex-row items-center" style={{ gap: 10 }}>
                  <View
                    class="items-center justify-center"
                    style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: c().warningSoft }}
                  >
                    <Icon name="repeat" size={18} color={c().warning} />
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-tool-interval-open"
                    accessibilityLabel="打开组间热身循环器"
                    onPress={() => view.set("interval")}
                    class="flex-col"
                    style={{ flex: 1, minWidth: 0, gap: 1 }}
                  >
                    <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
                      组间、热身循环器
                    </Text>
                    <Text style={{ color: c().label3, fontSize: 11 }}>
                      热身循环 / 跑步间歇 / Tabata / 组间休息
                    </Text>
                  </View>
                  <Switch
                    on={config().intervalRunner}
                    label="组间热身循环器开关"
                    testID="run-tool-interval-switch"
                    onPress={toggleIntervalTool}
                  />
                </View>
                <If when={config().intervalRunner}>
                  <Text style={{ color: c().warningText, fontSize: 10.5 }}>
                    后台提醒：循环计时会在后台继续并播放提示音；请保持常驻通知，耗电会增加。
                  </Text>
                </If>
              </View>

              {/* 轨迹工具 */}
              <View style={[cardStyle(), { gap: 8 }]}>
                <View class="flex-row items-center" style={{ gap: 10 }}>
                  <View
                    class="items-center justify-center"
                    style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: c().fill3 }}
                  >
                    <Icon name="pin" size={18} color={c().label1} />
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-tool-track-open"
                    accessibilityLabel="打开轨迹工具"
                    onPress={() => view.set("track")}
                    class="flex-col"
                    style={{ flex: 1, minWidth: 0, gap: 1 }}
                  >
                    <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
                      轨迹工具
                    </Text>
                    <Text style={{ color: c().label3, fontSize: 11 }}>
                      GPX 预览 / 轨迹统计 / 导入导出
                    </Text>
                  </View>
                  <Switch
                    on={config().trackTools}
                    label="轨迹工具开关"
                    testID="run-tool-track-switch"
                    onPress={() => updateConfig({ trackTools: !config().trackTools })}
                  />
                </View>
              </View>

              <Text style={{ color: c().label3, fontSize: 10.5, paddingLeft: 2, paddingRight: 2 }}>
                原始运动传感器数据不保存；仅保留步频、步幅、放置类别等派生指标与置信度。
              </Text>
            </If>

            {/* ────────────── 节拍器详情 ────────────── */}
            <If when={view() === "metronome"}>
              <View style={[cardStyle(), { gap: 12 }]}>
                <View class="flex-row items-center">
                  <View class="flex-col" style={{ gap: 2 }}>
                    <Text style={{ color: c().label3, fontSize: 11 }}>当前节拍</Text>
                    <Text
                      style={{
                        color: c().label1,
                        fontSize: 42,
                        fontWeight: "600",
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {metroState().bpm}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }} />
                  <Text style={{ color: c().label2, fontSize: 12 }}>BPM</Text>
                </View>
                <View class="flex-row" style={{ gap: 8 }}>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="降低 1 BPM"
                    onPress={() => applyBpm(metroState().bpm - 1)}
                    class="items-center justify-center"
                    style={[smallButton(c().fill3, c().label1), { flex: 1 }]}
                  >
                    <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600" }}>−1</Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="升高 1 BPM"
                    onPress={() => applyBpm(metroState().bpm + 1)}
                    class="items-center justify-center"
                    style={[smallButton(c().fill3, c().label1), { flex: 1 }]}
                  >
                    <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600" }}>+1</Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-metronome-tap"
                    accessibilityLabel="点按测速"
                    onPress={handleTapTempo}
                    class="items-center justify-center"
                    style={[smallButton(c().accentSoft, c().accent), { flex: 1.2 }]}
                  >
                    <Text style={{ color: c().accentText, fontSize: 12, fontWeight: "600" }}>
                      {tapCount() > 1 ? `Tap ×${tapCount()}` : "Tap 测速"}
                    </Text>
                  </View>
                </View>

                <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  {[160, 170, 180, 190].map((bpm) => (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`步频预设 ${bpm}`}
                      onPress={() => applyBpm(bpm)}
                      class="items-center justify-center"
                      style={{
                        height: 30,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: 15,
                        backgroundColor: metroState().bpm === bpm ? c().accent : c().fill3,
                      }}
                    >
                      <Text
                        style={{
                          color: metroState().bpm === bpm ? c().accentContrast : c().label2,
                          fontSize: 11.5,
                          fontWeight: "600",
                        }}
                      >
                        {bpm} 步频
                      </Text>
                    </View>
                  ))}
                </View>

                <View class="flex-row items-center" style={{ gap: 8 }}>
                  <Text style={{ color: c().label2, fontSize: 12 }}>拍号</Text>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="3/4 拍"
                    onPress={() => applyTimeSignature(3)}
                    style={{
                      height: 30,
                      paddingLeft: 12,
                      paddingRight: 12,
                      borderRadius: 15,
                      backgroundColor: metroState().beatsPerBar === 3 ? c().accent : c().fill3,
                    }}
                    class="items-center justify-center"
                  >
                    <Text style={{ color: metroState().beatsPerBar === 3 ? c().accentContrast : c().label2, fontSize: 11.5 }}>
                      3/4
                    </Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="4/4 拍"
                    onPress={() => applyTimeSignature(4)}
                    style={{
                      height: 30,
                      paddingLeft: 12,
                      paddingRight: 12,
                      borderRadius: 15,
                      backgroundColor: metroState().beatsPerBar === 4 ? c().accent : c().fill3,
                    }}
                    class="items-center justify-center"
                  >
                    <Text style={{ color: metroState().beatsPerBar === 4 ? c().accentContrast : c().label2, fontSize: 11.5 }}>
                      4/4
                    </Text>
                  </View>
                  <View style={{ flex: 1 }} />
                  <Text style={{ color: c().label3, fontSize: 10.5 }}>
                    {metroState().running
                      ? `第 ${(Math.max(0, lastBeatIndex()) % metroState().beatsPerBar) + 1} 拍`
                      : "未运行"}
                  </Text>
                </View>

                <View class="flex-row" style={{ gap: 8 }}>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-metronome-toggle"
                    accessibilityLabel={metroState().running ? "停止节拍器" : "开始节拍器"}
                    onPress={toggleMetro}
                    class="items-center justify-center"
                    style={[
                      smallButton(metroState().running ? c().danger : c().accent, c().accentContrast),
                      { flex: 1, height: 40, borderRadius: 12 },
                    ]}
                  >
                    <Text style={{ color: c().accentContrast, fontSize: 14, fontWeight: "600" }}>
                      {metroState().running ? "停止" : "开始"}
                    </Text>
                  </View>
                </View>
                <Text style={{ color: c().label3, fontSize: 10.5 }}>
                  节拍音由程序生成，失败时自动降级为震动或静默；后台/锁屏时使用前台服务保活，耗电会增加。
                </Text>
              </View>
            </If>

            {/* ────────────── 语音提醒详情 ────────────── */}
            <If when={view() === "voice"}>
              <View style={[cardStyle(), { gap: 10 }]}>
                <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                  播报内容
                </Text>
                {(
                  [
                    ["kmSplit", "每公里播报", "完成整公里时提示配速"],
                    ["pace", "配速提醒", "配速明显偏离目标时提示"],
                    ["heartRate", "心率提醒", "心率越界时提示"],
                    ["autoPause", "自动暂停/恢复", "停表与恢复时提示"],
                    ["cadence", "步频纠偏", "步频低于目标区间时提示"],
                  ] as const
                ).map(([key, title, sub]) => (
                  <View class="flex-row items-center" style={{ gap: 10 }}>
                    <View class="flex-col" style={{ flex: 1, gap: 1 }}>
                      <Text style={{ color: c().label1, fontSize: 13 }}>{title}</Text>
                      <Text style={{ color: c().label3, fontSize: 10.5 }}>{sub}</Text>
                    </View>
                    <Switch
                      on={subAlerts()[key]}
                      label={`${title}开关`}
                      testID={`run-voice-sub-${key}`}
                      onPress={() => toggleSubAlert(key)}
                    />
                  </View>
                ))}
                <View style={{ height: 1, backgroundColor: c().separator }} />
                <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                  提醒目标区间（留空则该项不触发）
                </Text>
                <View class="flex-row" style={{ gap: 8 }}>
                  <View class="flex-col" style={{ flex: 1, gap: 3 }}>
                    <Text style={{ color: c().label3, fontSize: 10 }}>目标配速 mm:ss（±15s）</Text>
                    <Input
                      value={voiceTargets().pace}
                      onChange={(event) => updateVoiceTarget("pace", event.value)}
                      placeholder="5:30"
                      style={{
                        height: 34,
                        borderRadius: 9,
                        paddingLeft: 8,
                        paddingRight: 8,
                        backgroundColor: c().fill2,
                        color: c().label1,
                        fontSize: 12,
                      }}
                    />
                  </View>
                  <View class="flex-col" style={{ flex: 1, gap: 3 }}>
                    <Text style={{ color: c().label3, fontSize: 10 }}>目标心率 bpm（min-max）</Text>
                    <Input
                      value={voiceTargets().hr}
                      onChange={(event) => updateVoiceTarget("hr", event.value)}
                      placeholder="140-160"
                      style={{
                        height: 34,
                        borderRadius: 9,
                        paddingLeft: 8,
                        paddingRight: 8,
                        backgroundColor: c().fill2,
                        color: c().label1,
                        fontSize: 12,
                      }}
                    />
                  </View>
                  <View class="flex-col" style={{ flex: 1, gap: 3 }}>
                    <Text style={{ color: c().label3, fontSize: 10 }}>目标步频 spm（min-max）</Text>
                    <Input
                      value={voiceTargets().cadence}
                      onChange={(event) => updateVoiceTarget("cadence", event.value)}
                      placeholder="170-190"
                      style={{
                        height: 34,
                        borderRadius: 9,
                        paddingLeft: 8,
                        paddingRight: 8,
                        backgroundColor: c().fill2,
                        color: c().label1,
                        fontSize: 12,
                      }}
                    />
                  </View>
                </View>
                <Text style={{ color: c().label3, fontSize: 10.5 }}>
                  {voiceTargets().pace.trim().length > 0 && parsedTargets().pace === null
                    ? "配速格式应为 mm:ss（如 5:30）。"
                    : voiceTargets().hr.trim().length > 0 && parsedTargets().hr === null
                      ? "心率区间应为 60–230 的 min-max（如 140-160）。"
                      : voiceTargets().cadence.trim().length > 0 && parsedTargets().cadence === null
                        ? "步频区间应为 100–250 的 min-max（如 170-190）。"
                        : "语音提醒在后台依赖跑步前台服务保活；系统关闭 TTS 时自动降级为提示音 + 文字。"}
                </Text>
                <View class="flex-row" style={{ gap: 8 }}>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="测试提示音"
                    onPress={() => {
                      void primeRunSounds();
                      void playCue("alert", 0.8, "light");
                      void speakRunAlert("语音提醒测试");
                      props.onNotice?.("语音音频提醒：已播放提示音；语音合成需系统 TTS 支持");
                    }}
                    class="items-center justify-center"
                    style={[smallButton(c().fill3, c().label1), { flex: 1 }]}
                  >
                    <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>
                      测试提示音
                    </Text>
                  </View>
                </View>
                <Text style={{ color: c().warningText, fontSize: 10.5 }}>
                  提醒音会在跑步进行/暂停时触发；切后台仍依赖跑步前台服务，系统可能显示常驻通知。
                </Text>
              </View>
            </If>

            {/* ────────────── 循环器详情 ────────────── */}
            <If when={view() === "interval"}>
              <View style={[cardStyle(), { gap: 10 }]}>
                <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                  选择计划
                </Text>
                {INTERVAL_PRESETS.map((plan) => {
                  const total = plan.blocks.reduce(
                    (sum, block) => sum + block.repeat * presetTotalSec(block.steps),
                    0,
                  );
                  const steps = plan.blocks.reduce((sum, block) => sum + block.repeat * block.steps.length, 0);
                  return (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`选择计划 ${plan.name}`}
                      onPress={() => selectPreset(plan.id)}
                      class="flex-row items-center"
                      style={{
                        gap: 10,
                        padding: 10,
                        borderRadius: 10,
                        backgroundColor: config().intervalPreset === plan.id ? c().accentSoft : c().fill2,
                      }}
                    >
                      <View class="flex-col" style={{ flex: 1, gap: 1 }}>
                        <Text
                          style={{
                            color: config().intervalPreset === plan.id ? c().accentText : c().label1,
                            fontSize: 13,
                            fontWeight: "600",
                          }}
                        >
                          {plan.name}
                        </Text>
                        <Text style={{ color: c().label3, fontSize: 10.5 }}>
                          {`${steps} 步 · 共 ${formatSeconds(total)}`}
                        </Text>
                      </View>
                      <If when={config().intervalPreset === plan.id}>
                        <Icon name="check" size={16} color={c().accent} />
                      </If>
                    </View>
                  );
                })}
              </View>

              <View style={[cardStyle(), { gap: 10 }]}>
                <If when={intervalSession() !== null && currentInterval() !== null}>
                  <View class="flex-col" style={{ gap: 4 }}>
                    <View class="flex-row items-center">
                      <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                        {currentInterval()?.label ?? "准备"}
                      </Text>
                      <View style={{ flex: 1 }} />
                      <Text style={{ color: c().label3, fontSize: 10.5 }}>
                        {currentInterval() !== null && (currentInterval()?.rounds ?? 1) > 1
                          ? `第 ${currentInterval()?.round}/${currentInterval()?.rounds} 轮`
                          : `${currentInterval()?.index ?? 0 + 1}/${currentInterval()?.totalSteps ?? 0}`}
                      </Text>
                    </View>
                    <Text
                      style={{
                        color: c().label1,
                        fontSize: 38,
                        fontWeight: "600",
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {formatSeconds(intervalRemaining())}
                    </Text>
                    <View style={{ height: 6, borderRadius: 3, backgroundColor: c().fill4 }}>
                      <View
                        style={{
                          width: `${Math.min(100, Math.round(intervalProgress()?.percent ?? 0))}%`,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: c().accent,
                        }}
                      />
                    </View>
                  </View>
                </If>
                <If when={intervalSession() === null}>
                  <Text style={{ color: c().label3, fontSize: 12 }}>
                    选择计划后点击开始；暂停期间不计时。
                  </Text>
                </If>

                <View class="flex-row" style={{ gap: 8 }}>
                  <If when={intervalSession()?.status !== "running"}>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      testID="run-interval-start"
                      accessibilityLabel="开始循环训练"
                      onPress={startOrResumeInterval}
                      class="items-center justify-center"
                      style={[smallButton(c().accent, c().accentContrast), { flex: 1, height: 38, borderRadius: 10 }]}
                    >
                      <Text style={{ color: c().accentContrast, fontSize: 13, fontWeight: "600" }}>
                        {intervalSession()?.status === "paused" ? "继续" : "开始"}
                      </Text>
                    </View>
                  </If>
                  <If when={intervalSession()?.status === "running"}>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      testID="run-interval-pause"
                      accessibilityLabel="暂停循环训练"
                      onPress={pauseInterval}
                      class="items-center justify-center"
                      style={[smallButton(c().fill3, c().label1), { flex: 1, height: 38, borderRadius: 10 }]}
                    >
                      <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>暂停</Text>
                    </View>
                  </If>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-interval-skip"
                    accessibilityLabel="跳过当前步骤"
                    onPress={skipCurrentInterval}
                    class="items-center justify-center"
                    style={[smallButton(c().fill3, c().label1), { flex: 0.8, height: 38, borderRadius: 10 }]}
                  >
                    <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>跳过</Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="重置循环训练"
                    onPress={resetInterval}
                    class="items-center justify-center"
                    style={[smallButton(c().fill3, c().label1), { flex: 0.8, height: 38, borderRadius: 10 }]}
                  >
                    <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>重置</Text>
                  </View>
                </View>
                <Text style={{ color: c().label3, fontSize: 10.5 }}>
                  最后 3 秒提示音、切换步骤提示音与震动；后台依赖跑步前台服务保活。
                </Text>
              </View>
            </If>

            {/* ────────────── 轨迹工具详情 ────────────── */}
            <If when={view() === "track"}>
              <View style={[cardStyle(), { gap: 10 }]}>
                <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                  当前轨迹
                </Text>
                <View class="flex-row" style={{ gap: 8 }}>
                  <View style={[cardStyle(), { flex: 1, gap: 2, backgroundColor: c().fill2 }]}>
                    <Text style={{ color: c().label3, fontSize: 10 }}>轨迹点</Text>
                    <Text style={{ color: c().label1, fontSize: 18, fontWeight: "600" }}>
                      {trackInfo().points}
                    </Text>
                  </View>
                  <View style={[cardStyle(), { flex: 1, gap: 2, backgroundColor: c().fill2 }]}>
                    <Text style={{ color: c().label3, fontSize: 10 }}>距离</Text>
                    <Text style={{ color: c().label1, fontSize: 18, fontWeight: "600" }}>
                      {trackInfo().valid ? formatTrackDistance(trackInfo().distanceM) : "—"}
                    </Text>
                  </View>
                  <View style={[cardStyle(), { flex: 1, gap: 2, backgroundColor: c().fill2 }]}>
                    <Text style={{ color: c().label3, fontSize: 10 }}>GPX 体积</Text>
                    <Text style={{ color: c().label1, fontSize: 18, fontWeight: "600" }}>
                      {trackInfo().valid ? `${Math.max(1, Math.round(trackInfo().gpxChars / 1024))} KB` : "—"}
                    </Text>
                  </View>
                  <View style={[cardStyle(), { flex: 1, gap: 2, backgroundColor: c().fill2 }]}>
                    <Text style={{ color: c().label3, fontSize: 10 }}>海拔</Text>
                    <Text style={{ color: c().label1, fontSize: 18, fontWeight: "600" }}>
                      {trackInfo().hasAltitude ? "含" : "无"}
                    </Text>
                  </View>
                </View>
                <View class="flex-row" style={{ gap: 8 }}>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-track-gpx-import"
                    accessibilityLabel="导入 GPX 文件"
                    onPress={importGpxFile}
                    class="items-center justify-center"
                    style={[smallButton(c().fill3, c().label1), { flex: 1 }]}
                  >
                    <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>
                      {importingGpx() ? "导入中…" : "导入 GPX"}
                    </Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-track-gpx-preview"
                    accessibilityLabel="生成 GPX 预览"
                    onPress={() => gpxPreview.set(!gpxPreview())}
                    class="items-center justify-center"
                    style={[smallButton(c().accentSoft, c().accent), { flex: 1 }]}
                  >
                    <Text style={{ color: c().accentText, fontSize: 12, fontWeight: "600" }}>
                      {gpxPreview() ? "收起预览" : "GPX 预览"}
                    </Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    testID="run-track-gpx-export"
                    accessibilityLabel="导出 GPX 文件"
                    onPress={exportGpxFile}
                    class="items-center justify-center"
                    style={[smallButton(c().fill3, c().label1), { flex: 1 }]}
                  >
                    <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>
                      {exportingGpx() ? "导出中…" : "导出 GPX"}
                    </Text>
                  </View>
                </View>
                <If when={importError() !== null}>
                  <Text style={{ color: c().dangerText, fontSize: 10.5 }}>{importError()}</Text>
                </If>
                <If when={importedPoints() !== null && importedInfo() !== null}>
                  <View style={{ padding: 10, borderRadius: 8, backgroundColor: c().fill2, gap: 4 }}>
                    <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>
                      {`已导入：${importedName()}`}
                    </Text>
                    <Text style={{ color: c().label2, fontSize: 10.5 }}>
                      {`${importedInfo()?.points ?? 0} 个轨迹点 · ${formatTrackDistance(importedInfo()?.distanceM ?? 0)} · 海拔${importedInfo()?.hasAltitude ? "含" : "无"}`}
                    </Text>
                    <Text
                      style={{
                        color: c().label3,
                        fontSize: 9.5,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {buildGpx(importedPoints() ?? [], { name: importedName() || "Imported GPX" }).slice(0, 420)}
                    </Text>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      testID="run-track-gpx-replay"
                      accessibilityLabel="用导入轨迹回放"
                      onPress={() => {
                        const points = importedPoints();
                        if (points === null || points.length === 0) return;
                        props.onReplayTrack?.(points, importedName() || "导入轨迹");
                        props.onClose();
                      }}
                      class="items-center justify-center"
                      style={[smallButton(c().accent, c().accentContrast), { marginTop: 4 }]}
                    >
                      <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: "600" }}>
                        用此轨迹回放
                      </Text>
                    </View>
                  </View>
                </If>
                <If when={gpxPath() !== null}>
                  <View style={{ padding: 8, borderRadius: 8, backgroundColor: c().successSoft }}>
                    <Text style={{ color: c().successText, fontSize: 10.5 }}>
                      {`已导出：${gpxPath() ?? ""}`}
                    </Text>
                  </View>
                </If>
                <If when={gpxError() !== null}>
                  <Text style={{ color: c().dangerText, fontSize: 10.5 }}>{gpxError()}</Text>
                </If>
                <If when={gpxPreview()}>
                  <If when={trackInfo().valid}>
                    <View style={{ padding: 10, borderRadius: 8, backgroundColor: c().fill2 }}>
                      <Text
                        style={{
                          color: c().label2,
                          fontSize: 9.5,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {buildGpx(props.points, { name: "Rein Run" }).slice(0, 900)}
                      </Text>
                    </View>
                  </If>
                  <If when={!trackInfo().valid}>
                    <Text style={{ color: c().label3, fontSize: 11 }}>
                      还没有有效轨迹点；开始跑步后或恢复未完成跑步后可生成 GPX。
                    </Text>
                  </If>
                </If>
                <Text style={{ color: c().label3, fontSize: 10.5 }}>
                  轨迹工具只处理位置与已派生的海拔数据；不包含原始运动传感器数据。
                </Text>
              </View>
            </If>
          </Scroll>
        </View>
      </If>
    </View>
  );
}
