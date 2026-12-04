// NSH 绑定待 M0 验证后接入。
// 本文件只渲染工具栏与搜索结果高亮：不 import 任何 NSH 模块，不含业务规则或数据访问。

export interface HighlightSegment {
  readonly text: string;
  readonly hit: boolean;
}

/**
 * 历史记录搜索的关键词高亮：只标记第一处匹配（与原型一致）。
 * 返回分段文本，由渲染层决定用什么标记包裹；不做 HTML 转义。
 */
export function splitHighlight(text: string, needle: string): readonly HighlightSegment[] {
  if (!needle) return [{ text, hit: false }];
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return [{ text, hit: false }];
  return [
    { text: text.slice(0, at), hit: false },
    { text: text.slice(at, at + needle.length), hit: true },
    { text: text.slice(at + needle.length), hit: false },
  ].filter((segment) => segment.text !== "");
}
