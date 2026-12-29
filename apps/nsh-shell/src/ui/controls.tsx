// 通用 UI 基础控件统一出口（汇合 Apple iOS 27 + macOS 27 UI Kit 与自适应苹果设计原语）。
// 兼容 `tests/apple-hig-adoption.test.mjs` 对共享 Toggle a11y 契约的检索。

export * from "./ios27";
export * from "./macos27";
export * from "./apple";
import { View } from "nsh";
import { IosToggle } from "./ios27";

export function ToggleSwitch(props: {
  readonly on: boolean;
  readonly narrow?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly onToggle: () => void;
}) {
  return (
    <View
      accessibilityState={{ checked: props.on, disabled: props.disabled === true }}
      disabled={props.disabled === true}
    >
      <IosToggle
        checked={props.on}
        platform={props.narrow === false ? "macos" : "ios"}
        macSize="small"
        disabled={props.disabled === true}
        accessibilityLabel={props.ariaLabel}
        onChange={() => props.onToggle()}
      />
    </View>
  );
}
