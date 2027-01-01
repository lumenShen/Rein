// 跑步页可上下拖动的多档位底部抽屉（peek / medium / expanded）。
//
// 设计与物理（Apple Fluid Interfaces）：
// - 整个抽屉用 `translateY` 驱动，不触发布局重排；
// - 顶部把手条 + Hero 头部区都能拖，1:1 跟手，越界橡皮筋阻尼，松手按速度动量投影吸附；
// - 弹簧过渡（`offset.spring`）可随时被手指抓停打断；
// - 底部主操控栏（开始/暂停/结束/保存）固定在视口底边，任何档位下都不被裁掉。
// - 遵守 NSH §7.1 响应式约束：组件只创建一次，信号活在组件体里，每秒 GPS tick 不打断拖动。

import {
  Easing,
  PanResponder,
  Scroll,
  Text,
  View,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  windowSize,
} from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { sheetSurface } from "../Drawer";
import {
  applyRubberband,
  computeSheetGeometry,
  nextDetent,
  resolveSnapDetent,
  type SheetDetent,
} from "../../lib/runSheet";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS, ios27 } from "../../ui/ios27";

const DRAG_START_PX = 4;

export interface RunDrawerProps {
  readonly narrow: boolean;
  /** 外部期望档位（如切换阶段时自动展开/收起）。 */
  readonly detent: SheetDetent;
  /** 用户拖动或点把手切换档位后回告外层（用于同步地图可见区 bottomInset）。 */
  readonly onDetentChange?: (detent: SheetDetent) => void;
  /** 抽屉顶部常驻内容（在 peek 档位也完整可见，且本身支持上下拖动）。 */
  readonly header?: JSX.Element;
  /** 抽屉中段可滚动内容（medium / expanded 时露出更多专业数据）。 */
  readonly children?: JSX.Element;
  /** 固定在抽屉底部的操控按钮区（任何档位始终可见、可按）。 */
  readonly footer?: JSX.Element;
}

const DETENT_HINT: Record<SheetDetent, string> = {
  peek: "上拉查看更多数据",
  medium: "上拉展开专业数据",
  expanded: "下拉收起看地图",
};

export function RunDrawer(props: RunDrawerProps): JSX.Element {
  const c = () => palette();
  const geometry = () => computeSheetGeometry(windowSize().height);
  const currentDetent = signal<SheetDetent>(props.detent);
  const dragging = signal(false);

  const initialOffset = geometry().offsets[props.detent];
  const offset = createAnimatedValue(initialOffset);
  let currentY = initialOffset;
  let dragOriginY = initialOffset;
  let didDrag = false;
  let lastExternalDetent: SheetDetent = props.detent;

  const snapTo = (target: SheetDetent, velocityPtPerSec = 0) => {
    const geom = geometry();
    const targetY = geom.offsets[target];
    const distance = Math.abs(targetY - currentY);
    currentY = targetY;
    // 不把自己的目标写进 lastExternalDetent：否则 effect 会因为 props.detent
    // 仍停留在旧值，把用户点/拖出来的档位当成外部变更再弹回去。
    currentDetent.set(target);
    props.onDetentChange?.(target);
    // 系统「减弱动态效果」（HIG § Test with accessibility settings）：档位直接落位，
    // 不做吸附位移；手指拖动仍然是直接操作，不受影响。
    if (reduceMotion()) {
      offset.set(targetY);
      return;
    }
    // 用 timing + cubic-out（与 Drawer.tsx / AgendaPager.tsx 一致）：
    // 从当前 offset.set(clamped) 所在位置直接平滑落位，不在 Android 上闪回初始原点。
    const speedBoost = Math.min(80, Math.abs(velocityPtPerSec) * 0.04);
    const duration = Math.round(
      Math.max(150, Math.min(280, 180 + distance * 0.25 - speedBoost)),
    );
    void offset.timing(targetY, {
      duration,
      easing: Easing.out(Easing.cubic),
    });
  };

  // 外部阶段切换时（如进入结算自动展开）同步到位；窗口尺寸变化时修正位置。
  effect(() => {
    const ext = props.detent;
    const geom = geometry();
    if (ext !== lastExternalDetent) {
      lastExternalDetent = ext;
      if (!dragging()) {
        snapTo(ext, 0);
      }
      return;
    }
    if (!dragging()) {
      const targetY = geom.offsets[currentDetent()];
      if (Math.abs(targetY - currentY) > 1) {
        currentY = targetY;
        offset.set(targetY);
      }
    }
  });

  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_event, gesture) =>
      Math.abs(gesture.dy) > DRAG_START_PX && Math.abs(gesture.dy) > Math.abs(gesture.dx),
    onPanResponderGrant: () => {
      dragging.set(true);
      didDrag = true;
      dragOriginY = currentY;
      // 吸附动画可能还在跑：停下后取真实视觉位置，避免从目标值起拖造成跳变。
      void offset.stop().then(({ value }) => {
        if (dragging()) {
          dragOriginY = value;
          currentY = value;
        }
      });
    },
    onPanResponderMove: (_event, gesture) => {
      const geom = geometry();
      const raw = dragOriginY + gesture.dy;
      const clamped = applyRubberband(
        raw,
        geom.offsets.expanded,
        geom.offsets.peek,
        geom.sheetHeight,
      );
      currentY = clamped;
      offset.set(clamped);
    },
    onPanResponderRelease: (_event, gesture) => {
      dragging.set(false);
      const geom = geometry();
      // NSH PanResponder 的 gesture.vy 单位是 pt/s；runSheet.resolveSnapDetent 期望 pt/ms。
      const next = resolveSnapDetent(currentY, gesture.vy / 1_000, geom.offsets);
      snapTo(next, gesture.vy);
      setTimeout(() => {
        didDrag = false;
      }, 120);
    },
    onPanResponderTerminate: () => {
      dragging.set(false);
      snapTo(currentDetent(), 0);
      setTimeout(() => {
        didDrag = false;
      }, 120);
    },
    onPanResponderTerminationRequest: () => false,
  });

  // 宽屏时抽屉限宽靠左下悬浮（类似 Apple Maps），窄屏贴底铺满。
  const horizontalStyle = (): ViewStyle =>
    props.narrow
      ? { left: 0, right: 0 }
      : { left: 16, width: 440 };

  const footerBottom = () => (props.narrow ? 0 : 12);

  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        zIndex: 6,
        pointerEvents: "box-none",
      }}
    >
      {/* 可上下拖动的抽屉主体 */}
      <View
        testID="run-drawer"
        class="flex-col"
        style={[
          sheetSurface(),
          horizontalStyle(),
          {
            position: "absolute",
            bottom: footerBottom(),
            height: geometry().sheetHeight,
            borderTopLeftRadius: IOS27_METRICS.sheetMediumRadius,
            borderTopRightRadius: IOS27_METRICS.sheetMediumRadius,
            borderBottomLeftRadius: props.narrow ? 0 : IOS27_METRICS.sheetMediumRadius,
            borderBottomRightRadius: props.narrow ? 0 : IOS27_METRICS.sheetMediumRadius,
            overflow: "hidden",
            transform: [{ translateY: offset }],
          },
        ]}
      >
        {/* 顶部拖动热区：把把手与常驻头部合并到同一个 PanResponder 容器，避免跨子视图丢手势 */}
        <View {...responder.panHandlers} style={{ flexShrink: 0 }}>
          <View focusVisibleStyle={focusRing()}
            role="button"
            testID="run-drawer-grabber"
            accessibilityLabel={`拖动调节抽屉高度，当前${DETENT_HINT[currentDetent()]}`}
            onPress={() => {
              if (!didDrag) snapTo(nextDetent(currentDetent()), 0);
            }}
            class="flex-col items-center justify-center"
            style={{
              width: "100%",
              paddingTop: 8,
              paddingBottom: 4,
              gap: 4,
            }}
          >
            <View
              style={{
                width: IOS27_METRICS.sheetGrabberW,
                height: IOS27_METRICS.sheetGrabberH,
                borderRadius: IOS27_METRICS.sheetGrabberRadius,
                backgroundColor: ios27().materials.grabber,
              }}
            />
            <Text style={{ color: c().label3, fontSize: 9 }}>
              {DETENT_HINT[currentDetent()]}
            </Text>
          </View>

          <If when={props.header !== undefined}>
            <View
              style={{
                paddingLeft: 16,
                paddingRight: 16,
                paddingBottom: 10,
              }}
            >
              {props.header}
            </View>
          </If>
        </View>

        {/* 中段可滚动内容：给底部固定操控栏留出 86pt 内边距 */}
        <Scroll
          scrollbar={false}
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 4,
            paddingBottom: props.footer !== undefined ? 96 : 20,
            gap: 10,
          }}
        >
          {props.children}
        </Scroll>
      </View>

      {/* 固定在底部的操控区：与抽屉同宽、同底色，peek 档位也能一键暂停/结束/开始/保存 */}
      <If when={props.footer !== undefined}>
        <View
          style={[
            horizontalStyle(),
            {
              position: "absolute",
              bottom: footerBottom(),
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 10,
              paddingBottom: props.narrow ? 14 : 14,
              backgroundColor: c().sheetBg,
              borderTopWidth: 0.5,
              borderTopColor: c().separator,
              borderBottomLeftRadius: props.narrow ? 0 : IOS27_METRICS.sheetMediumRadius,
              borderBottomRightRadius: props.narrow ? 0 : IOS27_METRICS.sheetMediumRadius,
            },
          ]}
        >
          {props.footer}
        </View>
      </If>
    </View>
  );
}
