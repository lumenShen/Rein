// 专注浮条。
//
// 对应旧版的 `FocusFloatBar` / `FocusDock`：计时在走时，无论用户在哪个页面都能看到读数并
// 就地暂停/结束。旧版是「全应用常驻条」，v3 这里做在壳里——只在**不在番茄钟页**且**计时在走**
// 时出现，避免和页面本身重复。
//
// 一条纪律：浮条**只显示与转发**，不持有计时状态。读数由上层按服务端锚点算好传进来，
// 浮条自己再算一遍就会出现「浮条比页面慢一秒」这种说不清的问题。

import { Text, View } from "nsh";

import type { TimerCommand, TimerStatus } from "../pages/TimerPage";
import { glass } from "../lib/glassRuntime";
import { palette } from "../theme";

export interface FocusFloatBarProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly modeLabel: string;
  readonly reading: string;
  readonly status: TimerStatus;
  readonly caption: string;
  readonly onOpenTimer: () => void;
  readonly onCommand: (command: TimerCommand) => void;
}

export function FocusFloatBar(props: FocusFloatBarProps) {
  const c = () => palette();
  const paused = () => props.status === "paused";

  return (
    <If when={props.open}>
      <View
        class="flex-row items-center justify-between"
        accessibilityLabel="专注浮条"
        style={{
          position: "absolute",
          left: props.narrow ? 12 : 24,
          right: props.narrow ? 12 : 24,
          // 让开底部导航（窄屏有胶囊，宽屏有轨道）：压在导航上会挡掉主操作。
          bottom: props.narrow ? 92 : 24,
          zIndex: 8,
          gap: 12,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 10,
          paddingBottom: 10,
          borderRadius: 12,
          // 浮条是「计时在走」时唯一常驻的悬浮物：档位低时它就是一块实色卡片，
          // 档位高时才带镜面与内描边。材质由引擎按设置算，别在这里写死。
          ...glass("bar", { tint: c().accent }),
        }}
      >
        <View
          class="flex-row items-center"
          style={{ gap: 10, flex: 1 }}
          role="button"
          accessibilityLabel="打开番茄钟"
          onPress={props.onOpenTimer}
        >
          <Text style={{ color: c().label2, fontSize: 11 }}>{props.modeLabel}</Text>
          <Text
            style={{
              color: c().label1,
              fontSize: 16,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {props.reading}
          </Text>
          <Text style={{ color: c().label2, fontSize: 11, flexShrink: 1 }}>{props.caption}</Text>
        </View>

        <Text
          role="button"
          accessibilityLabel={paused() ? "继续" : "暂停"}
          onPress={() => props.onCommand(paused() ? "resume" : "pause")}
          style={{ color: c().label1, fontSize: 13 }}
        >
          {paused() ? "继续" : "暂停"}
        </Text>
        <Text
          role="button"
          accessibilityLabel="结束这一段"
          onPress={() => props.onCommand("skip")}
          style={{ color: c().label2, fontSize: 13 }}
        >
          结束
        </Text>
      </View>
    </If>
  );
}
