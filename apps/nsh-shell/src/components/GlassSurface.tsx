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

import { Shader, View, cleanup, colorScheme } from "nsh";
import type { JSX, PressEvent, ViewProps, ViewRef, ViewStyle } from "nsh";
import { glass, glassRefraction, type GlassOptions } from "../lib/glassRuntime";
import { glassCaptureActive } from "../lib/glassCapture";
import type { LiquidGlassTintMode, LiquidGlassVariant } from "../lib/glassKimi";
import {
  createLightReceiver,
  emitLightPulse,
  lightStateToUniforms,
  releasePointerLight,
  startPointerLight,
} from "../lib/lightFieldRuntime";
import type { LightGroup } from "../lib/lightField";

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
  /** 主体染色（来源色 / 强调色）：替换中性白 / 深灰基底，透明度仍跟随 kind 的 tintAlpha。 */
  readonly tint?: string | null;
  /** 可选覆盖 AI-Bulter 液态玻璃预设（surface / capsule / card / bar）。 */
  readonly variant?: LiquidGlassVariant;
  /** 可选覆盖着色模式（subtle / gradient / uniform）。 */
  readonly tintMode?: LiquidGlassTintMode;
  /** 可选覆盖着色不透明度（0..1）。 */
  readonly tintAlpha?: number;
  /** 可选覆盖高斯模糊半径（px）。 */
  readonly blurRadius?: number;
  /** 可选覆盖浅色顶部 22px 重力柔光光泽。 */
  readonly gravitySheen?: boolean;
  /**
   * 外壳玻璃面（工具栏键 / 底部浮条 / AI 输入条 / Tab Bar / 主屏键 / 任务浮条）：
   * 在 Android 窄屏上由整条外壳的透明采图 provider 一次拍好背景再分发，
   * 不让 Java 为这个面单独拍一张（`docs/performance.md` §17）。观感不变。
   */
  readonly sharedBackdrop?: boolean;
  /** 共享采图分组名：整屏浮层传独立组名，与外壳 provider 隔离。 */
  readonly captureGroup?: string;
  /** 覆盖折射圆角（默认读 `style.borderRadius`）。 */
  readonly radius?: number;
  /** 点光源分组：浮层/模态用 `"modal"`，防止主界面光斑穿透遮罩。 */
  readonly lightGroup?: LightGroup;
  /** 是否在按压时向全局点光源场发射光斑（圆键 / 胶囊按钮设为 true）。 */
  readonly emitLight?: boolean;
  /** 点光源发射强度（默认 0.85）。 */
  readonly lightIntensity?: number;
  /** 点光源边框照亮半径（默认 220，圆键常用 180）。 */
  readonly lightRimRadius?: number;
  /** 拿到外壳 `<View>` 的 ref（工具栏等需要测量被点键矩形的场景）。 */
  readonly nodeRef?: (node: ViewRef | undefined) => void;
  readonly children?: JSX.Element;
}

function radiusOf(style: ViewStyle | undefined, override: number | undefined): number {
  if (override !== undefined) return Math.max(0, override);
  const value = style?.borderRadius;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function GlassSurface(props: GlassSurfaceProps): JSX.Element {
  const active = () => props.enabled !== false;
  const group = (): LightGroup => props.lightGroup ?? "global";
  const receiver = createLightReceiver(undefined, group());
  let viewRef: ViewRef | undefined;
  let activeLightId: number | null = null;
  cleanup(() => {
    releasePointerLight(activeLightId);
    activeLightId = null;
    receiver.dispose();
  });

  const syncReceiverRect = (): void => {
    const node = viewRef;
    if (node === undefined) return;
    void node.measure().then((m) => {
      if (m === null) return;
      receiver.updateRect(
        {
          left: m.pagePosition.x,
          top: m.pagePosition.y,
          width: m.bounds.size.width,
          height: m.bounds.size.height,
        },
        group(),
      );
    }).catch(() => {});
  };

  const handleLayout: NonNullable<ViewProps["onLayout"]> = (event) => {
    props.onLayout?.(event);
    syncReceiverRect();
  };

  const handlePressDown = (event: PressEvent): void => {
    if (!props.emitLight) return;
    syncReceiverRect();
    releasePointerLight(activeLightId);
    activeLightId = startPointerLight({
      x: event.pagePosition.x,
      y: event.pagePosition.y,
      intensity: props.lightIntensity ?? 0.85,
      rimRadius: props.lightRimRadius ?? 220,
      group: group(),
      sourceId: receiver.id,
    });
  };

  const handlePressUp = (event: PressEvent): void => {
    if (activeLightId !== null) {
      releasePointerLight(activeLightId);
      activeLightId = null;
    }
    if (!props.emitLight) return;
    emitLightPulse({
      x: event.pagePosition.x,
      y: event.pagePosition.y,
      intensity: (props.lightIntensity ?? 0.85) * 0.9,
      rimRadius: props.lightRimRadius ?? 220,
      group: group(),
      sourceId: receiver.id,
    });
  };

  const opts = (): GlassOptions => ({
    radius: props.blurRadius,
    pressed: props.pressed === true,
    tint: props.tint ?? null,
    variant: props.variant,
    tintMode: props.tintMode,
    tintAlpha: props.tintAlpha,
    gravitySheen: props.gravitySheen,
    sharedBackdrop: props.sharedBackdrop === true && glassCaptureActive(),
    captureGroup: props.captureGroup,
  });
  const currentRadius = () => radiusOf(props.style, props.radius);
  const refraction = () => (active() ? glassRefraction(props.kind, currentRadius(), opts()) : null);
  const mergedUniforms = (base: Readonly<Record<string, number | string | readonly number[]>>) => {
    const light = receiver.state();
    if (!light.active) return base;
    const isDark = colorScheme() === "dark";
    return {
      ...base,
      ...lightStateToUniforms(light, isDark),
    };
  };
  const containerStyle = (): ViewStyle => {
    if (!active()) return props.style ?? {};
    if (refraction() !== null) {
      return { ...props.style, backgroundColor: "transparent", boxShadow: undefined };
    }
    return { ...props.style, ...glass(props.kind, opts()) };
  };

  return (
    <View
      ref={(el: ViewRef | undefined) => {
        viewRef = el;
        props.nodeRef?.(el);
      }}
      class={props.class}
      role={props.role}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      onPressDown={props.emitLight ? handlePressDown : undefined}
      onPressUp={props.emitLight ? handlePressUp : undefined}
      onLayout={handleLayout}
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
            uniforms={mergedUniforms(plan().uniforms)}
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
