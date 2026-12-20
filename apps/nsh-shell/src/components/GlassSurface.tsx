// 玻璃面的统一渲染组件：模糊层（`backdropFilter`）与折射层（`<Shader>`）。
//
// ## 渲染结构
//
// 外层始终是同一个 `<View>`，`children` 永远挂载其内、不随档位或 `enabled` 切换而卸载
// （保证 `<Input>` 焦点与 `<Scroll>` 滚动位置不丢）。高档且支持折射时，在首个子位置插入
// 一层**空的、绝对定位的 `<Shader>`**，仅读取 `sample_backdrop(uv)` 并配合 `renderScale`：
// 1. 跳过子节点离屏渲染与 GPU→CPU 回读，保留原生文字清晰度与命中测试；
// 2. 向内折射 + UV 夹紧免去 `maxSampleOffset` 扩框，减少 2×–4.4× 截屏/着色像素；
// 3. `<Shader>`（Fill 角色）在 Android 上解锁零拷贝 `TextureView` 呈现，在 Windows 上走
//    `ID2D1ImageBrush` 直接圆角填充（零 `PushLayer` 中间靶面）。
//
// 阴影挂在 `<Shader>` 自身上而非外层 `<View>`：渲染器先 `take_backdrop` 再画该节点
// 的 `boxShadow`，最后画着色器位图，因此外投影不会被折射采样进去，也不会被 `clipPath` 裁掉。

import { Shader, View } from "nsh";
import type { JSX, ViewProps, ViewStyle } from "nsh";
import { glass, glassRefraction, type GlassOptions } from "../lib/glassRuntime";
import { glassCaptureActive } from "../lib/glassCapture";

export interface GlassSurfaceProps
  extends Pick<
    ViewProps,
    | "class"
    | "role"
    | "onPress"
    | "onLongPress"
    | "onLayout"
    | "hoverStyle"
    | "activeStyle"
    | "focusWithinStyle"
    | "focusVisibleStyle"
    | "disabled"
    | "tooltip"
    | "accessibilityState"
    | "accessibilityHint"
    | "testID"
    | "accessibilityLabel"
  > {
  /** 表面类型：影响投影强弱、默认模糊半径与折射强度。 */
  readonly kind: "key" | "bar" | "panel" | "sheet" | "pill";
  /** 为 `false` 时退化为普通 `<View>`（原样使用 `style`），用于窄/宽屏切换时保持子树不卸载。 */
  readonly enabled?: boolean;
  /** 该表面的度量。圆角写在这里，折射层读取同一个值。 */
  readonly style?: ViewStyle;
  readonly pressed?: boolean;
  readonly tint?: string | null;
  /**
   * 外壳玻璃面（工具栏键 / 底部浮条 / AI 输入条 / Tab Bar / 主屏键 / 任务浮条）：
   * 在 Android 窄屏上由整条外壳的透明采图 provider 一次拍好背景再分发，
   * 不让 Java 为这个面单独拍一张（`docs/performance.md` §17）。观感不变。
   */
  readonly sharedBackdrop?: boolean;
  /** 覆盖折射圆角（默认读 `style.borderRadius`）。 */
  readonly radius?: number;
  readonly children?: JSX.Element;
}

function radiusOf(style: ViewStyle | undefined, override: number | undefined): number {
  if (override !== undefined) return Math.max(0, override);
  const value = style?.borderRadius;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function GlassSurface(props: GlassSurfaceProps): JSX.Element {
  const active = () => props.enabled !== false;
  const opts = (): GlassOptions => ({
    pressed: props.pressed === true,
    tint: props.tint ?? null,
    sharedBackdrop: props.sharedBackdrop === true && glassCaptureActive(),
  });
  const currentRadius = () => radiusOf(props.style, props.radius);
  const refraction = () => (active() ? glassRefraction(props.kind, currentRadius(), opts()) : null);
  const containerStyle = (): ViewStyle => {
    if (!active()) return props.style ?? {};
    if (refraction() !== null) {
      return { ...props.style, backgroundColor: "transparent", boxShadow: undefined };
    }
    return { ...glass(props.kind, opts()), ...props.style };
  };

  return (
    <View
      class={props.class}
      role={props.role}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      onLayout={props.onLayout}
      hoverStyle={props.hoverStyle}
      activeStyle={props.activeStyle}
      focusWithinStyle={props.focusWithinStyle}
      focusVisibleStyle={props.focusVisibleStyle}
      disabled={props.disabled}
      tooltip={props.tooltip}
      accessibilityState={props.accessibilityState}
      accessibilityHint={props.accessibilityHint}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      style={containerStyle()}
    >
      <If when={refraction()}>
        {(plan) => (
          // 真高斯层：`sample_backdrop` 取的是「本节点绘制前窗口上的像素」，
          // 所以先铺一层只做 `backdropFilter` 的兄弟节点，着色器采到的就是**已经模糊好**
          // 的背景，只需再做折射位移。平台没有 `backdropFilter` 时这一层不存在，
          // 着色器退回自撒 32 点采样盘。
          <If when={plan().blurFilter}>
            {(filter) => (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  right: 0,
                  bottom: 0,
                  borderRadius: currentRadius(),
                  backgroundColor: "transparent",
                  backdropFilter: filter(),
                  pointerEvents: "none",
                }}
              />
            )}
          </If>
        )}
      </If>
      <If when={refraction()}>
        {(plan) => (
          <Shader
            source={plan().source}
            uniforms={plan().uniforms}
            renderScale={plan().renderScale}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              borderRadius: currentRadius(),
              backgroundColor: plan().frame.backgroundColor,
              boxShadow: plan().frame.boxShadow,
              pointerEvents: "none",
            }}
          />
        )}
      </If>
      {props.children ?? null}
    </View>
  );
}
