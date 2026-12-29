// 标题栏（含标题按钮区）——壳的四个统一控件之一。
//
// 宽屏是 52px 的标题条（左键 / 标题 / 右键），窄屏是浮在内容之上的胶囊行。
// 具体排版交给 `components/Toolbar`（它本来就按窄 / 宽两套几何画），这一层只做
// 「这一页要不要标题栏」的决定：番茄钟沉浸页不画（`chrome.titleBar === false`），
// 其余页面一律走同一条标题栏，页面不再自绘标题。

import { Toolbar } from "../components/Toolbar";
import type { ToolbarView } from "../view";
import type { MotionRect } from "../ui/containerMotionTokens";

export interface TitleBarProps {
  readonly view: ToolbarView;
  readonly availableWidth: number;
  readonly narrow: boolean;
  /** 这一页不画标题栏（沉浸式整页排版）。 */
  readonly hidden: boolean;
  /** 窄屏大标题模式下行内居中标题的渐显透明度（0..1）。 */
  readonly inlineTitleOpacity?: number;
  readonly onAction: (id: string, origin?: MotionRect | null) => void;
  readonly onSegment: (id: string) => void;
  readonly onSearchChange: (value: string) => void;
}

export function TitleBar(props: TitleBarProps) {
  return (
    <If when={!props.hidden}>
      <Toolbar
        view={props.view}
        availableWidth={props.availableWidth}
        narrow={props.narrow}
        inlineTitleOpacity={props.inlineTitleOpacity}
        onAction={props.onAction}
        onSegment={props.onSegment}
        onSearchChange={props.onSearchChange}
      />
    </If>
  );
}
