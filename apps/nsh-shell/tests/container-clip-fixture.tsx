// 容器裁切遮罩的无头夹具：验证 `containerClipPath()` 生成的 `inset(... round ...)`
// 在 NSH 里真实裁切命中区域（形状内拦截下层点击、形状外放行下层）。

import { Text, View, mount, signal } from "nsh";
import { containerClipPath } from "../src/ui/containerClip";

function App() {
  const under = signal("");
  const expanded = signal(false);
  const box = { x: 0, y: 0, width: 390, height: 844 };
  return (
    <View style={{ flex: 1, position: "relative" }}>
      <Text testID="clip-state">{`under=${under()} open=${expanded() ? 1 : 0}`}</Text>
      <View
        testID="clip-toggle"
        onPress={() => expanded.set(true)}
        style={{ position: "absolute", left: 0, top: 800, width: 120, height: 44 }}
      >
        <Text>展开裁切</Text>
      </View>
      {/* 两个被盖层覆盖的底层按钮：inside 在裁切小形状内，outside 在小形状外。 */}
      <View
        testID="clip-under-in"
        onPress={() => under.set("in")}
        style={{ position: "absolute", left: 40, top: 40, width: 80, height: 50, backgroundColor: "#00aa66" }}
      >
        <Text>底层内</Text>
      </View>
      <View
        testID="clip-under-out"
        onPress={() => under.set("out")}
        style={{ position: "absolute", left: 280, top: 490, width: 90, height: 60, backgroundColor: "#00aa66" }}
      >
        <Text>底层外</Text>
      </View>
      <View
        testID="clip-mask"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: box.width,
          height: box.height,
          backgroundColor: "#3366ff",
          // 在 JSX 属性里直接读信号保持响应式（组件体只执行一次）。
          clipPath:
            containerClipPath(
              expanded() ? box : { x: 0, y: 0, width: 180, height: 120 },
              box,
              16,
            ) ?? "inset(0px 0px 0px 0px round 0px)",
        }}
      >
        {/* 铺满整窗的命中层：由 clipPath 决定它实际覆盖哪些点。 */}
        <View
          testID="clip-mask-hit"
          onPress={() => under.set("mask")}
          style={{ position: "absolute", left: 0, top: 0, width: box.width, height: box.height }}
        />
      </View>
    </View>
  );
}
mount(App);
