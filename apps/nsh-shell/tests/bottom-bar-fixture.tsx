// 底栏 presence 与声明式渲染的无头测试夹具：
// 单独挂载 `BottomBarLayer`、`BottomBarItem` 与一个原始 `createBottomBarPresence` 探针，
// 用信号驱动显隐、种类替换与子件增删；探针把 `open / mounted / closing / exited`
// 实时渲染成文本，配合测试端的手动时钟（`clock.pause()` + `clock.runFor`）做精确帧间断言。

import { Text, View, mount, signal } from "nsh";
import { BottomBarItem } from "../src/shell/BottomBarItem.tsx";
import { BottomBarLayer } from "../src/shell/BottomBarLayer.tsx";
import { createBottomBarPresence } from "../src/shell/bottomBarRuntime.ts";
import type { BottomBarKind, BottomBarModel, BottomBarPeriodView } from "../src/shell/bottomBar.ts";
import type { TimetableTab } from "../src/pages/timetable/palette";
import { AGENDA_PERIOD_ITEMS } from "../src/pages/agenda/PeriodSwitch.tsx";

function Key(props: { readonly id: string; readonly label: string; readonly onPress: () => void }) {
  return (
    <View
      testID={props.id}
      accessibilityLabel={props.label}
      role="button"
      onPress={props.onPress}
      style={{ width: 120, height: 36, backgroundColor: "#e5e5ea", justifyContent: "center", paddingLeft: 8 }}
    >
      <Text style={{ fontSize: 12 }}>{props.label}</Text>
    </View>
  );
}

function App() {
  const kind = signal<BottomBarKind | null>("period-switch");
  const timetableTab = signal<TimetableTab>("week");
  const periodView = signal<BottomBarPeriodView>("day");
  const itemOpen = signal(true);
  const itemLate = signal(false);
  const probeOpen = signal(true);
  const probeLateOpen = signal(false);
  const exitedCount = signal(0);
  const lateExitedCount = signal(0);
  const todayTaps = signal(0);

  const probe = createBottomBarPresence({
    open: () => probeOpen(),
    variant: "item",
    onExited: () => exitedCount.update((n) => n + 1),
  });
  const probeLate = createBottomBarPresence({
    open: () => probeLateOpen(),
    variant: "item",
    onExited: () => lateExitedCount.update((n) => n + 1),
  });

  const periodModel = (): BottomBarModel => {
    const view = periodView();
    return {
      kind: "period-switch",
      items: AGENDA_PERIOD_ITEMS,
      view,
      onViewChange: (next) => periodView.set(next),
      onPrev: () => undefined,
      onNext: () => undefined,
      onToday: () => todayTaps.update((n) => n + 1),
      steppable: view !== "browse",
      showToday: view !== "browse",
    };
  };

  const timetableModel = (): BottomBarModel => ({
    kind: "timetable",
    tab: timetableTab(),
    week: 3,
    totalWeeks: 18,
    currentWeek: 3,
    examCount: 2,
    onTabChange: (next) => timetableTab.set(next),
    onPrevWeek: () => undefined,
    onNextWeek: () => undefined,
    onCurrentWeek: () => undefined,
  });

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 20, zIndex: 50 }}>
        <Key id="ctl-period" label="切周期条" onPress={() => kind.set("period-switch")} />
        <Key id="ctl-timetable" label="切课表条" onPress={() => kind.set("timetable")} />
        <Key id="ctl-hide" label="隐藏底栏" onPress={() => kind.set(null)} />
        <Key id="ctl-probe-off" label="关闭探针" onPress={() => probeOpen.set(false)} />
        <Key id="ctl-probe-on" label="打开探针" onPress={() => probeOpen.set(true)} />
        <Key id="ctl-probe-late-on" label="打开晚到探针" onPress={() => probeLateOpen.set(true)} />
        {/* 用 20ms 定时器延后改 tab / 视角：避免 press 自身的 settle 被分段滑块弹簧带着推进时钟，
            让测试能从 clock.runFor 精确观察退场第 50ms 的挂载状态。 */}
        <Key
          id="ctl-exams"
          label="切到考试清单"
          onPress={() => setTimeout(() => timetableTab.set("exams"), 20)}
        />
        <Key
          id="ctl-week"
          label="切回周课表"
          onPress={() => setTimeout(() => timetableTab.set("week"), 20)}
        />
        <Key
          id="ctl-browse-soon"
          label="稍后切浏览"
          onPress={() => setTimeout(() => periodView.set("browse"), 20)}
        />
      </View>

      <Text testID="probe-state" style={{ fontSize: 10 }}>
        {`open=${probeOpen() ? 1 : 0} mounted=${probe.mounted() ? 1 : 0} closing=${probe.closing() ? 1 : 0} exited=${exitedCount()}`}
      </Text>
      <Text testID="probe-late-state" style={{ fontSize: 10 }}>
        {`lateOpen=${probeLateOpen() ? 1 : 0} lateMounted=${probeLate.mounted() ? 1 : 0} lateClosing=${probeLate.closing() ? 1 : 0} lateExited=${lateExitedCount()}`}
      </Text>
      <Text testID="today-taps" style={{ fontSize: 10 }}>{`todayTaps=${todayTaps()}`}</Text>

      <If when={probe.mounted()}>
        <View testID="probe-box" style={probe.panelStyle()}>
          <Text>探针盒</Text>
        </View>
      </If>
      <If when={probeLate.mounted()}>
        <View testID="probe-late-box" style={probeLate.panelStyle()}>
          <Text>晚到探针盒</Text>
        </View>
      </If>

      <BottomBarLayer
        activeKind={kind()}
        bottomInset={120}
        model={kind() === "timetable" ? timetableModel() : kind() === "period-switch" ? periodModel() : undefined}
      />

      <View style={{ marginTop: 40, flexDirection: "row", gap: 10 }}>
        <BottomBarItem visible={itemOpen()} testID="probe-item">
          <View testID="probe-item-inner" style={{ padding: 8 }}>
            <Text>探针子件</Text>
          </View>
        </BottomBarItem>
        <BottomBarItem visible={itemLate()} testID="probe-late">
          <View testID="probe-late-inner" style={{ padding: 8 }}>
            <Text>晚到子件</Text>
          </View>
        </BottomBarItem>
      </View>
      <View style={{ flexDirection: "row", gap: 6, zIndex: 50 }}>
        <Key id="ctl-item-off" label="移除探针" onPress={() => itemOpen.set(false)} />
        <Key id="ctl-item-on" label="加回探针" onPress={() => itemOpen.set(true)} />
        <Key id="ctl-late-on" label="添加晚到键" onPress={() => itemLate.set(true)} />
      </View>
    </View>
  );
}

mount(App);
