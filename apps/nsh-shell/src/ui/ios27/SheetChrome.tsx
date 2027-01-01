// Apple iOS 27 / macOS 27 Sheet 外壳的共享镀铬件：顶部抓手、标题栏、返回 / 主操作 / 关闭键。
// 从 `Sheet.tsx` 拆出以保持 UI 基座单文件 ≤ 300 行的模块化预算。

import { Text, View } from "nsh";
import type { JSX, TouchProps, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import { MACOS27_CONTROL_SIZES, MACOS27_TYPE } from "../macos27/metrics.ts";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";

export interface SheetLeadingAction {
  readonly label: string;
  readonly testID?: string;
  readonly onPress: () => void;
}

export interface SheetPrimaryAction {
  readonly label: string;
  readonly icon?: "check" | "plus";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

export function SheetGrabber(props: {
  readonly handlers: TouchProps;
  readonly testID?: string;
  readonly style?: ViewStyle;
}): JSX.Element {
  const k = () => ios27();
  return (
    <View
      {...props.handlers}
      testID={props.testID}
      accessibilityLabel="向下拖动关闭"
      class="items-center justify-center"
      style={{ width: "100%", height: 22, flexShrink: 0 }}
    >
      <View
        style={
          props.style ?? {
            width: IOS27_METRICS.sheetGrabberW,
            height: IOS27_METRICS.sheetGrabberH,
            borderRadius: IOS27_METRICS.sheetGrabberRadius,
            backgroundColor: k().materials.grabber,
          }
        }
      />
    </View>
  );
}

export interface SheetHeaderProps {
  readonly isMac: boolean;
  readonly narrow: boolean;
  readonly title?: string;
  readonly subtitle?: string;
  readonly leadingAction?: SheetLeadingAction;
  readonly headerTrailing?: JSX.Element;
  readonly primaryAction?: SheetPrimaryAction;
  readonly closeTestID?: string;
  readonly closeLabel?: string;
  readonly onClose: () => void;
}

export function SheetHeader(props: SheetHeaderProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const isMac = () => props.isMac;
  const controlH = () => (isMac() ? MACOS27_CONTROL_SIZES.regular.height : IOS27_METRICS.toolbarCloseBtn);
  const controlRadius = () =>
    isMac() ? MACOS27_CONTROL_SIZES.regular.buttonRadius : controlH() / 2;
  const iconSize = () => (isMac() ? 13 : 16);

  return (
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
      <If when={props.leadingAction !== undefined}>
        <View
          testID={props.leadingAction?.testID}
          role="button"
          accessibilityLabel={props.leadingAction?.label ?? "返回"}
          focusVisibleStyle={focusRing()}
          hitSlop={6}
          onPress={props.leadingAction?.onPress}
          class="items-center justify-center"
          style={{
            width: controlH(),
            height: controlH(),
            borderRadius: controlRadius(),
            backgroundColor: k().fills.tertiary,
            flexShrink: 0,
            ...pressStyle("icon").transitionStyle,
          }}
          hoverStyle={{ backgroundColor: k().fills.secondary }}
          activeStyle={pressStyle("icon").activeStyle}
        >
          <Icon name="chevL" size={iconSize()} color={c().label1} />
        </View>
      </If>

      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <If when={props.title !== undefined}>
          <Text
            class="truncate"
            style={
              isMac()
                ? { color: c().label1, ...MACOS27_TYPE.title3Emphasized }
                : { color: c().label1, fontSize: 17, lineHeight: 22, fontWeight: "600" }
            }
          >
            {props.title ?? ""}
          </Text>
        </If>
        <If when={(props.subtitle ?? "").length > 0}>
          <Text
            class="truncate"
            style={
              isMac()
                ? { color: c().label2, ...MACOS27_TYPE.subheadline }
                : { color: c().label3, fontSize: 12 }
            }
          >
            {props.subtitle ?? ""}
          </Text>
        </If>
      </View>

      <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
        {props.headerTrailing ?? null}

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
              height: controlH(),
              minWidth: controlH(),
              borderRadius: controlRadius(),
              backgroundColor: c().accent,
              paddingLeft: props.primaryAction?.icon ? 0 : isMac() ? 10 : 12,
              paddingRight: props.primaryAction?.icon ? 0 : isMac() ? 10 : 12,
              opacity: props.primaryAction?.disabled === true ? 0.5 : 1,
              ...pressStyle("icon").transitionStyle,
            }}
            activeStyle={props.primaryAction?.disabled === true ? undefined : pressStyle("icon").activeStyle}
          >
            {props.primaryAction?.icon ? (
              <Icon name={props.primaryAction.icon} size={iconSize()} color={c().accentContrast} />
            ) : (
              <Text
                style={{
                  color: c().accentContrast,
                  fontSize: isMac() ? MACOS27_TYPE.bodyEmphasized.fontSize : 14,
                  fontWeight: "600",
                }}
              >
                {props.primaryAction?.label ?? ""}
              </Text>
            )}
          </View>
        </If>

        <View
          testID={props.closeTestID}
          role="button"
          accessibilityLabel={props.closeLabel ?? `关闭${props.title ?? ""}`}
          focusVisibleStyle={focusRing()}
          hitSlop={6}
          onPress={props.onClose}
          class="items-center justify-center"
          style={{
            width: controlH(),
            height: controlH(),
            borderRadius: controlRadius(),
            backgroundColor: k().fills.tertiary,
            ...pressStyle("icon").transitionStyle,
          }}
          hoverStyle={{ backgroundColor: k().fills.secondary }}
          activeStyle={pressStyle("icon").activeStyle}
        >
          <Icon name="x" size={iconSize()} color={c().label1} />
        </View>
      </View>
    </View>
  );
}

export interface SheetFooterProps {
  readonly narrow?: boolean;
  readonly gap?: number;
  readonly paddingX?: number;
  readonly paddingTop?: number;
  readonly paddingBottom?: number;
  readonly children?: JSX.Element;
}

/**
 * 统一的 Sheet 底栏：透明底（跟随面板材质）+ 顶部发丝分隔线 + 规范内边距。
 * 不再由页面自己铺 `panelBg` 全宽实底（会盖住圆角 / 溢出容器）。
 */
export function SheetFooter(props: SheetFooterProps): JSX.Element {
  const c = () => palette();
  const px = () => props.paddingX ?? 16;
  return (
    <View
      class="flex-col"
      style={{
        flexShrink: 0,
        gap: props.gap ?? 8,
        paddingLeft: px(),
        paddingRight: px(),
        paddingTop: props.paddingTop ?? 10,
        paddingBottom: props.paddingBottom ?? (props.narrow ? 12 : 16),
        borderTopWidth: 0.5,
        borderTopColor: c().separator,
      }}
    >
      {props.children}
    </View>
  );
}
