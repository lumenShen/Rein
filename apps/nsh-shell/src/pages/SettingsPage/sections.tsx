// 通用分段渲染：键值卡、动作卡、选项卡，以及四个 `as*` 类型收窄与分组 id。

import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { ServerProbeResult } from "../../host/http";
import {
  DEFAULT_LOCAL_ACCOUNT_ID,
  DEFAULT_LOCAL_DEVICE_ID,
  SERVER_PRESETS,
  generateAccountId,
  generateDeviceId,
  normalizeServerUrl,
  serverHostLabel,
  validateProfileDraft,
  type ServerAuthMode,
  type ServerProfile,
  type ServerProfileDraft,
} from "../../host/serverProfiles";
import { focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type {
  ActionsSectionView,
  ChoiceSectionView,
  DevicesSectionView,
  KeyValuesSectionView,
  SettingsNotice,
  SettingsSectionView,
} from "./types";
import { CardFootnote, CardHead, NoticeBanner, buttonStyle } from "./shared";

export function KeyValuesCard(props: {
  readonly section: () => KeyValuesSectionView;
  readonly narrow: boolean;
  readonly syncing?: boolean;
  readonly onRefreshAll?: () => void;
}) {
  const section = () => props.section();
  const fontSize = () => (props.narrow ? 13 : 12);
  const showRefresh = () => section().title === "同步状态" && props.onRefreshAll !== undefined;
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead
        title={section().title}
        note={section().note}
        narrow={props.narrow}
        rightAction={
          showRefresh()
            ? {
                label: props.syncing ? "刷新中…" : "立即刷新",
                disabled: props.syncing === true,
                onPress: () => props.onRefreshAll?.(),
              }
            : undefined
        }
      />
      {/* `.rein-kv`：auto + 1fr 两列网格，dt / dd 必须是同一行的两个直接网格单元，
          所以这里用 map 铺平（不经过 Each 的行包装），值换行时各行仍能对齐。 */}
      <View
        style={{
          display: "grid",
          gridTemplateColumns: "auto 1fr",
          columnGap: 14,
          rowGap: 6,
        }}
      >
        {section().rows.map((row) => [
          <Text style={{ color: palette().label2, fontSize: fontSize() }}>{row.key}</Text>,
          <Text style={{ color: palette().label1, fontSize: fontSize(), fontFamily: MONO_FONT }}>
            {row.value}
          </Text>,
        ])}
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

export function ActionsCard(props: {
  readonly section: () => ActionsSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly dataNotice?: SettingsNotice | null;
  readonly pendingWipe?: boolean;
  readonly onCancelWipe?: () => void;
}) {
  const section = () => props.section();
  const c = () => palette();
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />
      <If when={props.dataNotice}>
        {(notice) => (
          <View style={{ marginBottom: 10 }}>
            <NoticeBanner notice={notice()} />
          </View>
        )}
      </If>
      <View class="flex-row" style={{ flexWrap: "wrap", gap: 8 }}>
        <Each of={section().actions} key={(action) => action.id}>
          {(action) => {
            const isDanger = () => action().id === "wipe" && props.pendingWipe === true;
            return (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={action().label}
                accessibilityState={{ disabled: action().disabled === true }}
                disabled={action().disabled === true}
                onPress={() => props.onAction(action().id)}
                class="flex-row items-center justify-center"
                style={buttonStyle(props.narrow, isDanger() ? "danger" : "default")}
                hoverStyle={{ backgroundColor: isDanger() ? c().dangerSoft : c().fill2 }}
                disabledStyle={{ opacity: 0.4 }}
              >
                <Text
                  style={{
                    color: isDanger() ? c().dangerText : c().label1,
                    fontSize: props.narrow ? 14 : 12,
                    fontWeight: isDanger() ? 600 : 400,
                  }}
                >
                  {action().label}
                </Text>
              </View>
            );
          }}
        </Each>
        {props.pendingWipe && props.onCancelWipe ? (
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="取消删除账号数据"
            onPress={props.onCancelWipe}
            class="flex-row items-center justify-center"
            style={buttonStyle(props.narrow)}
            hoverStyle={{ backgroundColor: c().fill2 }}
          >
            <Text style={{ color: c().label2, fontSize: props.narrow ? 14 : 12 }}>取消</Text>
          </View>
        ) : null}
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

/** `.rein-seg`：与工具栏分段控件同一套视觉（桌面 ctl-bg 浮起，窄窗口玻璃胶囊）。 */
export function ChoiceCard(props: {
  readonly section: () => ChoiceSectionView;
  readonly narrow: boolean;
  readonly onChoice: (sectionTitle: string, id: string) => void;
}) {
  const section = () => props.section();
  const c = () => palette();
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />
      <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 12 }}>
        <GlassSurface
          kind="bar"
          enabled={props.narrow}
          class="flex-row items-center"
          role="group"
          accessibilityLabel={section().ariaLabel}
          style={
            props.narrow
              ? {
                  height: METRICS.navKey,
                  padding: 4,
                  borderRadius: METRICS.navKeyRadius,
                  gap: 2,
                }
              : {
                  padding: METRICS.segPad,
                  borderRadius: METRICS.segRadius,
                  gap: 2,
                  backgroundColor: c().fill3,
                }
          }
        >
          <Each of={section().items} key={(item) => item.id}>
            {(item) => (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={item().label}
                accessibilityState={{ pressed: item().pressed === true }}
                onPress={() => props.onChoice(section().title, item().id)}
                class="items-center justify-center"
                style={
                  props.narrow
                    ? {
                        height: 40,
                        paddingLeft: 14,
                        paddingRight: 14,
                        borderRadius: 20,
                        backgroundColor: item().pressed ? c().iosSel : "transparent",
                      }
                    : {
                        height: METRICS.segBtnH,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: METRICS.segBtnRadius,
                        backgroundColor: item().pressed ? c().ctlBg : "transparent",
                        ...(item().pressed ? { boxShadow: c().ctlShadow } : {}),
                      }
                }
                hoverStyle={{ opacity: 0.85 }}
              >
                <Text
                  style={{
                    fontSize: props.narrow ? 14 : METRICS.tbFont,
                    fontWeight: item().pressed ? (props.narrow ? 600 : 500) : 400,
                    color: props.narrow || item().pressed ? c().label1 : c().label2,
                  }}
                >
                  {item().label}
                </Text>
              </View>
            )}
          </Each>
        </GlassSurface>
        {section().currentLabel ? (
          <Text style={{ color: c().label2, fontSize: 11 }}>{section().currentLabel}</Text>
        ) : null}
      </View>
      <CardFootnote text={section().footnote} />
    </View>
  );
}

export function asDevices(section: SettingsSectionView): DevicesSectionView | null {
  return section.kind === "devices" ? section : null;
}

export function asKeyValues(section: SettingsSectionView): KeyValuesSectionView | null {
  return section.kind === "keyValues" ? section : null;
}

export function asActions(section: SettingsSectionView): ActionsSectionView | null {
  return section.kind === "actions" ? section : null;
}

export function asChoice(section: SettingsSectionView): ChoiceSectionView | null {
  return section.kind === "choice" ? section : null;
}

/** 将标准设置分区归类到侧栏/顶部标签的 5 个分组里。 */
export function sectionGroupId(section: SettingsSectionView): string {
  if (section.kind === "devices") return "account";
  if (section.kind === "choice") return "appearance";
  if (section.kind === "actions") return "data";
  if (section.title === "同步状态") return "sync";
  return "data";
}

