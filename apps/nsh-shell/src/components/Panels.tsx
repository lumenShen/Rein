// 历史记录搜索面板与详情浮层。

import { Scroll, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./Icon";
import { DrawerGrabber, createDrawerDrag, sheetSurface } from "./Drawer";
import { splitHighlight } from "../highlight";
import { glassBackdrop } from "../lib/glassRuntime";
import { createPresence, holdLast } from "../lib/motionRuntime";
import { METRICS, focusRing, inputThemeColors, palette } from "../theme";
import type { HistPanelView, InspectorView } from "../view";

export interface HistPanelProps {
  readonly view: HistPanelView;
  readonly narrow: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onJump: (id: string) => void;
  readonly onClose: () => void;
}

/** 历史记录搜索：覆盖会话区，输入即时过滤，点结果跳回原文。 */
export function HistPanel(props: HistPanelProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  // 整屏覆盖层只淡入（`overlay`）：几何一动底下的消息就会「跑一下」。
  const presence = createPresence({ open: () => props.view.open, kind: "overlay" });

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
          zIndex: 5,
          gap: 10,
          paddingLeft: narrow() ? 16 : 20,
          paddingRight: narrow() ? 16 : 20,
          paddingTop: 14,
          paddingBottom: narrow() ? 170 : 90,
          backgroundColor: c().winBg,
          opacity: 0.96,
          // 整屏覆盖层：底色跟窗口绑定（96% 不透明），只让滤镜跟着档位走。
          backdropFilter: glassBackdrop(18),
          ...presence.panelStyle(0.96),
        }}
      >
        <View
          class="flex-row items-center"
          style={{
            height: narrow() ? 44 : 36,
            gap: 6,
            paddingLeft: 10,
            paddingRight: 6,
            borderRadius: narrow() ? 22 : 10,
            backgroundColor: c().fill3,
          }}
        >
          <Icon name="search" size={14} color={c().label2} />
          <Input
            class="flex-1"
            style={{
              height: narrow() ? 44 : 36,
              fontSize: narrow() ? 15 : 13,
              ...inputThemeColors(narrow() ? "glass" : "solid", narrow()),
              backgroundColor: "transparent",
            }}
            value={props.view.query}
            placeholder="搜索全部历史消息"
            accessibilityLabel="搜索全部历史消息"
            autoFocus
            onChange={({ value }) => props.onQueryChange(value)}
          />
          <View hitSlop={7}
            role="button"
            accessibilityLabel="关闭搜索"
            onPress={props.onClose}
            class="items-center justify-center"
            style={{ width: 30, height: 30, borderRadius: METRICS.radiusCtl }}
            focusVisibleStyle={focusRing()}
            hoverStyle={{ backgroundColor: c().fill4 }}
          >
            <Icon name="x" size={15} color={c().label1} />
          </View>
        </View>

        <Text style={{ color: c().label2, fontSize: 11 }}>{props.view.meta}</Text>

        <Scroll class="flex-1">
          <View class="flex-col" style={{ gap: 2, marginLeft: -6, marginRight: -6 }}>
            <If
              when={props.view.hits.length > 0}
              else={
                <Text
                  style={{
                    color: c().label2,
                    fontSize: 12,
                    textAlign: "center",
                    paddingTop: 32,
                    paddingBottom: 32,
                  }}
                >
                  {props.view.emptyHint ?? "没有匹配的消息。"}
                </Text>
              }
            >
              <Each of={props.view.hits}>
                {(hit) => (
                  <View
                    role="button"
                    onPress={() => props.onJump(hit().id)}
                    class="flex-col"
                    style={{
                      gap: 3,
                      paddingLeft: narrow() ? 12 : 10,
                      paddingRight: narrow() ? 12 : 10,
                      paddingTop: narrow() ? 10 : 8,
                      paddingBottom: narrow() ? 10 : 8,
                      borderRadius: narrow() ? 14 : 8,
                    }}
                    focusVisibleStyle={focusRing()}
                    hoverStyle={{ backgroundColor: c().fill3 }}
                  >
                    <View class="flex-row items-center" style={{ gap: 8 }}>
                      <View
                        class="items-center justify-center"
                        style={{
                          height: 16,
                          paddingLeft: 6,
                          paddingRight: 6,
                          borderRadius: 999,
                          backgroundColor: hit().role === "user" ? c().accentSoft : c().fill3,
                        }}
                      >
                        <Text
                          style={{
                            color: hit().role === "user" ? c().accentText : c().label2,
                            fontSize: 10,
                          }}
                        >
                          {hit().roleLabel}
                        </Text>
                      </View>
                      <Text style={{ color: c().label2, fontSize: 11 }}>{hit().whenLabel}</Text>
                    </View>
                    <Text class="line-clamp-2" style={{ color: c().label1, fontSize: narrow() ? 13 : 12 }}>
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

/** 详情浮层：桌面右下角卡片，窄窗口变底部 Sheet。 */
export function Inspector(props: InspectorProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  // 窄窗口才是底部抽屉：桌面那一版是右下角的常驻卡片，可以往下拖掉的是这一版。
  const drag = createDrawerDrag({ onDismiss: () => props.onClose() });
  // 窄屏是底部抽屉（`sheet`），桌面是右下角卡片（`popover`，从卡片自己长出来）；
  // 关闭走 `dismiss()`：先播收回，再清状态——否则 `props.view` 在关闭的同一帧消失，
  // 收回过程只能演一块空面板。
  const presence = createPresence({
    open: () => props.view?.open === true,
    kind: narrow() ? "sheet" : "popover",
    anchor: narrow() ? "bottom" : "bottom-right",
  });
  // 收回期间还要画标题：`props.view` 在关闭那一帧就被父层丢掉了。
  const view = holdLast(() => props.view, presence.mounted);
  const close = (): void => presence.dismiss(() => props.onClose());

  return (
    <If when={presence.mounted()}>
      <View
        class="flex-col"
        accessibilityLabel="详情"
        onLayout={drag.onLayout}
        style={[
          narrow()
            ? {
                ...sheetSurface(),
                position: "absolute",
                left: 8,
                right: 8,
                bottom: 8,
                zIndex: 5,
                maxHeight: "72%",
                gap: 10,
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: 0,
                paddingBottom: 20,
                borderRadius: METRICS.sheetRadius,
              }
            : {
                position: "absolute",
                right: 16,
                bottom: 16,
                zIndex: 5,
                width: METRICS.inspectorW,
                gap: 10,
                padding: 14,
                borderRadius: 12,
                backgroundColor: c().winBg,
                boxShadow: c().inspectorShadow,
              },
          drag.panelStyle(),
          presence.panelStyle(),
        ]}
      >
        <If when={narrow()}>
          <DrawerGrabber drag={drag} />
        </If>
        <View class="flex-row items-start justify-between" style={{ gap: 8 }}>
          <View class="flex-col">
            <Text style={{ color: c().label1, fontSize: narrow() ? 17 : 14, fontWeight: 600 }}>
              {view()?.title ?? ""}
            </Text>
            {view()?.sub ? (
              <Text style={{ color: c().label2, fontSize: 11 }}>{view()?.sub}</Text>
            ) : null}
          </View>
          <View hitSlop={7}
            role="button"
            accessibilityLabel="关闭"
            onPress={close}
            class="items-center justify-center"
            style={{ width: 30, height: 30, borderRadius: METRICS.radiusCtl }}
            focusVisibleStyle={focusRing()}
            hoverStyle={{ backgroundColor: c().fill4 }}
          >
            <Icon name="x" size={15} color={c().label1} />
          </View>
        </View>
        {props.children}
      </View>
    </If>
  );
}
