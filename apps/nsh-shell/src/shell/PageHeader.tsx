// 页内标题（内容区顶部的大标题 + 说明）——与标题栏是两件事。
//
// 标题栏（`TitleBar`）属于壳：写页面名字与按钮，位置固定，二级页还带返回键。
// 这里是内容区的第一块：给「我的与设置」这类需要在内容里再强调一次名字、或带一句
// 状态的页面一个统一抬头。以前每个页面各写一段 Text + flex 行，字号 / 颜色 / 间距
// 都不一样（设置页 22/20px、AI 控制中心 19/16px），改一处改不全。
//
// 规范见 docs/design/shell-ui-spec.md §2.6。

import { Text, View } from "nsh";
import { palette } from "../theme";

export interface PageHeaderProps {
  readonly title: string;
  /** 标题右侧（窄屏换行到下方）的一句状态说明。 */
  readonly note?: string;
  readonly narrow: boolean;
}

export function PageHeader(props: PageHeaderProps) {
  const c = () => palette();
  return (
    <View
      class={props.narrow ? "flex-col items-start" : "flex-row items-baseline justify-between"}
      style={{ gap: props.narrow ? 2 : 8, flexWrap: props.narrow ? "nowrap" : "wrap" }}
    >
      <Text
        style={{
          color: c().label1,
          fontSize: props.narrow ? 22 : 20,
          fontWeight: props.narrow ? 700 : 600,
          letterSpacing: 0.2,
        }}
      >
        {props.title}
      </Text>
      {props.note ? <Text style={{ color: c().label2, fontSize: 11 }}>{props.note}</Text> : null}
    </View>
  );
}
