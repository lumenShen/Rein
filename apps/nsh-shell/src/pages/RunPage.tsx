// 跑步页：全屏沉浸式地图背景 + 可上下拖动三档抽屉 + 专业跑步遥测面板。
//
// 结构（与 v2 沉浸地图一致，交互升级为 Apple Fluid 多档位抽屉）：
// - 底层（z=0）：全屏 RunMapLibre（失败自动回 Canvas 兜底），自动避让抽屉底部高度；
// - 顶层浮件（z=4）：悬浮胶囊顶栏（收起 / 标题 / 演示 / GPS 信号灯）与右上角「跟随/全览」；
// - 中层抽屉（z=6）：RunDrawer（peek / medium / expanded 三档弹簧吸附），
//   任何档位下底部操控栏（开始/暂停/长按结束/保存）都常驻可达；
// - 顶层心率抽屉（z=9）：HeartRateSheet 叠在跑步抽屉之上。
//
// 不做假数据：没有有效海拔/心率/定位时如实显示「—」，演示模式带「演示」角标。

import { Text, View, computed, effect, signal } from "nsh";
import { Input } from "nsh/base";
import { workoutTopInset } from "../lib/systemBars";
import { Icon } from "../components/Icon";
import { ElevationChart, PaceTrendChart } from "../components/run/RunCharts";
import { RunDrawer } from "../components/run/RunDrawer";
import { RunMapLibre } from "../components/run/RunMapLibre";
import type { RunMapApi, RunMapLocation } from "../components/run/RunMapLibre";
import { RunToolsSheet } from "../components/run/RunToolsSheet";
import { HeartRateCard, HeartRateSheet } from "./session/HeartRateView";
import type { HeartRateViewProps } from "./session/HeartRateView";
import { floating } from "./session/surface";
import {
  formatKm,
  formatPace,
  formatRunTime,
  goalProgress,
  intensityOf,
  type RunGoalConfig,
  type RunPoint,
  type RunSplit,
  type RunSummary,
} from "../lib/run";
import type { RunMotionDto } from "../host/run";
import {
  computeRunMetrics,
  formatCadence,
  formatGrade,
  formatSpeed,
  formatStride,
  placementLabel,
} from "../lib/runMetrics";
import type { SheetDetent } from "../lib/runSheet";
import { focusRing, inputThemeColors, palette } from "../theme";

export type RunPhase = "ready" | "running" | "paused" | "summary";

export interface RunPageProps {
  readonly narrow: boolean;
  readonly phase: RunPhase;
  readonly elapsedMs: number;
  readonly distanceM: number;
  readonly paceSPerKm: number | null;
  readonly autoPaused: boolean;
  readonly gpsText: string;
  readonly points: readonly RunPoint[];
  /** 开跑前/实时当前位置（用于开跑前居中地图与点击「跟随」）。 */
  readonly location?: RunMapLocation | null;
  /** 实时定位精度（米）；来自最新快照，点流未入账时也能更新面板。 */
  readonly accuracyM?: number | null;
  /** 高精度运动传感器派生指标；未接入/无传感器时为空。 */
  readonly motion?: RunMotionDto | null;
  readonly locating?: boolean;
  readonly goal: RunGoalConfig;
  readonly autoPause: boolean;
  readonly summary: RunSummary | null;
  readonly demo: boolean;
  readonly error: string | null;
  readonly saving: boolean;
  readonly manualKm: string;
  readonly hr: Omit<HeartRateViewProps, "narrow" | "open">;
  readonly hrOpen: boolean;
  readonly onGoal: (goal: RunGoalConfig) => void;
  readonly onReplayTrack?: (track: readonly RunPoint[], name: string) => void;
  readonly onAutoPause: (enabled: boolean) => void;
  readonly onStart: () => void;
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly onFinish: () => void;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
  readonly onManualKm: (value: string) => void;
  readonly onClose: () => void;
  readonly onOpenHr: () => void;
  readonly onCloseHr: () => void;
  /** 点击「跟随」且暂无坐标时主动触发一次当前定位。 */
  readonly onLocate?: () => void;
  /** 浏览器定位回调：补齐原生定位不可用时的当前位置。 */
  readonly onBrowserLocation?: (loc: RunMapLocation | null, error?: string) => void;
  /** 轻量胶囊提示（如正在定位/暂无轨迹）。 */
  readonly onNotice?: (text: string) => void;
  /** MapLibre 就绪/失败时把命令面交给 App；失败为 null。 */
  readonly onMapReady?: (api: RunMapApi | null) => void;
}

/** 抽屉内部卡片：用中性实底与极细描边，在淡灰抽屉面上层次清晰且不叠双层模糊。 */
function drawerCard() {
  const c = palette();
  return {
    padding: 12,
    borderRadius: 14,
    backgroundColor: c.panelBg,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
  } as const;
}

function SectionLabel(props: { children: string }) {
  const c = () => palette();
  return (
    <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>{props.children}</Text>
  );
}

function MetricCell(props: {
  readonly label: string;
  readonly value: string;
  readonly unit?: string;
  readonly sub?: string;
  readonly accent?: string;
  readonly large?: boolean;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-col"
      style={{
        flex: 1,
        minWidth: 0,
        gap: 2,
        padding: 10,
        borderRadius: 10,
        backgroundColor: c().fill2,
      }}
    >
      <Text style={{ color: c().label3, fontSize: 10 }}>{props.label}</Text>
      <View class="flex-row items-baseline" style={{ gap: 2 }}>
        <Text
          style={{
            color: props.accent ?? c().label1,
            fontSize: props.large ? 18 : 16,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {props.value}
        </Text>
        <If when={props.unit !== undefined}>
          <Text style={{ color: c().label3, fontSize: 9 }}>{props.unit}</Text>
        </If>
      </View>
      <If when={props.sub !== undefined}>
        <Text style={{ color: c().label3, fontSize: 9 }}>{props.sub}</Text>
      </If>
    </View>
  );
}

/** 目标选择：自由 / 时长 / 距离；数值用 −/+ 步进（与 v2 的 5 分钟/0.5 km 一致）。 */
function GoalPicker(props: RunPageProps) {
  const c = () => palette();
  const goal = () => props.goal;
  const chip = (key: RunGoalConfig["kind"], label: string) => (
    <View hitSlop={5} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={label}
      onPress={() => {
        if (key === "open") props.onGoal({ kind: "open" });
        else if (key === "time") props.onGoal({ kind: "time", minutes: 30 });
        else props.onGoal({ kind: "distance", km: 5 });
      }}
      class="items-center justify-center"
      style={{
        flex: 1,
        height: 34,
        borderRadius: 8,
        backgroundColor: goal().kind === key ? c().accent : c().fill3,
      }}
    >
      <Text
        style={{
          color: goal().kind === key ? c().accentContrast : c().label2,
          fontSize: 12,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </View>
  );
  const step = (delta: number) => {
    const current = goal();
    if (current.kind === "time") {
      props.onGoal({ kind: "time", minutes: Math.min(180, Math.max(5, current.minutes + delta * 5)) });
    } else if (current.kind === "distance") {
      props.onGoal({ kind: "distance", km: Math.min(42, Math.max(0.5, current.km + delta * 0.5)) });
    }
  };
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row" style={{ gap: 6 }}>
        {chip("open", "自由跑")}
        {chip("time", "时长")}
        {chip("distance", "距离")}
      </View>
      <If when={goal().kind !== "open"}>
        <View class="flex-row items-center" style={{ gap: 12, paddingTop: 4 }}>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="减少目标"
            onPress={() => step(-1)}
            class="items-center justify-center"
            style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label1, fontSize: 20 }}>−</Text>
          </View>
          <View class="flex-col items-center" style={{ flex: 1 }}>
            <Text
              style={{
                color: c().label1,
                fontSize: 32,
                fontWeight: "300",
                fontVariant: ["tabular-nums"],
              }}
            >
              {goal().kind === "time"
                ? `${(goal() as { minutes: number }).minutes}`
                : (goal() as { km: number }).km.toFixed(1)}
            </Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              {goal().kind === "time" ? "分钟" : "公里"}
            </Text>
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="增加目标"
            onPress={() => step(1)}
            class="items-center justify-center"
            style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label1, fontSize: 20 }}>＋</Text>
          </View>
        </View>
      </If>
    </View>
  );
}

/** 长按结束：按住 5 秒；松手取消。 */
function HoldToEnd(props: { disabled: boolean; onComplete: () => void }) {
  const c = () => palette();
  const progress = signal(0);
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    progress.set(0);
  };
  const start = () => {
    if (props.disabled) return;
    stop();
    const started = Date.now();
    timer = setInterval(() => {
      if (props.disabled) {
        stop();
        return;
      }
      const ratio = Math.min(1, (Date.now() - started) / 5_000);
      progress.set(ratio);
      if (ratio >= 1) {
        stop();
        props.onComplete();
      }
    }, 50);
  };
  // 卸载时清掉 interval：离开跑步页后计时器不能继续跑并触发结束回调。
  effect(() => () => stop());
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel="长按 5 秒结束跑步"
      accessibilityHint="按住 5 秒结束；读屏用户可用辅助功能操作直接结束"
      accessibilityState={{ disabled: props.disabled }}
      accessibilityActions={[{ name: "end", label: "直接结束跑步" }]}
      onAccessibilityAction={(event) => {
        if (event.actionName === "end" && !props.disabled) {
          stop();
          props.onComplete();
        }
      }}
      onTouchStart={start}
      onTouchEnd={stop}
      onTouchCancel={stop}
      class="items-center justify-center"
      style={{
        flex: 1,
        height: 50,
        borderRadius: 12,
        overflow: "hidden",
        backgroundColor: props.disabled ? c().fill3 : c().danger,
        opacity: props.disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: `${Math.round(progress() * 100)}%`,
          backgroundColor: c().onAccentBadge,
        }}
      />
      <Text style={{ color: c().dangerContrast, fontSize: 14, fontWeight: "600" }}>
        {progress() > 0 ? `保持按住 · ${Math.max(0, 5 - Math.ceil(progress() * 5))}` : "长按 5 秒结束"}
      </Text>
    </View>
  );
}

/** 逐公里分段列表（实时与结算共用，按最快/最慢配速归一化柱宽）。 */
function SplitsTable(props: {
  readonly splits: readonly RunSplit[];
  readonly fastestPace: number | null;
}) {
  const c = () => palette();
  const bounds = () => {
    const valid = props.splits
      .map((s) => s.paceSPerKm)
      .filter((p): p is number => p !== null && p > 0);
    if (valid.length === 0) return { min: 240, max: 600 };
    const min = Math.min(...valid);
    const max = Math.max(...valid);
    return { min, max: Math.max(min + 30, max) };
  };
  const barWidthPct = (pace: number | null): number => {
    if (pace === null || pace <= 0) return 12;
    const { min, max } = bounds();
    // 越快（pace 越小）条越长，视觉直观
    const norm = 1 - (pace - min) / (max - min);
    return Math.round(28 + Math.max(0, Math.min(1, norm)) * 72);
  };

  return (
    <View style={[drawerCard(), { gap: 8 }]}>
      <View class="flex-row items-center">
        <SectionLabel>逐公里分段</SectionLabel>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10, fontVariant: ["tabular-nums"] }}>
          最快 {formatPace(props.fastestPace)}
        </Text>
      </View>
      <Each of={props.splits}>
        {(split) => {
          const isBest = () =>
            props.fastestPace !== null &&
            split().paceSPerKm !== null &&
            split().paceSPerKm === props.fastestPace &&
            !split().suspect;
          return (
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <Text
                style={{
                  width: 38,
                  color: split().suspect ? c().warningText : isBest() ? c().successText : c().label2,
                  fontSize: 11,
                  fontWeight: isBest() ? "600" : "400",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {split().index} km
              </Text>
              <View style={{ flex: 1, height: 7, borderRadius: 4, backgroundColor: c().fill4 }}>
                <View
                  style={{
                    width: `${barWidthPct(split().paceSPerKm)}%`,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: split().suspect
                      ? c().warning
                      : isBest()
                        ? c().success
                        : c().accent,
                    opacity: 0.9,
                  }}
                />
              </View>
              <Text
                style={{
                  width: 48,
                  textAlign: "right",
                  color: c().label1,
                  fontSize: 11,
                  fontWeight: isBest() ? "600" : "400",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {formatPace(split().paceSPerKm)}
              </Text>
              <Text
                style={{
                  width: 34,
                  textAlign: "right",
                  color: c().label3,
                  fontSize: 10,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {split().ascentM != null ? `+${split().ascentM}m` : "—"}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export type RunPageInput = RunPageProps | { readonly view: () => RunPageProps };

export function RunPage(rawProps: RunPageInput) {
  const p = (): RunPageProps =>
    "view" in rawProps && typeof rawProps.view === "function"
      ? rawProps.view()
      : (rawProps as RunPageProps);
  const c = () => palette();
  const phase = () => p().phase;
  const running = () => phase() === "running" || phase() === "paused";
  const progress = () => goalProgress(p().goal, p().distanceM, p().elapsedMs);

  // 抽屉档位：阶段切换时自动建议，用户随时可拖动覆盖。
  const drawerDetent = signal<SheetDetent>("medium");
  const activeDetent = signal<SheetDetent>("medium");
  const following = signal(true);
  const toolsOpen = signal(false);
  let localMapApi: RunMapApi | null = null;

  let prevPhase: RunPhase = p().phase;
  effect(() => {
    const next = p().phase;
    if (next !== prevPhase) {
      prevPhase = next;
      if (next === "summary") {
        drawerDetent.set("expanded");
        activeDetent.set("expanded");
      } else if (next === "running") {
        drawerDetent.set("medium");
        activeDetent.set("medium");
      }
    }
  });

  // 专业跑步遥测聚合（computed 避免同一帧内重复算多次）
  const metrics = computed(() =>
    computeRunMetrics({
      points: p().points,
      distanceM: p().distanceM,
      elapsedMs: p().elapsedMs,
      paceSPerKm: p().paceSPerKm,
      goal: p().goal,
      summary: p().summary,
      liveBpm: p().hr.liveBpm ?? null,
      liveAccuracyM: p().accuracyM ?? null,
      motion: p().motion ?? null,
    }),
  );

  // 窄屏时把当前抽屉高度传给地图，让轨迹居中在抽屉上方的可见地图区；宽屏抽屉靠左，地图底部不遮挡。
  const mapBottomInset = () => {
    if (!p().narrow) return 24;
    const d = activeDetent();
    if (d === "peek") return 230;
    if (d === "medium") return 390;
    return 480;
  };

  const intensityBadge = () => {
    const pace = p().paceSPerKm ?? metrics().avgPaceSPerKm;
    if (pace === null) return null;
    switch (intensityOf(pace)) {
      case "high":
        return { label: "高强度", color: c().dangerText, bg: c().dangerSoft };
      case "low":
        return { label: "轻松", color: c().successText, bg: c().successSoft };
      default:
        return { label: "中等", color: c().accentText, bg: c().accentSoft };
    }
  };

  const gpsDotColor = () => {
    if (p().autoPaused || phase() === "paused") return c().warning;
    if (
      p().gpsText.includes("优") ||
      p().gpsText.includes("良") ||
      p().gpsText.includes("实时") ||
      p().gpsText.includes("已定位")
    ) {
      return c().success;
    }
    if (p().gpsText.includes("弱") || p().gpsText.includes("失败")) return c().warning;
    return c().label3;
  };

  // ── 抽屉头部（在 peek 档位也完整可见，同时充当拖动热区） ──
  const drawerHeader = (
    <View class="flex-col" style={{ gap: 6 }}>
      <If when={phase() === "ready"}>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <View class="flex-col" style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>设定目标</Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              不限时长与距离，随时结束并保存
            </Text>
          </View>
          <View
            style={{
              paddingLeft: 8,
              paddingRight: 8,
              height: 24,
              borderRadius: 12,
              backgroundColor: c().fill3,
            }}
            class="items-center justify-center"
          >
            <Text style={{ color: c().label2, fontSize: 10 }}>
              {(() => {
                const g = p().goal;
                if (g.kind === "open") return "自由跑";
                if (g.kind === "time") return `${g.minutes} 分钟`;
                return `${g.km.toFixed(1)} 公里`;
              })()}
            </Text>
          </View>
        </View>
      </If>

      <If when={running() || phase() === "summary"}>
        <View class="flex-row items-baseline" style={{ gap: 8 }}>
          <Text
            style={{
              color: c().label1,
              fontSize: 44,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
              letterSpacing: -1.2,
            }}
          >
            {formatKm(p().distanceM)}
          </Text>
          <Text style={{ color: c().label3, fontSize: 13 }}>公里</Text>
          <View style={{ flex: 1 }} />
          <View class="flex-col items-end" style={{ gap: 1 }}>
            <Text
              style={{
                color: c().label1,
                fontSize: 26,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {formatPace(p().paceSPerKm ?? metrics().avgPaceSPerKm)}
            </Text>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              {phase() === "summary" ? "平均配速 /km" : "瞬时配速 /km"}
            </Text>
          </View>
        </View>

        {/* 目标进度条 + 完赛预估 */}
        <If when={progress() !== null}>
          <View class="flex-col" style={{ gap: 4 }}>
            <View style={{ height: 5, borderRadius: 3, backgroundColor: c().fill4 }}>
              <View
                style={{
                  width: `${Math.round((progress() ?? 0) * 100)}%`,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: c().accent,
                }}
              />
            </View>
            <If when={metrics().goalProjection !== null}>
              <View class="flex-row items-center">
                <Text style={{ color: c().label2, fontSize: 10, fontVariant: ["tabular-nums"] }}>
                  {metrics().goalProjection?.remainingLabel ?? ""}
                </Text>
                <View style={{ flex: 1 }} />
                <If when={metrics().goalProjection?.projectedLabel !== null}>
                  <Text style={{ color: c().label3, fontSize: 10, fontVariant: ["tabular-nums"] }}>
                    {metrics().goalProjection?.projectedLabel ?? ""}
                  </Text>
                </If>
              </View>
            </If>
          </View>
        </If>

        {/* 暂停 / 自动暂停即时提示条 */}
        <If when={phase() === "paused" || p().autoPaused}>
          <View
            class="flex-row items-center"
            style={{
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 5,
              paddingBottom: 5,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
              gap: 6,
            }}
          >
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c().warning }} />
            <Text style={{ color: c().warningText, fontSize: 11, fontWeight: "600" }}>
              {p().autoPaused ? "自动暂停 · 继续移动即自动恢复" : "已暂停 · 计时停止"}
            </Text>
          </View>
        </If>
      </If>
    </View>
  );

  // ── 抽屉底部固定操控栏（所有档位常驻可见） ──
  const drawerFooter = (
    <View class="flex-row" style={{ gap: 10 }}>
      <If when={phase() === "ready"}>
        <View focusVisibleStyle={focusRing()}
          role="button"
          testID="run-start"
          accessibilityLabel="开始跑步"
          onPress={() => p().onStart()}
          class="items-center justify-center"
          style={{ flex: 1, height: 50, borderRadius: 12, backgroundColor: c().accent }}
          hoverStyle={{ opacity: 0.92 }}
        >
          <Text style={{ color: c().accentContrast, fontSize: 16, fontWeight: "600" }}>开始跑步</Text>
        </View>
      </If>

      <If when={phase() === "running"}>
        <View focusVisibleStyle={focusRing()}
          role="button"
          testID="run-pause"
          accessibilityLabel="暂停"
          onPress={() => p().onPause()}
          class="items-center justify-center"
          style={{ flex: 1, height: 50, borderRadius: 12, backgroundColor: c().fill4 }}
        >
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>暂停</Text>
        </View>
      </If>

      <If when={phase() === "paused"}>
        <View focusVisibleStyle={focusRing()}
          role="button"
          testID="run-resume"
          accessibilityLabel="继续"
          onPress={() => p().onResume()}
          class="items-center justify-center"
          style={{ flex: 1, height: 50, borderRadius: 12, backgroundColor: c().accent }}
        >
          <Text style={{ color: c().accentContrast, fontSize: 15, fontWeight: "600" }}>继续</Text>
        </View>
        <HoldToEnd disabled={false} onComplete={() => p().onFinish()} />
      </If>

      <If when={phase() === "summary"}>
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="放弃不保存"
          onPress={() => p().onDiscard()}
          class="items-center justify-center"
          style={{ flex: 1, height: 50, borderRadius: 12, backgroundColor: c().fill4 }}
        >
          <Text style={{ color: c().label2, fontSize: 14 }}>放弃不保存</Text>
        </View>
        <View focusVisibleStyle={focusRing()}
          role="button"
          testID="run-save"
          accessibilityLabel="保存训练"
          onPress={() => p().onSave()}
          class="items-center justify-center"
          style={{ flex: 1.4, height: 50, borderRadius: 12, backgroundColor: c().accent }}
        >
          <Text style={{ color: c().accentContrast, fontSize: 15, fontWeight: "600" }}>
            {p().saving ? "正在保存…" : "保存训练"}
          </Text>
        </View>
      </If>
    </View>
  );

  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        zIndex: 20,
        backgroundColor: c().winBg,
      }}
    >
      {/* 1. 全屏沉浸式地图背景（与 v2 一致铺满整个视图） */}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 0,
        }}
      >
        <RunMapLibre
          points={p().points}
          location={p().location ?? null}
          immersive
          hideControls
          bottomInset={mapBottomInset()}
          mode={phase() === "summary" ? "summary" : "live"}
          onFollowChange={(next) => following.set(next)}
          onBrowserLocation={(loc, err) => p().onBrowserLocation?.(loc, err)}
          onReady={(api) => {
            localMapApi = api;
            p().onMapReady?.(api);
          }}
        />
      </View>

      {/* 2. 顶部悬浮玻璃胶囊栏（收起 / 标题 / 强度 / GPS 信号） */}
      <View
        class="flex-row items-center"
        style={{
          position: "absolute",
          left: 12,
          right: 12,
          top: workoutTopInset() + 10,
          zIndex: 4,
          gap: 8,
          pointerEvents: "box-none",
        }}
      >
        {/* 关闭键独立成一颗玻璃圆键：同一共享玻璃面只放文字类内容（HIG 工具栏分组：
            不把纯图标键和标题 / 徽标混在同一个背景上）。 */}
        <View hitSlop={2} focusVisibleStyle={focusRing()}
          role="button"
          testID="run-close"
          accessibilityLabel="收起跑步"
          onPress={() => p().onClose()}
          class="items-center justify-center"
          style={[
            floating(),
            { width: 40, height: 40, borderRadius: 20, flexShrink: 0 },
          ]}
          hoverStyle={{ backgroundColor: c().fill4 }}
        >
          <Icon name="chevD" size={16} color={c().label1} />
        </View>
        <View
          class="flex-row items-center"
          style={[
            floating(),
            {
              height: 40,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: 20,
              gap: 6,
              flexShrink: 0,
            },
          ]}
        >
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>户外跑</Text>
          <If when={p().demo}>
            <View
              style={{
                paddingLeft: 6,
                paddingRight: 6,
                height: 18,
                borderRadius: 9,
                backgroundColor: c().fill4,
              }}
              class="items-center justify-center"
            >
              <Text style={{ color: c().label2, fontSize: 9, fontWeight: "600" }}>演示</Text>
            </View>
          </If>
          <If when={(running() || phase() === "summary") && intensityBadge() !== null}>
            <View
              style={{
                paddingLeft: 6,
                paddingRight: 6,
                height: 18,
                borderRadius: 9,
                backgroundColor: intensityBadge()?.bg ?? c().fill4,
              }}
              class="items-center justify-center"
            >
              <Text
                style={{
                  color: intensityBadge()?.color ?? c().label2,
                  fontSize: 9,
                  fontWeight: "600",
                }}
              >
                {intensityBadge()?.label ?? ""}
              </Text>
            </View>
          </If>
        </View>

        <View style={{ flex: 1, minWidth: 4 }} />

        <View
          class="flex-row items-center"
          style={[
            floating(),
            {
              height: 36,
              paddingLeft: 10,
              paddingRight: 10,
              borderRadius: 18,
              gap: 6,
              flexShrink: 1,
              minWidth: 0,
              maxWidth: p().narrow ? 172 : 260,
              overflow: "hidden",
            },
          ]}
        >
          <View
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              flexShrink: 0,
              backgroundColor: gpsDotColor(),
            }}
          />
          <Text style={{ color: c().label2, fontSize: 11, flexShrink: 1 }}>
            {p().gpsText}
          </Text>
        </View>
        <View hitSlop={4} focusVisibleStyle={focusRing()}
          role="button"
          testID="run-settings"
          accessibilityLabel="跑步设置"
          onPress={() => toolsOpen.set(true)}
          class="items-center justify-center"
          style={[floating(), { width: 36, height: 36, borderRadius: 18, flexShrink: 0 }]}
          hoverStyle={{ backgroundColor: c().fill3 }}
        >
          <Icon name="gear" size={17} color={c().label1} />
        </View>
      </View>

      {/* 3. 右上角悬浮地图操作键（跟随 / 全览 + 缩放 ＋/－），始终在抽屉之上不被遮挡 */}
      <View
        class="flex-col items-end"
        style={{
          position: "absolute",
          right: 12,
          top: workoutTopInset() + 56,
          zIndex: 4,
          gap: 6,
          pointerEvents: "box-none",
        }}
      >
        <View class="flex-row items-center" style={{ gap: 6 }}>
          <View hitSlop={7} focusVisibleStyle={focusRing()}
            role="button"
            testID="run-map-follow"
            accessibilityLabel="跟随当前位置"
            accessibilityState={{
              selected: following() && (p().points.length > 0 || p().location != null),
            }}
            onPress={() => {
              const pts = p().points;
              const last = pts[pts.length - 1];
              if (last !== undefined) {
                following.set(true);
                localMapApi?.follow(last.lat, last.lon);
                return;
              }
              const loc = p().location ?? null;
              if (loc !== null) {
                following.set(true);
                localMapApi?.follow(loc.lat, loc.lon);
                return;
              }
              if (p().onLocate) {
                p().onLocate?.();
              } else {
                localMapApi?.requestBrowserLocate();
                p().onNotice?.("正在获取当前位置…");
              }
            }}
            class="items-center justify-center"
            style={[
              floating(),
              {
                paddingLeft: 10,
                paddingRight: 10,
                height: 30,
                borderRadius: 15,
              },
            ]}
          >
            <Text
              style={{
                // 激活态不再拿自定义 backgroundColor 盖掉 floating() 玻璃底（压在地图上会失去可读性）；
                // 靠 accentText + 语义 selected 表达当前跟随。
                color:
                  following() && (p().points.length > 0 || p().location != null)
                    ? c().accentText
                    : c().label1,
                fontSize: 11,
                fontWeight: "600",
              }}
            >
              {p().locating ? "定位中…" : "跟随"}
            </Text>
          </View>
          <View hitSlop={7} focusVisibleStyle={focusRing()}
            role="button"
            testID="run-map-fit"
            accessibilityLabel="全览轨迹"
            onPress={() => {
              if (p().points.length > 0) {
                following.set(false);
                localMapApi?.fit();
                return;
              }
              const loc = p().location ?? null;
              if (loc !== null) {
                localMapApi?.follow(loc.lat, loc.lon);
                return;
              }
              p().onNotice?.("开始跑步后可查看完整轨迹");
            }}
            class="items-center justify-center"
            style={[
              floating(),
              {
                paddingLeft: 10,
                paddingRight: 10,
                height: 30,
                borderRadius: 15,
              },
            ]}
          >
            <Text style={{ color: c().label1, fontSize: 11, fontWeight: "500" }}>全览</Text>
          </View>
        </View>

        <View
          class="flex-col items-center"
          style={[
            floating(),
            {
              width: 34,
              borderRadius: 17,
              overflow: "hidden",
            },
          ]}
        >
          <View hitSlop={5} focusVisibleStyle={focusRing()}
            role="button"
            testID="run-map-zoom-in"
            accessibilityLabel="放大地图"
            onPress={() => localMapApi?.zoomIn()}
            class="items-center justify-center"
            style={{ width: 34, height: 32 }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600", lineHeight: 18 }}>＋</Text>
          </View>
          <View style={{ width: 18, height: 0.5, backgroundColor: c().separator }} />
          <View hitSlop={5} focusVisibleStyle={focusRing()}
            role="button"
            testID="run-map-zoom-out"
            accessibilityLabel="缩小地图"
            onPress={() => localMapApi?.zoomOut()}
            class="items-center justify-center"
            style={{ width: 34, height: 32 }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600", lineHeight: 18 }}>−</Text>
          </View>
        </View>
      </View>

      {/* 4. 可上下拖动的多档位信息抽屉 */}
      <RunDrawer
        narrow={p().narrow}
        detent={drawerDetent()}
        onDetentChange={(next) => activeDetent.set(next)}
        header={drawerHeader}
        footer={drawerFooter}
      >
        {/* 准备阶段：目标 + 自动暂停 */}
        <If when={phase() === "ready"}>
          <View style={[drawerCard(), { gap: 14 }]}>
            <GoalPicker
              {...p()}
              onGoal={(goal) => p().onGoal(goal)}
            />
            <View style={{ height: 0.5, backgroundColor: c().separator }} />
            <View class="flex-row items-center" style={{ gap: 10 }}>
              <View
                role="switch"
                accessibilityLabel="自动暂停"
                accessibilityState={{ checked: p().autoPause }}
                onPress={() => p().onAutoPause(!p().autoPause)}
                style={{
                  width: 40,
                  height: 24,
                  borderRadius: 12,
                  padding: 2,
                  backgroundColor: p().autoPause ? c().success : c().fill4,
                  alignItems: p().autoPause ? "flex-end" : "flex-start",
                }}
              >
                <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: "#fff" }} />
              </View>
              <Text style={{ color: c().label2, fontSize: 12 }}>自动暂停</Text>
              <View style={{ flex: 1 }} />
              <Text style={{ color: c().label3, fontSize: 10 }}>慢于 10'00"/km 自动停表</Text>
            </View>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              未接入定位时用演示轨迹预览；跑步机跑可在结束后手填距离。
            </Text>
          </View>
        </If>

        {/* 进行中 / 暂停 / 结算：核心指标 + 心率 + 专业遥测 + 趋势图 + 逐公里分段 */}
        <If when={running() || phase() === "summary"}>
          {/* 核心四宫格：时长 / 平均配速 / 消耗 / 爬升 */}
          <View class="flex-col" style={{ gap: 8 }}>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell label="时长" value={formatRunTime(p().elapsedMs)} large />
              <MetricCell
                label="平均配速"
                value={formatPace(metrics().avgPaceSPerKm)}
                unit="/km"
                large
              />
            </View>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell
                label={metrics().kcalEstimated ? "消耗（估算）" : "消耗"}
                value={metrics().kcal !== null ? String(metrics().kcal) : "—"}
                unit={metrics().kcal !== null ? "千卡" : undefined}
              />
              <MetricCell
                label="累计爬升"
                value={metrics().elevation.gainM !== null ? `+${metrics().elevation.gainM}` : "—"}
                unit={metrics().elevation.gainM !== null ? "m" : undefined}
                sub={
                  metrics().elevation.lossM !== null
                    ? `下降 -${metrics().elevation.lossM}m`
                    : undefined
                }
              />
            </View>
          </View>

          {/* 实时本公里进度条（仅运行/暂停中显示） */}
          <If when={running() && metrics().currentKm !== null}>
            <View style={[drawerCard(), { gap: 6 }]}>
              <View class="flex-row items-center">
                <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                  {`第 ${metrics().currentKm?.kmIndex ?? 1} 公里进度`}
                </Text>
                <View style={{ flex: 1 }} />
                <Text style={{ color: c().label1, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                  {`${metrics().currentKm?.metersInKm ?? 0} m · 配速 ${formatPace(metrics().currentKm?.paceSPerKm)}`}
                </Text>
              </View>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: c().fill4 }}>
                <View
                  style={{
                    width: `${Math.min(100, Math.round(((metrics().currentKm?.metersInKm ?? 0) / 1_000) * 100))}%`,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: c().accent,
                  }}
                />
              </View>
            </View>
          </If>

          {/* 心率卡（点击展开心率抽屉） */}
          <HeartRateCard
            samples={p().hr.samples}
            liveBpm={p().hr.liveBpm}
            state={p().hr.state}
            deviceName={p().hr.deviceName}
            message={p().hr.message}
            summary={p().hr.summary}
            maxHrBpm={p().hr.maxHrBpm}
            onConnect={() => p().hr.onConnect?.()}
            onDisconnect={() => p().hr.onDisconnect?.()}
            narrow={p().narrow}
            open
            onOpen={() => p().onOpenHr()}
          />

          {/* 专业数据面板：GAP / 速度 / 坡度 / 海拔 / 有氧效率 / GPS 精度 */}
          <View style={[drawerCard(), { gap: 8 }]}>
            <View class="flex-row items-center">
              <SectionLabel>专业数据</SectionLabel>
              <View style={{ flex: 1 }} />
              <Text style={{ color: c().label3, fontSize: 10, fontVariant: ["tabular-nums"] }}>
                {p().points.length > 0 ? `${p().points.length} 轨迹点` : "等待采样"}
              </Text>
            </View>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell
                label="等强配速 GAP"
                value={formatPace(metrics().gapSPerKm)}
                unit={metrics().gapSPerKm !== null ? "/km" : undefined}
              />
              <MetricCell
                label="实时速度"
                value={formatSpeed(metrics().currentSpeedKmh)}
                unit={metrics().currentSpeedKmh !== null ? "km/h" : undefined}
                sub={
                  metrics().avgSpeedKmh !== null
                    ? `均速 ${formatSpeed(metrics().avgSpeedKmh)}`
                    : undefined
                }
              />
            </View>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell
                label="当前海拔"
                value={metrics().elevation.currentM !== null ? String(metrics().elevation.currentM) : "—"}
                unit={metrics().elevation.currentM !== null ? "m" : undefined}
                sub={
                  metrics().elevation.minM !== null && metrics().elevation.maxM !== null
                    ? `${metrics().elevation.minM}–${metrics().elevation.maxM}m`
                    : undefined
                }
              />
              <MetricCell
                label="实时坡度"
                value={formatGrade(metrics().elevation.gradeRatio)}
                accent={
                  metrics().elevation.gradeRatio !== null &&
                  Math.abs(metrics().elevation.gradeRatio ?? 0) >= 0.04
                    ? (metrics().elevation.gradeRatio ?? 0) > 0
                      ? c().warning
                      : c().success
                    : undefined
                }
              />
            </View>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell
                label="有氧效率"
                value={
                  metrics().metersPerBeat !== null
                    ? (metrics().metersPerBeat as number).toFixed(2)
                    : "—"
                }
                unit={metrics().metersPerBeat !== null ? "m/次" : undefined}
                sub={
                  metrics().metersPerBeat !== null
                    ? "每搏前进距离"
                    : p().hr.liveBpm !== null && p().hr.liveBpm !== undefined
                      ? "等待有效配速"
                      : "需接入心率"
                }
              />
              <MetricCell
                label="定位精度"
                value={metrics().accuracyM !== null ? `±${metrics().accuracyM}` : "—"}
                unit={metrics().accuracyM !== null ? "m" : undefined}
                sub={
                  metrics().fastestSplitPace !== null
                    ? `最快分段 ${formatPace(metrics().fastestSplitPace)}`
                    : undefined
                }
              />
            </View>
          </View>

          {/* 高精度运动传感器卡：步频 / 步幅 / 自动识别位置 / 跑姿代理 */}
          <View style={[drawerCard(), { gap: 8 }]}>
            <View class="flex-row items-center">
              <SectionLabel>运动传感器</SectionLabel>
              <View style={{ flex: 1 }} />
              <Text style={{ color: c().label3, fontSize: 10, fontVariant: ["tabular-nums"] }}>
                {metrics().placement === "unknown"
                  ? "自动识别中"
                  : `${placementLabel(metrics().placement)} · ${Math.round((metrics().placementConfidence ?? 0) * 100)}%`}
              </Text>
            </View>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell
                label="实时步频"
                value={formatCadence(metrics().cadenceSpm)}
                unit={metrics().cadenceSpm !== null ? "spm" : undefined}
                sub={
                  metrics().cadenceConfidence !== null
                    ? `置信 ${Math.round((metrics().cadenceConfidence ?? 0) * 100)}%`
                    : undefined
                }
              />
              <MetricCell
                label="步幅"
                value={formatStride(metrics().strideM)}
                sub={
                  metrics().strideM !== null
                    ? metrics().strideCalibrated
                      ? "GPS 已校准"
                      : "估算 · 未校准"
                    : undefined
                }
              />
            </View>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell
                label="垂直振幅"
                value={
                  metrics().verticalOscM !== null
                    ? ((metrics().verticalOscM as number) * 100).toFixed(1)
                    : "—"
                }
                unit={metrics().verticalOscM !== null ? "cm" : undefined}
              />
              <MetricCell
                label="落地冲击"
                value={metrics().impactG !== null ? (metrics().impactG as number).toFixed(2) : "—"}
                unit={metrics().impactG !== null ? "G" : undefined}
              />
            </View>
            <View class="flex-row" style={{ gap: 8 }}>
              <MetricCell
                label="节奏稳定"
                value={
                  metrics().rhythmRegularity !== null
                    ? `${Math.round((metrics().rhythmRegularity ?? 0) * 100)}`
                    : "—"
                }
                unit={metrics().rhythmRegularity !== null ? "%" : undefined}
              />
              <MetricCell
                label="疲劳趋势"
                value={metrics().fatigueScore !== null ? (metrics().fatigueScore as number).toFixed(2) : "—"}
                sub={metrics().fatigueScore !== null ? "代理指标，仅供参考" : undefined}
              />
            </View>
            <If when={metrics().motionSpeedKmh !== null && metrics().speedSource !== "gps"}>
              <View class="flex-row" style={{ gap: 8 }}>
                <MetricCell
                  label="IMU 估算速度"
                  value={formatSpeed(metrics().motionSpeedKmh)}
                  unit={metrics().motionSpeedKmh !== null ? "km/h" : undefined}
                  sub={
                    metrics().estimatedDistanceM !== null
                      ? `累计估算 ${Math.round(metrics().estimatedDistanceM ?? 0)}m`
                      : "室内/跑步机估算"
                  }
                />
                <MetricCell
                  label="数据来源"
                  value={metrics().speedSource === "imu_estimate" ? "IMU" : "融合"}
                  sub={metrics().strideCalibrated ? "步幅已校准" : "等待 GPS 校准"}
                />
              </View>
            </If>
          </View>

          {/* 配速曲线 & 海拔剖面图 */}
          <View style={[drawerCard(), { gap: 12 }]}>
            <PaceTrendChart paces={metrics().charts.paces} />
            <ElevationChart
              altitudes={metrics().charts.altitudes}
              gainM={metrics().elevation.gainM}
              lossM={metrics().elevation.lossM}
            />
          </View>

          {/* 结算专属卡：本次结果 + 手填距离 */}
          <If when={phase() === "summary" && p().summary !== null}>
            <View style={[drawerCard(), { gap: 10 }]}>
              <SectionLabel>本次结果</SectionLabel>
              <View class="flex-row" style={{ gap: 8 }}>
                <MetricCell
                  label="总时长"
                  value={formatRunTime((p().summary?.durationS ?? 0) * 1_000)}
                />
                <MetricCell
                  label="运动时长"
                  value={formatRunTime((p().summary?.movingS ?? 0) * 1_000)}
                />
              </View>
              <View class="flex-row" style={{ gap: 8 }}>
                <MetricCell
                  label="暂停时长"
                  value={formatRunTime((p().summary?.pausedS ?? 0) * 1_000)}
                  sub={
                    (p().summary?.autoPauseCount ?? 0) > 0
                      ? `自动暂停 ${p().summary?.autoPauseCount} 次`
                      : undefined
                  }
                />
                <MetricCell
                  label="最快分段"
                  value={formatPace(p().summary?.bestPaceSPerKm ?? null)}
                  unit="/km"
                />
              </View>
              <If when={(p().summary?.gaps.count ?? 0) > 0}>
                <Text style={{ color: c().label3, fontSize: 10 }}>
                  定位中断 {p().summary?.gaps.count} 段 · 未计入 {p().summary?.gaps.seconds} 秒
                </Text>
              </If>
              <View class="flex-row items-center" style={{ gap: 8, paddingTop: 2 }}>
                <Text style={{ color: c().label2, fontSize: 11 }}>距离（公里）</Text>
                <Input
                  value={p().manualKm}
                  onChange={(event) => p().onManualKm(event.value)}
                  placeholder="可补填"
                  style={{
                    flex: 1,
                    height: 34,
                    borderRadius: 8,
                    paddingLeft: 10,
                    backgroundColor: c().fill3,
                    ...inputThemeColors("solid", p().narrow),
                    fontSize: 13,
                  }}
                />
              </View>
            </View>
          </If>

          {/* 实时 / 结算逐公里分段 */}
          <If when={metrics().liveSplits.length > 0}>
            <SplitsTable
              splits={metrics().liveSplits}
              fastestPace={metrics().fastestSplitPace}
            />
          </If>
        </If>

        <If when={p().error !== null}>
          <Text style={{ color: c().dangerText, fontSize: 11 }}>{p().error}</Text>
        </If>
      </RunDrawer>

      {/* 5. 心率详情抽屉（z=9，盖在跑步抽屉之上） */}
      <HeartRateSheet
        samples={p().hr.samples}
        liveBpm={p().hr.liveBpm}
        state={p().hr.state}
        deviceName={p().hr.deviceName}
        message={p().hr.message}
        summary={p().hr.summary}
        maxHrBpm={p().hr.maxHrBpm}
        onConnect={() => p().hr.onConnect?.()}
        onDisconnect={() => p().hr.onDisconnect?.()}
        narrow={p().narrow}
        open={p().hrOpen}
        onClose={() => p().onCloseHr()}
      />

      {/* 6. 跑步页专属设置（z=30，节拍器 / 语音 / 循环器 / 轨迹工具） */}
      <RunToolsSheet
        open={toolsOpen()}
        narrow={p().narrow}
        phase={phase()}
        points={p().points}
        distanceM={p().distanceM}
        paceSPerKm={p().paceSPerKm ?? null}
        autoPaused={p().autoPaused}
        bpm={p().hr.liveBpm}
        cadenceSpm={metrics().cadenceSpm}
        onClose={() => toolsOpen.set(false)}
        onNotice={(text) => p().onNotice?.(text)}
        onReplayTrack={p().onReplayTrack}
      />
    </View>
  );
}
