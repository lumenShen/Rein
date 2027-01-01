// 供应商编辑 / 新增表单（对齐 AI-Bulter `features/settings/provider_editor_page.tsx`）：
// 预设选择、别名、Base URL、API 格式、API Key（显示 / 隐藏）、自定义请求头与连接测试；
// 模型列表交给 `ProviderModelsEditor`（搜索 / 批量 / 拉取 / 逐模型配置抽屉）。

import { Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { Icon } from "../Icon";
import { ProviderBrandIcon } from "../ModelBrandIcon";
import { AppleButton, AppleNoticeBanner, AppleTextField, MacCheckbox } from "../../ui/controls";
import { METRICS, focusRing, palette } from "../../theme";
import { MONO_FONT, groupedSurfaceStyle } from "../../ui/surfaces";
import type { ProviderView, RemoteProviderModel } from "../../host/http";
import type { ProviderFormDraft } from "../../pages/AiSettingsPage/types";
import {
  DEFAULT_CONTEXT_WINDOW,
  MODEL_API_FORMAT_OPTIONS,
  createDefaultModelSetting,
  modelSettingFromProviderModel,
  modelSettingsFromProvider,
  normalizeModelSetting,
  serializeModelListFromSettings,
  type ModelApiFormat,
  type ModelSetting,
} from "../../lib/modelConfig.ts";
import {
  CUSTOM_PROVIDER_ID,
  CUSTOM_PROVIDER_PRESET,
  findProviderPreset,
  resolveProviderPreset,
  suggestProviderId,
  type ModelProviderPreset,
} from "../../lib/modelPresets.ts";
import { ProviderPresetSheet } from "./ProviderPresetSheet";
import { ProviderModelsEditor } from "./ProviderModelsEditor";
import { SelectRow } from "./SelectRow";

interface HeaderRow {
  readonly rowId: string;
  readonly enabled: boolean;
  readonly key: string;
  readonly value: string;
}

export interface ProviderEditorFormProps {
  readonly mode: "create" | "edit";
  readonly narrow: boolean;
  readonly provider?: ProviderView;
  readonly providers: readonly ProviderView[];
  readonly busy: boolean;
  readonly notice?: { readonly ok: boolean; readonly text: string } | null;
  readonly testBusy?: boolean;
  readonly testResult?: { readonly ok: boolean; readonly message: string } | null;
  readonly onTest?: (providerId: string) => void;
  readonly onRevealKey?: (providerId: string) => Promise<string | null>;
  readonly onFetchModels: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly { readonly key: string; readonly value: string; readonly enabled?: boolean }[];
  }) => Promise<RemoteProviderModel[]>;
  readonly onSave: (draft: ProviderFormDraft) => Promise<boolean>;
  readonly onCancel: () => void;
  readonly onNotify?: (message: string, ok?: boolean) => void;
}

export function ProviderEditorForm(props: ProviderEditorFormProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow;

  const presetId = signal<string>(CUSTOM_PROVIDER_ID);
  const alias = signal("");
  const baseUrl = signal("");
  const apiFormat = signal<ModelApiFormat>("chat");
  const apiKeyInput = signal("");
  const revealedKey = signal<string | null>(null);
  const revealing = signal(false);
  const headers = signal<readonly HeaderRow[]>([]);
  const models = signal<readonly string[]>([]);
  const settings = signal<Readonly<Record<string, ModelSetting>>>({});
  const presetSheetOpen = signal(false);
  const formError = signal<string | null>(null);
  let headerSeq = 0;
  let initializedKey = "";

  const currentPreset = (): ModelProviderPreset =>
    findProviderPreset(presetId()) ?? CUSTOM_PROVIDER_PRESET;

  effect(() => {
    const key = props.mode === "create" ? "__create__" : (props.provider?.id ?? "__missing__");
    if (key === initializedKey) return;
    if (props.mode === "edit" && props.provider === undefined) return;
    initializedKey = key;
    formError.set(null);
    presetSheetOpen.set(false);
    apiKeyInput.set("");
    revealedKey.set(null);
    if (props.mode === "create" || props.provider === undefined) {
      presetId.set(CUSTOM_PROVIDER_ID);
      alias.set("");
      baseUrl.set("");
      apiFormat.set("chat");
      headers.set([]);
      models.set([]);
      settings.set({});
      return;
    }
    const provider = props.provider;
    const preset = resolveProviderPreset(provider);
    presetId.set(preset.id);
    alias.set(preset.id !== CUSTOM_PROVIDER_ID && provider.name === preset.label ? "" : provider.name);
    baseUrl.set(provider.base_url);
    apiFormat.set(provider.api_format === "responses" ? "responses" : "chat");
    headers.set(
      (provider.custom_headers ?? []).map((header) => ({
        rowId: `header-${++headerSeq}`,
        enabled: header.enabled !== false,
        key: header.key,
        value: header.value,
      })),
    );
    models.set(provider.models.map((model) => model.id));
    settings.set(modelSettingsFromProvider(provider));
  });

  const providerContextWindow = (): number =>
    props.provider?.context_window ?? currentPreset().contextWindow ?? DEFAULT_CONTEXT_WINDOW;

  const handleSave = async (): Promise<void> => {
    if (props.busy) return;
    const preset = currentPreset();
    const inheritedName = preset.id === CUSTOM_PROVIDER_ID ? "自定义供应商" : preset.label;
    const finalName = alias().trim() || inheritedName;
    const deduped = Array.from(
      new Set(models().map((id) => id.trim()).filter((id) => id.length > 0)),
    );
    const savedSettings: Record<string, ModelSetting> = {};
    for (const id of deduped) {
      const current = settings()[id];
      if (current !== undefined) {
        savedSettings[id] = normalizeModelSetting(current);
        continue;
      }
      const existing = props.provider?.models.find((model) => model.id === id);
      savedSettings[id] = existing
        ? modelSettingFromProviderModel(existing, providerContextWindow())
        : createDefaultModelSetting();
    }
    const modelList = serializeModelListFromSettings(
      deduped,
      savedSettings,
      props.provider?.models ?? [],
      providerContextWindow(),
    );
    const id =
      props.mode === "edit" && props.provider !== undefined
        ? props.provider.id
        : suggestProviderId(
            preset.id,
            finalName,
            props.providers.map((item) => item.id),
          );
    const draft: ProviderFormDraft = {
      id,
      name: finalName,
      baseUrl: baseUrl().trim(),
      apiKey: apiKeyInput().trim(),
      modelList,
      enabled: props.provider?.enabled ?? true,
      apiFormat: apiFormat(),
      reasoningDialect: props.provider?.reasoning_dialect ?? preset.reasoningDialect,
      reasoningEffort: props.provider?.reasoning_effort ?? preset.reasoningEffort,
      customHeaders: headers()
        .filter((row) => row.key.trim().length > 0)
        .map((row) => ({ key: row.key.trim(), value: row.value, enabled: row.enabled })),
      presetId: preset.id,
      contextWindow: providerContextWindow(),
      maxTokens: props.provider?.max_tokens ?? null,
      temperature: props.provider?.temperature ?? 0.7,
      modelSettings: savedSettings,
    };
    formError.set(null);
    await props.onSave(draft);
  };

  const handleRevealKey = async (): Promise<void> => {
    if (revealedKey() !== null) {
      revealedKey.set(null);
      return;
    }
    const provider = props.provider;
    if (!provider || !props.onRevealKey || revealing()) return;
    revealing.set(true);
    try {
      const key = await props.onRevealKey(provider.id);
      if (!key) {
        props.onNotify?.("这个配置里没有可显示的 Key，重新填写一次即可", false);
        return;
      }
      revealedKey.set(key);
    } catch {
      props.onNotify?.("这个配置里没有可显示的 Key，重新填写一次即可", false);
    } finally {
      revealing.set(false);
    }
  };

  const updateHeaderRow = (rowId: string, patch: Partial<HeaderRow>): void => {
    headers.set(headers().map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)));
  };

  const applyPreset = (preset: ModelProviderPreset): void => {
    presetId.set(preset.id);
    if (preset.id !== CUSTOM_PROVIDER_ID) baseUrl.set(preset.baseUrl);
  };

  const keyless = () =>
    /^https?:\/\/(localhost|127\.|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
      baseUrl().trim(),
    );
  const apiFormatHint = () =>
    MODEL_API_FORMAT_OPTIONS.find((option) => option.value === apiFormat())?.hint ?? "";

  return (
    <View class="flex-col" style={{ gap: 18 }}>
      <If when={formError() !== null}>
        <AppleNoticeBanner tone="danger" text={formError() ?? ""} narrow={narrow()} />
      </If>
      <If when={props.notice !== null && props.notice !== undefined}>
        <AppleNoticeBanner
          tone={props.notice!.ok ? "success" : "danger"}
          text={props.notice!.text}
          narrow={narrow()}
        />
      </If>

      <View
        class="flex-col"
        style={{
          ...groupedSurfaceStyle(narrow()),
          padding: narrow() ? METRICS.cardPadNarrow : METRICS.cardPad,
          gap: 14,
        }}
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>供应商</Text>
          <View
            role="button"
            accessibilityLabel="选择供应商"
            focusVisibleStyle={focusRing()}
            onPress={() => presetSheetOpen.set(true)}
            class="flex-row items-center"
            style={{
              minHeight: 46,
              paddingLeft: 12,
              paddingRight: 10,
              paddingTop: 10,
              paddingBottom: 10,
              gap: 10,
              borderRadius: 11,
              backgroundColor: c().fill3,
            }}
            hoverStyle={{ backgroundColor: c().fill4 }}
            activeStyle={{ transform: [{ scale: 0.99 }] }}
          >
            <If
              when={currentPreset().id === CUSTOM_PROVIDER_ID}
              else={
                <ProviderBrandIcon
                  name={currentPreset().label}
                  id={currentPreset().id}
                  baseUrl={currentPreset().baseUrl}
                  size={20}
                />
              }
            >
              <Icon name="sliders" size={18} color={c().label2} />
            </If>
            <Text
              class="truncate"
              style={{ flex: 1, minWidth: 0, color: c().label1, fontSize: 14.5, fontWeight: "500" }}
            >
              {currentPreset().id === CUSTOM_PROVIDER_ID ? "自定义供应商" : currentPreset().label}
            </Text>
            <Icon name="chevR" size={16} color={c().label3} />
          </View>
        </View>

        <View class="flex-col" style={{ gap: 5 }}>
          <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
            服务商别名（选填）
          </Text>
          <AppleTextField
            value={alias()}
            placeholder="不填则默认继承供应商类型"
            accessibilityLabel="服务商别名"
            narrow={narrow()}
            variant="filled"
            size="compact"
            onChange={(value) => alias.set(value)}
          />
        </View>

        <View class="flex-col" style={{ gap: 5 }}>
          <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>Base URL</Text>
          <AppleTextField
            value={baseUrl()}
            placeholder="https://api.openai.com/v1"
            accessibilityLabel="Base URL"
            narrow={narrow()}
            variant="filled"
            size="compact"
            mono
            onChange={(value) => baseUrl.set(value)}
          />
          <If when={props.mode === "edit" && props.provider !== undefined}>
            <View class="flex-row items-center" style={{ gap: 4, flexWrap: "wrap" }}>
              <Text style={{ color: c().label3, fontSize: 11.5 }}>当前已保存：</Text>
              <Text style={{ color: c().label2, fontSize: 11.5, fontFamily: MONO_FONT }}>
                {props.provider?.base_url ?? ""}
              </Text>
            </View>
          </If>
        </View>

        <SelectRow
          label="API 格式"
          value={apiFormat()}
          options={MODEL_API_FORMAT_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          hint={apiFormatHint()}
          narrow={narrow()}
          testID="provider-api-format"
          onChange={(value) => apiFormat.set(value === "responses" ? "responses" : "chat")}
        />

        <View class="flex-col" style={{ gap: 5 }}>
          <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
            API Key（选填）
          </Text>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <AppleTextField
              grow
              value={
                revealedKey() !== null && apiKeyInput().length === 0
                  ? (revealedKey() ?? "")
                  : apiKeyInput()
              }
              placeholder={props.provider?.has_key ? "••••••••••••" : "sk-…"}
              accessibilityLabel="API Key"
              narrow={narrow()}
              variant="filled"
              size="compact"
              mono
              masked={revealedKey() === null && !narrow()}
              clearable={false}
              onChange={(value) => {
                if (revealedKey() !== null) revealedKey.set(null);
                apiKeyInput.set(value);
              }}
            />
            <If when={props.provider?.has_key === true}>
              <AppleButton
                icon={revealedKey() !== null ? "eyeOff" : "eye"}
                accessibilityLabel={revealedKey() !== null ? "隐藏 API Key" : "显示 API Key"}
                narrow={narrow()}
                size="small"
                disabled={revealing()}
                onPress={() => void handleRevealKey()}
              />
            </If>
          </View>
          <If when={props.provider?.has_key === true && apiKeyInput().length === 0}>
            <View class="flex-col" style={{ gap: 2 }}>
              <Text style={{ color: c().label3, fontSize: 11.5 }}>
                已保存 Key；留空则保持不变。
              </Text>
              <Text style={{ color: c().label2, fontSize: 11.5, fontFamily: MONO_FONT }}>
                {props.provider?.api_key ?? ""}
              </Text>
            </View>
          </If>
          <If when={keyless()}>
            <Text style={{ color: c().successText, fontSize: 11.5 }}>
              检测到本机或局域网地址：Ollama / LM Studio / vLLM 等无需 API Key 也可保存与连接。
            </Text>
          </If>
        </View>

        <View
          class="flex-col"
          style={{ gap: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: c().separator }}
        >
          <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
            自定义请求头
          </Text>
          <If when={headers().length > 0}>
            <View class="flex-col" style={{ gap: 8 }}>
              {headers().map((row) => (
                <View class="flex-row items-center" style={{ gap: 6 }}>
                  <MacCheckbox
                    checked={row.enabled}
                    size="small"
                    accessibilityLabel={row.enabled ? "停用请求头" : "启用请求头"}
                    onChange={(checked) => updateHeaderRow(row.rowId, { enabled: checked })}
                  />
                  <AppleTextField
                    grow
                    value={row.key}
                    placeholder="键"
                    accessibilityLabel="请求头键名"
                    narrow={narrow()}
                    variant="filled"
                    size="compact"
                    mono
                    clearable={false}
                    onChange={(value) => updateHeaderRow(row.rowId, { key: value })}
                  />
                  <AppleTextField
                    grow
                    value={row.value}
                    placeholder="值"
                    accessibilityLabel="请求头值"
                    narrow={narrow()}
                    variant="filled"
                    size="compact"
                    mono
                    clearable={false}
                    onChange={(value) => updateHeaderRow(row.rowId, { value })}
                  />
                  <AppleButton
                    icon="trash"
                    accessibilityLabel="删除请求头"
                    narrow={narrow()}
                    size="small"
                    onPress={() =>
                      headers.set(headers().filter((item) => item.rowId !== row.rowId))
                    }
                  />
                </View>
              ))}
            </View>
          </If>
          <View class="flex-row">
            <AppleButton
              label="增加更多请求头"
              icon="plus"
              narrow={narrow()}
              size="small"
              onPress={() =>
                headers.set([
                  ...headers(),
                  { rowId: `header-${++headerSeq}`, enabled: true, key: "", value: "" },
                ])
              }
            />
          </View>
        </View>
      </View>

      <If when={props.mode === "edit" && props.provider !== undefined && props.onTest !== undefined}>
        <View
          class="flex-col"
          style={{
            ...groupedSurfaceStyle(narrow()),
            padding: narrow() ? METRICS.cardPadNarrow : METRICS.cardPad,
            gap: 10,
          }}
        >
          <View class="flex-row items-center justify-between" style={{ gap: 10, flexWrap: "wrap" }}>
            <View class="flex-col" style={{ flex: 1, minWidth: 140, gap: 2 }}>
              <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>连接测试</Text>
              <Text style={{ color: c().label2, fontSize: 11.5 }}>
                向上游 /models 发一次最小请求，原样回显上游结果。
              </Text>
            </View>
            <AppleButton
              label={props.testBusy === true ? "测试中…" : "测试连接"}
              accessibilityLabel="测试连接"
              narrow={narrow()}
              size="small"
              disabled={props.testBusy === true}
              onPress={() => props.onTest?.(props.provider!.id)}
            />
          </View>
          <If when={props.testResult !== null && props.testResult !== undefined}>
            <AppleNoticeBanner
              tone={props.testResult!.ok ? "success" : "danger"}
              text={props.testResult!.message}
              narrow={narrow()}
            />
          </If>
        </View>
      </If>

      <ProviderModelsEditor
        narrow={narrow()}
        provider={props.provider}
        preset={currentPreset()}
        providerContextWindow={providerContextWindow()}
        models={models}
        settings={settings}
        busy={props.busy}
        baseUrl={baseUrl}
        apiKey={apiKeyInput}
        customHeaders={() =>
          headers()
            .filter((row) => row.key.trim().length > 0)
            .map((row) => ({ key: row.key.trim(), value: row.value, enabled: row.enabled }))
        }
        onFetchModels={props.onFetchModels}
      />

      <View class="flex-row items-center" style={{ gap: 8, marginTop: 2 }}>
        <AppleButton
          label={props.busy ? "保存中…" : "保存并生效"}
          accessibilityLabel="保存服务商"
          narrow={narrow()}
          tone="primary"
          size="large"
          grow
          disabled={props.busy}
          onPress={() => void handleSave()}
        />
        <AppleButton label="取消" narrow={narrow()} size="large" onPress={props.onCancel} />
      </View>

      <ProviderPresetSheet
        open={presetSheetOpen()}
        narrow={narrow()}
        selectedPresetId={presetId()}
        onSelect={applyPreset}
        onClose={() => presetSheetOpen.set(false)}
      />
    </View>
  );
}
