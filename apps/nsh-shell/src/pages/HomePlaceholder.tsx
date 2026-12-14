// 主页（占位）：底栏右侧那颗常驻圆键的落点。
//
// 这一版只占导航位，不放业务：用户要求「先用主页占位符作为导航」。
// 页面自己说明这件事，而不是画一张空卡片让人以为数据没加载出来——
// 空态与占位是两回事，占位必须承认自己是占位。

import { Text, View } from "nsh";
import { Icon } from "../components/Icon";
import { METRICS, palette } from "../theme";

export interface HomePlaceholderProps {
  readonly narrow?: boolean;
}

export function HomePlaceholder(props: HomePlaceholderProps) {
  const c = () => palette();

  return (
    // 左右边距由壳的内容列给（对齐线在壳里）：这里再加一层就会和外面叠成两层。
    <View class="flex-col" style={{ paddingTop: 8, paddingBottom: 24, gap: 12 }}>
      <View
        class="flex-col"
        style={{
          alignItems: "center",
          gap: 10,
          paddingTop: props.narrow === true ? 32 : 40,
          paddingBottom: props.narrow === true ? 32 : 40,
          paddingLeft: METRICS.cardPadNarrow,
          paddingRight: METRICS.cardPadNarrow,
          borderRadius: METRICS.tabMainRadius,
          backgroundColor: c().fill2,
          boxShadow: `0 0 0 0.5px ${c().separator}`,
        }}
      >
        <View
          class="items-center justify-center"
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: c().fill3,
          }}
        >
          <Icon name="home" size={22} color={c().label2} />
        </View>
        <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>主页</Text>
        <Text style={{ color: c().label2, fontSize: 13, textAlign: "center" }}>
          占位页：导航位置先留在这里，内容还没做。
        </Text>
      </View>
    </View>
  );
}
