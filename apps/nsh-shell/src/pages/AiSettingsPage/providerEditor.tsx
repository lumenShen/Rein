// 「模型与服务商」分段：页首摘要、当前生效模型、渠道清单，以及新建 / 编辑 / 详情子视图。
//
// 从 `AiSettingsPage.tsx`（2244 行）按顶层声明机械切出，约 940 行。
// 内部按 `subview()` 分成「列表」与「表单 / 详情」两条路径；这两条路径的字面边界
// 与 JSX 闭合交错（`<If>` 与 `<View>` 互相包夹），自动切分会让标签配错位，
// 所以暂不拆——**拆之前必须手工确认每个 `<If>` 的闭合行**。


import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import type {
  ConnectorsResponse,
  MemoriesResponse,
  ProfileResponse,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "../../host/http";
import { glass } from "../../lib/glassRuntime";
import {
  capabilityLabel,
  formatTokenCount,
  modelMeta,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} from "../../lib/aiModel";
import { cardOutline, focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { Signal } from "nsh";
import { PROVIDER_PRESETS } from "./constants";
import { buttonStyle, groupStyle, inputStyle } from "./shared";

type ProviderPreset = (typeof PROVIDER_PRESETS)[number];

/**
 * 「模型与服务商」的新建 / 编辑表单（`subview() !== "list" && formOpen()`）。
 *
 * 从 `providers.tsx` 拆出。signal 直接透传，所有权留在 `ProvidersTab`——
 * 列表摘要、保存校验与删除确认读的是同一份草稿。
 *
 * 边界取自 `<If when={formOpen()}>` 的第 563 行与其闭合的第 702 行。
 */
export interface ProviderEditorViewProps {
  readonly narrow: () => boolean;
  readonly busy: boolean;
  readonly formOpen: () => boolean;
  readonly subview: Signal<"list" | "detail" | "create" | "edit">;
  readonly maskedKeyHint: Signal<string | null>;
  readonly formError: Signal<string | null>;
  readonly editingId: Signal<string | null>;
  readonly draftId: Signal<string>;
  readonly draftName: Signal<string>;
  readonly draftBaseUrl: Signal<string>;
  readonly draftApiKey: Signal<string>;
  readonly draftModelList: Signal<string>;
  readonly onApplyPreset: (preset: ProviderPreset) => void;
  readonly onSubmitForm: () => void;
  readonly onCancelForm: () => void;
}

export function ProviderEditorView(props: ProviderEditorViewProps) {
  const c = () => palette();
  const {
    narrow,
    formOpen,
    subview,
    maskedKeyHint,
    formError,
    editingId,
    draftId,
    draftName,
    draftBaseUrl,
    draftApiKey,
    draftModelList,
    onApplyPreset,
    onSubmitForm,
    onCancelForm,
  } = props;
  return (
            <If when={formOpen()}>
              <If when={subview() === "create"}>
                <View class="flex-col" style={{ gap: 6 }}>
                  <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
                    快速模板
                  </Text>
                  <View class="flex-row flex-wrap" style={{ gap: 6 }}>
                    {PROVIDER_PRESETS.map((preset) => (
                      <View focusVisibleStyle={focusRing()}
                        role="button"
                        onPress={() => onApplyPreset(preset)}
                        class="items-center justify-center"
                        style={{
                          height: narrow() ? 34 : 28,
                          paddingLeft: 12,
                          paddingRight: 12,
                          borderRadius: 17,
                          backgroundColor: c().fill2,
                        }}
                      >
                        <Text style={{ color: c().accentText, fontSize: 12 }}>{preset.label}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              </If>

              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
                连接
              </Text>
              <View style={{ ...groupStyle(narrow()), padding: narrow() ? METRICS.cardPadNarrow : METRICS.cardPad, gap: 12 }}>
                <View class="flex-col" style={{ gap: 4 }}>
                  <Text style={{ color: c().label2, fontSize: 11 }}>
                    服务商标识（小写字母、数字、- 或 _）
                  </Text>
                  <Input
                    value={draftId()}
                    placeholder="例如 deepseek 或 opencode"
                    accessibilityLabel="服务商标识"
                    disabled={editingId() !== null}
                    style={inputStyle(narrow())}
                    onChange={({ value }) => draftId.set(value)}
                  />
                </View>

                <View class="flex-col" style={{ gap: 4 }}>
                  <Text style={{ color: c().label2, fontSize: 11 }}>显示名称（可选）</Text>
                  <Input
                    value={draftName()}
                    placeholder="例如 DeepSeek 官方"
                    accessibilityLabel="服务商显示名称"
                    style={inputStyle(narrow())}
                    onChange={({ value }) => draftName.set(value)}
                  />
                </View>

                <View class="flex-col" style={{ gap: 4 }}>
                  <Text style={{ color: c().label2, fontSize: 11 }}>API 基址</Text>
                  <Input
                    value={draftBaseUrl()}
                    placeholder="https://api.deepseek.com/v1"
                    accessibilityLabel="API 基址"
                    style={{ ...inputStyle(narrow()), fontFamily: MONO_FONT }}
                    onChange={({ value }) => draftBaseUrl.set(value)}
                  />
                  <Text style={{ color: c().label3, fontSize: 10.5 }}>
                    填到 /v1 这一层，不要填 /chat/completions。
                  </Text>
                </View>

                <View class="flex-col" style={{ gap: 4 }}>
                  <Text style={{ color: c().label2, fontSize: 11 }}>API Key</Text>
                  <Input
                    value={draftApiKey()}
                    placeholder={editingId() ? "留空不修改已有密钥" : "sk-..."}
                    accessibilityLabel="API Key"
                    style={{ ...inputStyle(narrow()), fontFamily: MONO_FONT }}
                    onChange={({ value }) => draftApiKey.set(value)}
                  />
                  <If when={maskedKeyHint() !== null}>
                    <Text style={{ color: c().label3, fontSize: 10.5, fontFamily: MONO_FONT }}>
                      {`已保存，留空则不修改 · 当前：${maskedKeyHint() ?? ""}`}
                    </Text>
                  </If>
                </View>
              </View>

              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
                模型
              </Text>
              <View style={{ ...groupStyle(narrow()), padding: narrow() ? METRICS.cardPadNarrow : METRICS.cardPad, gap: 8 }}>
                <Input
                  value={draftModelList()}
                  placeholder="-all,+deepseek-v4.1-flash=DeepSeek V4 Flash<1048576:fc:reasoning>"
                  accessibilityLabel="模型列表"
                  style={{ ...inputStyle(narrow()), fontFamily: MONO_FONT }}
                  onChange={({ value }) => draftModelList.set(value)}
                />
                <Text style={{ color: c().label3, fontSize: 10.5 }}>
                  兼容 LobeHub 语法：-all,+模型ID=显示名&lt;上下文:fc:vision:reasoning&gt;
                </Text>
              </View>

              <If when={formError() !== null}>
                <Text style={{ color: c().dangerText, fontSize: 12 }}>{formError() ?? ""}</Text>
              </If>

              <View class="flex-row items-center" style={{ gap: 8, marginTop: 2 }}>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel="保存服务商"
                  disabled={props.busy}
                  onPress={onSubmitForm}
                  class="flex-row items-center justify-center"
                  style={{
                    ...buttonStyle(narrow(), true),
                    flexGrow: 1,
                    height: narrow() ? 46 : 38,
                    opacity: props.busy ? 0.5 : 1,
                  }}
                >
                  <Text style={{ color: c().accentContrast, fontSize: 13, fontWeight: 600 }}>
                    {props.busy ? "保存中…" : "保存并生效"}
                  </Text>
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  onPress={onCancelForm}
                  class="flex-row items-center justify-center"
                  style={{
                    ...buttonStyle(narrow()),
                    height: narrow() ? 46 : 38,
                    paddingLeft: 18,
                    paddingRight: 18,
                  }}
                >
                  <Text style={{ color: c().label2, fontSize: 13 }}>取消</Text>
                </View>
              </View>
            </If>
  );
}
