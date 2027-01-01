// 历史记录搜索面板与详情浮层（窄屏 1:1 对照 Apple iOS 27 UI Kit `Sheets/Inspector` 与玻璃搜索覆盖层）。

import { Scroll, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Icon } from "./Icon";
import { GlassCaptureStrip } from "./GlassCaptureProvider";
import { GlassSurface } from "./GlassSurface";
import { splitHighlight } from "../highlight";
import { useOverlayGlassCapture } from "../lib/glassCapture";
import { glass } from "../lib/glassRuntime";
import { createPresence } from "../lib/motionRuntime";
import { METRICS, cardOutline, focusRing, palette } from "../theme";
import { IOS27_METRICS, IosBadge, IosEmptyState, IosPopover, IosSearchField, IosSheet, ios27 } from "../ui/ios27";
import type { HistPanelView, InspectorView } from "../view";

export interface HistPanelProps {
  readonly view: HistPanelView;
  readonly narrow: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onJump: (id: string) => void;
  readonly onClose: () => void;
}

const HIST_CAPTURE_GROUP = "hist-panel";

/** 历史记录搜索：覆盖会话区，输入即时过滤，点结果跳回原文。 */
export function HistPanel(props: HistPanelProps) {
  const c = () => palette();
  const k = () => ios27();
  const narrow = () => props.narrow;
  // 整屏覆盖层只淡入（`overlay`）：几何一动底下的消息就会「跑一下」。
  const presence = createPresence({ open: () => props.view.open, kind: "overlay" });
  useOverlayGlassCapture(presence.mounted);

  return (
    <If when={presence.mounted()}>
      <View
        class="flex-col"
        accessibilityLabel="历史记录搜索"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 8,
          gap: 10,
          paddingLeft: narrow() ? METRICS.gutterNarrow : 20,
          paddingRight: narrow() ? METRICS.gutterNarrow : 20,
          paddingTop: narrow() ? 10 : 14,
          paddingBottom: narrow() ? 170 : 90,
          ...glass("bar"),
          ...presence.panelStyle(0.96),
        }}
      >
        {/* 窄屏高画质：顶部搜索栏与关闭圆键共用一次 0.25× 背景采图。 */}
        <GlassCaptureStrip
          testID="hist-capture-top"
          enabled={narrow()}
          captureGroup={HIST_CAPTURE_GROUP}
          style={{ top: 0, left: 0, right: 0, height: 64, zIndex: 1 }}
        />

        <View class="flex-row items-center" style={{ gap: 8, zIndex: 2 }}>
          <IosSearchField
            variant={narrow() ? "glass" : "filled"}
            sharedBackdrop={narrow()}
            captureGroup={HIST_CAPTURE_GROUP}
            height={narrow() ? IOS27_METRICS.toolbarBtn44 : 36}
            value={props.view.query}
            placeholder="搜索全部历史消息"
            accessibilityLabel="搜索全部历史消息"
            autoFocus
            onChange={props.onQueryChange}
            style={{ flex: 1, minWidth: 0 }}
          />
          <If
            when={narrow()}
            else={
              <View
                hitSlop={7}
                role="button"
                accessibilityLabel="关闭搜索"
                onPress={props.onClose}
                class="items-center justify-center"
                style={{ width: 30, height: 30, borderRadius: 15, flexShrink: 0 }}
                focusVisibleStyle={focusRing()}
                hoverStyle={{ backgroundColor: c().fill4 }}
              >
                <Icon name="x" size={15} color={c().label1} />
              </View>
            }
          >
            <GlassSurface
              emitLight
              sharedBackdrop
              captureGroup={HIST_CAPTURE_GROUP}
              kind="key"
              role="button"
              accessibilityLabel="关闭搜索"
              onPress={props.onClose}
              class="items-center justify-center"
              style={{
                width: IOS27_METRICS.toolbarBtn44,
                height: IOS27_METRICS.toolbarBtn44,
                borderRadius: IOS27_METRICS.toolbarBtn44 / 2,
                flexShrink: 0,
              }}
              focusVisibleStyle={focusRing()}
              hoverStyle={{ backgroundColor: c().iosSel }}
              activeStyle={{ transform: [{ scale: 0.93 }] }}
            >
              <Icon name="x" size={16} color={k().labels.glassPrimary} strokeWidth={2} />
            </GlassSurface>
          </If>
        </View>

        <Text style={{ color: c().label2, fontSize: 12, paddingLeft: narrow() ? 4 : 0 }}>
          {props.view.meta}
        </Text>

        <Scroll class="flex-1">
          <View
            class="flex-col"
            style={
              narrow()
                ? props.view.hits.length > 0
                  ? {
                      borderRadius: IOS27_METRICS.listGroupRadius,
                      backgroundColor: k().backgrounds.groupedSecondary,
                      boxShadow: cardOutline(),
                      overflow: "hidden",
                    }
                  : {}
                : { gap: 2, marginLeft: -6, marginRight: -6 }
            }
          >
            <If
              when={props.view.hits.length > 0}
              else={
                <IosEmptyState
                  title={props.view.emptyHint ?? "没有匹配的消息。"}
                  variant="titleOnly"
                  density="inline"
                  style={{ paddingTop: 32, paddingBottom: 32 }}
                />
              }
            >
              <Each of={props.view.hits}>
                {(hit, idx) => (
                  <View
                    role="button"
                    onPress={() => props.onJump(hit().id)}
                    class="flex-col"
                    style={
                      narrow()
                        ? {
                            gap: 4,
                            paddingLeft: 16,
                            paddingRight: 16,
                            paddingTop: 12,
                            paddingBottom: 12,
                            borderBottomWidth: idx() === props.view.hits.length - 1 ? 0 : 0.5,
                            borderBottomColor: k().separators.nonOpaque,
                          }
                        : {
                            gap: 3,
                            paddingLeft: 10,
                            paddingRight: 10,
                            paddingTop: 8,
                            paddingBottom: 8,
                            borderRadius: 8,
                          }
                    }
                    focusVisibleStyle={focusRing()}
                    hoverStyle={{ backgroundColor: c().fill3 }}
                  >
                    <View class="flex-row items-center" style={{ gap: 8 }}>
                      <IosBadge
                        label={hit().roleLabel}
                        variant="soft"
                        size="compact"
                        tone={hit().role === "user" ? "accent" : "neutral"}
                        style={{ height: 18, minWidth: 18, paddingLeft: 6, paddingRight: 6 }}
                      />
                      <Text style={{ color: c().label2, fontSize: 11 }}>{hit().whenLabel}</Text>
                    </View>
                    <Text class="line-clamp-2" style={{ color: c().label1, fontSize: narrow() ? 14 : 12 }}>
                      <Each of={splitHighlight(hit().text, props.view.query)}>
                        {(segment) => (
                          <Text
                            style={
                              segment().hit
                                ? { backgroundColor: c().hitMark, color: c().label1 }
                                : { color: c().label1 }
                            }
                          >
                            {segment().text}
                          </Text>
                        )}
                      </Each>
                    </Text>
                  </View>
                )}
              </Each>
            </If>
          </View>
        </Scroll>
      </View>
    </If>
  );
}

export interface InspectorProps {
  /** 关闭时父层会把整个值丢掉（`demoInspector` 返回 `undefined`），所以是可选的。 */
  readonly view?: InspectorView;
  readonly narrow: boolean;
  readonly onClose: () => void;
  readonly children?: JSX.Element;
}

/** 详情浮层：窄窗口走 iOS 27 底部 Sheet，桌面走 macOS 27 浮层卡片。 */
export function Inspector(props: InspectorProps) {
  const c = () => palette();
  const k = () => ios27();
  const narrow = () => props.narrow;
  let lastView: InspectorView | undefined = props.view;
  const view = () => {
    const current = props.view;
    if (current !== undefined) lastView = current;
    return current ?? lastView;
  };
  const open = () => props.view?.open === true;

  const header = () => (
    <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text class="truncate" style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
          {view()?.title ?? ""}
        </Text>
        {view()?.sub ? (
          <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>{view()?.sub}</Text>
        ) : null}
      </View>
      <View
        hitSlop={7}
        role="button"
        accessibilityLabel="关闭"
        focusVisibleStyle={focusRing()}
        onPress={props.onClose}
        class="items-center justify-center"
        style={{ width: 30, height: 30, borderRadius: METRICS.radiusCtl, flexShrink: 0 }}
        hoverStyle={{ backgroundColor: c().fill4 }}
      >
        <Icon name="x" size={15} color={c().label1} strokeWidth={2} />
      </View>
    </View>
  );

  return (
    <If
      when={narrow()}
      else={
        <IosPopover
          testID="inspector-popover"
          open={open()}
          arrow="none"
          density="macos"
          width={METRICS.inspectorW}
          zIndex={14}
          anchorStyle={{ right: 16, bottom: 16 }}
          onClose={props.onClose}
        >
          <View class="flex-col" style={{ gap: 10, padding: 14 }}>
            {header()}
            {props.children}
          </View>
        </IosPopover>
      }
    >
      <IosSheet
        testID="inspector-sheet"
        open={open()}
        narrow
        popupStyle={{ maxHeight: "76%" }}
        title={view()?.title ?? ""}
        subtitle={view()?.sub}
        closeLabel="关闭详情"
        accessibilityLabel="详情"
        onClose={props.onClose}
      >
        <View class="flex-col" style={{ gap: 10, paddingLeft: 16, paddingRight: 16, paddingBottom: 20 }}>
          {props.children}
        </View>
      </IosSheet>
    </If>
  );
}
