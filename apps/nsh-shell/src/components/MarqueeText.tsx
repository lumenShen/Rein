// 长文本溢出跑马灯（1:1 复刻自 AI-Bulter `ui/primitives/marquee_text.tsx`）。
//
// 仅当文字实际宽度超出容器宽度时激活：
// - 两端线性渐隐遮罩（左 6px，右 12px）；
// - 首尾双份文本间距 28px；
// - 停顿 1800ms → 以 28px/s 恒速左移（最短 2200ms）→ 循环；
// - 鼠标悬停暂停；系统开启减弱动态效果时退化为单行省略号。

import { Easing, Text, View, cleanup, createAnimatedValue, effect, reduceMotion, signal } from "nsh";
import type { JSX, TextStyle, ViewProps, ViewStyle } from "nsh";

export interface MarqueeTextProps {
  readonly text: string;
  readonly style?: TextStyle;
  readonly containerStyle?: ViewStyle;
  /** 停顿时长（ms），默认 1800。 */
  readonly dwellMs?: number;
  /** 滚动速度（px/s），默认 28。 */
  readonly speedPxPerSec?: number;
  /** 两份文本之间的间隙（px），默认 28。 */
  readonly gapPx?: number;
  readonly testID?: string;
}

const MIN_SCROLL_MS = 2200;

export function MarqueeText(props: MarqueeTextProps): JSX.Element {
  const containerW = signal(0);
  const contentW = signal(0);
  const hovered = signal(false);
  const tx = createAnimatedValue(0);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let runningToken = 0;

  const gap = () => props.gapPx ?? 28;
  const dwell = () => props.dwellMs ?? 1800;
  const speed = () => Math.max(8, props.speedPxPerSec ?? 28);

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const overflowing = () =>
    !reduced() && containerW() > 0 && contentW() > containerW() + 1;

  const stopLoop = (): void => {
    runningToken++;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    tx.stop();
  };

  effect(() => {
    const active = overflowing() && !hovered();
    const distance = contentW() + gap();
    const _text = props.text;
    void _text;
    stopLoop();
    tx.set(0);
    if (!active || distance <= 0) return;

    const myToken = ++runningToken;
    const duration = Math.max(MIN_SCROLL_MS, Math.round((distance / speed()) * 1000));

    const runCycle = (): void => {
      if (myToken !== runningToken) return;
      tx.set(0);
      timer = setTimeout(() => {
        if (myToken !== runningToken) return;
        void tx
          .timing(-distance, { duration, easing: Easing.linear })
          .then(() => {
            if (myToken === runningToken) runCycle();
          });
      }, dwell());
    };
    runCycle();
  });

  cleanup(stopLoop);

  const onContainerLayout: NonNullable<ViewProps["onLayout"]> = (e) => {
    containerW.set(e.bounds.size.width);
  };

  const onTextLayout: NonNullable<ViewProps["onLayout"]> = (e) => {
    contentW.set(e.bounds.size.width);
  };

  return (
    <View
      testID={props.testID ?? "marquee-text"}
      onLayout={onContainerLayout}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      style={{
        overflow: "hidden",
        flexShrink: 1,
        minWidth: 0,
        maskImage: overflowing()
          ? "linear-gradient(90deg, transparent 0px, black 6px, black calc(100% - 12px), transparent 100%)"
          : undefined,
        ...props.containerStyle,
      }}
    >
      <If
        when={overflowing()}
        else={
          <Text
            class="truncate"
            onLayout={onTextLayout}
            style={props.style}
          >
            {props.text}
          </Text>
        }
      >
        <View
          class="flex-row items-center"
          style={{
            transform: [{ translateX: tx }],
          }}
        >
          <Text class="truncate" onLayout={onTextLayout} style={props.style}>
            {props.text}
          </Text>
          <View style={{ width: gap(), flexShrink: 0 }} />
          <Text class="truncate" style={props.style}>
            {props.text}
          </Text>
        </View>
      </If>
    </View>
  );
}
