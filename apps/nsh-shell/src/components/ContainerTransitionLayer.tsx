// 容器遮罩 / 托举容器过渡叠加层（与 `createContainerTransition()` 配套）。
//
// 视觉结构（全部在根视图坐标系中，层本身 `position: "fixed"` 且穿透指针，不拦截任何点击）：
// - 底层托举外框（`...-shell`）：从 A 的外框滑向 B 的外框，圆角与阴影同步形变；
//   初段底色不透明托住画面，后段底色溶解并与 B 的 `inOpacity` 互补，把真实 B 内容透出来。
// - 共享元素幽灵框（`...-shared`，仅 `shared` 模式非减弱动态效果时存在）：从源共享元素矩形
//   飞到目标共享元素矩形，终点与目标真实共享元素重合后整层卸载，交接零跳变。
//
// A / B 内容透明度由调用方绑定 `controller.outOpacity()` / `controller.inOpacity()`：
// - 条件挂载（commit 时切到 B）：B 根容器绑 `opacity: controller.inOpacity()` 即可；
// - 双挂交叉淡化：A 绑 `controller.outOpacity()`、B 绑 `controller.inOpacity()`。

import { View } from "nsh";
import type { JSX } from "nsh";
import type { ContainerTransitionController } from "../lib/containerMotionRuntime";

export interface ContainerTransitionLayerProps {
  readonly controller: ContainerTransitionController;
  /** `shared` 模式下共享元素幽灵框的内容（头像 / 图标 / 封面快照），铺满幽灵框即可。 */
  readonly sharedContent?: () => JSX.Element;
  readonly testID?: string;
}

export function ContainerTransitionLayer(props: ContainerTransitionLayerProps): JSX.Element {
  const rootId = () => props.testID ?? "container-transition";
  return (
    <If when={props.controller.active()}>
      <View
        testID={rootId()}
        accessible={false}
        accessibilityElementsHidden={true}
        importantForAccessibility="no-hide-descendants"
        style={{
          position: "fixed",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          zIndex: 30,
          pointerEvents: "none",
        }}
      >
        {(() => {
          const f = props.controller.frame();
          if (f.containerOpacity <= 0) return null;
          return (
            <View
              testID={`${rootId()}-shell`}
              style={{
                position: "absolute",
                left: f.rect.x,
                top: f.rect.y,
                width: f.rect.width,
                height: f.rect.height,
                borderRadius: f.radius,
                borderCurve: "continuous",
                backgroundColor: f.surfaceColor,
                opacity: f.containerOpacity,
                overflow: "hidden",
                pointerEvents: "none",
                boxShadow: [
                  {
                    x: 0,
                    y: f.shadowOffsetY,
                    blur: f.shadowBlur,
                    spread: 0,
                    color: `rgba(16,18,24,${f.shadowAlpha.toFixed(4)})`,
                  },
                ],
              }}
            />
          );
        })()}
        {props.sharedContent === undefined ? null : (
          (() => {
            const shared = props.controller.frame().shared;
            const renderContent = props.sharedContent;
            if (shared === null || renderContent === undefined) return null;
            return (
              <View
                testID={`${rootId()}-shared`}
                style={{
                  position: "absolute",
                  left: shared.rect.x,
                  top: shared.rect.y,
                  width: shared.rect.width,
                  height: shared.rect.height,
                  borderRadius: shared.radius,
                  overflow: "hidden",
                  pointerEvents: "none",
                }}
              >
                {renderContent()}
              </View>
            );
          })()
        )}
      </View>
    </If>
  );
}
