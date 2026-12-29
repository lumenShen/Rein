// 首页顶栏提示（1:1 复刻 AI-Bulter `features/home/hint_title.tsx`）。
//
// - 文案：「下拉查看历史会话」/ 下拉 armed 时「松手查看历史会话」；
// - 冷启动首次进入：扫光 3 次 × 1.8s（共 5.4s），随后模糊（blur 6px）+ 淡出 280ms ease-in 后隐藏；
// - 同进程从历史返回：静态显示，不重播、不自动淡出（模块级 `session_hint_played`）；
// - reduced-motion：不扫光、不模糊，静态 1.8s 后 180ms 淡出。

import { Easing, Text, View, cleanup, createAnimatedValue, reduceMotion, signal } from "nsh";
import type { JSX } from "nsh";
import { palette } from "../../theme";

const HINT_TEXT = "下拉查看历史会话";
const ARMED_TEXT = "松手查看历史会话";
const SWEEP_ITERATION_MS = 1800;
const SWEEP_ITERATIONS = 3;
const SWEEP_TOTAL_MS = SWEEP_ITERATION_MS * SWEEP_ITERATIONS;
const FADE_MS = 280;
const REDUCED_STATIC_MS = 1800;
const REDUCED_FADE_MS = 180;
const EASE_IN = "cubic-bezier(0.7, 0, 0.84, 0)";
const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";

let session_hint_played = false;

export function resetHintTitleSessionForTests(): void {
  session_hint_played = false;
}

export interface HintTitleProps {
  readonly armed?: boolean;
  readonly narrow?: boolean;
  readonly title?: string;
  readonly armedTitle?: string;
}

export function HintTitle(props: HintTitleProps): JSX.Element {
  const c = () => palette();
  const reduced = () => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const phase = signal<"sweep" | "static" | "hidden">(session_hint_played ? "static" : "sweep");
  const fadeProgress = createAnimatedValue(1);

  if (phase() === "sweep") {
    session_hint_played = true;
    const isReduced = reduced();
    const fadeTimer = setTimeout(() => {
      // CSS transition 完成模糊 + 淡出
      fadeEnd.set(true);
    }, isReduced ? REDUCED_STATIC_MS : SWEEP_TOTAL_MS);
    const doneTimer = setTimeout(() => {
      phase.set("hidden");
    }, (isReduced ? REDUCED_STATIC_MS : SWEEP_TOTAL_MS) + (isReduced ? REDUCED_FADE_MS : FADE_MS));
    cleanup(() => {
      clearTimeout(fadeTimer);
      clearTimeout(doneTimer);
    });
  }
  const fadeEnd = signal(false);

  const baseOpacity = () =>
    props.armed === true || phase() === "hidden" || fadeEnd() ? 0 : 1;
  const baseBlur = () => (fadeEnd() && !reduced() ? "blur(6px)" : "blur(0px)");

  const hintFontSize = () => (props.narrow ? 16 : 15);

  return (
    <View
      testID="home-hint-title"
      class="flex-row items-center"
      style={{ position: "relative", minWidth: 0, maxWidth: "100%" }}
    >
      {/* 基础标题层 */}
      <View
        style={{
          opacity: baseOpacity(),
          filter: baseBlur(),
          transitionProperty: "opacity, filter",
          transitionDuration: fadeEnd() ? (reduced() ? REDUCED_FADE_MS : FADE_MS) : 180,
          transitionTimingFunction: fadeEnd() ? EASE_IN : EASE_OUT,
        }}
      >
        <View style={{ position: "relative", minWidth: 0 }}>
          <Text
            class="truncate"
            style={{
              color: c().label1,
              fontSize: hintFontSize(),
              fontWeight: "600",
              lineHeight: 20,
              letterSpacing: -0.16,
            }}
          >
            {props.title ?? HINT_TEXT}
          </Text>
          <If when={phase() === "sweep" && !reduced() && !fadeEnd()}>
            <HintSweepHighlight text={props.title ?? HINT_TEXT} fontSize={hintFontSize()} />
          </If>
        </View>
      </View>

      {/* 下拉 armed 提示层（绝对叠放避免切换抖动） */}
      <If when={props.armed === true}>
        <View
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            justifyContent: "center",
          }}
        >
          <Text
            style={{
              color: c().accentText,
              fontSize: hintFontSize(),
              fontWeight: "600",
              lineHeight: 20,
              letterSpacing: -0.16,
            }}
          >
            {props.armedTitle ?? ARMED_TEXT}
          </Text>
        </View>
      </If>
    </View>
  );
}

function HintSweepHighlight(props: { readonly text: string; readonly fontSize: number }): JSX.Element {
  const c = () => palette();
  const progress = createAnimatedValue(0);
  const runOnce = () => {
    progress.set(0);
    void progress.timing(1, { duration: SWEEP_ITERATION_MS, easing: Easing.inOut(Easing.cubic) });
  };
  runOnce();
  const timer = setInterval(runOnce, SWEEP_ITERATION_MS);
  cleanup(() => {
    clearInterval(timer);
    progress.stop();
  });

  const winW = 42;
  const travel = 240;
  const outerX = progress.interpolate({ inputRange: [0, 1], outputRange: [-winW, travel] });
  const innerX = progress.interpolate({ inputRange: [0, 1], outputRange: [winW, -travel] });

  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: winW,
        height: 22,
        overflow: "hidden",
        transform: [{ translateX: outerX }],
        pointerEvents: "none",
      }}
    >
      <View style={{ transform: [{ translateX: innerX }] }}>
        <Text
          style={{
            color: c().accentText,
            fontSize: props.fontSize,
            fontWeight: "600",
            lineHeight: 20,
            letterSpacing: -0.16,
          }}
        >
          {props.text}
        </Text>
      </View>
    </View>
  );
}
