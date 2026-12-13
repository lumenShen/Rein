// 跑步页：与课程状态页共用同一套沉浸式浮层、卡片、抽屉与 token。
//
// 状态：ready → running ⇄ paused → summary。自动暂停是 running 的一个标志，
// 不是独立相位（与 v2 一致），所以「已暂停/自动暂停」共用同一块 HUD。
//
// 这版地图用 Canvas 兜底（网格 + 轨迹），MapLibre/OpenFreeMap 的 WebView
// 地图走 `RunMapLibre`（P2b）；两者接口一致，页面不感知。
//
// 不做假数据：没有桥接层时开始按钮禁用并写明原因；演示模式有「演示」角标。

import { Scroll, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../components/Icon";
import { RunMapLibre } from "../components/run/RunMapLibre";
import type { RunMapApi } from "../components/run/RunMapLibre";
import { HeartRateCard, HeartRateSheet } from "./session/HeartRateView";
import type { HeartRateViewProps } from "./session/HeartRateView";
import { card } from "./session/surface";
import {
  formatKm,
  formatPace,
  formatRunTime,
  goalProgress,
  type RunGoalConfig,
  type RunPoint,
  type RunSummary,
} from "../lib/run";
import { palette } from "../theme";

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
  /** MapLibre 就绪/失败时把命令面交给 App；失败为 null。 */
  readonly onMapReady?: (api: RunMapApi | null) => void;
}

function SectionLabel(props: { children: string }) {
  const c = () => palette();
  return (
    <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>{props.children}</Text>
  );
}

function Metric(props: { label: string; value: string; unit?: string; wide?: boolean }) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
      <Text
        style={{
          color: c().label1,
          fontSize: props.wide ? 20 : 18,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.value}
        {props.unit !== undefined && (
          <Text style={{ color: c().label3, fontSize: 10, fontWeight: "400" }}> {props.unit}</Text>
        )}
      </Text>
      <Text style={{ color: c().label3, fontSize: 10 }}>{props.label}</Text>
    </View>
  );
}

/** 目标选择：自由 / 时长 / 距离；数值用 −/+ 步进（与 v2 的 5 分钟/0.5 km 一致）。 */
function GoalPicker(props: RunPageProps) {
  const c = () => palette();
  const goal = () => props.goal;
  const chip = (key: RunGoalConfig["kind"], label: string) => (
    <View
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
        height: 32,
        borderRadius: 6,
        backgroundColor: goal().kind === key ? c().accent : c().fill3,
      }}
    >
      <Text
        style={{
          color: goal().kind === key ? "#fff" : c().label2,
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
      props.onGoal({ kind: "time", minutes: Math.min(180, Math.max(5, current.minutes + delta)) });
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
        <View class="flex-row items-center" style={{ gap: 12 }}>
          <View
            role="button"
            accessibilityLabel="减少目标"
            onPress={() => step(-1)}
            class="items-center justify-center"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label1, fontSize: 20 }}>−</Text>
          </View>
          <View class="flex-col items-center" style={{ flex: 1 }}>
            <Text style={{ color: c().label1, fontSize: 34, fontWeight: "300", fontVariant: ["tabular-nums"] }}>
              {goal().kind === "time"
                ? `${(goal() as { minutes: number }).minutes}`
                : (goal() as { km: number }).km.toFixed(1)}
            </Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              {goal().kind === "time" ? "分钟" : "公里"}
            </Text>
          </View>
          <View
            role="button"
            accessibilityLabel="增加目标"
            onPress={() => step(1)}
            class="items-center justify-center"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c().fill3 }}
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
      const ratio = Math.min(1, (Date.now() - started) / 5_000);
      progress.set(ratio);
      if (ratio >= 1) {
        stop();
        props.onComplete();
      }
    }, 50);
  };
  return (
    <View
      role="button"
      accessibilityLabel="长按 5 秒结束跑步"
      onTouchStart={start}
      onTouchEnd={stop}
      class="items-center justify-center"
      style={{
        flex: 1,
        height: 54,
        borderRadius: 10,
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
          backgroundColor: "rgba(255,255,255,0.22)",
        }}
      />
      <Text style={{ color: "#fff", fontSize: 14, fontWeight: "600" }}>
        {progress() > 0 ? `保持按住 · ${Math.max(0, 5 - Math.ceil(progress() * 5))}` : "长按 5 秒结束"}
      </Text>
    </View>
  );
}

export function RunPage(props: RunPageProps) {
  const c = () => palette();
  const phase = () => props.phase;
  const running = () => phase() === "running" || phase() === "paused";
  const progress = () => goalProgress(props.goal, props.distanceM, props.elapsedMs);
  const avgPace = () =>
    props.distanceM >= 50 && props.elapsedMs > 0
      ? Math.round(props.elapsedMs / props.distanceM)
      : null;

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
      {/* 顶栏：收起 / 标题 / 状态 */}
      <View
        class="flex-row items-center"
        style={{ height: 52, paddingLeft: 12, paddingRight: 12, gap: 8 }}
      >
        <View
          role="button"
          testID="run-close"
          accessibilityLabel="收起跑步"
          onPress={() => props.onClose()}
          class="items-center justify-center"
          style={{ width: 32, height: 32, borderRadius: 8 }}
          hoverStyle={{ backgroundColor: c().fill4 }}
        >
          <Icon name="chevD" size={16} color={c().label1} />
        </View>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>户外跑</Text>
        <If when={props.demo}>
          <View
            style={{ paddingLeft: 6, paddingRight: 6, height: 18, borderRadius: 4, backgroundColor: c().fill4 }}
            class="items-center justify-center"
          >
            <Text style={{ color: c().label3, fontSize: 9 }}>演示</Text>
          </View>
        </If>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 11 }}>{props.gpsText}</Text>
      </View>

      <Scroll
        scrollbar={false}
        style={{ flex: 1, minHeight: 0 }}
        contentStyle={{ padding: 12, paddingBottom: 110, gap: 10 }}
      >
        <View style={[card(props.narrow), { padding: 8, gap: 0 }]}>
          <RunMapLibre
            points={props.points}
            height={props.narrow ? 190 : 230}
            mode={phase() === "summary" ? "summary" : "live"}
            onReady={props.onMapReady}
          />
        </View>

        <If when={phase() === "ready"}>
          <View style={[card(props.narrow), { gap: 14 }]}>
            <View class="flex-col" style={{ gap: 4 }}>
              <SectionLabel>设定目标</SectionLabel>
              <Text style={{ color: c().label3, fontSize: 11 }}>
                不限时长与距离，随时结束并保存
              </Text>
            </View>
            <GoalPicker {...props} />
            <View class="flex-row items-center" style={{ gap: 10 }}>
              <View
                role="switch"
                accessibilityLabel="自动暂停"
                onPress={() => props.onAutoPause(!props.autoPause)}
                style={{
                  width: 40,
                  height: 24,
                  borderRadius: 12,
                  padding: 2,
                  backgroundColor: props.autoPause ? c().success : c().fill4,
                  alignItems: props.autoPause ? "flex-end" : "flex-start",
                }}
              >
                <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: "#fff" }} />
              </View>
              <Text style={{ color: c().label2, fontSize: 12 }}>自动暂停</Text>
              <View style={{ flex: 1 }} />
              <Text style={{ color: c().label3, fontSize: 10 }}>慢于 10'00"/km 自动停表</Text>
            </View>
            <Text style={{ color: c().label3, fontSize: 11 }}>{props.gpsText}</Text>
            <View
              role="button"
              testID="run-start"
              accessibilityLabel="开始跑步"
              onPress={() => props.onStart()}
              class="items-center justify-center"
              style={{ height: 54, borderRadius: 12, backgroundColor: c().accent }}
              hoverStyle={{ opacity: 0.9 }}
            >
              <Text style={{ color: "#fff", fontSize: 16, fontWeight: "600" }}>开始跑步</Text>
            </View>
            <Text style={{ color: c().label3, fontSize: 10, textAlign: "center" }}>
              未接入定位时用演示轨迹预览；跑步机跑可在结束后手填距离。
            </Text>
          </View>
        </If>

        <If when={running() || phase() === "summary"}>
          {/* Hero：距离为主，瞬时配速为辅 */}
          <View style={[card(props.narrow), { gap: 8 }]}>
            <View class="flex-row items-baseline" style={{ gap: 8 }}>
              <Text
                style={{
                  color: c().label1,
                  fontSize: 44,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                  letterSpacing: -1,
                }}
              >
                {formatKm(props.distanceM)}
              </Text>
              <Text style={{ color: c().label3, fontSize: 13 }}>公里</Text>
              <View style={{ flex: 1 }} />
              <View class="flex-col items-end" style={{ gap: 0 }}>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 26,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {formatPace(props.paceSPerKm ?? avgPace())}
                </Text>
                <Text style={{ color: c().label3, fontSize: 10 }}>/公里</Text>
              </View>
            </View>
            <If when={progress() !== null}>
              <View style={{ height: 4, borderRadius: 2, backgroundColor: c().fill4 }}>
                <View
                  style={{
                    width: `${Math.round((progress() ?? 0) * 100)}%`,
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: c().accent,
                  }}
                />
              </View>
            </If>
          </View>

          <View style={[card(props.narrow), { gap: 12 }]}>
            <View class="flex-row" style={{ gap: 8 }}>
              <Metric label="时长" value={formatRunTime(props.elapsedMs)} />
              <Metric label="平均配速" value={formatPace(avgPace())} />
              <Metric
                label="消耗"
                value={props.summary?.kcal != null ? String(props.summary.kcal) : "—"}
                unit={props.summary?.kcal != null ? "千卡" : undefined}
              />
            </View>
            <If when={phase() === "paused" || props.autoPaused}>
              <Text style={{ color: c().warning, fontSize: 11 }}>
                {props.autoPaused ? "自动暂停 · 继续移动即自动恢复" : "已暂停 · 计时停止"}
              </Text>
            </If>
          </View>

          <HeartRateCard {...props.hr} narrow={props.narrow} open onOpen={() => props.onOpenHr()} />

          <If when={phase() === "summary" && props.summary !== null}>
            <View style={[card(props.narrow), { gap: 10 }]}>
              <SectionLabel>本次结果</SectionLabel>
              <View class="flex-row" style={{ gap: 8 }}>
                <Metric label="总时长" value={formatRunTime((props.summary?.durationS ?? 0) * 1_000)} wide />
                <Metric label="距离" value={formatKm(props.summary?.distanceM ?? 0)} unit="km" wide />
              </View>
              <View class="flex-row" style={{ gap: 8 }}>
                <Metric label="平均配速" value={formatPace(props.summary?.avgPaceSPerKm ?? null)} wide />
                <Metric
                  label="消耗"
                  value={props.summary?.kcal != null ? String(props.summary.kcal) : "—"}
                  unit={props.summary?.kcal != null ? "千卡" : undefined}
                  wide
                />
              </View>
              <If when={(props.summary?.elevationGainM ?? null) !== null}>
                <Text style={{ color: c().label2, fontSize: 11 }}>
                  累计爬升 {props.summary?.elevationGainM ?? 0} 米（GPS 估算）
                </Text>
              </If>
              <If when={(props.summary?.gaps.count ?? 0) > 0}>
                <Text style={{ color: c().label3, fontSize: 10 }}>
                  定位中断 {props.summary?.gaps.count} 段 · 未计入 {props.summary?.gaps.seconds} 秒
                </Text>
              </If>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <Text style={{ color: c().label2, fontSize: 11 }}>距离（公里）</Text>
                <Input
                  value={props.manualKm}
                  onChange={(event) => props.onManualKm(event.value)}
                  placeholder="可补填"
                  style={{
                    flex: 1,
                    height: 34,
                    borderRadius: 8,
                    paddingLeft: 10,
                    backgroundColor: c().fill3,
                    color: c().label1,
                    fontSize: 13,
                  }}
                />
              </View>
            </View>

            <If when={(props.summary?.splits.length ?? 0) > 0}>
              <View style={[card(props.narrow), { gap: 8 }]}>
                <View class="flex-row items-center">
                  <SectionLabel>逐公里分段</SectionLabel>
                  <View style={{ flex: 1 }} />
                  <Text style={{ color: c().label3, fontSize: 10 }}>
                    最快 {formatPace(props.summary?.bestPaceSPerKm ?? null)}
                  </Text>
                </View>
                <Each of={props.summary?.splits ?? []}>
                  {(split) => (
                    <View class="flex-row items-center" style={{ gap: 8 }}>
                      <Text
                        style={{
                          width: 44,
                          color: split().suspect ? c().warning : c().label2,
                          fontSize: 11,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {split().index} km
                      </Text>
                      <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c().fill4 }}>
                        <View
                          style={{
                            width: `${Math.max(8, Math.min(100, 100 - ((split().paceSPerKm ?? 600) - 240) / 4))}%`,
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: split().suspect ? c().warning : c().accent,
                            opacity: 0.85,
                          }}
                        />
                      </View>
                      <Text
                        style={{
                          width: 54,
                          textAlign: "right",
                          color: c().label1,
                          fontSize: 11,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {formatPace(split().paceSPerKm)}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </If>
        </If>

        <If when={props.error !== null}>
          <Text style={{ color: c().danger, fontSize: 11 }}>{props.error}</Text>
        </If>
      </Scroll>

      {/* 底部控制：运行中暂停/长按结束；结算保存/放弃 */}
      <View
        class="flex-row"
        style={{
          position: "absolute",
          left: 12,
          right: 12,
          bottom: 12,
          gap: 10,
        }}
      >
        <If when={phase() === "running"}>
          <View
            role="button"
            testID="run-pause"
            accessibilityLabel="暂停"
            onPress={() => props.onPause()}
            class="items-center justify-center"
            style={{ flex: 1, height: 54, borderRadius: 10, backgroundColor: c().fill4 }}
          >
            <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>暂停</Text>
          </View>
          <HoldToEnd disabled={false} onComplete={() => props.onFinish()} />
        </If>
        <If when={phase() === "paused"}>
          <View
            role="button"
            testID="run-resume"
            accessibilityLabel="继续"
            onPress={() => props.onResume()}
            class="items-center justify-center"
            style={{ flex: 1, height: 54, borderRadius: 10, backgroundColor: c().accent }}
          >
            <Text style={{ color: "#fff", fontSize: 15, fontWeight: "600" }}>继续</Text>
          </View>
          <HoldToEnd disabled={false} onComplete={() => props.onFinish()} />
        </If>
        <If when={phase() === "summary"}>
          <View
            role="button"
            accessibilityLabel="放弃不保存"
            onPress={() => props.onDiscard()}
            class="items-center justify-center"
            style={{ flex: 1, height: 54, borderRadius: 10, backgroundColor: c().fill4 }}
          >
            <Text style={{ color: c().label2, fontSize: 14 }}>放弃不保存</Text>
          </View>
          <View
            role="button"
            testID="run-save"
            accessibilityLabel="保存训练"
            onPress={() => props.onSave()}
            class="items-center justify-center"
            style={{ flex: 1.4, height: 54, borderRadius: 10, backgroundColor: c().accent }}
          >
            <Text style={{ color: "#fff", fontSize: 15, fontWeight: "600" }}>
              {props.saving ? "正在保存…" : "保存训练"}
            </Text>
          </View>
        </If>
      </View>

      <HeartRateSheet {...props.hr} narrow={props.narrow} open={props.hrOpen} onClose={() => props.onCloseHr()} />
    </View>
  );
}
