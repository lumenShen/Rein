// 全屏提示层：休息结束 / 进入下一组时短暂铺满整个窗口。
//
// - 只展示，不挡操作（`pointerEvents: "none"`）：下面的「立即开始」等按钮仍可按；
//   用户做出任何动作（壳清掉 cue）或约 1.6 秒后自动淡出；
// - 颜色用即将进入的做组情绪色（橙），文字色由 `sessionMood` 给出并保证对比度；
// - 减弱动态效果时只保留淡入淡出，不做位移 / 缩放。

import {
  Easing,
  Text,
  View,
  cleanup,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  windowSize,
} from "nsh";
import { homeBarSlot, realTopInset, sideInsets } from "../../lib/systemBars";
import { sessionMood } from "../../lib/sessionMood";
import type { SessionCueView } from "../../lib/sessionCue";
import { withAlpha } from "../../theme";

const ENTER_MS = 200;
const HOLD_MS = 1400;
const EXIT_MS = 180;

export interface SessionCueOverlayProps {
  /** 壳里最新的提示；同一 id 只播一次，null 表示用户已操作，立刻收起 */
  readonly cue: () => SessionCueView | null;
}

export function SessionCueOverlay(props: SessionCueOverlayProps) {
  const progress = createAnimatedValue(0);
  const mounted = signal(false);
  const active = signal<SessionCueView | null>(null);

  let lastId = 0;
  let token = 0;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let closing = false;

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const clearHold = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  };

  const finish = (mine: number) => {
    if (mine !== token) return;
    closing = false;
    mounted.set(false);
    active.set(null);
  };

  const dismiss = (mine: number) => {
    if (mine !== token || closing) return;
    closing = true;
    clearHold();
    void progress.timing(0, { duration: EXIT_MS, easing: Easing.out(Easing.cubic) }).then(() => {
      finish(mine);
    });
  };

  const show = (cue: SessionCueView) => {
    const mine = ++token;
    clearHold();
    closing = false;
    active.set(cue);
    mounted.set(true);
    progress.set(reduced() ? 1 : 0);
    if (!reduced()) {
      void progress.timing(1, { duration: ENTER_MS, easing: Easing.out(Easing.cubic) });
    }
    holdTimer = setTimeout(() => {
      holdTimer = null;
      dismiss(mine);
    }, HOLD_MS);
  };

  effect(() => {
    const cue = props.cue();
    if (cue === null) {
      if (mounted() && !closing) {
        dismiss(token);
      }
      return;
    }
    if (cue.id === lastId) {
      return;
    }
    lastId = cue.id;
    show(cue);
  });

  cleanup(() => {
    clearHold();
    token += 1;
    progress.stop();
  });

  const opacity = progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [12, 0] });
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] });

  const mood = () => sessionMood(active()?.mood ?? "act");
  const narrow = () => windowSize().width < 640;
  const insets = () => sideInsets();

  return (
    <If when={mounted()}>
      <View
        testID="session-cue"
        accessibilityLabel={active()?.announcement ?? ""}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 30,
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      >
        {/* 整窗情绪色铺底（盖住系统状态栏 / 手势条区域） */}
        <View
          testID="session-cue-backdrop"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: mood().fill,
            backgroundImage: `linear-gradient(180deg, ${mood().fillTop} 0%, ${mood().fill} 100%)`,
            opacity,
          }}
        />
        <View
          class="items-center"
          style={{
            width: "100%",
            maxWidth: 560,
            paddingLeft: 28 + insets().left,
            paddingRight: 28 + insets().right,
            paddingTop: realTopInset() + 24,
            paddingBottom: homeBarSlot() + 24,
            gap: narrow() ? 10 : 14,
            opacity,
            transform: reduced() ? undefined : [{ translateY }, { scale }],
          }}
        >
          <View
            style={{
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 5,
              paddingBottom: 5,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: withAlpha(mood().onMood, 0.5),
            }}
          >
            <Text
              style={{
                color: mood().onMood,
                fontSize: narrow() ? 15 : 16,
                fontWeight: "600",
                textAlign: "center",
              }}
            >
              {active()?.eyebrow ?? ""}
            </Text>
          </View>
          <Text
            style={{
              color: mood().onMood,
              fontSize: narrow() ? 34 : 44,
              lineHeight: narrow() ? 42 : 54,
              fontWeight: "700",
              textAlign: "center",
            }}
          >
            {active()?.title ?? ""}
          </Text>
          <Text
            style={{
              color: mood().onMood,
              fontSize: narrow() ? 16 : 19,
              lineHeight: narrow() ? 23 : 27,
              fontWeight: "500",
              textAlign: "center",
              fontVariant: ["tabular-nums"],
            }}
          >
            {active()?.detail ?? ""}
          </Text>
          <View
            style={{
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 7,
              paddingBottom: 7,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: withAlpha(mood().onMood, 0.35),
            }}
          >
            <Text
              style={{
                color: mood().onMood,
                fontSize: narrow() ? 20 : 24,
                lineHeight: narrow() ? 27 : 32,
                fontWeight: "700",
                fontVariant: ["tabular-nums"],
                textAlign: "center",
              }}
            >
              {active()?.prescription ?? ""}
            </Text>
          </View>
        </View>
      </View>
    </If>
  );
}
