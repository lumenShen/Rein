// 专注沉浸层。
//
// 对应旧版 `FocusImmersive.vue` 的三级递进：
//
//   卡片 ──进入──► 专注（L1：整屏、大读数、贴边工具簇）──再进──► 完全沉浸（L2：连工具簇都淡出）
//
// 与旧版的差别只有一个，但必须说清楚：**没有 🔒 强制模式的手动开关**。
// 旧版在专注中离开前台会直接结束本段（`visibilitychange` / `blur`），这是个破坏性行为
// （用户切窗口看一眼课表就被判作中途停下）。v3 里这条只在用户显式打开「强制」后才生效，
// 且由 App 侧监听窗口失焦（见 `App.tsx` 的 `onFocusChange`）。`forced` 传进来只用于文案。

import { Text, View } from "nsh";

import type { TimerCommand, TimerStatus } from "../pages/TimerPage";
import { createPresence } from "../lib/motionRuntime";
import { palette } from "../theme";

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
}

export function FocusImmersive(props: FocusImmersiveProps) {
  const c = () => palette();
  const paused = () => props.status === "paused";
  // 整屏沉浸层：只淡入淡出（`overlay`），不做缩放——底下的计时环会跟着一起缩，像故障。
  const presence = createPresence({ open: () => props.open === true, kind: "overlay" });

  return (
    <If when={presence.mounted()}>
      <View
        class="flex-col items-center justify-center"
        accessibilityLabel="专注模式"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 20,
          // 不用纯黑：同一片画布的放大，而不是另一个应用（旧版同理）。
          backgroundColor: c().winBg,
          // 淡入淡出：整屏层只动不透明度（`overlay` 层的缩放是 1、位移是 0）。
          ...presence.panelStyle(),
        }}
      >
        <Text style={{ color: c().label2, fontSize: 12 }}>{props.modeLabel}</Text>

        {/* 读数：整屏里唯一的大字。点它进入/退出更深的层级 —— 与旧版一致的递进方式。 */}
        <Text
          role="button"
          accessibilityLabel={props.level === 1 ? "进入完全沉浸" : "返回专注层"}
          onPress={() => props.onLevel(props.level === 1 ? 2 : 1)}
          style={{
            color: c().label1,
            fontSize: props.narrow ? 96 : 132,
            fontWeight: "200",
            fontVariant: ["tabular-nums"],
            marginTop: 8,
          }}
        >
          {props.reading}
        </Text>

        <Text style={{ color: c().label2, fontSize: 13, marginTop: 4 }}>{props.caption}</Text>

        <If when={paused()}>
          <Text style={{ color: c().label2, fontSize: 12, marginTop: 6 }}>已暂停</Text>
        </If>

        <If when={props.nextLabel !== null}>
          <Text style={{ color: c().label2, fontSize: 12, marginTop: 10 }}>
            {props.nextLabel ?? ""}
          </Text>
        </If>

        {/* 工具簇：L2 时可以退到 L1（不是退出沉浸），所以两层的按钮说明不同。 */}
        <View class="flex-row items-center" style={{ gap: 18, marginTop: 28 }}>
          <Text
            role="button"
            accessibilityLabel={paused() ? "继续" : "暂停"}
            onPress={() => props.onCommand(paused() ? "resume" : "pause")}
            style={{ color: c().label1, fontSize: 14, paddingTop: 12, paddingBottom: 12, paddingLeft: 4, paddingRight: 4 }}
          >
            {paused() ? "继续" : "暂停"}
          </Text>
          <Text
            role="button"
            accessibilityLabel="结束这一段"
            onPress={() => props.onCommand("skip")}
            style={{ color: c().label1, fontSize: 14, paddingTop: 12, paddingBottom: 12, paddingLeft: 4, paddingRight: 4 }}
          >
            结束这一段
          </Text>
          <Text
            role="button"
            accessibilityLabel="退出专注模式"
            onPress={props.onExit}
            style={{ color: c().label2, fontSize: 14, paddingTop: 12, paddingBottom: 12, paddingLeft: 4, paddingRight: 4 }}
          >
            退出
          </Text>
        </View>

        {/* 强制模式：开启后，专注中离开前台会结束本段。默认关闭，破坏性动作不默认开。 */}
        <View class="flex-row items-center" style={{ gap: 8, marginTop: 22 }}>
          <Text
            role="button"
            accessibilityLabel={props.forced ? "关闭强制模式" : "开启强制模式"}
            onPress={() => props.onForced(!props.forced)}
            style={{ color: props.forced ? c().accentText : c().label2, fontSize: 12, paddingTop: 12, paddingBottom: 12, paddingLeft: 4, paddingRight: 4 }}
          >
            {props.forced ? "🔒 强制模式已开" : "🔒 强制模式已关"}
          </Text>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            {props.forcedSupported
              ? "开启后，专注中离开这个窗口会结束本段"
              : "当前平台无法监听窗口失焦，强制模式不生效"}
          </Text>
        </View>
      </View>
    </If>
  );
}
