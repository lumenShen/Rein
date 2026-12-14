// AI 控制中心：模型与服务商、记忆与每日总结（Reflect）、工具自动放行管理。
//
// 本页面遵循 docs/design/model-provider-onboarding.md 的三条准则：
// - 准则 A（自证）：每个配置项都展示服务端实际读到的值（打码密钥、规范化地址、配置文件路径）；
// - 准则 B（说人话）：校验与连通性错误原文直出，不吞掉上游消息；
// - 准则 C（透明）：被忽略的配置警告、退回默认模型、损坏记忆行数全部显式呈现。

import { Scroll, Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../components/Icon";
import type {
  MemoriesResponse,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "../host/http";
import { keyboardLift } from "../lib/systemBars";
import { METRICS, glassBlur, palette } from "../theme";

export type AiSettingsTab = "providers" | "memory" | "approvals";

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
  readonly narrow?: boolean;
}

const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';
const GLASS_BLUR = glassBlur(24);

const TABS: readonly { readonly id: AiSettingsTab; readonly label: string }[] = [
  { id: "providers", label: "模型与服务商" },
  { id: "memory", label: "记忆与总结" },
  { id: "approvals", label: "自动放行" },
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
        padding: 14,
        borderRadius: 16,
        backgroundColor: c.glassBg,
        boxShadow: c.hairlineShadow,
        backdropFilter: GLASS_BLUR,
      }
    : {
        padding: 14,
        borderRadius: 12,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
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
    color: c.label1,
    fontSize: narrow ? 14 : 13,
  };
}

function formatTokens(tokens: number | null): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

function formatDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function capabilityLabel(cap: string): string {
  switch (cap) {
    case "fc":
      return "工具调用";
    case "vision":
      return "视觉";
    case "reasoning":
      return "深度思考";
    case "search":
      return "联网搜索";
    case "imageOutput":
      return "生图";
    case "video":
      return "视频";
    case "file":
      return "文件";
    default:
      return cap;
  }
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
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const view = () => props.view;

  // 新增 / 编辑表单状态
  const formOpen = signal(false);
  const editingId = signal<string | null>(null);
  const maskedKeyHint = signal<string | null>(null);
  const draftId = signal("");
  const draftName = signal("");
  const draftBaseUrl = signal("");
  const draftApiKey = signal("");
  const draftModelList = signal("");
  const formError = signal<string | null>(null);
  const confirmDeleteId = signal<string | null>(null);

  const openCreateForm = () => {
    editingId.set(null);
    maskedKeyHint.set(null);
    draftId.set("");
    draftName.set("");
    draftBaseUrl.set("");
    draftApiKey.set("");
    draftModelList.set("");
    formError.set(null);
    formOpen.set(true);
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
    formOpen.set(true);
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
    if (ok) {
      formOpen.set(false);
      editingId.set(null);
    }
  };

  const activeProvider = () => {
    const current = view();
    if (!current) return undefined;
    const id = current.active?.provider;
    return current.providers.find((p) => p.id === id) ?? current.providers[0];
  };
  const activeModel = () => {
    const provider = activeProvider();
    const modelId = view()?.active?.model;
    if (!provider || !modelId) return undefined;
    return provider.models.find((m) => m.id === modelId);
  };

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
          <Text style={{ color: c().danger, fontSize: 12, flex: 1 }}>
            {`读取服务商配置失败：${props.error ?? ""}`}
          </Text>
          <View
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

      {/* 当前生效模型自证卡 */}
      <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <Text style={{ color: c().label1, fontSize: narrow() ? 15 : 14, fontWeight: 600 }}>
            当前生效模型
          </Text>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <View
              role="button"
              accessibilityLabel="添加服务商"
              onPress={openCreateForm}
              class="flex-row items-center justify-center"
              style={buttonStyle(narrow(), true)}
            >
              <Icon name="plus" size={13} color={c().accentContrast} />
              <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
                添加服务商
              </Text>
            </View>
          </View>
        </View>

        <If
          when={view()?.configured === true}
          else={
            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 13 }}>
                还没有配置模型服务商（当前使用本机离线助手处理日程、专注与笔记指令）。
              </Text>
              <Text style={{ color: c().label3, fontSize: 11 }}>
                点击右上角「添加服务商」，填入本地 Ollama / vLLM 或任意 OpenAI 兼容 API（到 /v1）即可在本机直接使用大模型，无需连接 Rein 服务器。
              </Text>
            </View>
          }
        >
          <View class="flex-col" style={{ gap: 6 }}>
            <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor:
                    (view()?.warnings.length ?? 0) > 0 || view()?.active?.requested_missing
                      ? c().warning
                      : c().success,
                }}
              />
              <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>
                {activeModel()?.display_name || view()?.active?.model || "未选择模型"}
              </Text>
              <Text style={{ color: c().label2, fontSize: 12 }}>
                {`· ${activeProvider()?.name || activeProvider()?.id || ""}`}
              </Text>
            </View>
            <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
              <If when={(activeModel()?.max_tokens ?? 0) > 0}>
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
                    {`${formatTokens(activeModel()?.max_tokens ?? null)} 上下文`}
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
                  <Text style={{ color: cap === "fc" ? c().accent : c().label2, fontSize: 11 }}>
                    {capabilityLabel(cap)}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        </If>

        <If when={view()?.active?.requested_missing !== null && view()?.active?.requested_missing !== undefined}>
          <View
            style={{
              padding: 9,
              borderRadius: 8,
              backgroundColor: c().warningSoft,
            }}
          >
            <Text style={{ color: c().warning, fontSize: 12 }}>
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
            <Text style={{ color: c().warning, fontSize: 12, fontWeight: 600 }}>
              {`以下 ${view()?.warnings.length ?? 0} 条配置被忽略`}
            </Text>
            {(view()?.warnings ?? []).map((w) => (
              <Text style={{ color: c().label1, fontSize: 11 }}>{`• ${w}`}</Text>
            ))}
          </View>
        </If>

        <If when={(view()?.config_path ?? "").length > 0}>
          <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
            <Text style={{ color: c().label3, fontSize: 11 }}>配置文件</Text>
            <Text style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
              {view()?.config_path ?? ""}
            </Text>
          </View>
        </If>
      </View>

      {/* 新增 / 编辑服务商表单 */}
      <If when={formOpen()}>
        <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
          <View class="flex-row items-center justify-between">
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              {editingId() ? `编辑服务商 · ${editingId()}` : "新增模型服务商"}
            </Text>
            <View
              role="button"
              accessibilityLabel="关闭表单"
              onPress={() => formOpen.set(false)}
              class="items-center justify-center"
              style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: c().fill3 }}
            >
              <Icon name="x" size={14} color={c().label2} />
            </View>
          </View>

          <If when={!editingId()}>
            <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
              <Text style={{ color: c().label3, fontSize: 11 }}>快捷模板：</Text>
              {PROVIDER_PRESETS.map((preset) => (
                <View
                  role="button"
                  onPress={() => applyPreset(preset)}
                  class="items-center justify-center"
                  style={{
                    height: 24,
                    paddingLeft: 9,
                    paddingRight: 9,
                    borderRadius: 12,
                    backgroundColor: c().fill3,
                  }}
                >
                  <Text style={{ color: c().accent, fontSize: 11 }}>{preset.label}</Text>
                </View>
              ))}
            </View>
          </If>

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
            <Text style={{ color: c().label2, fontSize: 11 }}>
              API 基址（填到 /v1 这一层，不要填 /chat/completions）
            </Text>
            <Input
              value={draftBaseUrl()}
              placeholder="https://api.deepseek.com/v1"
              accessibilityLabel="API 基址"
              style={{ ...inputStyle(narrow()), fontFamily: MONO_FONT }}
              onChange={({ value }) => draftBaseUrl.set(value)}
            />
          </View>

          <View class="flex-col" style={{ gap: 4 }}>
            <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                {editingId() ? "API Key（留空表示保持原密钥不变）" : "API Key"}
              </Text>
              <If when={maskedKeyHint() !== null}>
                <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                  {`当前：${maskedKeyHint() ?? ""}`}
                </Text>
              </If>
            </View>
            <Input
              value={draftApiKey()}
              placeholder={editingId() ? "留空不修改已有密钥" : "sk-..."}
              accessibilityLabel="API Key"
              style={{ ...inputStyle(narrow()), fontFamily: MONO_FONT }}
              onChange={({ value }) => draftApiKey.set(value)}
            />
          </View>

          <View class="flex-col" style={{ gap: 4 }}>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              模型列表（兼容 LobeHub 语法：-all,+模型ID=显示名&lt;上下文:fc:vision:reasoning&gt;）
            </Text>
            <Input
              value={draftModelList()}
              placeholder="-all,+deepseek-v4.1-flash=DeepSeek V4 Flash<1048576:fc:reasoning>"
              accessibilityLabel="模型列表"
              style={{ ...inputStyle(narrow()), fontFamily: MONO_FONT }}
              onChange={({ value }) => draftModelList.set(value)}
            />
          </View>

          <If when={formError() !== null}>
            <Text style={{ color: c().danger, fontSize: 12 }}>{formError() ?? ""}</Text>
          </If>

          <View class="flex-row items-center" style={{ gap: 8, marginTop: 2 }}>
            <View
              role="button"
              accessibilityLabel="保存服务商"
              disabled={props.busy}
              onPress={() => void submitForm()}
              class="flex-row items-center justify-center"
              style={{ ...buttonStyle(narrow(), true), opacity: props.busy ? 0.5 : 1 }}
            >
              <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 600 }}>
                {props.busy ? "保存中…" : "保存并生效"}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => formOpen.set(false)}
              class="flex-row items-center justify-center"
              style={buttonStyle(narrow())}
            >
              <Text style={{ color: c().label2, fontSize: 12 }}>取消</Text>
            </View>
          </View>
        </View>
      </If>

      {/* 已配置服务商清单 */}
      <If when={(view()?.providers.length ?? 0) > 0}>
        <View class="flex-col" style={{ gap: 10 }}>
          {(view()?.providers ?? []).map((provider) => {
            const isDeleting = () => confirmDeleteId() === provider.id;
            const activeModelId = () => view()?.active?.model ?? "";
            const isActiveProvider = () => view()?.active?.provider === provider.id;
            return (
              <View class="flex-col" style={{ ...cardStyle(narrow()), gap: 10 }}>
                <View class="flex-row items-start justify-between" style={{ gap: 8 }}>
                  <View class="flex-col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                    <View class="flex-row items-center" style={{ gap: 6 }}>
                      <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
                        {provider.name || provider.id}
                      </Text>
                      <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                        {provider.id}
                      </Text>
                      <If when={isActiveProvider()}>
                        <View
                          style={{
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 999,
                            backgroundColor: c().successSoft,
                          }}
                        >
                          <Text style={{ color: c().success, fontSize: 10 }}>使用中</Text>
                        </View>
                      </If>
                    </View>
                    <Text style={{ color: c().label2, fontSize: 11, fontFamily: MONO_FONT }}>
                      {provider.base_url}
                    </Text>
                    <Text style={{ color: c().label3, fontSize: 11, fontFamily: MONO_FONT }}>
                      {provider.has_key ? `密钥 ${provider.api_key}` : "未填写 API Key"}
                    </Text>
                  </View>

                  <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                    <View
                      role="button"
                      disabled={props.busy}
                      onPress={() => props.onTestProvider(provider.id)}
                      class="items-center justify-center"
                      style={{ ...buttonStyle(narrow()), opacity: props.busy ? 0.5 : 1 }}
                    >
                      <Text style={{ color: c().accent, fontSize: 12 }}>测试连接</Text>
                    </View>
                    <View
                      role="button"
                      onPress={() => openEditForm(provider)}
                      class="items-center justify-center"
                      style={buttonStyle(narrow())}
                    >
                      <Text style={{ color: c().label1, fontSize: 12 }}>编辑</Text>
                    </View>
                    <If
                      when={isDeleting()}
                      else={
                        <View
                          role="button"
                          onPress={() => confirmDeleteId.set(provider.id)}
                          class="items-center justify-center"
                          style={buttonStyle(narrow())}
                        >
                          <Text style={{ color: c().danger, fontSize: 12 }}>删除</Text>
                        </View>
                      }
                    >
                      <View class="flex-row items-center" style={{ gap: 4 }}>
                        <View
                          role="button"
                          onPress={() => {
                            confirmDeleteId.set(null);
                            props.onDeleteProvider(provider.id);
                          }}
                          class="items-center justify-center"
                          style={{
                            ...buttonStyle(narrow()),
                            backgroundColor: c().dangerSoft,
                            boxShadow: undefined,
                          }}
                        >
                          <Text style={{ color: c().danger, fontSize: 12, fontWeight: 600 }}>
                            确认删除
                          </Text>
                        </View>
                        <View
                          role="button"
                          onPress={() => confirmDeleteId.set(null)}
                          class="items-center justify-center"
                          style={buttonStyle(narrow())}
                        >
                          <Text style={{ color: c().label2, fontSize: 12 }}>取消</Text>
                        </View>
                      </View>
                    </If>
                  </View>
                </View>

                <View class="flex-col" style={{ gap: 6 }}>
                  <Text style={{ color: c().label3, fontSize: 11 }}>
                    {`可用模型（${provider.models.length} 个，点击切换）`}
                  </Text>
                  <View class="flex-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    {provider.models.map((model) => {
                      const selected = () =>
                        isActiveProvider() && activeModelId() === model.id;
                      return (
                        <View
                          role="button"
                          disabled={props.busy}
                          onPress={() => props.onSelectModel(model.id)}
                          class="flex-row items-center"
                          style={{
                            gap: 6,
                            paddingLeft: 10,
                            paddingRight: 10,
                            paddingTop: 6,
                            paddingBottom: 6,
                            borderRadius: 10,
                            backgroundColor: selected() ? c().accentSoft : c().fill2,
                            boxShadow: selected()
                              ? `0 0 0 1px ${c().accent}`
                              : `0 0 0 0.5px ${c().separator}`,
                          }}
                        >
                          <View
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: selected() ? c().accent : c().label4,
                            }}
                          />
                          <Text
                            style={{
                              color: selected() ? c().accent : c().label1,
                              fontSize: 12,
                              fontWeight: selected() ? 600 : 400,
                            }}
                          >
                            {model.display_name || model.id}
                          </Text>
                          <If when={model.supports_tools}>
                            <Text style={{ color: c().label3, fontSize: 10 }}>工具</Text>
                          </If>
                          <If when={model.max_tokens !== null}>
                            <Text style={{ color: c().label3, fontSize: 10 }}>
                              {formatTokens(model.max_tokens)}
                            </Text>
                          </If>
                        </View>
                      );
                    })}
                  </View>
                </View>
              </View>
            );
          })}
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
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const draftMemory = signal("");
  const sourceFilter = signal<"all" | "user_explicit" | "model_candidate">("all");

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
          <View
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
          <View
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
          <View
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
              <View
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
                    color: sourceFilter() === opt.id ? c().accent : c().label2,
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
            <Text style={{ color: c().warning, fontSize: 12 }}>
              {`记忆文件中有 ${props.view?.corrupt_lines ?? 0} 行损坏无法解析，请检查下方文件位置。`}
            </Text>
          </View>
        </If>

        <If when={props.error}>
          <Text style={{ color: c().danger, fontSize: 12 }}>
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
                <View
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
                  <Text style={{ color: c().danger, fontSize: 11 }}>删除</Text>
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
          <Text style={{ color: c().danger, fontSize: 12, flex: 1 }}>
            {`读取自动放行列表失败：${props.error ?? ""}`}
          </Text>
          <View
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
                  <View
                    role="button"
                    accessibilityLabel={`撤销 ${item.tool} 自动放行`}
                    disabled={props.busy}
                    onPress={() => props.onRevoke(item.tool)}
                    class="items-center justify-center"
                    style={{ ...buttonStyle(narrow()), opacity: props.busy ? 0.5 : 1 }}
                  >
                    <Text style={{ color: c().danger, fontSize: 12 }}>撤销放行</Text>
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
                        <Text style={{ color: c().accent, fontSize: 10 }}>已自动放行</Text>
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

/** AI 控制中心页（模型服务商 / 记忆与每日 Reflect / 自动放行权限）。 */
export function AiSettingsPage(props: AiSettingsPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;

  return (
    <Scroll
      class="flex-1"
      style={{
        width: "100%",
        paddingTop: narrow() ? METRICS.narrowHeadH : 0,
        paddingBottom: keyboardLift(),
      }}
      contentStyle={{
        maxWidth: 760,
        width: "100%",
        alignSelf: "center",
        paddingLeft: narrow() ? 14 : 20,
        paddingRight: narrow() ? 14 : 20,
        paddingTop: 12,
        paddingBottom: narrow() ? 110 : 48,
        gap: 14,
      }}
    >
      {/* 顶部标题与分段切换 */}
      <View class="flex-row items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <If when={!narrow()}>
            <View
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
            backgroundColor: c().fill3,
          }}
        >
          {TABS.map((tab) => {
            const active = () => props.activeTab === tab.id;
            return (
              <View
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
    </Scroll>
  );
}
