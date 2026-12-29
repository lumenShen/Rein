// 托举容器 / 容器遮罩运行时（`createContainerTransition`）无头测试夹具。

import { Text, View, mount, signal } from "nsh";
import type { ViewRef } from "nsh";
import { ContainerTransitionLayer } from "../src/components/ContainerTransitionLayer";
import {
  createContainerTransition,
  measureMotionRect,
  type MotionRect,
} from "../src/lib/containerMotionRuntime";

const FALLBACK_SOURCE: MotionRect = { x: 20, y: 60, width: 120, height: 80 };
const TARGET_B: MotionRect = { x: 20, y: 220, width: 350, height: 420 };
const TARGET_PAGE: MotionRect = { x: 0, y: 0, width: 390, height: 844 };
const SHARED_FROM: MotionRect = { x: 36, y: 76, width: 44, height: 44 };
const SHARED_TO: MotionRect = { x: 24, y: 88, width: 80, height: 80 };
const TARGET_RETARGETED: MotionRect = { x: 0, y: 120, width: 390, height: 640 };

function fmtRect(r: MotionRect): string {
  return `${r.x.toFixed(2)},${r.y.toFixed(2)},${r.width.toFixed(2)},${r.height.toFixed(2)}`;
}

export function ContainerMotionFixtureApp() {
  const view = signal<"a" | "b" | "c" | "detail">("a");
  const status = signal("idle");
  const commitLog = signal("");
  const firstResult = signal("none");
  const sourceRectText = signal("none");
  const farTaps = signal(0);

  const morph = createContainerTransition();
  let sourceRef: ViewRef | undefined;

  const startCrossfade = async (): Promise<void> => {
    const measured = await measureMotionRect(sourceRef);
    const sourceRect = measured ?? FALLBACK_SOURCE;
    sourceRectText.set(fmtRect(sourceRect));
    void morph.run({
      sourceRect,
      targetRect: TARGET_B,
      preset: "component",
      kind: "crossfade",
      surfaceFrom: "#ffffff",
      surfaceTo: "#f5f5f7",
      sourceRadius: 14,
      targetRadius: 28,
      onCommit: () => {
        commitLog.update((s) => `${s}B,`);
        view.set("b");
      },
    }).then((res) => {
      status.set(res.finished ? "finished" : "superseded");
    });
  };

  const startShared = async (): Promise<void> => {
    const measured = await measureMotionRect(sourceRef);
    void morph.run({
      sourceRect: measured ?? FALLBACK_SOURCE,
      targetRect: TARGET_PAGE,
      preset: "page",
      surfaceFrom: "#ffffff",
      surfaceTo: "#f5f5f7",
      sourceRadius: 20,
      targetRadius: 0,
      sourceSharedRect: SHARED_FROM,
      targetSharedRect: SHARED_TO,
      sourceSharedRadius: 22,
      targetSharedRadius: 40,
      onCommit: () => {
        commitLog.update((s) => `${s}D,`);
        view.set("detail");
      },
    }).then((res) => {
      status.set(res.finished ? "finished" : "superseded");
    });
  };

  return (
    <View style={{ flex: 1, position: "relative" }}>
      <Text testID="status">{`STATUS:${status()}|commits=${commitLog()}|first=${firstResult()}|taps=${farTaps()}`}</Text>
      <Text testID="source-info">{`SRC:${sourceRectText()}`}</Text>
      <Text testID="frame-info">{`FRAME:${fmtRect(morph.frame().rect)}|r=${morph.frame().radius.toFixed(2)}|in=${morph.frame().inOpacity.toFixed(4)}|out=${morph.frame().outOpacity.toFixed(4)}|sa=${morph.frame().surfaceAlpha.toFixed(4)}|co=${morph.frame().containerOpacity.toFixed(2)}`}</Text>
      <Text testID="shared-info">
        {`SHARED:${(() => {
          const s = morph.frame().shared;
          return s === null ? "none" : `${fmtRect(s.rect)}|r=${s.radius.toFixed(2)}`;
        })()}`}
      </Text>

      {/* 底层可点击按钮：验证托举层 pointerEvents:none 不吞点击 */}
      <View
        testID="under-btn"
        onPress={() => farTaps.update((n) => n + 1)}
        style={{ position: "absolute", left: 30, top: 150, width: 90, height: 40, backgroundColor: "#e5e5ea" }}
      >
        <Text>底层按钮</Text>
      </View>

      <View testID="btn-crossfade" onPress={() => void startCrossfade()} style={{ position: "absolute", left: 12, top: 770, width: 80, height: 44 }}>
        <Text>A→B</Text>
      </View>
      <View testID="btn-shared" onPress={() => void startShared()} style={{ position: "absolute", left: 100, top: 770, width: 80, height: 44 }}>
        <Text>共享</Text>
      </View>
      <View testID="btn-alt" onPress={() => {
        void morph.run({
          sourceRect: { x: 20, y: 120, width: 200, height: 200 },
          targetRect: { x: 20, y: 300, width: 350, height: 300 },
          surfaceFrom: "#ffffff",
          surfaceTo: "#ffffff",
          onCommit: () => {
            commitLog.update((s) => `${s}C,`);
            view.set("c");
          },
        }).then((res) => status.set(res.finished ? "finished" : "superseded"));
      }} style={{ position: "absolute", left: 190, top: 770, width: 60, height: 44 }}>
        <Text>改去C</Text>
      </View>
      <View testID="btn-first" onPress={() => {
        void morph.run({
          sourceRect: FALLBACK_SOURCE,
          targetRect: TARGET_B,
          surfaceFrom: "#ffffff",
          surfaceTo: "#ffffff",
          onCommit: () => {
            commitLog.update((s) => `${s}First,`);
          },
        }).then((res) => firstResult.set(res.finished ? "finished" : "superseded"));
      }} style={{ position: "absolute", left: 258, top: 770, width: 50, height: 44 }}>
        <Text>首</Text>
      </View>
      <View testID="btn-cancel" onPress={() => morph.cancel()} style={{ position: "absolute", left: 314, top: 770, width: 30, height: 44 }}>
        <Text>停</Text>
      </View>
      <View testID="btn-retarget" onPress={() => {
        morph.retarget({ targetRect: TARGET_RETARGETED, targetRadius: 24 });
      }} style={{ position: "absolute", left: 348, top: 770, width: 36, height: 44 }}>
        <Text>准</Text>
      </View>

      {/* 内容层：A 始终保留以演示 outOpacity（commit 切到 B 后由 B 的 inOpacity 接管） */}
      {view() === "a" || view() === "b" || view() === "c" ? (
        <View
          testID="source-card"
          ref={(node) => { sourceRef = node; }}
          style={{
            position: "absolute",
            left: 20,
            top: 60,
            width: 120,
            height: 80,
            borderRadius: 14,
            backgroundColor: "#ffffff",
            opacity: view() === "a" ? morph.outOpacity() : 0,
          }}
        >
          <Text>视图 A</Text>
        </View>
      ) : null}

      {view() === "b" || view() === "c" ? (
        <View
          testID="view-b"
          style={{
            position: "absolute",
            left: 20,
            top: 220,
            width: 350,
            height: 420,
            borderRadius: 28,
            backgroundColor: "#f5f5f7",
            opacity: morph.inOpacity(),
          }}
        >
          <Text>{view() === "b" ? "目标视图 B" : "目标视图 C"}</Text>
        </View>
      ) : null}

      {view() === "detail" ? (
        <View testID="detail-page" style={{ position: "absolute", left: 0, top: 0, width: 390, height: 844, backgroundColor: "#f5f5f7" }}>
          {/* 非共享文字部分绑 inOpacity；真实共享头像在终点位置常驻，接住落地的幽灵 */}
          <Text testID="detail-body">{`详情页正文`}</Text>
          <View
            testID="target-avatar"
            style={{
              position: "absolute",
              left: SHARED_TO.x,
              top: SHARED_TO.y,
              width: SHARED_TO.width,
              height: SHARED_TO.height,
              borderRadius: 40,
              backgroundColor: "#4a80ff",
            }}
          />
        </View>
      ) : null}

      <ContainerTransitionLayer
        controller={morph}
        sharedContent={() => (
          <View style={{ width: "100%", height: "100%", backgroundColor: "#4a80ff", borderRadius: 999 }} />
        )}
      />
    </View>
  );
}

mount(ContainerMotionFixtureApp);
