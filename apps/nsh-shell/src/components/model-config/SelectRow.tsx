// 下拉选择行：委托 Apple 跨端菜单 `IosMenu` 提供选项列表（对齐 AI-Bulter SelectDropdown 的视觉与提示）。
//
// 触发键显示当前选项文案并带下拉箭头；提示文案固定显示在下方，
// 选项里也可以带 hint（例如推理方言的说明）。

import { Text, View, effect, signal, windowSize } from "nsh";
import type { JSX, ViewRef } from "nsh";
import { Icon } from "../Icon";
import { measureMotionRect } from "../../lib/containerMotionRuntime";
import { resolveMenuAnchor } from "../../lib/menuAnchor";
import { focusRing, palette } from "../../theme";
import { IosMenu } from "../../ui/ios27";

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
}

export interface SelectRowProps {
  readonly label: string;
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (value: string) => void;
  readonly hint?: string;
  readonly narrow?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

export function SelectRow(props: SelectRowProps): JSX.Element {
  const c = () => palette();
  const open = signal(false);
  const anchor = signal<ReturnType<typeof resolveMenuAnchor> | null>(null);
  let triggerRef: ViewRef | undefined;
  const menuWidth = () => Math.min(props.narrow === true ? 280 : 300, Math.max(200, windowSize().width - 32));
  const selected = () =>
    props.options.find((option) => option.value === props.value) ?? props.options[0];

  effect(() => {
    if (!open()) return;
    anchor.set(null);
    const target = triggerRef;
    if (target === undefined) return;
    void measureMotionRect(target).then((rect) => {
      if (rect === null || !open()) return;
      const size = windowSize();
      anchor.set(
        resolveMenuAnchor(rect, {
          viewportWidth: size.width,
          viewportHeight: size.height,
          menuWidth: menuWidth(),
          estimatedHeight: Math.min(420, 48 + props.options.length * 44),
          align: "start",
        }),
      );
    });
  });

  return (
    <View class="flex-col" style={{ gap: 6 }}>
      <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>{props.label}</Text>
      <View
        ref={(node: ViewRef | null) => {
          triggerRef = node ?? undefined;
        }}
      >
        <View
          testID={props.testID}
          role="button"
          accessibilityLabel={props.accessibilityLabel ?? props.label}
          accessibilityState={{ expanded: open() }}
          focusVisibleStyle={focusRing()}
          onPress={() => open.set(!open())}
          class="flex-row items-center"
          style={{
            minHeight: 44,
            paddingLeft: 12,
            paddingRight: 10,
            gap: 8,
            borderRadius: 11,
            backgroundColor: c().fill3,
          }}
          hoverStyle={{ backgroundColor: c().fill4 }}
          activeStyle={{ transform: [{ scale: 0.99 }] }}
        >
          <Text
            class="truncate"
            style={{ flex: 1, minWidth: 0, color: c().label1, fontSize: 14, fontWeight: "500" }}
          >
            {selected()?.label ?? ""}
          </Text>
          <Icon name="chevD" size={15} color={c().label3} />
        </View>
      </View>
      <If when={(props.hint ?? "").length > 0}>
        <Text style={{ color: c().label3, fontSize: 11.5, lineHeight: 16 }}>
          {props.hint ?? ""}
        </Text>
      </If>

      <IosMenu
        testID={props.testID ? `${props.testID}-menu` : "model-select-menu"}
        fixed
        open={open() && anchor() !== null}
        density={props.narrow === true ? "phone" : "desktop"}
        width={menuWidth()}
        anchorStyle={anchor() ?? undefined}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        onClose={() => open.set(false)}
        sections={[
          {
            items: props.options.map((option) => ({
              id: option.value,
              label: option.label,
              subtitle: option.hint,
              selected: option.value === props.value,
              onPress: () => {
                open.set(false);
                props.onChange(option.value);
              },
            })),
          },
        ]}
      />
    </View>
  );
}
