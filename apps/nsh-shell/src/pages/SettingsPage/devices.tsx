// 设备卡：已登录设备列表、当前设备标记、撤销与全部撤销。

import { Text, View, signal } from "nsh";
import { palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import { AppleButton, AppleCardHead, AppleNoticeBanner, IosBadge } from "../../ui/controls";
import type { DevicesSectionView, SettingsNotice } from "./types";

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
      <AppleCardHead title={section().title} note={section().note} narrow={props.narrow} />

      <If when={props.notice}>
        {(notice) => (
          <View style={{ marginBottom: 8 }}>
            <AppleNoticeBanner
              tone={notice().ok ? "success" : "danger"}
              text={notice().text}
              narrow={props.narrow}
            />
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
                              <IosBadge label="本机" variant="soft" tone="accent" size="micro" />
                            ) : null}
                          </View>
                          <Text style={{ color: c().label2, fontSize: 11 }}>
                            {device().capsLabel}
                          </Text>
                        </View>

                        <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
                          {/* 窄容器下状态胶囊整颗隐藏 */}
                          {props.narrow ? null : (
                            <IosBadge
                              label={device().statusLabel}
                              variant="soft"
                              size="compact"
                              tone={device().statusTone === "ok" ? "neutral" : "warning"}
                              dotColor={device().statusTone === "ok" ? c().success : c().warning}
                            />
                          )}

                          {props.onRevokeDevice && !device().revoked ? (
                            <AppleButton
                              label={revoking() ? "撤销中…" : armed() ? "确认撤销" : "撤销"}
                              accessibilityLabel={
                                armed() ? `确认撤销设备 ${device().name}` : `撤销设备 ${device().name}`
                              }
                              disabled={revoking()}
                              narrow={false}
                              size="small"
                              tone={armed() ? "danger" : "default"}
                              onPress={() => {
                                if (armed()) {
                                  armedRevokeId.set(null);
                                  props.onRevokeDevice?.(device().id);
                                } else {
                                  armedRevokeId.set(device().id);
                                }
                              }}
                            />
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
            <AppleButton
              label="重试"
              accessibilityLabel="重试读取设备列表"
              narrow={props.narrow}
              onPress={() => props.onAction("settings-retry")}
              style={{ alignSelf: "flex-start" }}
            />
          </View>
        )}
      </If>
    </View>
  );
}

