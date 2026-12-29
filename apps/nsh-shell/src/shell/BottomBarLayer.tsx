// 底部悬浮操作行层：按声明式 `kind` 选控件、按 presence 管增删与整行显隐。
//
// 为什么按 `kind` 分 presence 而不是只给外层一个开关：
// 从日程切到课表时，日程的周期切换条是「移除」、课表的周次/视图条是「添加」——
// 两者各有一条独立进度，旧条在原地淡出退场、新条同时淡入升起（同一槽位叠放，互不挤压布局）。
// 同一条内的数据变化（例如日程内部切视角）不重建 presence，直接更新属性；条内子键的增删
// 由控件内部的 `BottomBarItem` 负责。

import { View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { PeriodSwitch, type PeriodSwitchItem } from "../pages/agenda/PeriodSwitch";
import { TimetableBottomBar } from "../pages/timetable/TimetableBottomBar";
import { METRICS } from "../theme";
import { holdLast } from "../lib/motionRuntime";
import type { BottomBarKind, BottomBarModel } from "./bottomBar.ts";
import { createBottomBarPresence } from "./bottomBarRuntime.ts";

export interface BottomBarLayerProps {  /** 目标要显示的悬浮行种类（来自 `bottomBarActiveKind`）；不该显示时为 `null`。 */
  readonly activeKind: BottomBarKind | null;
  /** 槽位底边距窗口底部的距离（由壳按 Tab Bar / 输入区让位公式给出）。 */
  readonly bottomInset: number;
  /** 宿主投出的当前数据模型（退场期间组件用 `holdLast` 保留最后一份数据，不闪空）。 */
  readonly model?: BottomBarModel;
  /** 某类悬浮条退场收完并卸载后回调（可选）。 */
  readonly onKindExited?: (kind: BottomBarKind) => void;
}

const EMPTY_PERIOD_ITEMS: readonly PeriodSwitchItem<never>[] = [];

export function BottomBarLayer(props: BottomBarLayerProps): JSX.Element {
  const periodPresence = createBottomBarPresence({
    open: () => props.activeKind === "period-switch",
    variant: "bar",
    onExited: () => props.onKindExited?.("period-switch"),
  });
  const timetablePresence = createBottomBarPresence({
    open: () => props.activeKind === "timetable",
    variant: "bar",
    onExited: () => props.onKindExited?.("timetable"),
  });

  const periodModel = holdLast(
    () => (props.model?.kind === "period-switch" ? props.model : undefined),
    periodPresence.mounted,
  );
  const timetableModel = holdLast(
    () => (props.model?.kind === "timetable" ? props.model : undefined),
    timetablePresence.mounted,
  );

  const layerStyle = (presence: ReturnType<typeof createBottomBarPresence>): ViewStyle => ({
    position: "absolute",
    left: METRICS.tabMarginX,
    right: METRICS.tabMarginX,
    top: 0,
    height: METRICS.periodBarH,
    // 叠层本身不吃指针，具体胶囊控件（`pointerEvents: "auto"`）自己接；
    // 退场时 `presence.panelStyle()` 再把 pointerEvents 显式压成 "none" 无妨。
    pointerEvents: "none",
    ...presence.panelStyle(),
  });

  return (
    <View
      testID="bottom-bar-slot"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: props.bottomInset,
        height: METRICS.periodBarH,
        zIndex: 6,
        pointerEvents: "none",
      }}
    >
      <If when={periodPresence.mounted()}>
        <View
          testID="bottom-bar-layer-period"
          disabled={periodPresence.closing()}
          style={layerStyle(periodPresence)}
        >
          {/* 必须放在 <If> 里而不是裸三元：NSH 裸三元会在 <View> 的子节点 effect 里追踪 model()
              并重跑分支函数、销毁重建控件实例；<If> 按布尔值 memo 且分支非追踪只建一次。
              条内属性全部经 getter 每次读取最新 model()，保证数据响应式。 */}
          <If when={periodModel() !== undefined}>
            <PeriodSwitch
              variant="floating"
              items={periodModel()?.items ?? EMPTY_PERIOD_ITEMS}
              view={periodModel()?.view ?? "day"}
              onViewChange={(next) => {
                if (!periodPresence.closing()) periodModel()?.onViewChange(next);
              }}
              onPrev={() => {
                if (!periodPresence.closing()) periodModel()?.onPrev();
              }}
              onNext={() => {
                if (!periodPresence.closing()) periodModel()?.onNext();
              }}
              onToday={() => {
                if (!periodPresence.closing()) periodModel()?.onToday();
              }}
              steppable={periodModel()?.steppable !== false}
              showToday={periodModel()?.showToday !== false}
            />
          </If>
        </View>
      </If>
      <If when={timetablePresence.mounted()}>
        <View
          testID="bottom-bar-layer-timetable"
          disabled={timetablePresence.closing()}
          style={layerStyle(timetablePresence)}
        >
          <If when={timetableModel() !== undefined}>
            <TimetableBottomBar
              tab={timetableModel()?.tab ?? "week"}
              week={timetableModel()?.week ?? 1}
              totalWeeks={timetableModel()?.totalWeeks ?? 1}
              currentWeek={timetableModel()?.currentWeek ?? null}
              examCount={timetableModel()?.examCount ?? 0}
              onTabChange={(tab) => {
                if (!timetablePresence.closing()) timetableModel()?.onTabChange(tab);
              }}
              onPrevWeek={() => {
                if (!timetablePresence.closing()) timetableModel()?.onPrevWeek();
              }}
              onNextWeek={() => {
                if (!timetablePresence.closing()) timetableModel()?.onNextWeek();
              }}
              onCurrentWeek={() => {
                if (!timetablePresence.closing()) timetableModel()?.onCurrentWeek();
              }}
            />
          </If>
        </View>
      </If>
    </View>
  );
}
