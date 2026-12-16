// 图标：NSH 没有 SVG 组件，路径数据用 Canvas + Path2D 绘制（框架文档推荐的写法）。
// Path2D 在模块作用域只建一次，避免每次渲染重新解析路径。

import { Canvas, Path2D } from "nsh";
import { ICONS } from "../icons";
import type { IconName } from "../icons";

const PATHS = Object.fromEntries(
  Object.entries(ICONS).map(([name, d]) => [name, new Path2D(d)]),
) as Record<IconName, Path2D>;

export interface IconProps {
  readonly name: IconName;
  readonly size?: number;
  readonly color: string;
  /** 24 点网格上的描边宽度；「更多」的三个点要加粗才看得清 */
  readonly strokeWidth?: number;
}

// 图标是装饰：语义由外层控件的 `accessibilityLabel` 播报，画布本身对无障碍树隐藏
// （HIG《Adopting Liquid Glass》§ Menus and toolbars：图标不要单独读出）。
export function Icon(props: IconProps) {
  const size = props.size ?? 16;
  return (
    <Canvas
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, flexShrink: 0 }}
      draw={(cx) => {
        cx.scale(size / 24, size / 24);
        cx.lineWidth = props.strokeWidth ?? 1.7;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        cx.strokeStyle = props.color;
        cx.stroke(PATHS[props.name]);
      }}
    />
  );
}
