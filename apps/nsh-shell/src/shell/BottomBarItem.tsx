// 底栏内部子件的增删动效容器（周次步进器、翻页键、「今天」键等）。
//
// 为什么不用 `{visible ? <Key/> : null}`：三元式在 `visible` 翻 false 的同一帧卸载子树，
// 移除动画没有载体；翻 true 时也瞬间挤占布局、闪出内容。
// 这里常驻组件实例，内部按 `presence.mounted()` 挂载外层槽位，并把透明度 / 轻位移 / 轻缩放
// 绑在单进度 `AnimatedValue` 上：首次挂载直接落终值，后续添加播进场、移除先播退场再卸载、
// 中途反向从当前进度收回，退场期间 `pointerEvents` 为 `none`。

import { View } from "nsh";
import type { JSX } from "nsh";
import { createBottomBarPresence } from "./bottomBarRuntime.ts";

export interface BottomBarItemProps {
  readonly visible: boolean;
  readonly children?: JSX.Element;
  readonly testID?: string;
  /** 退场收完并卸载后触发（可选，默认无）。 */
  readonly onExited?: () => void;
}

export function BottomBarItem(props: BottomBarItemProps): JSX.Element {
  const presence = createBottomBarPresence({
    open: () => props.visible,
    variant: "item",
    onExited: () => props.onExited?.(),
  });

  return (
    <If when={presence.mounted()}>
      {/* disabled 沿祖先链禁用所有子件点击，不受子件内部 pointerEvents:"auto" 覆盖影响；
          退场中的子件只播动画、不响应交互，收完后卸载即恢复。 */}
      <View
        testID={props.testID}
        disabled={presence.closing()}
        style={[{ flexShrink: 0 }, presence.panelStyle()]}
      >
        {props.children}
      </View>
    </If>
  );
}
