// 日 / 周 / 月横向翻页：当前页跟着手指走，左右各露出一页邻页预览。
// 位移阈值与速度阈值由纯模型 pagerTarget 判定；翻页提交后用 200ms 回弹把新页接回中间。

import { View, createAnimatedValue, PanResponder, signal } from "nsh";
import type { JSX } from "nsh";
import { pagerTarget } from "../../agenda/model";
import type { AgendaPeriod } from "./types";

export interface AgendaPagerProps {
  readonly periods: {
    readonly prev: AgendaPeriod;
    readonly current: AgendaPeriod;
    readonly next: AgendaPeriod;
  };
  readonly onStep: (direction: -1 | 1) => void;
  readonly render: (period: AgendaPeriod) => JSX.Element;
}

const COMMIT_MS = 220;
const SETTLE_MS = 200;

export function AgendaPager(props: AgendaPagerProps) {
  const width = signal(0);
  const dx = createAnimatedValue(0);
  const busy = signal(false);

  const settle = (target: -1 | 0 | 1) => {
    if (busy()) return;
    const w = width();
    if (w <= 0) {
      dx.set(0);
      return;
    }
    if (target === 0) {
      dx.timing(0, { duration: 180 });
      return;
    }
    busy.set(true);
    dx.timing(target * w, { duration: COMMIT_MS }).then(() => {
      props.onStep(target);
      dx.set(-target * w);
      dx.timing(0, { duration: SETTLE_MS }).then(() => busy.set(false));
    });
  };

  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_event, gesture) =>
      Math.abs(gesture.dx) > 10 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.15,
    onPanResponderMove: (_event, gesture) => {
      if (busy()) return;
      const limit = width() * 0.92;
      dx.set(Math.max(-limit, Math.min(limit, gesture.dx)));
    },
    onPanResponderRelease: (_event, gesture) => {
      settle(
        pagerTarget({
          dx: gesture.dx,
          velocity: gesture.vx,
          width: width(),
        }),
      );
    },
    onPanResponderTerminate: () => settle(0),
    onPanResponderTerminationRequest: () => false,
  });

  return (
    <View
      onLayout={(event) => width.set(event.bounds.size.width)}
      style={{ position: "relative", width: "100%", overflow: "hidden" }}
    >
      {width() > 0 ? (
        <View
          style={{
            position: "absolute",
            left: -width(),
            top: 0,
            width: width(),
            transform: [{ translateX: dx }],
          }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {props.render(props.periods.prev)}
        </View>
      ) : null}

      <View {...responder.panHandlers} testID="agenda-pager" style={{ transform: [{ translateX: dx }] }}>
        {props.render(props.periods.current)}
      </View>

      {width() > 0 ? (
        <View
          style={{
            position: "absolute",
            left: width(),
            top: 0,
            width: width(),
            transform: [{ translateX: dx }],
          }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {props.render(props.periods.next)}
        </View>
      ) : null}
    </View>
  );
}
