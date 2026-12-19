// 设备卡：已登录设备列表、当前设备标记、撤销与全部撤销。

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
import type { DevicesSectionView, SettingsNotice } from "./types";
import { CardHead, NoticeBanner, buttonStyle } from "./shared";

export function DevicesCard(props: {
  readonly section: () => DevicesSectionView;
  readonly narrow: boolean;
  readonly onAction: (id: string) => void;
  readonly notice?: SettingsNotice | null;
  readonly revokingDeviceId?: string | null;
  readonly onRevokeDevice?: (deviceId: string) => void;
}) {
  const armedRevokeId = signal<string | null>(null);
  const section = () => props.section();
  const c = () => palette();
  /** 行间分隔线：最后一行不加。 */
  const rowStyle = (last: boolean) => ({
    gap: 8,
    paddingTop: 8,
    paddingBottom: 8,
    borderBottomWidth: last ? 0 : 1,
    borderBottomColor: c().separator,
  });
  return (
    <View style={cardStyle(props.narrow)}>
      <CardHead title={section().title} note={section().note} narrow={props.narrow} />

      <If when={props.notice}>
        {(notice) => (
          <View style={{ marginBottom: 8 }}>
            <NoticeBanner notice={notice()} />
          </View>
        )}
      </If>

      {/* 账号行：可见文字是短形式，完整 id 放在 accessibilityLabel。
          服务端没有邮箱字段，所以这里不显示任何邮箱——那是编出来的身份。 */}
      <If when={section().accountLabel}>
        {(label) => (
          <View class="flex-row items-center justify-between" style={rowStyle(true)}>
            <Text style={{ color: c().label2, fontSize: 11 }}>账号</Text>
            <Text
              accessibilityLabel={section().accountAriaLabel ?? label()}
              style={{
                color: c().label1,
                fontSize: props.narrow ? 13 : 12,
                fontFamily: MONO_FONT,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              {label()}
            </Text>
          </View>
        )}
      </If>
      <View style={{ height: 1, backgroundColor: c().separator }} />

      {/* 三种「没有设备行」的状态必须分开：读取失败 ≠ 正在读取 ≠ 真的没有设备。 */}
      <If
        when={section().error}
        else={
          <If
            when={section().loading}
            else={
              <If
                when={section().devices.length > 0}
                else={
                  <Text style={{ color: c().label2, fontSize: 12, paddingTop: 8 }}>
                    {section().emptyHint ?? "暂无设备"}
                  </Text>
                }
              >
                <Each of={section().devices} key={(device) => device.id}>
                  {(device, index) => {
                    const last = () => index() === section().devices.length - 1;
                    const armed = () => armedRevokeId() === device().id;
                    const revoking = () => props.revokingDeviceId === device().id;
                    return (
                      <View class="flex-row items-center justify-between" style={rowStyle(last())}>
                        <View class="flex-col" style={{ minWidth: 0, flexShrink: 1, gap: 2 }}>
                          <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                            <Text style={{ color: c().label1, fontSize: 13 }}>
                              <Text style={{ fontWeight: 700 }}>{device().name}</Text>{" "}
                              <Text style={{ color: c().label2, fontSize: 11 }}>
                                {`· ${device().platformLabel}`}
                              </Text>
                            </Text>
                            {device().isCurrent ? (
                              <View
                                style={{
                                  paddingLeft: 6,
                                  paddingRight: 6,
                                  paddingTop: 1,
                                  paddingBottom: 1,
                                  borderRadius: 99,
                                  backgroundColor: c().accentSoft,
                                }}
                              >
                                <Text style={{ color: c().accentText, fontSize: 10, fontWeight: 600 }}>
                                  本机
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <Text style={{ color: c().label2, fontSize: 11 }}>
                            {device().capsLabel}
                          </Text>
                        </View>

                        <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
                          {/* 窄容器下状态胶囊整颗隐藏 */}
                          {props.narrow ? null : (
                            <View
                              class="flex-row items-center"
                              style={{
                                height: 22,
                                gap: 6,
                                paddingLeft: 9,
                                paddingRight: 9,
                                borderRadius: 11,
                                flexShrink: 0,
                                backgroundColor:
                                  device().statusTone === "ok" ? c().fill3 : c().warningSoft,
                              }}
                            >
                              <View
                                style={{
                                  width: 7,
                                  height: 7,
                                  borderRadius: 4,
                                  backgroundColor:
                                    device().statusTone === "ok" ? c().success : c().warning,
                                }}
                              />
                              <Text
                                style={{
                                  color:
                                    device().statusTone === "ok" ? c().label2 : c().warning,
                                  fontSize: 11,
                                }}
                              >
                                {device().statusLabel}
                              </Text>
                            </View>
                          )}

                          {props.onRevokeDevice && !device().revoked ? (
                            <View focusVisibleStyle={focusRing()}
                              role="button"
                              accessibilityLabel={
                                armed() ? `确认撤销设备 ${device().name}` : `撤销设备 ${device().name}`
                              }
                              disabled={revoking()}
                              onPress={() => {
                                if (armed()) {
                                  armedRevokeId.set(null);
                                  props.onRevokeDevice?.(device().id);
                                } else {
                                  armedRevokeId.set(device().id);
                                }
                              }}
                              class="flex-row items-center justify-center"
                              style={buttonStyle(false, armed() ? "danger" : "default")}
                              hoverStyle={{ backgroundColor: c().dangerSoft }}
                              disabledStyle={{ opacity: 0.45 }}
                            >
                              <Text
                                style={{
                                  color: armed() ? c().dangerText : c().label2,
                                  fontSize: 11,
                                  fontWeight: armed() ? 600 : 400,
                                }}
                              >
                                {revoking() ? "撤销中…" : armed() ? "确认撤销" : "撤销"}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </If>
            }
          >
            <Text style={{ color: c().label2, fontSize: 12, paddingTop: 8 }}>
              正在读取设备列表…
            </Text>
          </If>
        }
      >
        {(error) => (
          <View class="flex-col" style={{ gap: 8, paddingTop: 8 }}>
            <Text style={{ color: c().warningText, fontSize: 12 }}>{error()}</Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              这不代表「没有设备」：请求没有拿到结果。
            </Text>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="重试读取设备列表"
              onPress={() => props.onAction("settings-retry")}
              class="flex-row items-center justify-center"
              style={{ alignSelf: "flex-start", ...buttonStyle(props.narrow) }}
              hoverStyle={{ backgroundColor: c().fill2 }}
            >
              <Text style={{ color: c().label1, fontSize: props.narrow ? 15 : 12 }}>重试</Text>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

