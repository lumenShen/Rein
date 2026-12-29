// 服务器连接卡：模式切换（个人 / 本机）、地址探测与规范化、登录、断开、预设与诊断。
//
// 从 `SettingsPage.tsx`（2140 行）拆出时保留完整职责（约 720 行）。
// 内部按「模式切换 / 个人服务器表单 / 本机模式 / 诊断」几块组织，下一层沿这些块切。

import { Text, View } from "nsh";
import type { Signal } from "nsh";
import type { ServerProbeResult } from "../../host/http";
import {
  SERVER_PRESETS,
  generateAccountId,
  generateDeviceId,
  type ServerAuthMode,
} from "../../host/serverProfiles";
import { palette } from "../../theme";
import {
  AppleButton,
  AppleNoticeBanner,
  AppleTextField,
  IosSegmentedControl,
} from "../../ui/controls";
import type { SettingsServerPanelProps } from "./types";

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
                    <AppleButton
                      label={preset().label}
                      accessibilityLabel={`填入模板 ${preset().label}`}
                      narrow={false}
                      size="small"
                      onPress={() => applyPreset(preset())}
                    />
                  )}
                </Each>
              </View>
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>服务器名称</Text>
              <AppleTextField
                value={draftName()}
                placeholder="例如：我的家庭 NAS / 个人云服务器"
                accessibilityLabel="服务器名称"
                narrow={props.narrow}
                onChange={(value) => draftName.set(value)}
              />
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                服务器地址（支持 http://、https:// 或直接输入 IP:端口）
              </Text>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppleTextField
                    value={draftUrl()}
                    placeholder="例如：http://192.168.1.100:8080 或 https://rein.mydomain.com"
                    accessibilityLabel="服务器地址"
                    narrow={props.narrow}
                    mono
                    onChange={(value) => draftUrl.set(value)}
                  />
                </View>
                <AppleButton
                  label={formProbing() ? "探测中…" : "探测地址"}
                  accessibilityLabel="探测此服务器地址"
                  disabled={formProbing()}
                  narrow={props.narrow}
                  onPress={() => void probeDraftUrl()}
                />
              </View>
            </View>

            <If when={formProbe()}>
              {(res) => (
                <AppleNoticeBanner
                  tone={res().ok ? "success" : "danger"}
                  narrow={props.narrow}
                  text={
                    res().ok
                      ? `连接成功（${res().latencyMs} ms）· ${res().health?.service ?? "rein-server"} v${res().health?.version ?? "?"} · 认证=${res().protocol?.auth_mode ?? "未知"} · 存储=${res().protocol?.server_store ?? "未知"}`
                      : res().error ?? "无法连接到该地址"
                  }
                />
              )}
            </If>

            {/* 认证方式分段控件 */}
            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>认证方式</Text>
              <IosSegmentedControl
                size="small"
                variant="surface"
                accessibilityLabel="认证方式"
                items={[
                  { id: "insecure-dev", label: "开发身份 (insecure-dev)" },
                  { id: "ticket", label: "连接票据 (ticket)" },
                ]}
                activeId={draftAuthMode()}
                onChange={(id) => draftAuthMode.set(id as ServerAuthMode)}
                style={{ alignSelf: "flex-start", minWidth: props.narrow ? 280 : 300 }}
              />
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
                      <AppleTextField
                        value={draftAccountId()}
                        placeholder="acc_..."
                        accessibilityLabel="账号 ID"
                        narrow={props.narrow}
                        mono
                        onChange={(value) => draftAccountId.set(value)}
                      />
                    </View>
                    <AppleButton
                      label="随机生成"
                      accessibilityLabel="随机生成账号 ID"
                      narrow={props.narrow}
                      onPress={() => draftAccountId.set(generateAccountId())}
                    />
                  </View>
                </View>
              }
            >
              <View class="flex-col" style={{ gap: 4 }}>
                <Text style={{ color: c().label2, fontSize: 11 }}>
                  连接票据（服务端签发的十六进制 SessionTicket，通过 ?ticket= 传递）
                </Text>
                <AppleTextField
                  value={draftTicket()}
                  placeholder="粘贴十六进制连接票据…"
                  accessibilityLabel="连接票据"
                  narrow={props.narrow}
                  mono
                  onChange={(value) => draftTicket.set(value)}
                />
              </View>
            </If>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                设备 ID（用于 WebSocket 会话归因，格式 dev_&lt;uuid&gt;）
              </Text>
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppleTextField
                    value={draftDeviceId()}
                    placeholder="dev_..."
                    accessibilityLabel="设备 ID"
                    narrow={props.narrow}
                    mono
                    onChange={(value) => draftDeviceId.set(value)}
                  />
                </View>
                <AppleButton
                  label="随机生成"
                  accessibilityLabel="随机生成设备 ID"
                  narrow={props.narrow}
                  onPress={() => draftDeviceId.set(generateDeviceId())}
                />
              </View>
            </View>

            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>备注（可选）</Text>
              <AppleTextField
                value={draftNote()}
                placeholder="例如：家里 24 小时运行的 SQLite 服务器"
                accessibilityLabel="服务器备注"
                narrow={props.narrow}
                onChange={(value) => draftNote.set(value)}
              />
            </View>

            <If when={formError()}>
              {(err) => <AppleNoticeBanner tone="danger" text={err()} narrow={props.narrow} />}
            </If>

            <View class="flex-row items-center" style={{ gap: 8, marginTop: 2 }}>
              <AppleButton
                label={saving() ? "正在连接…" : "保存并连接"}
                accessibilityLabel="保存并连接服务器"
                disabled={saving()}
                narrow={props.narrow}
                tone="primary"
                onPress={() => void submitForm()}
              />
              <AppleButton
                label="取消"
                accessibilityLabel="取消编辑服务器"
                narrow={props.narrow}
                onPress={() => formOpen.set(false)}
              />
            </View>
          </View>
        </If>
  );
}
