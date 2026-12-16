// AI 控制中心：模型与服务商、记忆与每日总结（Reflect）、工具自动放行管理。
//
// 本页面遵循 docs/design/model-provider-onboarding.md 的三条准则：
// - 准则 A（自证）：每个配置项都展示服务端实际读到的值（打码密钥、规范化地址、配置文件路径）；
// - 准则 B（说人话）：校验与连通性错误原文直出，不吞掉上游消息；
// - 准则 C（透明）：被忽略的配置警告、退回默认模型、损坏记忆行数全部显式呈现。

import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../components/Icon";
import type { IconName } from "../icons";
import type {
  ConnectorsResponse,
  MemoriesResponse,
  ProfileResponse,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "../host/http";
import { glass } from "../lib/glassRuntime";
import {
  capabilityLabel,
  formatTokenCount,
  modelMeta,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} from "../lib/aiModel";
import { cardOutline, focusRing, inputThemeColors, METRICS, palette } from "../theme";

export type AiSettingsTab = "providers" | "memory" | "approvals" | "connectors";

export interface AiSettingsNotice {
  readonly ok: boolean;
  readonly text: string;
}

export interface ProviderFormDraft {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelList: string;
}

export interface AiSettingsPageProps {
  readonly activeTab: AiSettingsTab;
  readonly onSelectTab: (tab: AiSettingsTab) => void;
  readonly onBackToAi: () => void;
  // 模型与服务商
  readonly providers?: ProvidersResponse;
  readonly providersError?: string | null;
  readonly providerBusy?: boolean;
  readonly providerNotice?: AiSettingsNotice | null;
  readonly onSelectModel: (modelId: string) => void;
  readonly onTestProvider: (providerId: string) => void;
  readonly onOpenModelPicker?: () => void;
  readonly onSaveProvider: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onDeleteProvider: (providerId: string) => void;
  readonly onRefreshProviders: () => void;
  // 记忆与每日 Reflect
  readonly memories?: MemoriesResponse;
  readonly memoriesError?: string | null;
  readonly memoryBusy?: boolean;
  readonly memoryNotice?: AiSettingsNotice | null;
  readonly onCreateMemory: (content: string) => Promise<boolean>;
  readonly onDeleteMemory: (memoryId: string) => void;
  readonly reflectBusy?: boolean;
  readonly reflectResult?: ReflectResponse | null;
  readonly reflectError?: string | null;
  readonly onRunReflect: (force: boolean) => void;
  // 自动放行与工具权限
  readonly standing?: StandingApprovalsResponse;
  readonly standingError?: string | null;
  readonly standingBusy?: boolean;
  readonly standingNotice?: AiSettingsNotice | null;
  readonly onRevokeStanding: (toolName: string) => void;
  readonly onRefreshStanding: () => void;
  // 用户画像（每次聊天完整注入）
  readonly profile?: ProfileResponse;
  readonly profileError?: string | null;
  readonly profileBusy?: boolean;
  readonly profileNotice?: AiSettingsNotice | null;
  readonly onSaveProfile: (text: string) => Promise<boolean>;
  // AI 连接器：工具分组的导入与开关
  readonly connectors?: ConnectorsResponse;
  readonly connectorsError?: string | null;
  readonly connectorsBusy?: boolean;
  readonly connectorsNotice?: AiSettingsNotice | null;
  readonly onPatchConnector: (
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ) => Promise<boolean>;
  readonly onRefreshConnectors: () => void;
  readonly narrow?: boolean;
}

const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';

const TABS: readonly { readonly id: AiSettingsTab; readonly label: string }[] = [
  { id: "providers", label: "模型与服务商" },
  { id: "memory", label: "记忆与画像" },
  { id: "approvals", label: "自动放行" },
  { id: "connectors", label: "连接器" },
];

const PROVIDER_PRESETS: readonly {
  readonly label: string;
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly modelList: string;
}[] = [
  {
    label: "DeepSeek 官方",
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    modelList: "-all,+deepseek-chat=DeepSeek Chat<65536:fc>,+deepseek-reasoner=DeepSeek R1<65536:reasoning>",
  },
  {
    label: "OpenAI 兼容网关",
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    modelList: "-all,+gpt-4o-mini=GPT-4o mini<128000:fc:vision>,+gpt-4o=GPT-4o<128000:fc:vision>",
  },
  {
    label: "本地 vLLM / Ollama",
    id: "local",
    name: "本地模型",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelList: "-all,+qwen2.5:14b=Qwen 2.5 14B<32768:fc>",
  },
];

function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

function buttonStyle(narrow: boolean, primary = false): ViewStyle {
  const c = palette();
  return {
    height: narrow ? 38 : 30,
    paddingLeft: narrow ? 14 : 12,
    paddingRight: narrow ? 14 : 12,
    gap: 6,
    borderRadius: narrow ? 19 : METRICS.radiusCtl,
    backgroundColor: primary ? c.accent : c.ctlBg,
    boxShadow: primary ? undefined : c.ctlShadow,
  };
}

function inputStyle(narrow: boolean) {
  const c = palette();
  return {
    height: narrow ? 40 : 34,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: narrow ? 10 : 8,
    backgroundColor: c.fill2,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
    ...inputThemeColors("solid", narrow),
    fontSize: narrow ? 14 : 13,
  };
}

function formatDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function riskBadge(risk: string): { label: string; color: string; bg: string } {
  const c = palette();
  if (risk === "destructive") {
    return { label: "不可撤销", color: c.danger, bg: c.dangerSoft };
  }
  if (risk === "writes_own_data") {
    return { label: "写入你的数据", color: c.warning, bg: c.warningSoft };
  }
  return { label: "只读", color: c.success, bg: c.successSoft };
}

function serializeModelList(provider: ProviderView): string {
  if (provider.models.length === 0) return "";
  const entries = provider.models.map((m) => {
    const deploy = m.deployment ? `->${m.deployment}` : "";
    const alias = m.display_name && m.display_name !== m.id ? `=${m.display_name}` : "";
    const metaParts: string[] = [];
    if (m.max_tokens && m.max_tokens > 0) metaParts.push(String(m.max_tokens));
    for (const cap of m.capabilities) metaParts.push(cap);
    const meta = metaParts.length > 0 ? `<${metaParts.join(":")}>` : "";
    return `+${m.id}${deploy}${alias}${meta}`;
  });
  return `-all,${entries.join(",")}`;
}

function NoticeBanner(props: { readonly notice: AiSettingsNotice }) {
  const c = () => palette();
  const tone = () => (props.notice.ok ? c().success : c().danger);
  const bg = () => (props.notice.ok ? c().successSoft : c().dangerSoft);
  return (
    <View
      class="flex-row items-center"
      style={{
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 9,
        paddingBottom: 9,
        borderRadius: 10,
        backgroundColor: bg(),
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone() }} />
      <Text style={{ color: tone(), fontSize: 12, flex: 1 }}>{props.notice.text}</Text>
    </View>
  );
}

function hostOf(url: string): string {
  return url.replace(/^https?:\/\//, "").split("/")[0] || url;
}

const CONNECTOR_ICON_NAMES: ReadonlySet<string> = new Set([
  "timer",
  "calendar",
  "note",
  "user",
  "repeat",
  "plugin",
  "grid",
  "spark",
  "lock",
]);

function connectorIcon(raw: string | undefined): IconName {
  return (raw && CONNECTOR_ICON_NAMES.has(raw) ? raw : "plugin") as IconName;
}

function ProviderAvatar(props: {
  readonly provider: ProviderView;
  readonly size: number;
}) {
  const c = () => palette();
  return (
    <View
      class="items-center justify-center"
      style={{
        width: props.size,
        height: props.size,
        borderRadius: props.size / 2,
        backgroundColor: c().fill3,
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          color: c().label1,
          fontSize: Math.round(props.size * 0.42),
          fontWeight: 700,
        }}
      >
        {providerInitial(props.provider)}
      </Text>
    </View>
  );
}

function groupStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? { borderRadius: 16, ...glass("panel"), boxShadow: c.hairlineShadow }
    : {
        borderRadius: 12,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

function ProvidersTab(props: {
  readonly view?: ProvidersResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onSelectModel: (modelId: string) => void;
  readonly onTestProvider: (providerId: string) => void;
  readonly onSaveProvider: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onDeleteProvider: (providerId: string) => void;
  readonly onRefresh: () => void;
  readonly onOpenModelPicker?: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const view = () => props.view;

  type Subview = "list" | "detail" | "create" | "edit";
  const subview = signal<Subview>("list");
  const selectedProviderId = signal<string | null>(null);
  // 新增 / 编辑表单状态
  const editingId = signal<string | null>(null);
  const maskedKeyHint = signal<string | null>(null);
  const draftId = signal("");
  const draftName = signal("");
  const draftBaseUrl = signal("");
  const draftApiKey = signal("");
  const draftModelList = signal("");
  const formError = signal<string | null>(null);
  const confirmDelete = signal(false);

  const formOpen = () => subview() === "create" || subview() === "edit";
  const detailOpen = () => subview() === "detail" && selectedProvider() !== undefined;

  const activeProvider = () => {
    const current = view();
    if (!current) return undefined;
    const id = current.active?.provider;
    return current.providers.find((provider) => provider.id === id) ?? current.providers[0];
  };
  const activeModel = () => {
    const provider = activeProvider();
    const modelId = view()?.active?.model;
    if (!provider || !modelId) return undefined;
    return provider.models.find((model) => model.id === modelId);
  };

  function selectedProvider(): ProviderView | undefined {
    const current = view();
    const id = selectedProviderId();
    if (!current || !id) return undefined;
    return current.providers.find((provider) => provider.id === id);
  }
  const selectedName = () => selectedProvider()?.name || selectedProvider()?.id || "";
  const selectedUsable = () => {
    const provider = selectedProvider();
    return provider ? providerIsUsable(provider) : false;
  };
  const selectedHost = () => hostOf(selectedProvider()?.base_url ?? "");
  const selectedModels = () => selectedProvider()?.models ?? [];

  /** 回到渠道列表（详情、编辑、添加都共用同一页内子视图，不另开 Sheet）。 */
  const returnToList = () => {
    subview.set("list");
    selectedProviderId.set(null);
    confirmDelete.set(false);
    formError.set(null);
  };

  const openCreateForm = () => {
    editingId.set(null);
    maskedKeyHint.set(null);
    draftId.set("");
    draftName.set("");
    draftBaseUrl.set("");
    draftApiKey.set("");
    draftModelList.set("");
    formError.set(null);
    confirmDelete.set(false);
    selectedProviderId.set(null);
    subview.set("create");
  };

  const openDetail = (provider: ProviderView) => {
    confirmDelete.set(false);
    formError.set(null);
    selectedProviderId.set(provider.id);
    subview.set("detail");
  };

  const openEditForm = (provider: ProviderView) => {
    editingId.set(provider.id);
    maskedKeyHint.set(provider.has_key ? provider.api_key : null);
    draftId.set(provider.id);
    draftName.set(provider.name);
    draftBaseUrl.set(provider.base_url);
    draftApiKey.set("");
    draftModelList.set(serializeModelList(provider));
    formError.set(null);
    confirmDelete.set(false);
    selectedProviderId.set(provider.id);
    subview.set("edit");
  };

  const applyPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
    if (!editingId()) draftId.set(preset.id);
    draftName.set(preset.name);
    draftBaseUrl.set(preset.baseUrl);
    draftModelList.set(preset.modelList);
    formError.set(null);
  };

  const submitForm = async () => {
    const id = draftId().trim();
    const baseUrl = draftBaseUrl().trim();
    if (!id) {
      formError.set("请填写服务商标识（如 deepseek / openai，仅限小写字母、数字、- 或 _）");
      return;
    }
    if (!baseUrl) {
      formError.set("请填写 API 地址（到 /v1 这一层，不要包含 /chat/completions）");
      return;
    }
    formError.set(null);
    const ok = await props.onSaveProvider({
      id,
      name: draftName().trim() || id,
      baseUrl,
      apiKey: draftApiKey().trim(),
      modelList: draftModelList().trim(),
    });
    if (ok) returnToList();
  };

  const cancelForm = () => {
    if (subview() === "edit" && selectedProvider() !== undefined) {
      formError.set(null);
      confirmDelete.set(false);
      subview.set("detail");
      return;
    }
    returnToList();
  };

  const deleteSelected = () => {
    const provider = selectedProvider();
    if (!provider) return;
    returnToList();
    props.onDeleteProvider(provider.id);
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      {/* 错误与通知放在子视图判断之外：进入新建 / 编辑 / 详情后，读取失败提示与保存通知仍然可见。 */}
      <If when={props.error !== null && props.error !== undefined}>
        <View
          class="flex-row items-center justify-between"
          style={{
            gap: 10,
            padding: 12,
            borderRadius: 12,
            backgroundColor: c().dangerSoft,
          }}
        >
          <Text style={{ color: c().dangerText, fontSize: 12, flex: 1 }}>
            {`读取服务商配置失败：${props.error ?? ""}`}
          </Text>
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            onPress={props.onRefresh}
            class="items-center justify-center"
            style={buttonStyle(narrow())}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>重试</Text>
          </View>
        </View>
      </If>

      <If when={props.notice !== null && props.notice !== undefined}>
        <NoticeBanner notice={props.notice!} />
      </If>

      <If when={subview() === "list"}>

      {/* 页首摘要：渠道数与真正的可用数；与下方的当前模型卡一起回答"现在是什么状态" */}
      <Text style={{ color: c().label2, fontSize: 12, paddingLeft: 4 }}>
        {view() === undefined ? "正在读取服务商…" : providerCountLabel(view())}
      </Text>

      {/* 当前生效模型：点一下打开模型选择 Sheet */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 8 }}>
        <Text style={{ color: c().label3, fontSize: 11 }}>当前生效模型</Text>
        <If
          when={view() !== undefined}
          else={
            <Text style={{ color: c().label3, fontSize: 12 }}>正在读取模型配置…</Text>
          }
        >
          <If
            when={view()?.configured === true}
            else={
              <View class="flex-col" style={{ gap: 4 }}>
                <Text style={{ color: c().label1, fontSize: narrow() ? 15 : 14, fontWeight: 600 }}>
                  还没有配置模型
                </Text>
                <Text style={{ color: c().label2, fontSize: 12 }}>
                  当前使用本机离线助手处理日程、专注与笔记指令。添加一个 OpenAI 兼容服务商，填入地址与密钥后即可启用真实模型与工具调用。
                </Text>
              </View>
            }
          >
            <View focusVisibleStyle={focusRing()}
              role="button"
              disabled={props.onOpenModelPicker === undefined}
              onPress={() => props.onOpenModelPicker?.()}
              class="flex-row items-center"
              style={{
                gap: 8,
                minHeight: narrow() ? 46 : 38,
                paddingLeft: 10,
                paddingRight: 10,
                borderRadius: 12,
                backgroundColor: c().fill2,
              }}
              hoverStyle={{ backgroundColor: c().fill3 }}
            >
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  flexShrink: 0,
                  backgroundColor:
                    (view()?.warnings.length ?? 0) > 0 || view()?.active?.requested_missing
                      ? c().warning
                      : c().success,
                }}
              />
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text
                  class="truncate"
                  style={{ color: c().label1, fontSize: narrow() ? 15 : 14, fontWeight: 600 }}
                >
                  {activeModel()?.display_name || view()?.active?.model || "未选择模型"}
                </Text>
                <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>
                  {activeProvider()?.name || activeProvider()?.id || ""}
                </Text>
              </View>
              <Icon name="chevR" size={14} color={c().label3} />
            </View>

            <View class="flex-row flex-wrap items-center" style={{ gap: 6 }}>
              <If when={activeModel() !== undefined}>
                <View
                  style={{
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 2,
                    paddingBottom: 2,
                    borderRadius: 999,
                    backgroundColor: c().fill3,
                  }}
                >
                  <Text style={{ color: c().label2, fontSize: 11 }}>
                    {`${formatTokenCount(activeModel()?.max_tokens ?? null)} 上下文`}
                  </Text>
                </View>
              </If>
              {(activeModel()?.capabilities ?? []).map((cap) => (
                <View
                  style={{
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 2,
                    paddingBottom: 2,
                    borderRadius: 999,
                    backgroundColor: cap === "fc" ? c().accentSoft : c().fill3,
                  }}
                >
                  <Text style={{ color: cap === "fc" ? c().accentText : c().label2, fontSize: 11 }}>
                    {capabilityLabel(cap)}
                  </Text>
                </View>
              ))}
            </View>
            <Text style={{ color: c().label3, fontSize: 10.5 }}>
              新消息将使用这个模型；切换后只影响之后的生成。
            </Text>
          </If>
        </If>

        <If when={view()?.active?.requested_missing !== null && view()?.active?.requested_missing !== undefined}>
          <View
            style={{
              padding: 9,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warningText, fontSize: 12 }}>
              {`你指定的模型 ${view()?.active?.requested_missing ?? ""} 不在可用清单中，系统已退回使用 ${activeModel()?.display_name || view()?.active?.model || ""}。`}
            </Text>
          </View>
        </If>

        <If when={(view()?.warnings.length ?? 0) > 0}>
          <View
            class="flex-col"
            style={{
              gap: 4,
              padding: 10,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warningText, fontSize: 12, fontWeight: 600 }}>
              {`以下 ${view()?.warnings.length ?? 0} 条配置被忽略`}
            </Text>
            {(view()?.warnings ?? []).map((warning) => (
              <Text style={{ color: c().label1, fontSize: 11 }}>{`• ${warning}`}</Text>
            ))}
          </View>
        </If>
      </View>

      <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
        服务商
      </Text>

      {/* 渠道清单：只展示摘要，点进去才是连接、模型与删除 */}
      <View style={{ ...groupStyle(narrow()) }}>
        <If when={(view()?.providers.length ?? 0) === 0}>
          <Text
            style={{
              color: c().label3,
              fontSize: 12,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 12,
              paddingBottom: 6,
            }}
          >
            还没有服务商。可以从下方添加一个 OpenAI 兼容服务商。
          </Text>
        </If>
        <If when={(view()?.providers.length ?? 0) > 0}>
          <View class="flex-col">
            {(view()?.providers ?? []).map((provider) => {
              const active = () => view()?.active?.provider === provider.id;
              const usable = () => providerIsUsable(provider);
              return (
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={`服务商 ${provider.name || provider.id}`}
                  onPress={() => openDetail(provider)}
                  class="flex-row items-center"
                  style={{
                    minHeight: narrow() ? 62 : 48,
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 8,
                    paddingBottom: 8,
                  }}
                  hoverStyle={{ backgroundColor: c().fill2 }}
                >
                  <ProviderAvatar provider={provider} size={narrow() ? 38 : 32} />
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
                      <Text
                        class="truncate"
                        style={{
                          color: c().label1,
                          fontSize: narrow() ? 14.5 : 13,
                          fontWeight: 600,
                          minWidth: 0,
                        }}
                      >
                        {provider.name || provider.id}
                      </Text>
                      <If when={active()}>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 999,
                            backgroundColor: c().successSoft,
                            flexShrink: 0,
                          }}
                        >
                          <Text style={{ color: c().successText, fontSize: 9.5 }}>使用中</Text>
                        </View>
                      </If>
                    </View>
                    <Text
                      class="truncate"
                      style={{ color: c().label2, fontSize: narrow() ? 11.5 : 10.5 }}
                    >
                      {`${provider.models.length} 个模型 · ${provider.has_key ? provider.api_key : "未填写 API Key"}`}
                    </Text>
                  </View>
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 3.5,
                      backgroundColor: usable() ? c().success : c().label3,
                      flexShrink: 0,
                    }}
                  />
                  <Icon name="chevR" size={14} color={c().label3} />
                </View>
              );
            })}
          </View>
        </If>
        <View focusVisibleStyle={focusRing()}
          role="button"
          onPress={openCreateForm}
          class="flex-row items-center"
          style={{
            minHeight: narrow() ? 56 : 46,
            gap: 10,
            paddingLeft: 14,
            paddingRight: 14,
            paddingTop: 6,
            paddingBottom: 6,
          }}
          hoverStyle={{ backgroundColor: c().fill2 }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: narrow() ? 38 : 32,
              height: narrow() ? 38 : 32,
              borderRadius: narrow() ? 19 : 16,
              backgroundColor: c().fill3,
              flexShrink: 0,
            }}
          >
            <Icon name="plus" size={16} color={c().accent} />
          </View>
          <Text style={{ color: c().accentText, fontSize: narrow() ? 14 : 13, fontWeight: 500 }}>
            添加服务商
          </Text>
        </View>
      </View>

      <If when={(view()?.config_path ?? "").length > 0}>
        <View class="flex-col" style={{ gap: 2, paddingLeft: 4, paddingRight: 4 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>配置文件</Text>
          <Text style={{ color: c().label2, fontSize: 10.5, fontFamily: MONO_FONT }}>
            {view()?.config_path ?? ""}
          </Text>
        </View>
      </If>

      </If>

      <If when={subview() !== "list"}>
        <View class="flex-col" style={{ gap: 12 }}>
        <View
          class="flex-row items-center"
          style={{ gap: 10 }}
        >
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={detailOpen() ? "返回服务商列表" : "返回"}
            onPress={detailOpen() ? returnToList : cancelForm}
            class="items-center justify-center"
            style={{
              width: narrow() ? 38 : 34,
              height: narrow() ? 38 : 34,
              borderRadius: narrow() ? 19 : 17,
              backgroundColor: c().fill3,
              flexShrink: 0,
            }}
          >
            <Icon name="chevL" size={17} color={c().label1} />
          </View>
          <If
            when={detailOpen()}
            else={
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: narrow() ? 17 : 16,
                    fontWeight: 700,
                  }}
                >
                  {subview() === "create" ? "添加服务商" : "编辑服务商"}
                </Text>
                <Text style={{ color: c().label2, fontSize: 11.5 }}>
                  OpenAI 兼容 · 地址填到 /v1 这一层
                </Text>
              </View>
            }
          >
            <View class="flex-row items-center" style={{ flex: 1, minWidth: 0, gap: 10 }}>
              <If when={selectedProvider() !== undefined}>
                <ProviderAvatar provider={selectedProvider()!} size={narrow() ? 36 : 32} />
              </If>
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  class="truncate"
                  style={{
                    color: c().label1,
                    fontSize: narrow() ? 17 : 16,
                    fontWeight: 700,
                  }}
                >
                  {selectedName()}
                </Text>
                <Text class="truncate" style={{ color: c().label2, fontSize: 11.5 }}>
                  {selectedProvider() === undefined
                    ? ""
                    : `${selectedUsable() ? "可用" : "未配置密钥"} · ${selectedHost()}`}
                </Text>
              </View>
            </View>
          </If>
          <If when={detailOpen()}>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="编辑服务商"
              onPress={() => {
                const provider = selectedProvider();
                if (provider) openEditForm(provider);
              }}
              class="items-center justify-center"
              style={{
                width: narrow() ? 38 : 34,
                height: narrow() ? 38 : 34,
                borderRadius: narrow() ? 19 : 17,
                backgroundColor: c().fill3,
                flexShrink: 0,
              }}
            >
              <Icon name="edit" size={15} color={c().label1} />
            </View>
          </If>
        </View>

        <View class="flex-col" style={{ gap: 12 }}>
            <If when={detailOpen()}>
              {/* 计数与协议：先回答"这个渠道接了多少模型、什么协议" */}
              <View class="flex-row" style={{ gap: 28, paddingLeft: 4, paddingTop: 2 }}>
                <View class="flex-col" style={{ gap: 1 }}>
                  <Text style={{ color: c().label1, fontSize: 24, fontWeight: 700 }}>
                    {String(selectedModels().length)}
                  </Text>
                  <Text style={{ color: c().label2, fontSize: 11 }}>模型</Text>
                </View>
                <View class="flex-col" style={{ gap: 1 }}>
                  <Text style={{ color: c().label1, fontSize: 24, fontWeight: 700 }}>
                    OpenAI
                  </Text>
                  <Text style={{ color: c().label2, fontSize: 11 }}>协议</Text>
                </View>
              </View>

              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
                连接
              </Text>
              <View style={{ ...groupStyle(narrow()) }}>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  onPress={() => {
                    const provider = selectedProvider();
                    if (provider) openEditForm(provider);
                  }}
                  class="flex-row items-center"
                  style={{
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <Icon name="link" size={17} color={c().label2} />
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: c().label1, fontSize: 13 }}>Base URL</Text>
                    <Text class="truncate" style={{ color: c().label2, fontSize: 11 }}>
                      {selectedProvider()?.base_url ?? ""}
                    </Text>
                  </View>
                  <Icon name="chevR" size={14} color={c().label3} />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  onPress={() => {
                    const provider = selectedProvider();
                    if (provider) openEditForm(provider);
                  }}
                  class="flex-row items-center"
                  style={{
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <Icon name="lock" size={17} color={c().label2} />
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: c().label1, fontSize: 13 }}>API Key</Text>
                    <Text class="truncate" style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                      {selectedProvider()?.has_key
                        ? selectedProvider()?.api_key ?? ""
                        : "未填写 API Key"}
                    </Text>
                  </View>
                  <Icon name="chevR" size={14} color={c().label3} />
                </View>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  disabled={props.busy}
                  onPress={() => {
                    const provider = selectedProvider();
                    if (provider) props.onTestProvider(provider.id);
                  }}
                  class="flex-row items-center"
                  style={{
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                    opacity: props.busy ? 0.5 : 1,
                  }}
                >
                  <Icon name="activity" size={17} color={c().label2} />
                  <Text style={{ color: c().label1, fontSize: 13 }}>
                    {props.busy ? "测试中…" : "测试连接"}
                  </Text>
                </View>
              </View>

              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>
                {`模型 · ${selectedModels().length}`}
              </Text>
              <View style={{ ...groupStyle(narrow()) }}>
                <If
                  when={selectedModels().length > 0}
                  else={
                    <Text
                      style={{
                        color: c().label3,
                        fontSize: 12,
                        paddingLeft: 14,
                        paddingRight: 14,
                        paddingTop: 12,
                        paddingBottom: 12,
                      }}
                    >
                      还没有声明模型。点右上角编辑，填入模型列表。
                    </Text>
                  }
                >
                  {selectedModels().map((model) => {
                    const selected = () =>
                      view()?.active?.provider === selectedProvider()?.id &&
                      view()?.active?.model === model.id;
                    return (
                      <View hitSlop={7} focusVisibleStyle={focusRing()}
                        role="button"
                        disabled={props.busy}
                        onPress={() => props.onSelectModel(model.id)}
                        class="flex-row items-center"
                        style={{
                          gap: 10,
                          minHeight: narrow() ? 58 : 46,
                          paddingLeft: 14,
                          paddingRight: 14,
                          paddingTop: 8,
                          paddingBottom: 8,
                          opacity: props.busy ? 0.6 : 1,
                        }}
                        hoverStyle={{ backgroundColor: c().fill2 }}
                      >
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 15,
                            flexShrink: 0,
                            backgroundColor: selected() ? c().accentSoft : c().fill3,
                          }}
                        >
                          <Icon
                            name="spark"
                            size={15}
                            color={selected() ? c().accent : c().label2}
                          />
                        </View>
                        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text
                            class="truncate"
                            style={{
                              color: selected() ? c().accentText : c().label1,
                              fontSize: 13.5,
                              fontWeight: 600,
                            }}
                          >
                            {model.display_name || model.id}
                          </Text>
                          <Text
                            class="line-clamp-2"
                            style={{ color: c().label2, fontSize: 11 }}
                          >
                            {modelMeta(model)}
                          </Text>
                        </View>
                        <If when={selected()}>
                          <View
                            style={{
                              paddingLeft: 6,
                              paddingRight: 6,
                              paddingTop: 1,
                              paddingBottom: 1,
                              borderRadius: 999,
                              backgroundColor: c().accentSoft,
                              flexShrink: 0,
                            }}
                          >
                            <Text style={{ color: c().accentText, fontSize: 9.5 }}>使用中</Text>
                          </View>
                        </If>
                        <Icon name="chevR" size={14} color={c().label3} />
                      </View>
                    );
                  })}
                </If>
              </View>

              <View class="flex-col" style={{ gap: 6, paddingTop: 2 }}>
                <If
                  when={confirmDelete()}
                  else={
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      onPress={() => confirmDelete.set(true)}
                      class="items-center justify-center"
                      style={{
                        height: narrow() ? 44 : 36,
                        borderRadius: 12,
                        backgroundColor: c().dangerSoft,
                      }}
                    >
                      <Text style={{ color: c().dangerText, fontSize: 13, fontWeight: 600 }}>
                        删除服务商
                      </Text>
                    </View>
                  }
                >
                  <Text style={{ color: c().label2, fontSize: 11.5 }}>
                    {`删除后这个渠道的密钥与模型清单会从配置里移除，不能撤销。`}
                  </Text>
                  <View class="flex-row" style={{ gap: 8 }}>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      onPress={deleteSelected}
                      class="items-center justify-center"
                      style={{
                        flexGrow: 1,
                        height: narrow() ? 42 : 36,
                        borderRadius: 12,
                        backgroundColor: c().danger,
                      }}
                    >
                      <Text style={{ color: c().dangerContrast, fontSize: 13, fontWeight: 600 }}>
                        确认删除
                      </Text>
                    </View>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      onPress={() => confirmDelete.set(false)}
                      class="items-center justify-center"
                      style={{ ...buttonStyle(narrow()), flexGrow: 1, height: narrow() ? 42 : 36 }}
                    >
                      <Text style={{ color: c().label2, fontSize: 13 }}>取消</Text>
                    </View>
                  </View>
                </If>
              </View>
            </If>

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
                        onPress={() => applyPreset(preset)}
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
                  onPress={() => void submitForm()}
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
                  onPress={cancelForm}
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
          </View>
        </View>
      </If>
    </View>
  );
}

function MemoryTab(props: {
  readonly view?: MemoriesResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onCreate: (content: string) => Promise<boolean>;
  readonly onDelete: (memoryId: string) => void;
  readonly reflectBusy: boolean;
  readonly reflectResult?: ReflectResponse | null;
  readonly reflectError?: string | null;
  readonly onRunReflect: (force: boolean) => void;
  readonly profile?: ProfileResponse;
  readonly profileError?: string | null;
  readonly profileBusy: boolean;
  readonly profileNotice?: AiSettingsNotice | null;
  readonly onSaveProfile: (text: string) => Promise<boolean>;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const draftMemory = signal("");
  const sourceFilter = signal<"all" | "user_explicit" | "model_candidate">("all");
  const editingProfile = signal(false);
  const profileDraft = signal("");

  const entries = () => props.view?.memories ?? [];
  const filtered = () => {
    const f = sourceFilter();
    if (f === "all") return entries();
    return entries().filter((item) =>
      f === "user_explicit"
        ? item.source === "user_explicit"
        : item.source !== "user_explicit",
    );
  };

  const submitMemory = async () => {
    const content = draftMemory().trim();
    if (!content || props.busy) return;
    const ok = await props.onCreate(content);
    if (ok) draftMemory.set("");
  };

  const beginProfileEdit = () => {
    profileDraft.set(props.profile?.profile ?? "");
    editingProfile.set(true);
  };
  const saveProfileEdit = async () => {
    if (props.profileBusy) return;
    const ok = await props.onSaveProfile(profileDraft());
    if (ok) editingProfile.set(false);
  };

  const sourceLabel = (source: string) => {
    if (source === "user_explicit") return "你指定的";
    if (source === "imported") return "导入的";
    return "AI 总结的";
  };

  const reflectSummary = () => {
    const r = props.reflectResult;
    if (!r) return null;
    if (r.already_ran_today) {
      return `今天已经总结过（写入了 ${r.written ?? 0} 条）。如果需要重新提炼，可点击「强制重跑」。`;
    }
    if (r.material_count === 0) {
      return "今天暂无可总结的对话或笔记素材。";
    }
    return `扫描了 ${r.material_count} 条今日素材，新写入 ${r.memory_ids.length} 条记忆${
      r.skipped > 0 ? `，过滤跳过 ${r.skipped} 条` : ""
    }。`;
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      {/* 用户画像：每次聊天都完整注入，不是按相关度检索出来的片段 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              用户画像
            </Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              每次聊天都会把这份画像完整加入模型上下文；下面列出的记忆也会全部注入，不按相关度截断。
            </Text>
          </View>
        </View>

        <If when={!editingProfile()}>
          <View class="flex-col" style={{ gap: 8 }}>
            <View
              style={{
                padding: 12,
                borderRadius: 10,
                backgroundColor: c().fill2,
                minHeight: 44,
              }}
            >
              <Text
                style={{
                  color: (props.profile?.profile ?? "") ? c().label1 : c().label3,
                  fontSize: 13,
                }}
              >
                {(props.profile?.profile ?? "") || "还没有画像。可以记录称呼、职业、长期偏好、目标等稳定信息。"}
              </Text>
            </View>
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="编辑用户画像"
                onPress={beginProfileEdit}
                class="flex-row items-center justify-center"
                style={buttonStyle(narrow(), true)}
              >
                <Icon name="edit" size={13} color={c().accentContrast} />
                <Text style={{ color: c().accentContrast, fontSize: 12 }}>编辑画像</Text>
              </View>
              <Text style={{ color: c().label3, fontSize: 10.5, flex: 1 }}>
                {props.profile?.updated_at_ms
                  ? `上次更新：${new Date(props.profile?.updated_at_ms ?? 0).toLocaleString()}`
                  : "尚未更新"}
              </Text>
            </View>
            <Text style={{ color: c().label3, fontSize: 10.5, fontFamily: MONO_FONT }}>
              {props.profile?.config_path || ""}
            </Text>
          </View>
        </If>

        <If when={editingProfile()}>
          <View class="flex-col" style={{ gap: 8 }}>
            <Input
              multiline
              value={profileDraft()}
              placeholder="例如：称呼李雷，后端工程师；喜欢早上专注；不吃香菜。"
              accessibilityLabel="用户画像内容"
              style={{
                minHeight: 132,
                padding: 12,
                fontSize: 14,
                ...inputThemeColors("solid", narrow()),
                backgroundColor: c().fill2,
                borderRadius: 10,
              }}
              onChange={({ value }) => profileDraft.set(value)}
            />
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="保存用户画像"
                onPress={() => void saveProfileEdit()}
                class="flex-row items-center justify-center"
                style={{
                  ...buttonStyle(narrow(), true),
                  opacity: props.profileBusy ? 0.5 : 1,
                }}
              >
                <Text style={{ color: c().accentContrast, fontSize: 12 }}>
                  {props.profileBusy ? "保存中…" : "保存画像"}
                </Text>
              </View>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="取消编辑用户画像"
                onPress={() => editingProfile.set(false)}
                class="flex-row items-center justify-center"
                style={buttonStyle(narrow())}
              >
                <Text style={{ color: c().label1, fontSize: 12 }}>取消</Text>
              </View>
            </View>
          </View>
        </If>

        <If when={props.profileNotice !== null && props.profileNotice !== undefined}>
          <NoticeBanner notice={props.profileNotice!} />
        </If>
        <If when={(props.profileError ?? "") !== ""}>
          <Text style={{ color: c().dangerText, fontSize: 11.5 }}>{props.profileError}</Text>
        </If>
      </View>

      {/* 每日 Reflect 卡片 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <View class="flex-col" style={{ gap: 2, flex: 1 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              每日记忆总结（Reflect）
            </Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              每晚 21:00 后自动从当天对话与笔记中提炼长期事实（最多 5 条，自动过滤密钥与密码）。你也可以现在手动运行。
            </Text>
          </View>
        </View>

        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="立即总结今天"
            disabled={props.reflectBusy}
            onPress={() => props.onRunReflect(false)}
            class="flex-row items-center justify-center"
            style={{ ...buttonStyle(narrow(), true), opacity: props.reflectBusy ? 0.5 : 1 }}
          >
            <Icon name="spark" size={13} color={c().accentContrast} />
            <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
              {props.reflectBusy ? "总结中…" : "立即总结今天"}
            </Text>
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="强制重跑今日总结"
            disabled={props.reflectBusy}
            onPress={() => props.onRunReflect(true)}
            class="flex-row items-center justify-center"
            style={{ ...buttonStyle(narrow()), opacity: props.reflectBusy ? 0.5 : 1 }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>强制重跑</Text>
          </View>
        </View>

        <If when={props.reflectError !== null && props.reflectError !== undefined}>
          <NoticeBanner notice={{ ok: false, text: `总结失败：${props.reflectError ?? ""}` }} />
        </If>

        <If when={reflectSummary() !== null}>
          <NoticeBanner
            notice={{
              ok: !(props.reflectResult?.already_ran_today === true),
              text: reflectSummary() ?? "",
            }}
          />
        </If>
      </View>

      {/* 手动添加记忆 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>手动记一条</Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          直接写下希望 AI 长期记住的偏好或约定（例如「晚上九点之后不安排会议」），置信度为 95%。
        </Text>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <Input
            class="flex-1"
            value={draftMemory()}
            placeholder="输入要让 AI 记住的事实或偏好…"
            accessibilityLabel="新增记忆内容"
            style={inputStyle(narrow())}
            onChange={({ value }) => draftMemory.set(value)}
          />
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="记住这条"
            disabled={props.busy || draftMemory().trim().length === 0}
            onPress={() => void submitMemory()}
            class="items-center justify-center"
            style={{
              ...buttonStyle(narrow(), true),
              opacity: props.busy || draftMemory().trim().length === 0 ? 0.5 : 1,
            }}
          >
            <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>记住</Text>
          </View>
        </View>
        <If when={props.notice !== null && props.notice !== undefined}>
          <NoticeBanner notice={props.notice!} />
        </If>
      </View>

      {/* 记忆列表 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`已记住的事实（${entries().length}）`}
          </Text>
          <View class="flex-row items-center" style={{ gap: 4 }}>
            {(
              [
                { id: "all", label: "全部" },
                { id: "user_explicit", label: "你指定的" },
                { id: "model_candidate", label: "AI 总结的" },
              ] as const
            ).map((opt) => (
              <View hitSlop={10} focusVisibleStyle={focusRing()}
                role="button"
                onPress={() => sourceFilter.set(opt.id)}
                class="items-center justify-center"
                style={{
                  height: 24,
                  paddingLeft: 9,
                  paddingRight: 9,
                  borderRadius: 12,
                  backgroundColor: sourceFilter() === opt.id ? c().accentSoft : c().fill3,
                }}
              >
                <Text
                  style={{
                    color: sourceFilter() === opt.id ? c().accentText : c().label2,
                    fontSize: 11,
                  }}
                >
                  {opt.label}
                </Text>
              </View>
            ))}
          </View>
        </View>

        <If when={(props.view?.corrupt_lines ?? 0) > 0}>
          <View
            style={{
              padding: 9,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warningText, fontSize: 12 }}>
              {`记忆文件中有 ${props.view?.corrupt_lines ?? 0} 行损坏无法解析，请检查下方文件位置。`}
            </Text>
          </View>
        </If>

        <If when={props.error}>
          <Text style={{ color: c().dangerText, fontSize: 12 }}>
            {`读取记忆失败：${props.error ?? ""}`}
          </Text>
        </If>

        <If
          when={filtered().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12, paddingTop: 6, paddingBottom: 6 }}>
              {entries().length === 0
                ? "AI 还没记住任何事。你可以在上方手动添加一条，或运行今日总结。"
                : "当前筛选条件下没有记忆条目。"}
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {filtered().map((entry) => (
              <View
                class="flex-row items-start justify-between"
                style={{
                  gap: 10,
                  paddingTop: 8,
                  paddingBottom: 8,
                  borderBottomWidth: 1,
                  borderBottomColor: c().separator,
                }}
              >
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 0 }}>
                  <Text style={{ color: c().label1, fontSize: 13 }}>{entry.content}</Text>
                  <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
                    <Text style={{ color: c().label3, fontSize: 11 }}>
                      {`${sourceLabel(entry.source)} · 置信度 ${Math.round(entry.confidence * 100)}%`}
                    </Text>
                    <If when={entry.created_at > 0}>
                      <Text style={{ color: c().label3, fontSize: 11 }}>
                        {formatDate(entry.created_at)}
                      </Text>
                    </If>
                  </View>
                </View>
                <View hitSlop={9} focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={`删除记忆 ${entry.content}`}
                  disabled={props.busy}
                  onPress={() => props.onDelete(entry.memory_id)}
                  class="items-center justify-center"
                  style={{
                    height: 26,
                    paddingLeft: 9,
                    paddingRight: 9,
                    borderRadius: 13,
                    backgroundColor: c().fill3,
                    opacity: props.busy ? 0.5 : 1,
                  }}
                >
                  <Text style={{ color: c().dangerText, fontSize: 11 }}>删除</Text>
                </View>
              </View>
            ))}
          </View>
        </If>

        <If when={(props.view?.config_path ?? "").length > 0}>
          <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
            <Text style={{ color: c().label3, fontSize: 11 }}>存储文件</Text>
            <Text style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
              {props.view?.config_path ?? ""}
            </Text>
          </View>
        </If>
      </View>
    </View>
  );
}

function ApprovalsTab(props: {
  readonly view?: StandingApprovalsResponse;
  readonly error?: string | null;
  readonly busy: boolean;
  readonly notice?: AiSettingsNotice | null;
  readonly onRevoke: (toolName: string) => void;
  readonly onRefresh: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const standing = () => props.view?.standing ?? [];
  const tools = () => props.view?.tools ?? [];

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <If when={props.error}>
        <View
          class="flex-row items-center justify-between"
          style={{
            gap: 10,
            padding: 12,
            borderRadius: 12,
            backgroundColor: c().dangerSoft,
          }}
        >
          <Text style={{ color: c().dangerText, fontSize: 12, flex: 1 }}>
            {`读取自动放行列表失败：${props.error ?? ""}`}
          </Text>
          <View focusVisibleStyle={focusRing()}
            role="button"
            onPress={props.onRefresh}
            class="items-center justify-center"
            style={buttonStyle(narrow())}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>重试</Text>
          </View>
        </View>
      </If>

      <If when={props.notice !== null && props.notice !== undefined}>
        <NoticeBanner notice={props.notice!} />
      </If>

      {/* 已放行工具列表 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-col" style={{ gap: 3 }}>
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {`已设「以后都不用问」的工具（${standing().length}）`}
          </Text>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            这些工具在你的账号下会自动执行（不区分参数，跨会话、跨重启生效）。点击「撤销」后，下次调用会重新弹窗向你确认。
          </Text>
        </View>

        <If
          when={standing().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12, paddingTop: 4, paddingBottom: 4 }}>
              目前没有任何工具被设为自动放行。每次 AI 需要写入或修改你的数据时，都会先弹窗征求同意。
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {standing().map((item) => {
              const badge = riskBadge(item.risk);
              return (
                <View
                  class="flex-row items-center justify-between"
                  style={{
                    gap: 10,
                    paddingTop: 8,
                    paddingBottom: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: c().separator,
                  }}
                >
                  <View class="flex-col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                    <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                      <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
                        {item.title}
                      </Text>
                      <View
                        style={{
                          paddingLeft: 6,
                          paddingRight: 6,
                          paddingTop: 1,
                          paddingBottom: 1,
                          borderRadius: 999,
                          backgroundColor: badge.bg,
                        }}
                      >
                        <Text style={{ color: badge.color, fontSize: 10 }}>{badge.label}</Text>
                      </View>
                    </View>
                    <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                      {`${item.tool}${item.created_at_ms > 0 ? ` · 放行于 ${formatDate(item.created_at_ms)}` : ""}`}
                    </Text>
                  </View>
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`撤销 ${item.tool} 自动放行`}
                    disabled={props.busy}
                    onPress={() => props.onRevoke(item.tool)}
                    class="items-center justify-center"
                    style={{ ...buttonStyle(narrow()), opacity: props.busy ? 0.5 : 1 }}
                  >
                    <Text style={{ color: c().dangerText, fontSize: 12 }}>撤销放行</Text>
                  </View>
                </View>
              );
            })}
          </View>
        </If>
      </View>

      {/* 服务端已注册工具一览 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
          {`AI 可用工具清单（${tools().length}）`}
        </Text>
        <If
          when={tools().length > 0}
          else={
            <Text style={{ color: c().label2, fontSize: 12 }}>
              暂未获取到服务端已注册的工具清单。
            </Text>
          }
        >
          <View class="flex-col" style={{ gap: 8 }}>
            {tools().map((tool) => {
              const badge = riskBadge(tool.risk);
              const isStanding = standing().some((s) => s.tool === tool.name);
              return (
                <View
                  class="flex-row items-center justify-between"
                  style={{
                    gap: 10,
                    paddingTop: 6,
                    paddingBottom: 6,
                    borderBottomWidth: 1,
                    borderBottomColor: c().separator,
                  }}
                >
                  <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                    <Text style={{ color: c().label1, fontSize: 13 }}>{tool.summary}</Text>
                    <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                      {tool.name}
                    </Text>
                  </View>
                  <View class="flex-row items-center" style={{ gap: 6 }}>
                    <If when={isStanding}>
                      <View
                        style={{
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 2,
                          paddingBottom: 2,
                          borderRadius: 999,
                          backgroundColor: c().accentSoft,
                        }}
                      >
                        <Text style={{ color: c().accentText, fontSize: 10 }}>已自动放行</Text>
                      </View>
                    </If>
                    <View
                      style={{
                        paddingLeft: 7,
                        paddingRight: 7,
                        paddingTop: 2,
                        paddingBottom: 2,
                        borderRadius: 999,
                        backgroundColor: badge.bg,
                      }}
                    >
                      <Text style={{ color: badge.color, fontSize: 10 }}>{badge.label}</Text>
                    </View>
                  </View>
                </View>
              );
            })}
          </View>
        </If>
      </View>
    </View>
  );
}

/** AI 连接器：把工具按能力分组，从库里导入、一键开关。 */
function ConnectorsTab(props: {
  readonly view?: ConnectorsResponse;
  readonly error?: string | null;
  readonly notice?: AiSettingsNotice | null;
  readonly busy: boolean;
  readonly onPatchConnector: (
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ) => Promise<boolean>;
  readonly onRefresh: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const connectors = () => props.view?.connectors ?? [];
  const enabledCount = () => connectors().filter((item) => item.installed && item.enabled).length;
  const installedCount = () => connectors().filter((item) => item.installed).length;
  const ordered = () => [
    ...connectors().filter((item) => item.installed),
    ...connectors().filter((item) => !item.installed),
  ];
  const riskLabel = (risk: string) => {
    if (risk === "read_only") return "只读";
    if (risk === "destructive") return "不可逆，需确认";
    return "会改数据，需确认";
  };
  const patch = async (
    id: string,
    change: { installed?: boolean; enabled?: boolean },
  ) => {
    if (props.busy) return;
    await props.onPatchConnector(id, change);
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 700 }}>
          连接器库
        </Text>
        <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 17 }}>
          连接器 = 一组工具。从库里「导入」后即可一键开关；关闭会立刻从模型的可用工具里移除，
          不需要改配置。每次聊天模型看到的工具清单就是这里启用的那些。
        </Text>
        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <View
            style={{
              paddingLeft: 9,
              paddingRight: 9,
              paddingTop: 4,
              paddingBottom: 4,
              borderRadius: 999,
              backgroundColor: c().accentSoft,
            }}
          >
            <Text style={{ color: c().accentText, fontSize: 11 }}>
              {`已启用 ${enabledCount()} · 已导入 ${installedCount()}`}
            </Text>
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="刷新连接器"
            onPress={() => props.onRefresh()}
            class="flex-row items-center justify-center"
            style={buttonStyle(narrow())}
          >
            <Icon name="sync" size={12} color={c().label1} />
            <Text style={{ color: c().label1, fontSize: 11.5 }}>刷新</Text>
          </View>
        </View>
        <Text style={{ color: c().label3, fontSize: 10.5, fontFamily: MONO_FONT }}>
          {props.view?.config_path || ""}
        </Text>
      </View>

      <If when={props.notice !== null && props.notice !== undefined}>
        <NoticeBanner notice={props.notice!} />
      </If>
      {/* 连接器读取失败与自动放行列表同一套错误横幅 + 重试入口。 */}
      <If when={(props.error ?? "") !== ""}>
        <View
          class="flex-row items-center justify-between"
          style={{
            gap: 10,
            padding: 12,
            borderRadius: 12,
            backgroundColor: c().dangerSoft,
          }}
        >
          <Text style={{ color: c().dangerText, fontSize: 12, flex: 1 }}>
            {`读取连接器列表失败：${props.error ?? ""}`}
          </Text>
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            onPress={props.onRefresh}
            class="items-center justify-center"
            style={buttonStyle(narrow())}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>重试</Text>
          </View>
        </View>
      </If>

      <If
        when={connectors().length > 0}
        else={
          <Text style={{ color: c().label2, fontSize: 12 }}>
            暂无连接器。连上宿主后这里会出现可导入的工具库。
          </Text>
        }
      >
        <View class="flex-col" style={{ gap: 10 }}>
          {ordered().map((connector) => {
            const active = connector.installed && connector.enabled;
            return (
              <View
                class="flex-col"
                style={{ ...cardStyle(narrow()), gap: 10 }}
              >
                <View class="flex-row items-center" style={{ gap: 10 }}>
                  <View
                    class="items-center justify-center"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: active ? c().accentSoft : c().fill3,
                      flexShrink: 0,
                    }}
                  >
                    <Icon
                      name={connectorIcon(connector.icon)}
                      size={17}
                      color={active ? c().accent : c().label2}
                    />
                  </View>
                  <View class="flex-col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                    <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                      <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
                        {connector.name}
                      </Text>
                      <Text style={{ color: c().label3, fontSize: 10, fontFamily: MONO_FONT }}>
                        {connector.id}
                      </Text>
                      <If when={connector.is_loop}>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 999,
                            backgroundColor: c().accentSoft,
                          }}
                        >
                          <Text style={{ color: c().accentText, fontSize: 9.5 }}>loop</Text>
                        </View>
                      </If>
                    </View>
                    <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 16 }}>
                      {connector.description}
                    </Text>
                  </View>
                  <If when={!connector.installed}>
                    <View hitSlop={10} focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`从连接器库导入${connector.name}`}
                      onPress={() => void patch(connector.id, { installed: true })}
                      class="flex-row items-center justify-center"
                      style={{
                        ...buttonStyle(narrow(), true),
                        opacity: props.busy ? 0.5 : 1,
                        flexShrink: 0,
                      }}
                    >
                      <Icon name="plus" size={12} color={c().accentContrast} />
                      <Text style={{ color: c().accentContrast, fontSize: 11.5 }}>
                        导入
                      </Text>
                    </View>
                  </If>
                  <If when={connector.installed}>
                    <View hitSlop={10} focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`${connector.name}连接器开关`}
                      accessibilityState={{ checked: active }}
                      onPress={() =>
                        void patch(connector.id, { enabled: !connector.enabled })
                      }
                      class="flex-row items-center"
                      style={{
                        width: 42,
                        height: 25,
                        padding: 3,
                        borderRadius: 13,
                        backgroundColor: active ? c().accent : c().fill3,
                        opacity: props.busy ? 0.5 : 1,
                        justifyContent: active ? "flex-end" : "flex-start",
                        flexShrink: 0,
                      }}
                    >
                      <View
                        style={{
                          width: 19,
                          height: 19,
                          borderRadius: 10,
                          backgroundColor: "#ffffff",
                          boxShadow: "0 1px 2px rgba(0,0,0,0.18)",
                        }}
                      />
                    </View>
                  </If>
                </View>

                <View class="flex-col" style={{ gap: 5 }}>
                  {connector.tools.map((entry) => (
                    <View
                      class="flex-row items-center justify-between"
                      style={{ gap: 8 }}
                    >
                      <View class="flex-col" style={{ gap: 1, flex: 1, minWidth: 0 }}>
                        <Text style={{ color: c().label1, fontSize: 11.5, fontFamily: MONO_FONT }}>
                          {entry.name}
                        </Text>
                        <Text style={{ color: c().label3, fontSize: 10.5 }}>
                          {entry.summary}
                        </Text>
                      </View>
                      <Text
                        style={{
                          color:
                            entry.risk === "read_only" ? c().label2 : c().warning,
                          fontSize: 10,
                          flexShrink: 0,
                        }}
                      >
                        {riskLabel(entry.risk)}
                      </Text>
                    </View>
                  ))}
                </View>

                <If when={connector.installed}>
                  <View
                    class="flex-row items-center"
                    style={{ gap: 8, justifyContent: "space-between" }}
                  >
                    <Text style={{ color: c().label3, fontSize: 10.5 }}>
                      {active ? "已启用，模型可以使用这些工具" : "已导入但已关闭，模型看不到这些工具"}
                    </Text>
                    <View focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel={`移除${connector.name}连接器`}
                      onPress={() => void patch(connector.id, { installed: false })}
                      class="flex-row items-center justify-center"
                      style={{
                        ...buttonStyle(narrow()),
                        opacity: props.busy ? 0.5 : 1,
                      }}
                    >
                      <Text style={{ color: c().label2, fontSize: 11 }}>移除</Text>
                    </View>
                  </View>
                </If>
              </View>
            );
          })}
        </View>
      </If>
    </View>
  );
}

/** AI 控制中心页（模型服务商 / 记忆与每日 Reflect / 自动放行权限 / AI 连接器）。 */
export function AiSettingsPage(props: AiSettingsPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;

  return (
    <View
      class="flex-col"
      style={{
        width: "100%",
        maxWidth: 760,
        alignSelf: "center",
        paddingTop: narrow() ? 8 : 0,
        paddingBottom: narrow() ? 24 : 32,
        gap: 14,
      }}
    >
      {/* 顶部标题与分段切换 */}
      <View class="flex-row items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <If when={!narrow()}>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="返回 AI 对话"
              onPress={props.onBackToAi}
              class="flex-row items-center justify-center"
              style={buttonStyle(false)}
              hoverStyle={{ backgroundColor: c().fill2 }}
            >
              <Icon name="chevL" size={14} color={c().label1} />
              <Text style={{ color: c().label1, fontSize: 12 }}>返回对话</Text>
            </View>
          </If>
          <Text style={{ color: c().label1, fontSize: narrow() ? 19 : 16, fontWeight: 700 }}>
            AI 控制中心
          </Text>
        </View>

        {/* 分段控件 */}
        <View
          role="group"
          accessibilityLabel="AI 管理分区"
          class="flex-row items-center"
          style={{
            padding: 3,
            borderRadius: 10,
            gap: 2,
            flexWrap: "wrap",
            backgroundColor: c().fill3,
          }}
        >
          {TABS.map((tab) => {
            const active = () => props.activeTab === tab.id;
            return (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityState={{ pressed: active() }}
                onPress={() => props.onSelectTab(tab.id)}
                class="items-center justify-center"
                style={{
                  height: narrow() ? 32 : 26,
                  paddingLeft: narrow() ? 12 : 10,
                  paddingRight: narrow() ? 12 : 10,
                  borderRadius: 8,
                  backgroundColor: active() ? c().ctlBg : "transparent",
                  boxShadow: active() ? c().ctlShadow : undefined,
                }}
              >
                <Text
                  style={{
                    color: active() ? c().label1 : c().label2,
                    fontSize: narrow() ? 13 : 12,
                    fontWeight: active() ? 600 : 400,
                  }}
                >
                  {tab.label}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      <If when={props.activeTab === "providers"}>
        <ProvidersTab
          view={props.providers}
          error={props.providersError}
          busy={props.providerBusy === true}
          notice={props.providerNotice}
          onSelectModel={props.onSelectModel}
          onTestProvider={props.onTestProvider}
          onOpenModelPicker={props.onOpenModelPicker}
          onSaveProvider={props.onSaveProvider}
          onDeleteProvider={props.onDeleteProvider}
          onRefresh={props.onRefreshProviders}
          narrow={narrow()}
        />
      </If>

      <If when={props.activeTab === "memory"}>
        <MemoryTab
          view={props.memories}
          error={props.memoriesError}
          busy={props.memoryBusy === true}
          notice={props.memoryNotice}
          onCreate={props.onCreateMemory}
          onDelete={props.onDeleteMemory}
          reflectBusy={props.reflectBusy === true}
          reflectResult={props.reflectResult}
          reflectError={props.reflectError}
          onRunReflect={props.onRunReflect}
          profile={props.profile}
          profileError={props.profileError}
          profileBusy={props.profileBusy === true}
          profileNotice={props.profileNotice}
          onSaveProfile={props.onSaveProfile}
          narrow={narrow()}
        />
      </If>

      <If when={props.activeTab === "approvals"}>
        <ApprovalsTab
          view={props.standing}
          error={props.standingError}
          busy={props.standingBusy === true}
          notice={props.standingNotice}
          onRevoke={props.onRevokeStanding}
          onRefresh={props.onRefreshStanding}
          narrow={narrow()}
        />
      </If>

      <If when={props.activeTab === "connectors"}>
        <ConnectorsTab
          view={props.connectors}
          error={props.connectorsError}
          notice={props.connectorsNotice}
          busy={props.connectorsBusy === true}
          onPatchConnector={props.onPatchConnector}
          onRefresh={props.onRefreshConnectors}
          narrow={narrow()}
        />
      </If>
    </View>
  );
}
