// Apple iOS 27 UI Kit · Sheet（1:1 对照 `Sheets` & `Sheets (iPhone)` 50 个 Symbol）。
// 支持 4 档形态：
// - `medium` / `inspector`: 窄屏四周内缩 8pt、四角 r=34 液态玻璃工作表；
// - `large`: 贴底全宽、顶双角 r=38 实底大工作表；
// - `card`: 桌面/iPad 居中卡片（r=32）；
// 统一内置 60×4pt 顶把手下拉关闭（`createDrawerDrag`）、44×44 玻璃关闭/确认键与叠层缩放栈。

import { Text, View, cleanup, effect, signal, windowSize } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import { createDrawerDrag } from "../../components/Drawer";
import { createPresence } from "../../lib/motionRuntime";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { globalSheetStack, sheetTransformForDepth } from "../../lib/sheetStack";
import { homeBarSlot } from "../../lib/systemBars";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";

let nextIosSheetId = 1;

export type Ios27SheetDetent = "medium" | "inspector" | "large";

export interface Ios27SheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly detent?: Ios27SheetDetent;
  readonly title?: string;
  readonly subtitle?: string;
  readonly desktopMaxWidth?: number;
  readonly desktopMaxHeight?: number;
  readonly showGrabber?: boolean;
  readonly grabberStyle?: ViewStyle;
  readonly popupStyle?: ViewStyle;
  readonly surfaceColor?: string;
  readonly backdropColor?: string;
  readonly closeOnBackdrop?: boolean;
  readonly primaryAction?: {
    readonly label: string;
    readonly icon?: "check" | "plus";
    readonly disabled?: boolean;
    readonly onPress: () => void;
  };
  readonly testID?: string;
  readonly onClose: () => void;
  readonly children?: JSX.Element;
}

export function IosSheet(props: Ios27SheetProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const sheetId = `ios27-sheet-${nextIosSheetId++}`;
  const stackVersion = signal(0);
  const detent = () => props.detent ?? "medium";
  const isInsetMobile = () => props.narrow && detent() !== "large";

  const unsub = globalSheetStack.subscribe(() => stackVersion.update((v) => v + 1));

  effect(() => {
    if (props.open) globalSheetStack.push(sheetId);
    else globalSheetStack.remove(sheetId);
  });

  cleanup(() => {
    globalSheetStack.remove(sheetId);
    unsub();
  });

  const drag = createDrawerDrag({ onDismiss: props.onClose });
  const presence = createPresence({
    open: () => props.open,
    kind: props.narrow ? "sheet" : "dialog",
    anchor: props.narrow ? "bottom" : "center",
  });

  const depth = () => {
    void stackVersion();
    return globalSheetStack.depthOf(sheetId);
  };
  const stackTx = () => sheetTransformForDepth(depth());
  const isStackedUnder = () => depth() > 0;

  const desktopW = () =>
    Math.min(props.desktopMaxWidth ?? 460, Math.max(300, windowSize().width - 48));
  const desktopMaxH = () =>
    Math.min(props.desktopMaxHeight ?? 680, Math.max(320, windowSize().height - 64));
  const narrowMaxH = () =>
    Math.max(280, Math.round(windowSize().height * (detent() === "large" ? 0.9 : 0.86)));

  const panelRadii = (): ViewStyle => {
    if (!props.narrow) {
      const r = isStackedUnder() ? stackTx().borderRadius : IOS27_METRICS.sheetCardRadius;
      return { borderRadius: r };
    }
    if (detent() === "large") {
      return {
        borderTopLeftRadius: IOS27_METRICS.sheetLargeTopRadius,
        borderTopRightRadius: IOS27_METRICS.sheetLargeTopRadius,
        borderBottomLeftRadius: 0,
        borderBottomRightRadius: 0,
      };
    }
    return { borderRadius: IOS27_METRICS.sheetMediumRadius };
  };

  const largeMobileStyle = (): ViewStyle =>
    props.narrow && detent() === "large"
      ? {
          overflow: "hidden",
          backgroundColor: props.surfaceColor ?? k().backgrounds.elevatedPrimary,
          boxShadow: c().sheetShadow,
        }
      : props.surfaceColor !== undefined
        ? { backgroundColor: props.surfaceColor }
        : {};

  return (
    <If when={presence.mounted()}>
      <View
        testID={props.testID ?? "ios27-sheet-root"}
        class="flex-col"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 50 + Math.max(0, globalSheetStack.size() - depth()),
          alignItems: "center",
          justifyContent: props.narrow ? "flex-end" : "center",
          paddingLeft: props.narrow ? (isInsetMobile() ? IOS27_METRICS.sheetInset : 0) : 24,
          paddingRight: props.narrow ? (isInsetMobile() ? IOS27_METRICS.sheetInset : 0) : 24,
          paddingTop: props.narrow ? 24 : 32,
          paddingBottom: props.narrow
            ? isInsetMobile()
              ? Math.max(IOS27_METRICS.sheetInset, homeBarSlot())
              : 0
            : 32,
        }}
      >
        <View
          testID={props.testID ? `${props.testID}-backdrop` : "ios27-sheet-backdrop"}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: props.backdropColor ?? k().materials.sheetOverlay,
            opacity: presence.scrimStyle().opacity,
          }}
          onPress={() => {
            if (props.closeOnBackdrop !== false && !isStackedUnder()) props.onClose();
          }}
        />

        <GlassSurface
          testID={props.testID ? `${props.testID}-panel` : "ios27-sheet-panel"}
          kind="sheet"
          lightGroup="modal"
          enabled={props.narrow ? detent() !== "large" : true}
          onLayout={drag.onLayout}
          class="flex-col"
          style={{
            width: props.narrow ? "100%" : desktopW(),
            maxHeight: props.narrow ? narrowMaxH() : desktopMaxH(),
            ...panelRadii(),
            ...largeMobileStyle(),
            paddingBottom: props.narrow && detent() === "large" ? homeBarSlot() : 0,
            ...props.popupStyle,
            ...presence.panelStyle(),
            ...(props.narrow ? drag.panelStyle() : {}),
            ...(isStackedUnder()
              ? { transform: [{ translateY: stackTx().translateY }, { scale: stackTx().scale }] }
              : {}),
          }}
        >
          <If when={props.narrow && props.showGrabber !== false}>
            <View
              {...drag.handlers}
              accessibilityLabel="向下拖动关闭"
              class="items-center justify-center"
              style={{ width: "100%", height: 22, flexShrink: 0 }}
            >
              <View
                style={
                  props.grabberStyle ?? {
                    width: IOS27_METRICS.sheetGrabberW,
                    height: IOS27_METRICS.sheetGrabberH,
                    borderRadius: IOS27_METRICS.sheetGrabberRadius,
                    backgroundColor: k().materials.grabber,
                  }
                }
              />
            </View>
          </If>

          <If when={props.title !== undefined}>
            <View
              class="flex-row items-center justify-between"
              style={{
                gap: 10,
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: props.narrow ? 2 : 16,
                paddingBottom: 10,
                flexShrink: 0,
              }}
            >
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  class="truncate"
                  style={{
                    color: c().label1,
                    fontSize: props.narrow ? 17 : 16,
                    lineHeight: 22,
                    fontWeight: "600",
                  }}
                >
                  {props.title ?? ""}
                </Text>
                <If when={(props.subtitle ?? "").length > 0}>
                  <Text class="truncate" style={{ color: c().label3, fontSize: 12 }}>
                    {props.subtitle ?? ""}
                  </Text>
                </If>
              </View>

              <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
                <If when={props.primaryAction !== undefined}>
                  <View
                    role="button"
                    hitSlop={5}
                    disabled={props.primaryAction?.disabled === true}
                    accessibilityLabel={props.primaryAction?.label}
                    accessibilityState={{ disabled: props.primaryAction?.disabled === true }}
                    focusVisibleStyle={focusRing()}
                    onPress={props.primaryAction?.disabled === true ? undefined : props.primaryAction?.onPress}
                    class="items-center justify-center"
                    style={{
                      height: 34, minWidth: 34, borderRadius: 17, backgroundColor: c().accent,
                      paddingLeft: props.primaryAction?.icon ? 0 : 12, paddingRight: props.primaryAction?.icon ? 0 : 12,
                      opacity: props.primaryAction?.disabled === true ? 0.5 : 1,
                      ...pressStyle("icon").transitionStyle,
                    }}
                    activeStyle={props.primaryAction?.disabled === true ? undefined : pressStyle("icon").activeStyle}
                  >
                    {props.primaryAction?.icon ? (
                      <Icon name={props.primaryAction.icon} size={16} color={c().accentContrast} />
                    ) : (
                      <Text style={{ color: c().accentContrast, fontSize: 14, fontWeight: "600" }}>
                        {props.primaryAction?.label ?? ""}
                      </Text>
                    )}
                  </View>
                </If>

                <View
                  role="button"
                  accessibilityLabel={`关闭${props.title ?? ""}`}
                  focusVisibleStyle={focusRing()}
                  hitSlop={6}
                  onPress={props.onClose}
                  class="items-center justify-center"
                  style={{
                    width: IOS27_METRICS.toolbarCloseBtn, height: IOS27_METRICS.toolbarCloseBtn,
                    borderRadius: IOS27_METRICS.toolbarCloseBtn / 2,
                    backgroundColor: k().fills.tertiary,
                    ...pressStyle("icon").transitionStyle,
                  }}
                  hoverStyle={{ backgroundColor: k().fills.secondary }}
                  activeStyle={pressStyle("icon").activeStyle}
                >
                  <Icon name="x" size={16} color={c().label1} />
                </View>
              </View>
            </View>
          </If>

          <View class="flex-col" style={{ flexShrink: 1, minHeight: 0 }}>
            {props.children}
          </View>

          <If when={isStackedUnder()}>
            <View
              style={{
                position: "absolute", left: 0, right: 0, top: 0, bottom: 0,
                backgroundColor: `rgba(16, 24, 40, ${stackTx().veilOpacity || 0.14})`,
                pointerEvents: "none",
              }}
            />
          </If>
        </GlassSurface>
      </View>
    </If>
  );
}
