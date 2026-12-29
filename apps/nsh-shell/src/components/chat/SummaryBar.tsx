// 本轮处理期间的常驻行为摘要行（1:1 复刻 AI-Bulter `features/chat/summary_bar.tsx`）。
//
// 视觉与动效规范：
// - 透明背景框，固定高 28px，单行折叠：`图标(20×28, size 14) + 摘要文本(13.5px) + >`；
// - 点击整行只打开「查看过程」抽屉，不在主页面重绘高度展开；
// - 上下各保留 `0.3 * 28 = 8.4px` 透明渐变遮罩（总视口 44.8px，负 margin 抵消布局高度）；
// - 旧→新切换（`transitionKey` 变化且非 reduced motion）：旧行 `translateY(0→-28px)` +
//   `blur(0→4px)` + `opacity 1→0` 上移淡出，新行 `translateY(28px→0)` + `blur(4px→0)` +
//   `opacity 0→1` 上移淡入，均 300ms ease-in-out，330ms 后卸载旧行；
// - 图标切换 pop（0.35 / scale 0.86 → 1，300ms）；
// - `visible=false` 时整行 300ms 淡出并调用 `onExitComplete`（兜底定时器 340ms）；
// - `isCompleted=true` 时不渲染扫光层、静态高可读文本；扫光用双反向 translateX 实现 2.2s 循环高光。

import { Easing, Text, View, cleanup, createAnimatedValue, effect, reduceMotion, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import type { SummaryItem } from "../../lib/aiChatTypes.ts";
import { resolveSummaryIconName } from "../../lib/summaryIcons.ts";
import { focusRing, palette, withAlpha } from "../../theme";
import { Icon } from "../Icon";

export interface SummaryBarProps {
  readonly current: SummaryItem | null;
  readonly previous?: SummaryItem | null;
  readonly transitionKey?: number;
  readonly visible?: boolean;
  readonly isCompleted?: boolean;
  readonly onExitComplete?: () => void;
  readonly onOpenDrawer?: () => void;
  readonly on_open_drawer?: () => void;
  readonly testID?: string;
}

const HEIGHT = 28;
const FADE = HEIGHT * 0.3; // 8.4
const VIEWPORT_HEIGHT = HEIGHT + FADE * 2; // 44.8
const SWAP_MS = 300;
const EASE_IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";
const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";

export function SummaryBar(props: SummaryBarProps): JSX.Element {
  const c = () => palette();
  const reduced = () => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const visible = () => props.visible !== false;
  const completed = () => props.isCompleted === true;
  const openDrawer = () => props.onOpenDrawer?.() ?? props.on_open_drawer?.();

  const rootOpacity = signal(1);
  const swapActive = signal(false);
  const exitingItem = signal<SummaryItem | null>(null);
  const exitingKey = signal(0);
  const activeKey = signal(0);

  // 首次挂载不播 100%→0 上移，仅后续 transitionKey 变化播
  let seenFirstKey = false;
  let swapTimer: ReturnType<typeof setTimeout> | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;
  let exitDone = false;

  effect(() => {
    const key = props.transitionKey ?? 0;
    if (!seenFirstKey) {
      seenFirstKey = true;
      activeKey.set(key);
      return;
    }
    if (key === activeKey() || key === 0) return;
    const prev = props.previous ?? null;
    activeKey.set(key);
    if (reduced()) {
      swapActive.set(true);
      if (swapTimer !== null) clearTimeout(swapTimer);
      swapTimer = setTimeout(() => {
        swapActive.set(false);
        exitingItem.set(null);
      }, 160);
      return;
    }
    if (prev) {
      exitingItem.set(prev);
      exitingKey.set(key);
      swapActive.set(false);
      requestAnimationFrame(() => swapActive.set(true));
    } else {
      swapActive.set(true);
      requestAnimationFrame(() => swapActive.set(true));
    }
    if (swapTimer !== null) clearTimeout(swapTimer);
    swapTimer = setTimeout(() => {
      exitingItem.set(null);
      swapActive.set(false);
    }, SWAP_MS + 30);
  });

  effect(() => {
    if (visible()) {
      exitDone = false;
      rootOpacity.set(1);
      if (exitTimer !== null) {
        clearTimeout(exitTimer);
        exitTimer = null;
      }
      return;
    }
    rootOpacity.set(0);
    if (exitTimer !== null) clearTimeout(exitTimer);
    exitTimer = setTimeout(() => {
      if (!exitDone) {
        exitDone = true;
        props.onExitComplete?.();
      }
    }, reduced() ? 20 : 340);
  });

  cleanup(() => {
    if (swapTimer !== null) clearTimeout(swapTimer);
    if (exitTimer !== null) clearTimeout(exitTimer);
  });

  const lineText = (item: SummaryItem, isCompleted: boolean) => (
    <View
      style={{
        height: HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      <Text
        class="truncate"
        style={{
          color: isCompleted ? c().label2 : withAlpha(c().label2, 0.72),
          fontSize: 13.5,
          lineHeight: HEIGHT,
        }}
      >
        {item.text}
      </Text>
    </View>
  );

  return (
    <If when={props.current !== null}>
      <View
        testID={props.testID ?? "summary-bar"}
        style={{
          width: "100%",
          flexDirection: "row",
          justifyContent: "flex-start",
          opacity: rootOpacity(),
          transitionProperty: "opacity",
          transitionDuration: visible() ? 0 : SWAP_MS,
          transitionTimingFunction: EASE_OUT,
          pointerEvents: visible() ? "auto" : "none",
        }}
      >
        <View
          role="button" focusVisibleStyle={focusRing()}
          accessibilityLabel={`查看处理过程：${props.current?.text ?? ""}`}
          tooltip="查看处理过程"
          onPress={openDrawer}
          class="flex-row items-center"
          style={{
            height: HEIGHT,
            width: "100%",
            maxWidth: 680,
            gap: 8,
            paddingLeft: 4,
            paddingRight: 4,
            backgroundColor: "transparent",
          }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: 20,
              height: HEIGHT,
              flexShrink: 0,
            }}
          >
            <Icon
              name={resolveSummaryIconName(props.current?.behavior ?? "思考", props.current?.icon)}
              size={14}
              color={c().label2}
              strokeWidth={1.9}
            />
          </View>

          {/* 上下 8.4px 透明过渡遮罩视口：高度 44.8，负 margin 抵消，主流程布局高度严格为 28 */}
          <View
            class="flex-row items-center"
            style={{
              flex: 1,
              minWidth: 0,
              maxWidth: "100%",
              height: HEIGHT,
            }}
          >
            <View
              style={{
                position: "relative",
                flex: 1,
                minWidth: 0,
                maxWidth: "100%",
                height: VIEWPORT_HEIGHT,
                marginTop: -FADE,
                marginBottom: -FADE,
                paddingTop: FADE,
                paddingBottom: FADE,
                overflow: "hidden",
                maskImage: `linear-gradient(to bottom, transparent 0px, #000 ${FADE}px, #000 ${FADE + HEIGHT}px, transparent ${VIEWPORT_HEIGHT}px)`,
              }}
            >
              {/* 退场旧行 */}
              <If when={exitingItem() !== null && !reduced()}>
                <View
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: FADE,
                    height: HEIGHT,
                    opacity: swapActive() ? 0 : 1,
                    filter: swapActive() ? "blur(4px)" : "blur(0px)",
                    transform: [{ translateY: swapActive() ? -HEIGHT : 0 }],
                    transitionProperty: "transform, opacity, filter",
                    transitionDuration: SWAP_MS,
                    transitionTimingFunction: EASE_IN_OUT,
                    pointerEvents: "none",
                  }}
                >
                  <Text
                    class="truncate"
                    style={{ color: withAlpha(c().label2, 0.72), fontSize: 13.5, lineHeight: HEIGHT }}
                  >
                    {exitingItem()?.text ?? ""}
                  </Text>
                </View>
              </If>

              {/* 当前行：key 变化时由进入态切到落位态 */}
              <AnimatedSummaryLine
                keySignal={() => `${activeKey()}:${props.current?.id ?? ""}`}
                animateFromBottom={() => activeKey() > 0 && !reduced()}
                reducedMotion={reduced}
              >
                <View style={{ position: "relative", height: HEIGHT }}>
                  {lineText(props.current!, completed())}
                  {/* 常驻扫光：非完成态用高光文字层叠加（2.2s 循环） */}
                  <If when={!completed() && !reduced()}>
                    <SummaryShimmer text={() => props.current?.text ?? ""} />
                  </If>
                </View>
              </AnimatedSummaryLine>
            </View>

          </View>

          {/* `>` 箭头 */}
          <View
            style={{
              width: 18,
              height: HEIGHT,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              pointerEvents: "none",
            }}
          >
            <Icon name="chevR" size={14} color={c().label3} />
          </View>
        </View>
      </View>
    </If>
  );
}

/** 2.2s 循环左→右高光扫字（外层裁剪窄窗平移 + 内层反向平移文本，纯 GPU transform）。 */
function SummaryShimmer(props: { readonly text: () => string }): JSX.Element {
  const c = () => palette();
  const progress = createAnimatedValue(0);
  const loopTimer = signal<ReturnType<typeof setInterval> | null>(null);
  const runSweep = () => {
    progress.set(0);
    void progress.timing(1, { duration: 2200, easing: Easing.linear });
  };
  runSweep();
  const interval = setInterval(runSweep, 2200);
  loopTimer.set(interval);
  cleanup(() => {
    const current = loopTimer();
    if (current !== null) clearInterval(current);
    progress.stop();
  });

  const width = 64;
  // 在约 380px 轨道宽度内循环（超出由外层 overflow hidden 裁掉）
  const travel = 460;
  const outerX = progress.interpolate({ inputRange: [0, 1], outputRange: [-width, travel] });
  const innerX = progress.interpolate({ inputRange: [0, 1], outputRange: [width, -travel] });
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width,
        height: HEIGHT,
        overflow: "hidden",
        transform: [{ translateX: outerX }],
        pointerEvents: "none",
      }}
    >
      <View style={{ transform: [{ translateX: innerX }] }}>
        <Text
          class="truncate"
          style={{ color: c().label1, fontSize: 13.5, lineHeight: HEIGHT }}
        >
          {props.text()}
        </Text>
      </View>
    </View>
  );
}

/** 单行过渡容器：首次直接落位；`animateFromBottom` 为 true 时从 100% 下方滑入。 */
function AnimatedSummaryLine(props: {
  readonly keySignal: () => string;
  readonly animateFromBottom: () => boolean;
  readonly reducedMotion: () => boolean;
  readonly children?: JSX.Element;
}): JSX.Element {
  const fromOffset = createAnimatedValue(0);
  const opacity = createAnimatedValue(1);
  const blur = signal(0);
  const animate = () => props.animateFromBottom();

  effect(() => {
    props.keySignal();
    if (props.reducedMotion()) {
      fromOffset.set(0);
      opacity.set(1);
      blur.set(0);
      return;
    }
    if (animate()) {
      fromOffset.set(HEIGHT);
      opacity.set(0);
      blur.set(4);
      void fromOffset.timing(0, { duration: SWAP_MS, easing: Easing.inOut(Easing.cubic) });
      void opacity.timing(1, { duration: SWAP_MS, easing: Easing.inOut(Easing.cubic) });
      setTimeout(() => blur.set(0), 16);
    } else {
      fromOffset.set(0);
      opacity.set(1);
      blur.set(0);
    }
  });

  cleanup(() => {
    fromOffset.stop();
    opacity.stop();
  });

  const rowStyle: ViewStyle = {
    position: "absolute",
    left: 0,
    right: 0,
    top: FADE,
    height: HEIGHT,
    transform: [{ translateY: fromOffset }],
    opacity,
    filter: blur() > 0 ? `blur(${blur()}px)` : undefined,
    transitionProperty: "filter",
    transitionDuration: SWAP_MS,
    transitionTimingFunction: EASE_IN_OUT,
  } as unknown as ViewStyle;
  return <View style={rowStyle}>{props.children}</View>;
}
