// 空闲引导短语轮播（移植自 AI-Bulter `IdleHintPhrase`）：
// - 默认短语：["粘贴截图", "拖进窗口", "跟我讲讲"]
// - 每 2400ms 垂直滑动 + 柔化淡入交叉切换；
// - 开启 `reduceMotion()` 时仅静态展示首条，不做轮播位移动画。

import { Easing, Text, View, cleanup, createAnimatedValue, reduceMotion, signal } from "nsh";
import { palette } from "../../theme";

export const DEFAULT_IDLE_HINTS: readonly string[] = [
  "粘贴截图",
  "拖进窗口",
  "跟我讲讲",
];

export const IDLE_HINT_INTERVAL_MS = 2400;

export interface IdleHintPhraseProps {
  readonly phrases?: readonly string[];
  readonly intervalMs?: number;
  readonly fontSize?: number;
  readonly color?: string;
}

export function IdleHintPhrase(props: IdleHintPhraseProps) {
  const c = () => palette();
  const phrases = () =>
    props.phrases && props.phrases.length > 0 ? props.phrases : DEFAULT_IDLE_HINTS;
  const intervalMs = () => props.intervalMs ?? IDLE_HINT_INTERVAL_MS;

  const index = signal(0);
  const progress = createAnimatedValue(1);
  let timer: ReturnType<typeof setInterval> | null = null;

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  if (!reduced() && phrases().length > 1) {
    timer = setInterval(() => {
      index.update((i) => (i + 1) % phrases().length);
      progress.set(0);
      void progress.timing(1, {
        duration: 380,
        easing: Easing.out(Easing.cubic),
      });
    }, intervalMs());
  }

  cleanup(() => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    progress.stop();
  });

  const currentPhrase = () => phrases()[index() % phrases().length] ?? "";
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [8, 0],
  });
  const opacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.25, 1],
  });

  return (
    <View
      testID="home-idle-hint-phrase"
      class="items-center justify-center"
      style={{
        minHeight: props.fontSize ? Math.round(props.fontSize * 1.25) : 22,
        overflow: "hidden",
      }}
    >
      <Text
        style={{
          color: props.color ?? c().label3,
          fontSize: props.fontSize ?? 13,
          fontWeight: 500,
          lineHeight: props.fontSize ? Math.round(props.fontSize * 1.25) : 20,
          textAlign: "center",
          opacity: reduced() ? 1 : opacity,
          transform: reduced() ? undefined : [{ translateY }],
        }}
      >
        {currentPhrase()}
      </Text>
    </View>
  );
}
