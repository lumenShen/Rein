// Apple iOS 27 UI Kit · Activity View（1:1 对照 `Activity Views` 38 个 Symbol）。
// 顶部 64×64 缩略图 + 15/20 Semibold 标题 + 13/16 副标题 + 可选 36pt Options 玻璃胶囊 +
// 44×44 关闭键；中段横向联系人（70×70）与应用（66×66）条；底部 52pt 分组操作列表。

import { Scroll, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import { IosSheet } from "./Sheet";
import { IosButton } from "./Button";

export interface Ios27ActivityTarget {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly tint?: string;
  readonly onPress: () => void;
}

export interface Ios27ActivityAction {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly role?: "default" | "destructive";
  readonly onPress: () => void;
}

export interface Ios27ActivityViewProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly title: string;
  readonly subtitle?: string;
  readonly thumbnailIcon?: IconName;
  readonly optionsLabel?: string;
  readonly onOptionsPress?: () => void;
  readonly targets?: readonly Ios27ActivityTarget[];
  readonly actions: readonly Ios27ActivityAction[];
  readonly onClose: () => void;
  readonly testID?: string;
}

export function IosActivityView(props: Ios27ActivityViewProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();

  return (
    <IosSheet
      open={props.open}
      narrow={props.narrow}
      detent="large"
      onClose={props.onClose}
      testID={props.testID ?? "ios27-activity-view"}
      desktopMaxWidth={420}
    >
      {/* Header: 64×64 缩略图 + 标题/副标题 + 关闭键 */}
      <View
        class="flex-row items-start"
        style={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 12,
          paddingBottom: 14,
          gap: 14,
          borderBottomWidth: 0.5,
          borderBottomColor: k().separators.nonOpaque,
        }}
      >
        <View
          class="items-center justify-center"
          style={{
            width: 64,
            height: 64,
            borderRadius: 14,
            backgroundColor: c().accentSoft,
            flexShrink: 0,
          }}
        >
          <Icon name={props.thumbnailIcon ?? "share"} size={28} color={c().accent} />
        </View>

        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 4, paddingTop: 4 }}>
          <Text class="truncate" style={{ color: c().label1, fontSize: 15, lineHeight: 20, fontWeight: "600" }}>
            {props.title}
          </Text>
          <If when={(props.subtitle ?? "").length > 0}>
            <Text class="truncate" style={{ color: c().label2, fontSize: 13, lineHeight: 16 }}>
              {props.subtitle ?? ""}
            </Text>
          </If>
          <If when={props.optionsLabel !== undefined && props.onOptionsPress !== undefined}>
            <View style={{ marginTop: 4, alignSelf: "flex-start" }}>
              <IosButton
                variant="glass"
                size="small"
                label={props.optionsLabel}
                trailingIcon="chevR"
                onPress={props.onOptionsPress}
              />
            </View>
          </If>
        </View>

        <View
          role="button"
          accessibilityLabel="关闭分享面板"
          focusVisibleStyle={focusRing()}
          onPress={props.onClose}
          class="items-center justify-center"
          style={{
            width: IOS27_METRICS.toolbarBtn44,
            height: IOS27_METRICS.toolbarBtn44,
            borderRadius: IOS27_METRICS.toolbarBtn44 / 2,
            backgroundColor: k().fills.tertiary,
            flexShrink: 0,
          }}
          hoverStyle={{ backgroundColor: k().fills.secondary }}
        >
          <Icon name="x" size={18} color={c().label1} />
        </View>
      </View>

      <Scroll style={{ flexShrink: 1, minHeight: 0 }}>
        <View class="flex-col" style={{ padding: 16, gap: 16 }}>
          {/* 横向目标条（66×66 图标 + 11/13 标签） */}
          <If when={(props.targets?.length ?? 0) > 0}>
            <Scroll horizontal scrollbar={false}>
              <View class="flex-row items-start" style={{ gap: 14 }}>
                <Each of={props.targets ?? []}>
                  {(target) => (
                    <View
                      role="button"
                      accessibilityLabel={target().label}
                      focusVisibleStyle={focusRing()}
                      onPress={target().onPress}
                      class="flex-col items-center"
                      style={{ width: 78, gap: 6, ...pressStyle("button").transitionStyle }}
                      activeStyle={pressStyle("button").activeStyle}
                    >
                      <View
                        class="items-center justify-center"
                        style={{
                          width: 66,
                          height: 66,
                          borderRadius: 16,
                          backgroundColor: target().tint ?? k().fills.tertiary,
                        }}
                      >
                        <Icon name={target().icon} size={26} color={c().label1} />
                      </View>
                      <Text
                        class="line-clamp-2"
                        style={{
                          color: c().label1,
                          fontSize: 11,
                          lineHeight: 13,
                          textAlign: "center",
                        }}
                      >
                        {target().label}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>

          {/* 分组操作列表（r=26、52pt 行） */}
          <View
            class="flex-col"
            style={{
              borderRadius: IOS27_METRICS.listGroupRadius,
              backgroundColor: k().backgrounds.groupedSecondary,
              overflow: "hidden",
            }}
          >
            <Each of={props.actions}>
              {(act, idx) => (
                <View
                  role="button"
                  accessibilityLabel={act().label}
                  focusVisibleStyle={focusRing()}
                  onPress={act().onPress}
                  class="flex-row items-center"
                  style={{
                    height: IOS27_METRICS.listRowH,
                    paddingLeft: 16,
                    paddingRight: 16,
                    gap: 14,
                    borderTopWidth: idx() > 0 ? 0.5 : 0,
                    borderTopColor: k().separators.nonOpaque,
                  }}
                  hoverStyle={{ backgroundColor: c().fill2 }}
                >
                  <View class="items-center justify-center" style={{ width: 28 }}>
                    <Icon
                      name={act().icon}
                      size={19}
                      color={act().role === "destructive" ? c().danger : c().label1}
                    />
                  </View>
                  <Text
                    style={{
                      color: act().role === "destructive" ? c().dangerText : c().label1,
                      fontSize: 17,
                      lineHeight: 22,
                    }}
                  >
                    {act().label}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </Scroll>
    </IosSheet>
  );
}
