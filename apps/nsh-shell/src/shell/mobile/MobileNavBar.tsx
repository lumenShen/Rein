// Apple iOS 27 手机端顶部导航栏（1:1 对照 `Apple iOS 27 UI Kit.sketch` · `Toolbars`）。
//
// - 标准高度 54pt 悬浮导航栏（距安全区顶 6pt 留白，键高 44pt）；
// - 独立动作键 44×44 液态玻璃圆键，连续 2–3 颗中性动作键自动合成为 `Horizontal Group` 胶囊；
// - 主操作（`variant === "primary"`）使用 iOS 27 蓝色染色液态玻璃 Prominent 圆键 + 白色符号；
// - 返回键采用 iOS 27 44pt 液态玻璃胶囊（窄屏空间紧张时自动收成 44×44 返回圆键）；
// - 支持大标题模式（`MobileLargeTitle` 34pt Bold），滚动时行内 17pt Semibold 标题平滑显隐。

import { Text, View, colorScheme } from "nsh";
import type { JSX, ViewRef } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import { METRICS, focusRing, palette } from "../../theme";
import { IOS27_TYPE, IosSearchField, ios27 } from "../../ui/ios27";
import { measureMotionRect } from "../../lib/containerMotionRuntime";
import type { MotionRect } from "../../ui/containerMotionTokens";
import type { ToolbarButtonView, ToolbarSearchView, ToolbarView } from "../../view";
import {
  MOBILE_BACK_LABEL_EXTRA,
  MOBILE_GROUP_GAP,
  MOBILE_GROUP_INNER,
  MOBILE_GROUP_PAD_X,
  MOBILE_NAV_GAP,
  MOBILE_NAV_KEY,
  MOBILE_TITLE_FONT,
  measureMobileNavBar,
  type MobileNavCluster,
} from "./layout.ts";

export interface MobileNavBarProps {
  readonly view: ToolbarView;
  readonly availableWidth: number;
  /** 大标题滚动收敛进度（0 = 大标题展示中，1 = 行内标题完全可见）；未启用大标题时恒为 1。 */
  readonly inlineTitleOpacity?: number;
  readonly onAction: (id: string, origin?: MotionRect | null) => void;
  readonly onSearchChange: (value: string) => void;
}

type NavRegister = (id: string, node: ViewRef | undefined) => void;

/** Prominent 蓝色染色玻璃主键（44×44，`Toolbars / Buttons / 44pt / Active / Symbol 1 - Prominent`）。 */
function ProminentNavKey(props: {
  readonly button: () => ToolbarButtonView;
  readonly onPress: (id: string) => void;
  readonly register?: NavRegister;
}): JSX.Element {
  const c = () => palette();
  const dark = () => colorScheme() === "dark";
  const button = () => props.button();
  const disabled = () => button().disabled === true;
  const pressed = () => button().pressed === true;

  return (
    <GlassSurface
      sharedBackdrop
      emitLight
      lightIntensity={0.95}
      lightRimRadius={180}
      kind="key"
      tint={c().iosAccent}
      testID={button().testID ?? `tb-${button().id}`}
      nodeRef={(node) => props.register?.(button().id, node)}
      role="button"
      accessibilityLabel={button().ariaLabel ?? button().label}
      accessibilityState={{ pressed: pressed(), disabled: disabled() }}
      tooltip={button().title}
      disabled={disabled()}
      onPress={() => props.onPress(button().id)}
      class="items-center justify-center"
      style={{
        width: MOBILE_NAV_KEY,
        height: MOBILE_NAV_KEY,
        borderRadius: MOBILE_NAV_KEY / 2,
        flexShrink: 0,
        opacity: disabled() ? 0.42 : 1,
      }}
      focusVisibleStyle={focusRing()}
      activeStyle={{ transform: [{ scale: 0.92 }] }}
    >
      {/* iOS 27 Tinted Glass 染色层：位于折射底层之上、白色符号之下，保留边缘玻璃光泽。 */}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          borderRadius: MOBILE_NAV_KEY / 2,
          backgroundColor: c().iosAccent,
          opacity: disabled() ? 0.52 : dark() ? 0.8 : 0.84,
          boxShadow: dark()
            ? "inset 0 1px 0 rgba(255,255,255,0.30), 0 4px 12px rgba(0,145,255,0.28)"
            : "inset 0 1px 0 rgba(255,255,255,0.42), 0 4px 12px rgba(0,136,255,0.24)",
          pointerEvents: "none",
        }}
      />
      {button().icon ? (
        <Icon name={button().icon!} size={19} color={c().onBrand} strokeWidth={2.1} />
      ) : null}
    </GlassSurface>
  );
}

/** 独立 44×44 液态玻璃圆键或 44pt 返回胶囊（`Symbol 1` / `Back with Title`）。 */
function SingleNavKey(props: {
  readonly button: () => ToolbarButtonView;
  readonly isBack?: boolean;
  readonly iconOnly?: boolean;
  readonly onPress: (id: string) => void;
  readonly register?: NavRegister;
}): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const button = () => props.button();
  const disabled = () => button().disabled === true;
  const pressed = () => button().pressed === true;
  const showBackText = () => props.isBack === true && props.iconOnly !== true && Boolean(button().label);

  const inkColor = () => {
    if (disabled()) return c().label3;
    if (pressed()) return c().onBrand;
    return k().labels.glassPrimary;
  };

  return (
    <GlassSurface
      sharedBackdrop
      emitLight
      lightIntensity={0.85}
      lightRimRadius={180}
      kind="key"
      pressed={false}
      testID={button().testID ?? `tb-${button().id}`}
      nodeRef={(node) => props.register?.(button().id, node)}
      role="button"
      accessibilityLabel={button().ariaLabel ?? button().label}
      accessibilityState={{ pressed: pressed(), disabled: disabled() }}
      tooltip={button().title}
      disabled={disabled()}
      onPress={() => props.onPress(button().id)}
      class="flex-row items-center justify-center"
      style={{
        height: MOBILE_NAV_KEY,
        minWidth: MOBILE_NAV_KEY,
        maxWidth: showBackText() ? MOBILE_NAV_KEY + MOBILE_BACK_LABEL_EXTRA : undefined,
        borderRadius: MOBILE_NAV_KEY / 2,
        paddingLeft: showBackText() ? 10 : 0,
        paddingRight: showBackText() ? 14 : 0,
        gap: showBackText() ? 2 : 0,
        flexShrink: 0,
        opacity: disabled() ? 0.42 : 1,
      }}
      focusVisibleStyle={focusRing()}
      hoverStyle={{ backgroundColor: c().iosSel }}
      activeStyle={{ transform: [{ scale: 0.93 }] }}
    >
      {/* 选中态遵循 Sketch `Buttons - Symbol/Selected`：内嵌 36×36 蓝色实心圆 + 白符号。 */}
      <If when={pressed() && !showBackText()}>
        <View
          style={{
            position: "absolute",
            left: 4,
            top: 4,
            width: MOBILE_GROUP_INNER,
            height: MOBILE_GROUP_INNER,
            borderRadius: MOBILE_GROUP_INNER / 2,
            backgroundColor: c().iosAccent,
            pointerEvents: "none",
          }}
        />
      </If>
      {button().icon ? (
        <Icon
          name={button().icon!}
          size={18}
          color={inkColor()}
          strokeWidth={props.isBack === true ? 2.3 : 1.85}
        />
      ) : null}
      {showBackText() ? (
        <Text
          class="truncate"
          style={{
            minWidth: 0,
            flexShrink: 1,
            color: inkColor(),
            fontSize: 16,
            lineHeight: 20,
            fontWeight: "500",
          }}
        >
          {button().label}
        </Text>
      ) : null}
    </GlassSurface>
  );
}

/** iOS 27 水平多键玻璃胶囊组（`Horizontal Group - Symbol 2 / 3`，高 44pt，内槽 36×36）。 */
function GroupedNavKeys(props: {
  readonly buttons: () => readonly ToolbarButtonView[];
  readonly onPress: (id: string) => void;
  readonly register?: NavRegister;
}): JSX.Element {
  const c = () => palette();
  const k = () => ios27();

  return (
    <GlassSurface
      sharedBackdrop
      emitLight
      lightIntensity={0.85}
      lightRimRadius={200}
      kind="bar"
      class="flex-row items-center"
      style={{
        height: MOBILE_NAV_KEY,
        borderRadius: MOBILE_NAV_KEY / 2,
        paddingLeft: MOBILE_GROUP_PAD_X,
        paddingRight: MOBILE_GROUP_PAD_X,
        gap: MOBILE_GROUP_GAP,
        flexShrink: 0,
      }}
    >
      <Each of={props.buttons()}>
        {(button) => {
          const disabled = () => button().disabled === true;
          const pressed = () => button().pressed === true;
          return (
            <View
              ref={(node: ViewRef | null) => props.register?.(button().id, node ?? undefined)}
              testID={button().testID ?? `tb-${button().id}`}
              role="button"
              hitSlop={4}
              accessibilityLabel={button().ariaLabel ?? button().label}
              accessibilityState={{ pressed: pressed(), disabled: disabled() }}
              tooltip={button().title}
              disabled={disabled()}
              onPress={() => props.onPress(button().id)}
              class="items-center justify-center"
              style={{
                width: MOBILE_GROUP_INNER,
                height: MOBILE_GROUP_INNER,
                borderRadius: MOBILE_GROUP_INNER / 2,
                backgroundColor: pressed() ? c().iosAccent : "transparent",
                opacity: disabled() ? 0.42 : 1,
              }}
              focusVisibleStyle={focusRing()}
              hoverStyle={disabled() ? undefined : { backgroundColor: pressed() ? c().iosAccent : c().iosSel }}
              activeStyle={disabled() ? undefined : { transform: [{ scale: 0.92 }] }}
            >
              {button().icon ? (
                <Icon
                  name={button().icon!}
                  size={18}
                  color={pressed() ? c().onBrand : disabled() ? c().label3 : k().labels.glassPrimary}
                  strokeWidth={1.85}
                />
              ) : null}
            </View>
          );
        }}
      </Each>
    </GlassSurface>
  );
}

/** 响应式按钮分组派发器：不捕获静态快照，保证禁用 / 选中 / 切页状态逐帧同步。 */
function MobileNavClusterItem(props: {
  readonly cluster: () => MobileNavCluster;
  readonly hideBackLabel: boolean;
  readonly onPress: (id: string) => void;
  readonly register?: NavRegister;
}): JSX.Element {
  const singleButton = (): ToolbarButtonView => {
    const cur = props.cluster();
    return cur.kind === "group" ? cur.buttons[0] : cur.button;
  };
  return (
    <If
      when={props.cluster().kind === "group"}
      else={
        <If
          when={props.cluster().kind === "prominent"}
          else={
            <SingleNavKey
              button={singleButton}
              isBack={props.cluster().kind === "back"}
              iconOnly={props.hideBackLabel}
              onPress={props.onPress}
              register={props.register}
            />
          }
        >
          <ProminentNavKey button={singleButton} onPress={props.onPress} register={props.register} />
        </If>
      }
    >
      <GroupedNavKeys
        buttons={() => {
          const cur = props.cluster();
          return cur.kind === "group" ? cur.buttons : [];
        }}
        onPress={props.onPress}
        register={props.register}
      />
    </If>
  );
}

/** 展开态移动端玻璃搜索栏（44pt 液态玻璃输入框 + 44×44 液态玻璃关闭圆键）。 */
function MobileSearchBar(props: {
  readonly search: ToolbarSearchView;
  readonly onChange: (value: string) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  return (
    <View
      class="flex-row items-center"
      style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: MOBILE_NAV_GAP, pointerEvents: "auto" }}
    >
      <IosSearchField
        variant="glass"
        sharedBackdrop
        autoFocus
        height={MOBILE_NAV_KEY}
        value={props.search.value}
        placeholder={props.search.placeholder}
        accessibilityLabel={props.search.placeholder}
        onChange={props.onChange}
        style={{ flex: 1, minWidth: 0 }}
      />
      <GlassSurface
        sharedBackdrop
        emitLight
        lightIntensity={0.85}
        lightRimRadius={180}
        kind="key"
        role="button"
        accessibilityLabel="关闭搜索"
        onPress={props.onClose}
        class="items-center justify-center"
        style={{
          width: MOBILE_NAV_KEY,
          height: MOBILE_NAV_KEY,
          borderRadius: MOBILE_NAV_KEY / 2,
          flexShrink: 0,
        }}
        focusVisibleStyle={focusRing()}
        hoverStyle={{ backgroundColor: c().iosSel }}
        activeStyle={{ transform: [{ scale: 0.93 }] }}
      >
        <Icon name="x" size={16} color={k().labels.glassPrimary} strokeWidth={2} />
      </GlassSurface>
    </View>
  );
}

export function MobileNavBar(props: MobileNavBarProps): JSX.Element {
  const c = () => palette();
  const searchOpen = () => props.view.search?.open === true;
  const metrics = () =>
    measureMobileNavBar({
      availableWidth: props.availableWidth,
      gutter: METRICS.gutterNarrow,
      lead: props.view.lead,
      tools: props.view.tools,
    });
  const titleOpacity = () => props.inlineTitleOpacity ?? 1;
  const navRefs = new Map<string, ViewRef>();
  const register: NavRegister = (id, node) => {
    if (node === undefined) navRefs.delete(id);
    else navRefs.set(id, node);
  };
  const press = (id: string): void => {
    const node = navRefs.get(id);
    if (node === undefined) {
      props.onAction(id);
      return;
    }
    void measureMotionRect(node).then(
      (origin) => props.onAction(id, origin),
      () => props.onAction(id),
    );
  };

  return (
    <View
      testID="shell-toolbar"
      class="flex-row items-center"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        zIndex: 5,
        height: MOBILE_NAV_KEY + 12,
        gap: searchOpen() ? MOBILE_NAV_GAP : metrics().titleGap,
        paddingLeft: METRICS.gutterNarrow,
        paddingRight: METRICS.gutterNarrow,
        paddingTop: 6,
        paddingBottom: 6,
        pointerEvents: "none",
      }}
    >
      <If
        when={!searchOpen()}
        else={
          <MobileSearchBar
            search={props.view.search!}
            onChange={props.onSearchChange}
            onClose={() => props.onAction("closeSearch")}
          />
        }
      >
        <View
          class="flex-row items-center"
          style={{
            width: metrics().sideWidth,
            flexShrink: 0,
            gap: MOBILE_NAV_GAP,
            pointerEvents: "auto",
          }}
        >
          <Each of={metrics().leadClusters}>
            {(cluster) => (
              <MobileNavClusterItem
                cluster={cluster}
                hideBackLabel={metrics().hideBackLabel}
                onPress={press}
                register={register}
              />
            )}
          </Each>
        </View>

        <Text
          testID="shell-toolbar-title"
          class="truncate"
          style={{
            width: 0,
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 0,
            overflow: "hidden",
            textAlign: "center",
            fontSize: MOBILE_TITLE_FONT,
            lineHeight: 22,
            fontWeight: "600",
            letterSpacing: -0.2,
            color: c().label1,
            opacity: titleOpacity(),
          }}
        >
          {props.view.title}
        </Text>

        <View
          class="flex-row items-center justify-end"
          style={{
            width: metrics().sideWidth,
            flexShrink: 0,
            gap: MOBILE_NAV_GAP,
            pointerEvents: "auto",
          }}
        >
          <Each of={metrics().toolClusters}>
            {(cluster) => (
              <MobileNavClusterItem
                cluster={cluster}
                hideBackLabel={metrics().hideBackLabel}
                onPress={press}
                register={register}
              />
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

/**
 * iOS 27 大标题头部（34pt Bold / lh 41 / -0.4 tracking，1:1 对照 `Top - Standard/Large`）。
 * 随滚动内容自然向上滚出，并与上方 54pt 行内标题形成互补淡入淡出。
 */
export function MobileLargeTitle(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly collapseProgress?: number;
}): JSX.Element {
  const c = () => palette();
  const opacity = () => Math.max(0, 1 - (props.collapseProgress ?? 0) * 1.15);

  return (
    <View
      testID="mobile-large-title"
      class="flex-col"
      style={{
        paddingTop: 2,
        paddingBottom: 10,
        gap: 2,
        opacity: opacity(),
      }}
    >
      <Text
        style={{
          color: c().label1,
          fontSize: IOS27_TYPE.largeTitleBold.fontSize,
          lineHeight: IOS27_TYPE.largeTitleBold.lineHeight,
          fontWeight: IOS27_TYPE.largeTitleBold.fontWeight,
          letterSpacing: IOS27_TYPE.largeTitleBold.letterSpacing,
        }}
      >
        {props.title}
      </Text>
      <If when={(props.subtitle ?? "").length > 0}>
        <Text
          style={{
            color: c().label2,
            fontSize: IOS27_TYPE.subheadline.fontSize,
            lineHeight: IOS27_TYPE.subheadline.lineHeight,
          }}
        >
          {props.subtitle ?? ""}
        </Text>
      </If>
    </View>
  );
}
