// 课表浮层里的统一开关：44×26 胶囊 + 22pt 滑块。
//
// `nsh/base` 的 `Switch` 无默认外观，必须由应用显式给样式。
// 从 `login.tsx` 拆出，登录表单与已绑定账号视图共用。

import { Switch } from "nsh/base";
import { palette } from "../../../theme";

export function TimetableSwitch(props: {
  readonly checked: () => boolean;
  readonly accessibilityLabel: string;
  readonly onChange: (checked: boolean) => void;
}) {
  const c = () => palette();
  return (
    <Switch
      checked={props.checked()}
      accessibilityLabel={props.accessibilityLabel}
      onChange={({ checked }) => props.onChange(checked)}
      style={{
        width: 44,
        height: 26,
        padding: 2,
        borderRadius: 13,
        backgroundColor: c().fill5,
        flexShrink: 0,
      }}
      checkedStyle={{ backgroundColor: c().accent }}
      thumbStyle={{
        width: 22,
        height: 22,
        borderRadius: 11,
        backgroundColor: "#ffffff",
        transform: props.checked() ? "translateX(18px)" : "translateX(0px)",
      }}
    />
  );
}
