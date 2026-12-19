// 服务器连接卡：模式切换（个人 / 本机）、地址探测与规范化、登录、断开、预设与诊断。
//
// 从 `SettingsPage.tsx`（2140 行）拆出时保留完整职责（约 720 行）。
// 内部按「模式切换 / 个人服务器表单 / 本机模式 / 诊断」几块组织，下一层沿这些块切。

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
import type { SettingsServerPanelProps } from "./types";
import { CardHead, NoticeBanner, buttonStyle, formatUptime, inputStyle } from "./shared";
import type { Signal } from "nsh";

/**
 * 「添加 / 编辑个人服务器」表单。
 *
 * 从 `server.tsx`（752 行）拆出。**12 个表单态 signal 全部下沉**：
 * 已核实它们在「已保存服务器列表」与「探测详情卡」里的出现次数都是 0，
 * 所以不需要从父组件透传编辑态。
 *
 * 分两块导出：
 * - `createServerForm()`：状态 + 动作（打开 / 填充模板 / 探测地址 / 提交校验）；
 * - `ServerFormCard`：纯展示，signal 与回调都从 props 进来。
 *
 * 父组件只需要在列表里调 `openAddForm()` / `openEditForm(profile)`。
 */
export interface ServerFormDeps {
  readonly server: SettingsServerPanelProps;
}

export interface ServerFormCardProps {
  readonly narrow: boolean;
  readonly formOpen: Signal<boolean>;
  readonly editingId: Signal<string | null>;
  readonly draftName: Signal<string>;
  readonly draftUrl: Signal<string>;
  readonly draftAuthMode: Signal<ServerAuthMode>;
  readonly draftAccountId: Signal<string>;
  readonly draftDeviceId: Signal<string>;
  readonly draftTicket: Signal<string>;
  readonly draftNote: Signal<string>;
  readonly formError: Signal<string | null>;
  readonly formProbe: Signal<ServerProbeResult | null>;
  readonly formProbing: Signal<boolean>;
  readonly saving: Signal<boolean>;
  readonly onApplyPreset: (preset: (typeof SERVER_PRESETS)[number]) => void;
  readonly onProbeDraftUrl: () => void;
  readonly onSubmitForm: () => void;
}

/** 表单状态与动作。必须在组件体内调用（signal 不能跨组件复用）。 */

/** 表单外观。只读 props，不持有状态。 */
export function ServerFormCard(props: ServerFormCardProps) {
  const c = () => palette();
  const {
    formOpen,
    editingId,
    draftName,
    draftUrl,
    draftAuthMode,
    draftAccountId,
    draftDeviceId,
    draftTicket,
    draftNote,
    formError,
    formProbe,
    formProbing,
    saving,
  } = props;
  const applyPreset = props.onApplyPreset;
  const probeDraftUrl = props.onProbeDraftUrl;
  const submitForm = props.onSubmitForm;
  return (
        <If when={formOpen()}>
          <View
            class="flex-col"
            style={{
              marginTop: 12,
              padding: props.narrow ? 12 : 14,
              borderRadius: 12,
              gap: 10,
              backgroundColor: c().fill2,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          >
            <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
              <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
                {editingId() ? "编辑服务器配置" : "添加可用 / 个人服务器"}
              </Text>
              <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                <Each of={SERVER_PRESETS} key={(p) => p.id}>
                  {(preset) => (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`填入模板 ${preset().label}`}
                      onPress={() => applyPreset(preset())}
                      style={{
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderRadius: 99,
                        backgroundColor: c().ctlBg,
                        boxShadow: c().ctlShadow,
                      }}
                      hoverStyle={{ backgroundColor: c().fill3 }}
                    >
                      <Text style={{ color: c().label2, fontSize: 11 }}>{preset().label}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>服务器名称</Text>
              <Input
                value={draftName()}
                placeholder="例如：我的家庭 NAS / 个人云服务器"
                accessibilityLabel="服务器名称"
                style={inputStyle(props.narrow)}
                onChange={({ value }) => draftName.set(value)}
              />
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                服务器地址（支持 http://、https:// 或直接输入 IP:端口）
              </Text>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Input
                    value={draftUrl()}
                    placeholder="例如：http://192.168.1.100:8080 或 https://rein.mydomain.com"
                    accessibilityLabel="服务器地址"
                    style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                    onChange={({ value }) => draftUrl.set(value)}
                  />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="探测此服务器地址"
                  disabled={formProbing()}
                  onPress={() => void probeDraftUrl()}
                  class="flex-row items-center justify-center"
                  style={buttonStyle(props.narrow)}
                  hoverStyle={{ backgroundColor: c().fill3 }}
                  disabledStyle={{ opacity: 0.45 }}
                >
                  <Text style={{ color: c().label1, fontSize: 12 }}>
                    {formProbing() ? "探测中…" : "探测地址"}
                  </Text>
                </View>
              </View>
            </View>

            <If when={formProbe()}>
              {(res) => (
                <NoticeBanner
                  notice={{
                    ok: res().ok,
                    text: res().ok
                      ? `连接成功（${res().latencyMs} ms）· ${res().health?.service ?? "rein-server"} v${res().health?.version ?? "?"} · 认证=${res().protocol?.auth_mode ?? "未知"} · 存储=${res().protocol?.server_store ?? "未知"}`
                      : res().error ?? "无法连接到该地址",
                  }}
                />
              )}
            </If>

            {/* 认证方式分段控件 */}
            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>认证方式</Text>
              <View
                class="flex-row items-center"
                style={{
                  alignSelf: "flex-start",
                  padding: METRICS.segPad,
                  borderRadius: METRICS.segRadius,
                  gap: 2,
                  backgroundColor: c().fill3,
                }}
              >
                {(
                  [
                    { id: "insecure-dev", label: "开发身份 (insecure-dev)" },
                    { id: "ticket", label: "连接票据 (ticket)" },
                  ] as const
                ).map((opt) => {
                  const selected = () => draftAuthMode() === opt.id;
                  return (
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={opt.label}
                      accessibilityState={{ pressed: selected() }}
                      onPress={() => draftAuthMode.set(opt.id)}
                      class="items-center justify-center"
                      style={{
                        height: props.narrow ? 34 : 26,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: METRICS.segBtnRadius,
                        backgroundColor: selected() ? c().ctlBg : "transparent",
                        ...(selected() ? { boxShadow: c().ctlShadow } : {}),
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: selected() ? 600 : 400,
                          color: selected() ? c().label1 : c().label2,
                        }}
                      >
                        {opt.label}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            <If
              when={draftAuthMode() === "ticket"}
              else={
                <View class="flex-col" style={{ gap: 4 }}>
                  <Text style={{ color: c().label2, fontSize: 11 }}>
                    账号 ID（x-rein-account，格式 acc_&lt;uuid&gt;）
                  </Text>
                  <View class="flex-row items-center" style={{ gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Input
                        value={draftAccountId()}
                        placeholder="acc_..."
                        accessibilityLabel="账号 ID"
                        style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                        onChange={({ value }) => draftAccountId.set(value)}
                      />
                    </View>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel="随机生成账号 ID"
                      onPress={() => draftAccountId.set(generateAccountId())}
                      class="flex-row items-center justify-center"
                      style={buttonStyle(props.narrow)}
                      hoverStyle={{ backgroundColor: c().fill3 }}
                    >
                      <Text style={{ color: c().label1, fontSize: 12 }}>随机生成</Text>
                    </View>
                  </View>
                </View>
              }
            >
              <View class="flex-col" style={{ gap: 4 }}>
                <Text style={{ color: c().label2, fontSize: 11 }}>
                  连接票据（服务端签发的十六进制 SessionTicket，通过 ?ticket= 传递）
                </Text>
                <Input
                  value={draftTicket()}
                  placeholder="粘贴十六进制连接票据…"
                  accessibilityLabel="连接票据"
                  style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                  onChange={({ value }) => draftTicket.set(value)}
                />
              </View>
            </If>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                设备 ID（用于 WebSocket 会话归因，格式 dev_&lt;uuid&gt;）
              </Text>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Input
                    value={draftDeviceId()}
                    placeholder="dev_..."
                    accessibilityLabel="设备 ID"
                    style={{ ...inputStyle(props.narrow), fontFamily: MONO_FONT }}
                    onChange={({ value }) => draftDeviceId.set(value)}
                  />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="随机生成设备 ID"
                  onPress={() => draftDeviceId.set(generateDeviceId())}
                  class="flex-row items-center justify-center"
                  style={buttonStyle(props.narrow)}
                  hoverStyle={{ backgroundColor: c().fill3 }}
                >
                  <Text style={{ color: c().label1, fontSize: 12 }}>随机生成</Text>
                </View>
              </View>
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>备注（可选）</Text>
              <Input
                value={draftNote()}
                placeholder="例如：家里 24 小时运行的 SQLite 服务器"
                accessibilityLabel="服务器备注"
                style={inputStyle(props.narrow)}
                onChange={({ value }) => draftNote.set(value)}
              />
            </View>

            <If when={formError()}>
              {(err) => <NoticeBanner notice={{ ok: false, text: err() }} />}
            </If>

            <View class="flex-row items-center" style={{ gap: 8, marginTop: 2 }}>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="保存并连接服务器"
                disabled={saving()}
                onPress={() => void submitForm()}
                class="flex-row items-center justify-center"
                style={buttonStyle(props.narrow, "primary")}
                hoverStyle={{ opacity: 0.9 }}
                disabledStyle={{ opacity: 0.45 }}
              >
                <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
                  {saving() ? "正在连接…" : "保存并连接"}
                </Text>
              </View>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="取消编辑服务器"
                onPress={() => formOpen.set(false)}
                class="flex-row items-center justify-center"
                style={buttonStyle(props.narrow)}
                hoverStyle={{ backgroundColor: c().fill3 }}
              >
                <Text style={{ color: c().label1, fontSize: 12 }}>取消</Text>
              </View>
            </View>
          </View>
        </If>
  );
}
