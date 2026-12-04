// 演示标签的占位页：只为验证 Tab Bar 容量与收纳而存在，不对应任何真实视图。

import { Text, View } from "nsh";
import { palette } from "../theme";

export interface DemoPlaceholderProps {
  readonly label: string;
  readonly narrow?: boolean;
}

export function DemoPlaceholderPage(props: DemoPlaceholderProps) {
  const c = () => palette();
  return (
    <View
      class="items-center justify-center"
      style={{
        paddingTop: 48,
        paddingBottom: 48,
        paddingLeft: 12,
        paddingRight: 12,
      }}
    >
      <Text style={{ color: c().label2, fontSize: props.narrow ? 13 : 12, textAlign: "center" }}>
        {`演示标签「${props.label}」：插件标签占位，用来验证 Tab Bar 容量与收纳。`}
      </Text>
    </View>
  );
}
