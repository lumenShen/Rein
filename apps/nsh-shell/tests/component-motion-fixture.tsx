// 共享组件动画运行时（`src/lib/componentMotionRuntime.ts`）无头测试夹具。

import { Text, View, mount, signal } from "nsh";
import { ToastOverlay, type ToastMessage } from "../src/components/Toast";
import {
  createDisclosureMotion,
  createLensScale,
  createRevealMotion,
  createShakeMotion,
  createToggleMotion,
} from "../src/lib/componentMotionRuntime";

function RevealCard(props: { readonly onDone: () => void }) {
  const reveal = createRevealMotion({ preset: "card" });
  return (
    <View testID="reveal-card" style={reveal.style()}>
      <Text onPress={props.onDone}>渐进卡片</Text>
    </View>
  );
}

function App() {
  const checked = signal(false);
  const expanded = signal(false);
  const showCard = signal(true);
  const lensActive = signal(false);
  const dismissCount = signal(0);
  const toast = signal<ToastMessage | null>({ id: 0, text: "预置提示", tone: "info" });

  const toggleMotion = createToggleMotion(() => checked(), () => 22);
  const disclosure = createDisclosureMotion(() => expanded());
  const shake = createShakeMotion(6);
  const lensStyle = createLensScale(() => lensActive(), 1.15, 1.08);

  return (
    <View style={{ flex: 1, position: "relative", padding: 16, gap: 12 }}>
      <Text testID="state-line">
        {`checked=${checked() ? 1 : 0} expanded=${expanded() ? 1 : 0} dismiss=${dismissCount()}`}
      </Text>

      <View
        testID="motion-toggle"
        onPress={() => checked.set(!checked())}
        style={{ width: 64, height: 28 }}
      >
        <View testID="motion-knob" style={{ ...toggleMotion.knobStyle(true), width: 38, height: 24 }} />
      </View>

      <View testID="motion-disclosure-btn" onPress={() => expanded.set(!expanded())}>
        <Text>折叠开关</Text>
      </View>
      <View testID="motion-chevron" style={disclosure.style()}>
        <Text>箭头</Text>
      </View>

      <View testID="motion-shake-btn" onPress={() => shake.shake()}>
        <Text>触发注意反馈</Text>
      </View>
      <View testID="motion-shake-box" style={shake.style()}>
        <Text>注意目标</Text>
      </View>

      <View
        testID="motion-lens-btn"
        onPress={() => lensActive.set(!lensActive())}
      >
        <View testID="motion-lens-box" style={{ ...lensStyle(), width: 20, height: 20 }}>
          <Text>透镜</Text>
        </View>
      </View>

      <View testID="reveal-slot">
        {showCard() ? <RevealCard onDone={() => showCard.set(false)} /> : null}
      </View>

      <View
        testID="toast-replace"
        onPress={() => toast.set({ id: 1, text: "替换提示", tone: "success" })}
      >
        <Text>替换 Toast</Text>
      </View>
      <View testID="toast-clear" onPress={() => toast.set(null)}>
        <Text>外部清空 Toast</Text>
      </View>
      <View
        testID="toast-interrupt-flow"
        onPress={() => {
          toast.set({ id: 10, text: "即将收起的提示", tone: "info" });
          // 50ms 外部置 null 开始退场（退场耗时 180ms），110ms 新消息到达打断退场。
          setTimeout(() => toast.set(null), 50);
          setTimeout(() => toast.set({ id: 11, text: "打断退场的新提示", tone: "success" }), 110);
        }}
      >
        <Text>退场打断流程</Text>
      </View>

      <ToastOverlay
        toast={toast()}
        narrow={true}
        leftInset={0}
        bottomOffset={160}
        onDismiss={() => {
          dismissCount.update((n) => n + 1);
          toast.set(null);
        }}
      />
    </View>
  );
}

mount(App);
