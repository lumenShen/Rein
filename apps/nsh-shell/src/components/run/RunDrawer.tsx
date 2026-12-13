// 跑步页可上下拖动的多档位底部抽屉（peek / medium / expanded）。
//
// 设计与物理（Apple Fluid Interfaces）：
// - 整个抽屉用 `translateY` 驱动，不触发布局重排；
// - 顶部把手条 + Hero 头部区都能拖，1:1 跟手，越界橡皮筋阻尼，松手按速度动量投影吸附；
// - 弹簧过渡（`offset.spring`）可随时被手指抓停打断；
// - 底部主操控栏（开始/暂停/结束/保存）固定在视口底边，任何档位下都不被裁掉。
// - 遵守 NSH §7.1 响应式约束：组件只创建一次，信号活在组件体里，每秒 GPS tick 不打断拖动。

import {
  PanResponder,
  Scroll,
  Text,
  View,
  createAnimatedValue,
  effect,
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
import { METRICS, palette } from "../../theme";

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
  let settledY = initialOffset;
  let dragOriginY = initialOffset;
  let lastExternalDetent: SheetDetent = props.detent;

  const snapTo = (target: SheetDetent, velocityPtPerMs = 0) => {
    const geom = geometry();
    const targetY = geom.offsets[target];
    settledY = targetY;
    currentDetent.set(target);
    props.onDetentChange?.(target);
    void offset.spring(targetY, {
      stiffness: 320,
      damping: 32,
      mass: 1,
      velocity: velocityPtPerMs * 1_000,
    });
  };

  // 外部阶段切换时（如进入结算自动展开）同步弹簧到位；窗口尺寸变化时修正位置。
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
      if (Math.abs(targetY - settledY) > 1) {
        settledY = targetY;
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
      dragOriginY = settledY;
      void offset.stop().then(({ value }) => {
        if (dragging()) {
          dragOriginY = value;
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
      settledY = clamped;
      offset.set(clamped);
    },
    onPanResponderRelease: (_event, gesture) => {
      dragging.set(false);
      const geom = geometry();
      const next = resolveSnapDetent(settledY, gesture.vy, geom.offsets);
      snapTo(next, gesture.vy);
    },
    onPanResponderTerminate: () => {
      dragging.set(false);
      snapTo(currentDetent(), 0);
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
            borderTopLeftRadius: METRICS.sheetRadius,
            borderTopRightRadius: METRICS.sheetRadius,
            borderBottomLeftRadius: props.narrow ? 0 : METRICS.sheetRadius,
            borderBottomRightRadius: props.narrow ? 0 : METRICS.sheetRadius,
            overflow: "hidden",
            transform: [{ translateY: offset }],
          },
        ]}
      >
        {/* 顶部拖动把手 + 档位提示（点按循环切换，拖动自由停靠） */}
        <View
          {...responder.panHandlers}
          role="button"
          testID="run-drawer-grabber"
          accessibilityLabel={`拖动调节抽屉高度，当前${DETENT_HINT[currentDetent()]}`}
          onPress={() => snapTo(nextDetent(currentDetent()), 0)}
          class="flex-col items-center justify-center"
          style={{
            width: "100%",
            paddingTop: 8,
            paddingBottom: 4,
            gap: 4,
            flexShrink: 0,
          }}
        >
          <View
            style={{
              width: 38,
              height: 5,
              borderRadius: 3,
              backgroundColor: c().sheetGrabber,
            }}
          />
          <Text style={{ color: c().label3, fontSize: 9 }}>
            {DETENT_HINT[currentDetent()]}
          </Text>
        </View>

        {/* 常驻头部（Hero 数据区）：同样挂拖动响应器，手指按在核心数据区也能直接拉起/拉下 */}
        <If when={props.header !== undefined}>
          <View
            {...responder.panHandlers}
            style={{
              paddingLeft: 16,
              paddingRight: 16,
              paddingBottom: 10,
              flexShrink: 0,
            }}
          >
            {props.header}
          </View>
        </If>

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
              borderBottomLeftRadius: props.narrow ? 0 : METRICS.sheetRadius,
              borderBottomRightRadius: props.narrow ? 0 : METRICS.sheetRadius,
            },
          ]}
        >
          {props.footer}
        </View>
      </If>
    </View>
  );
}
