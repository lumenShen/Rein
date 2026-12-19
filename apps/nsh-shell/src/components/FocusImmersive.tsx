// 专注模式（沉浸层）：
//
//   L1 专注层：深色阶段画布 + 大读数 + 任务 + 一句提示 + 下一颗 + 细进度条，
//              底部只保留 暂停/继续、提前结束、强制模式、完全沉浸、退出。
//   L2 完全沉浸：去掉 chrome，只留读数、任务、提示与进度；点击任意处回到 L1。
//
// 设计原则：
//   - 整屏只淡入淡出，不做缩放（底下的计时环会跟着缩，像故障）；
//   - 阶段色沿用计时环：专注蓝 / 短休绿 / 长休青 / 暂停琥珀（取深底版本，白色文字）；
//   - 强制模式默认关闭，开启后离开窗口才会结束本段，并在原地写清后果；
//   - L2 隐藏的控件不能继续被 Tab 聚焦。

import { Text, View } from "nsh";

import { createPresence } from "../lib/motionRuntime";
import { Icon } from "./Icon";
import { focusRing, timerToneDark } from "../theme";
import type { TimerToneKey } from "../theme";
import type { TimerCommand, TimerStatus } from "../pages/TimerPage";

export interface FocusImmersiveProps {
  readonly open: boolean;
  /** 1 = 专注层，2 = 完全沉浸。 */
  readonly level: 1 | 2;
  readonly narrow: boolean;
  readonly modeLabel: string;
  readonly caption: string;
  /** 读数：倒数模式是剩余，正计时是已用（由上层按 `status`/`mode` 决定）。 */
  readonly reading: string;
  readonly status: TimerStatus;
  readonly nextLabel: string | null;
  /** 🔒 强制模式是否开启（只影响文案与 App 侧行为）。 */
  readonly forced: boolean;
  /** 平台是否支持监听失焦（网页端没有）。 */
  readonly forcedSupported: boolean;
  readonly onExit: () => void;
  readonly onLevel: (level: 1 | 2) => void;
  readonly onForced: (forced: boolean) => void;
  readonly onCommand: (command: TimerCommand) => void;
  /** 当前阶段（决定阶段色）；缺省按专注处理。 */
  readonly phase?: "focus" | "short_break" | "long_break" | "count_up";
  /** 正在做什么：写架构文档 / 离开一下屏幕 … */
  readonly taskTitle?: string | null;
  /** 一句阶段提示（这一颗 25 分钟；末颗缩短…）。 */
  readonly hint?: string | null;
  /** 本阶段进度 0..1（缺省不画进度）。 */
  readonly progress?: number;
}

const INK = "#f5f8fc";
const INK_2 = "rgba(226,235,246,0.72)";
const INK_3 = "rgba(226,235,246,0.46)";
const HAIRLINE = "rgba(255,255,255,0.10)";
const HAIRLINE_2 = "rgba(255,255,255,0.16)";
const PILL_BG = "rgba(255,255,255,0.08)";
const PILL_BG_HOVER = "rgba(255,255,255,0.13)";

function darkToneKey(props: FocusImmersiveProps): TimerToneKey {
  if (props.status === "paused") return "pause";
  if (props.phase === "short_break") return "short";
  if (props.phase === "long_break") return "long";
  if (props.phase === "count_up") return "focus";
  return "focus";
}

export function FocusImmersive(props: FocusImmersiveProps) {
  const paused = () => props.status === "paused";
  const level2 = () => props.level === 2;
  const tone = () => timerToneDark(darkToneKey(props));

  const presence = createPresence({
    open: () => props.open === true,
    kind: "overlay",
  });

  const readingFont = (): number => {
    const len = props.reading.length;
    if (len >= 8) return props.narrow ? 64 : 96;
    if (len >= 7) return props.narrow ? 80 : 112;
    return props.narrow ? 100 : 144;
  };

  const task = (): string => props.taskTitle ?? (props.caption.length > 0 ? props.caption : "专注这一刻");
  const phaseLabel = (): string => {
    if (paused()) return "已暂停";
    if (props.phase === "short_break") return "短休息";
    if (props.phase === "long_break") return "长休息";
    if (props.phase === "count_up") return "正计时";
    return props.modeLabel || "专注中";
  };
  const badgeText = (): string => {
    const base = paused() ? props.modeLabel || "专注" : phaseLabel();
    return props.caption.length > 0 && props.caption !== base ? `${base} · ${props.caption}` : base;
  };
  const hint = (): string => {
    if (props.hint !== null && props.hint !== undefined && props.hint.length > 0) return props.hint;
    if (paused()) return "读数已冻结；继续后接着走。";
    if (props.phase === "count_up") return "不限时 · 不会自动进入休息；结束时按中途停下记账。";
    return "";
  };
  const pct = (): number => Math.max(0, Math.min(1, props.progress ?? 0)) * 100;

  return (
    <If when={presence.mounted()}>
      <View
        role={level2() ? "button" : undefined}
        accessibilityLabel={level2() ? "返回专注层" : "专注模式"}
        onPress={level2() ? () => props.onLevel(1) : undefined}
        focusVisibleStyle={{ outlineWidth: 0 }}
        class="flex-col items-center justify-between"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 20,
          overflow: "hidden",
          // 固定深色画布：沉浸层不跟随浅色主题变成白底。
          backgroundColor: "#07101c",
          ...presence.panelStyle(),
        }}
      >
        {/* 阶段氛围：少量半透明色团，不做渐变字符串，深浅背景都稳定。 */}
        <View
          style={{
            position: "absolute",
            width: 520,
            height: 520,
            borderRadius: 260,
            top: -220,
            left: -140,
            backgroundColor: tone().solid,
            opacity: 0.18,
          }}
        />
        <View
          style={{
            position: "absolute",
            width: 460,
            height: 460,
            borderRadius: 230,
            bottom: -240,
            right: -120,
            backgroundColor: tone().solid,
            opacity: 0.12,
          }}
        />

        {/* ── 顶部：阶段徽标 + 退出（L2 隐藏） ─────────────────────────── */}
        <If when={!level2()}>
          <View
            class="flex-row items-center justify-between"
            style={{
              width: "100%",
              paddingLeft: props.narrow ? 18 : 28,
              paddingRight: props.narrow ? 18 : 28,
              paddingTop: props.narrow ? 18 : 24,
              gap: 10,
              zIndex: 2,
            }}
          >
            <View
              class="flex-row items-center"
              style={{
                gap: 7,
                height: 32,
                paddingLeft: 11,
                paddingRight: 12,
                borderRadius: 16,
                backgroundColor: PILL_BG,
                borderWidth: 0.5,
                borderColor: HAIRLINE,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 4,
                  backgroundColor: tone().line,
                  flexShrink: 0,
                }}
              />
              <Text style={{ color: INK, fontSize: 12, fontWeight: "600" }}>
                {badgeText()}
              </Text>
            </View>

            <View
              role="button"
              accessibilityLabel="退出专注模式"
              focusVisibleStyle={focusRing()}
              onPress={props.onExit}
              hoverStyle={{ backgroundColor: PILL_BG_HOVER }}
              activeStyle={{ opacity: 0.72 }}
              class="flex-row items-center"
              style={{
                gap: 6,
                height: 44,
                paddingLeft: 12,
                paddingRight: props.narrow ? 12 : 8,
                paddingTop: 12, paddingBottom: 12,
                borderRadius: 22,
                backgroundColor: PILL_BG,
                borderWidth: 0.5,
                borderColor: HAIRLINE,
                flexShrink: 0,
              }}
            >
              <Icon name="x" size={14} color={INK} />
              <Text style={{ color: INK, fontSize: 12, fontWeight: "600" }}>退出</Text>
              <If when={!props.narrow}>
                <View
                  style={{
                    marginLeft: 2,
                    paddingLeft: 6,
                    paddingRight: 6,
                    paddingTop: 2,
                    paddingBottom: 2,
                    borderRadius: 6,
                    backgroundColor: "rgba(255,255,255,0.10)",
                  }}
                >
                  <Text style={{ color: INK_2, fontSize: 10, fontWeight: "500" }}>Esc</Text>
                </View>
              </If>
            </View>
          </View>
        </If>

        {/* ── 中央：唯一的大读数 + 任务 + 提示 ─────────────────────────── */}
        <View
          class="items-center justify-center"
          style={{
            flex: 1,
            width: "100%",
            paddingLeft: props.narrow ? 22 : 40,
            paddingRight: props.narrow ? 22 : 40,
            gap: props.narrow ? 8 : 10,
            zIndex: 1,
          }}
        >
          <Text
            style={{
              color: tone().line,
              fontSize: 12,
              fontWeight: "600",
              letterSpacing: 0.6,
            }}
          >
            {phaseLabel()}
          </Text>

          <Text
            role={level2() ? undefined : "button"}
            accessibilityLabel={level2() ? undefined : "点击读数进入完全沉浸"}
            focusVisibleStyle={level2() ? undefined : focusRing()}
            onPress={level2() ? undefined : () => props.onLevel(2)}
            hoverStyle={level2() ? undefined : { opacity: 0.92 }}
            activeStyle={level2() ? undefined : { opacity: 0.8 }}
            style={{
              color: INK,
              fontSize: readingFont(),
              lineHeight: readingFont() * 1.08,
              fontWeight: "200",
              letterSpacing: -2,
              fontVariant: ["tabular-nums"],
              textAlign: "center",
              paddingLeft: 6,
              paddingRight: 6,
            }}
          >
            {props.reading}
          </Text>

          <Text
            style={{
              color: INK,
              fontSize: props.narrow ? 14.5 : 16,
              fontWeight: "700",
              lineHeight: 21,
              textAlign: "center",
              marginTop: props.narrow ? 4 : 6,
            }}
          >
            {task()}
          </Text>

          <If when={hint().length > 0}>
            <Text
              style={{
                color: INK_2,
                fontSize: props.narrow ? 12 : 13,
                lineHeight: 19,
                textAlign: "center",
                maxWidth: 420,
              }}
            >
              {hint()}
            </Text>
          </If>

          <If when={props.progress !== undefined}>
            <View
              class="flex-row items-center"
              style={{
                width: props.narrow ? 180 : 260,
                height: 4,
                borderRadius: 2,
                backgroundColor: "rgba(255,255,255,0.14)",
                overflow: "hidden",
                marginTop: props.narrow ? 4 : 8,
              }}
            >
              <View
                style={{
                  width: `${pct()}%`,
                  height: "100%",
                  borderRadius: 2,
                  backgroundColor: tone().line,
                }}
              />
            </View>
          </If>

          <If when={props.nextLabel !== null}>
            <Text
              style={{
                color: INK_3,
                fontSize: 11.5,
                lineHeight: 17,
                textAlign: "center",
                marginTop: props.narrow ? 2 : 4,
              }}
            >
              {props.nextLabel ?? ""}
            </Text>
          </If>

          <If when={!level2()}>
            <Text style={{ color: INK_3, fontSize: 10.5, marginTop: props.narrow ? 4 : 6 }}>
              点击读数进入完全沉浸
            </Text>
          </If>
        </View>

        {/* ── 底部：L1 控制簇；L2 只留一行返回提示 ─────────────────────── */}
        <If when={level2()}>
          <View
            class="items-center"
            style={{
              paddingBottom: props.narrow ? 24 : 30,
              paddingLeft: 20,
              paddingRight: 20,
              zIndex: 2,
            }}
          >
            <Text style={{ color: INK_3, fontSize: 11.5 }}>点击任意处返回专注层</Text>
          </View>
        </If>

        <If when={!level2()}>
          <View
            class="items-center"
            style={{
              width: "100%",
              paddingLeft: props.narrow ? 16 : 28,
              paddingRight: props.narrow ? 16 : 28,
              paddingBottom: props.narrow ? 16 : 24,
              gap: props.narrow ? 12 : 14,
              zIndex: 2,
            }}
          >
            {/* 主操作：暂停 / 继续；次操作：提前结束（会经 App 确认并自动暂停） */}
            <View class="flex-row items-center justify-center" style={{ gap: 10 }}>
              <View
                role="button"
                accessibilityLabel={paused() ? "继续" : "暂停"}
                focusVisibleStyle={focusRing()}
                onPress={() => props.onCommand(paused() ? "resume" : "pause")}
                hoverStyle={{ opacity: 0.88 }}
                activeStyle={{ opacity: 0.72 }}
                class="flex-row items-center justify-center"
                style={{
                  minWidth: 134,
                  height: props.narrow ? 50 : 48,
                  paddingLeft: 22,
                  paddingRight: 22,
                  paddingTop: 12, paddingBottom: 12,
                  gap: 7,
                  borderRadius: 25,
                  backgroundColor: tone().solid,
                  boxShadow: `0 6px 20px ${tone().ring}`,
                }}
              >
                <Icon
                  name={paused() ? "play" : "pause"}
                  size={14}
                  color={tone().onSolid}
                  strokeWidth={2}
                />
                <Text style={{ color: tone().onSolid, fontSize: 14, fontWeight: "700" }}>
                  {paused() ? "继续" : "暂停"}
                </Text>
              </View>

              <View
                role="button"
                accessibilityLabel="提前结束"
                focusVisibleStyle={focusRing()}
                onPress={() => props.onCommand("skip")}
                hoverStyle={{ backgroundColor: PILL_BG_HOVER }}
                activeStyle={{ opacity: 0.72 }}
                class="flex-row items-center justify-center"
                style={{
                  minWidth: 124,
                  height: props.narrow ? 50 : 48,
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 12, paddingBottom: 12,
                  gap: 7,
                  borderRadius: 25,
                  backgroundColor: PILL_BG,
                  borderWidth: 0.5,
                  borderColor: HAIRLINE_2,
                }}
              >
                <Icon name="stop" size={13} color={INK} strokeWidth={1.8} />
                <Text style={{ color: INK, fontSize: 13.5, fontWeight: "600" }}>提前结束</Text>
              </View>
            </View>

            {/* 强制模式 + 完全沉浸 */}
            <View
              class="flex-row items-center justify-between"
              style={{
                width: "100%",
                maxWidth: 620,
                gap: 12,
                paddingTop: 2,
              }}
            >
              <View class="flex-col" style={{ flexShrink: 1, minWidth: 0, gap: 3 }}>
                <View class="flex-row items-center" style={{ gap: 8 }}>
                  <View
                    role="button"
                    accessibilityLabel={props.forced ? "关闭强制模式" : "开启强制模式"}
                    accessibilityState={{ checked: props.forced, disabled: !props.forcedSupported }}
                    focusVisibleStyle={focusRing()}
                    disabled={!props.forcedSupported}
                    hitSlop={14}
                    onPress={() => props.onForced(!props.forced)}
                    hoverStyle={props.forcedSupported ? { opacity: 0.86 } : undefined}
                    style={{
                      width: 32,
                      height: 19,
                      borderRadius: 10,
                      padding: 2,
                      justifyContent: "center",
                      backgroundColor: props.forced ? tone().solid : "rgba(255,255,255,0.16)",
                      opacity: props.forcedSupported ? 1 : 0.44,
                    }}
                  >
                    <View
                      style={{
                        width: 15,
                        height: 15,
                        borderRadius: 8,
                        backgroundColor: props.forced ? "#ffffff" : "rgba(255,255,255,0.82)",
                        alignSelf: props.forced ? "flex-end" : "flex-start",
                      }}
                    />
                  </View>
                  <Text
                    style={{
                      color: props.forced ? tone().line : INK_2,
                      fontSize: 11.5,
                      fontWeight: props.forced ? "600" : "500",
                    }}
                  >
                    {props.forced ? "🔒 强制模式已开" : "🔒 强制模式已关"}
                  </Text>
                </View>
                <Text style={{ color: INK_3, fontSize: 10.5, lineHeight: 14 }}>
                  {props.forcedSupported
                    ? "默认关闭；开启后，专注中离开这个窗口会结束本段"
                    : "当前平台无法监听窗口失焦，强制模式不生效"}
                </Text>
              </View>

              <View
                role="button"
                accessibilityLabel="进入完全沉浸"
                focusVisibleStyle={focusRing()}
                onPress={() => props.onLevel(2)}
                hoverStyle={{ backgroundColor: PILL_BG_HOVER }}
                activeStyle={{ opacity: 0.72 }}
                class="flex-row items-center justify-center"
                style={{
                  height: 44,
                  paddingLeft: 11,
                  paddingRight: 11,
                  paddingTop: 12, paddingBottom: 12,
                  gap: 5,
                  borderRadius: 22,
                  backgroundColor: PILL_BG,
                  borderWidth: 0.5,
                  borderColor: HAIRLINE,
                  flexShrink: 0,
                }}
              >
                <Icon name="grid" size={12} color={INK_2} />
                <Text style={{ color: INK_2, fontSize: 11.5, fontWeight: "600" }}>完全沉浸</Text>
              </View>
            </View>
          </View>
        </If>
      </View>
    </If>
  );
}
