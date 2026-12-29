// 助手消息 Markdown 渲染（1:1 复刻 AI-Bulter `ui/primitives/markdown_content.tsx`）。
//
// AI-Bulter 用 react-markdown + remark-gfm + remark-math + rehype-katex；
// NSH 内置的 `TextView` 原生支持 CommonMark/GFM（表格、任务列表、脚注、alerts）、
// 公式、代码块高亮与流式增量重排（`streaming: true` + `streamingCaret`），
// 因此这里直接交给 `TextView`，不再自写解析器。

import { Text, View } from "nsh";
import type { JSX, TextStyle } from "nsh";
import { TextView } from "nsh/base";
import { palette } from "../../theme";

export interface MarkdownContentProps {
  readonly content: string;
  /** 流式生成中：节流合并解析 + 尾块光标。 */
  readonly isStreaming?: boolean;
  readonly style?: TextStyle;
  readonly testID?: string;
}

export function MarkdownContent(props: MarkdownContentProps): JSX.Element {
  const c = () => palette();
  const style = (): TextStyle => ({
    color: c().label1,
    fontSize: 15,
    lineHeight: 25.5,
    ...props.style,
  });

  return (
    <View style={{ flexShrink: 0 }}>
      <TextView
        testID={props.testID ?? "markdown-content"}
        markdown={props.content}
        options={{ streaming: props.isStreaming === true, preserveLineBreaks: true }}
        streamingCaret={
          props.isStreaming === true ? (
            <View
              style={{
                width: 7,
                height: 16,
                borderRadius: 2,
                backgroundColor: c().accent,
                marginLeft: 3,
              }}
            />
          ) : undefined
        }
        selectable
        style={style()}
      />
    </View>
  );
}

/** 纯文本（用户气泡 / 系统消息）保留换行与断字。 */
export function PlainMessageText(props: {
  readonly text: string;
  readonly color: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly selectable?: boolean;
}): JSX.Element {
  return (
    <Text
      style={{
        color: props.color,
        fontSize: props.fontSize ?? 15,
        lineHeight: props.lineHeight ?? 23,
      }}
    >
      {props.text}
    </Text>
  );
}
