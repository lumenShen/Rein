// 悬浮计时条：底色跟着当前状态换「情绪色」，每完成一个单次动作闪一下。
//
// 状态与节拍全部来自 `StageView`：
// - 底色：`sessionMood(stage.kind)`，换状态时新旧底色 240ms 交叉淡入；
// - 闪烁：`beatsDone` 增加一次 = 完成一个单个动作，白色高光 180ms 脉冲一次。
//   组内节拍由状态机算好（计数组按 repSec，计时组到点记 1 次），这里只负责「变了就闪」。
//
// 本地信号 / 动画值只在组件体里创建一次；样式表达式每次读 `stage()`，
// 这样每秒 tick 不会重置动画，也不会把外层玻璃重挂载。

import { Easing, Text, View, cleanup, createAnimatedValue, effect, signal } from "nsh";
import { withAlpha } from "../../theme";
import { sessionMood, type SessionMoodKey } from "../../lib/sessionMood";
import type { StageView } from "../../lib/sessionMachine";
import { floating } from "./surface";

/** 常规版（竖屏底部浮层）的高度；宽屏 compact 版矮 4pt。 */
export const STAGE_CHIP_HEIGHT = 40;
export const STAGE_CHIP_COMPACT_HEIGHT = 36;

const FILL_FADE_MS = 240;
const FLASH_MS = 180;

export interface StageTimerChipProps {
  /** 分栏右栏的紧凑版 */
  readonly compact: boolean;
  /** 当前计时状态（getter：每秒 tick 会换对象，不能展开成快照） */
  readonly stage: () => StageView;
}

/** 只有做组 / 到点阶段才计闪烁；准备、休息、结束都按 0 算。 */
function beatOf(stage: StageView): number {
  return stage.kind === "act" || stage.kind === "due" ? stage.beatsDone : 0;
}

export function StageTimerChip(props: StageTimerChipProps) {
  const stage = () => props.stage();
  const compact = () => props.compact;

  const initialKind: SessionMoodKey = stage().kind;
  const prevKind = signal<SessionMoodKey>(initialKind);
  const curKind = signal<SessionMoodKey>(initialKind);
  const fade = createAnimatedValue(1);
  const flash = createAnimatedValue(0);

  let lastKind: SessionMoodKey = initialKind;
  let lastBeat = beatOf(stage());

  effect(() => {
    const current = stage();
    if (current.kind !== lastKind) {
      prevKind.set(lastKind);
      curKind.set(current.kind);
      lastKind = current.kind;
      fade.set(0);
      void fade.timing(1, { duration: FILL_FADE_MS, easing: Easing.out(Easing.cubic) });
    }
    const beat = beatOf(current);
    if (beat > lastBeat) {
      flash.set(1);
      void flash.timing(0, { duration: FLASH_MS, easing: Easing.out(Easing.cubic) });
    }
    lastBeat = beat;
  });

  cleanup(() => {
    fade.stop();
    flash.stop();
  });

  const moodOf = (key: SessionMoodKey) => sessionMood(key);
  const fillOf = () => moodOf(curKind());
  const textMood = () => moodOf(stage().kind);
  const flashOpacity = flash.interpolate({ inputRange: [0, 1], outputRange: [0, 0.42] });

  return (
    <View
      testID="stage-timer"
      class="flex-row items-center justify-center"
      accessibilityLabel={`${stage().title}，${stage().detail}`}
      style={[
        floating(),
        {
          position: "relative",
          overflow: "hidden",
          alignSelf: "center",
          height: compact() ? STAGE_CHIP_COMPACT_HEIGHT : STAGE_CHIP_HEIGHT,
          paddingLeft: compact() ? 14 : 16,
          paddingRight: compact() ? 14 : 16,
          borderRadius: compact() ? 18 : 20,
        },
      ]}
    >
      {/* 旧底色垫底，新底色在上层淡入；两者都是不透明实色，淡入期间不会透出玻璃。 */}
      <View
        testID="stage-timer-tint-prev"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          backgroundColor: moodOf(prevKind()).fill,
        }}
      />
      <View
        testID="stage-timer-tint"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          backgroundColor: fillOf().fill,
          opacity: fade,
        }}
      />
      {/* 每完成一个单次动作的白色高光脉冲 */}
      <View
        testID="stage-timer-flash"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          backgroundColor: "#ffffff",
          opacity: flashOpacity,
        }}
      />
      <View class="flex-row items-center justify-center" style={{ gap: 10, zIndex: 1 }}>
        <Text
          style={{
            color: textMood().onMood,
            fontSize: compact() ? 13 : 14,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {stage().title}
        </Text>
        <If when={stage().detail.length > 0}>
          <View
            style={{
              width: 1,
              height: 12,
              backgroundColor: withAlpha(textMood().onMood, 0.35),
            }}
          />
          <Text
            style={{
              color: textMood().onMood,
              fontSize: compact() ? 11 : 12,
              fontWeight: "500",
              fontVariant: ["tabular-nums"],
            }}
          >
            {stage().detail}
          </Text>
        </If>
      </View>
    </View>
  );
}
