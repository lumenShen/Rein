// 模型配置抽屉（1:1 对齐 AI-Bulter `features/settings/model_config_drawer.tsx`）：
// 编辑 / 新增单个模型：Model ID、上下文窗口、最大输出 token、多模态支持、
// 支持思考（推理参数格式 / 推理字段名 / 思考支持档位 + 自定义档位）与移除模型。

import { Scroll, Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import { AppleButton, AppleNoticeBanner, AppleTextField, AppleToggle } from "../../ui/controls";
import { METRICS, focusRing, palette } from "../../theme";
import { MONO_FONT } from "../../ui/surfaces";
import {
  MIN_CONTEXT_WINDOW,
  MODEL_REASONING_LEVEL_OPTIONS,
  REASONING_DIALECT_OPTIONS,
  findReasoningLevelLabel,
  normalizeModelSetting,
  normalizeReasoningDialect,
  type ModelInputType,
  type ModelReasoningDialect,
  type ModelSetting,
} from "../../lib/modelConfig.ts";
import { SelectRow } from "./SelectRow";

const MODALITY_TOGGLES: readonly {
  readonly value: Exclude<ModelInputType, "text">;
  readonly label: string;
  readonly icon: "eye" | "video" | "audio" | "file";
}[] = [
  { value: "image", label: "视觉", icon: "eye" },
  { value: "video", label: "视频", icon: "video" },
  { value: "audio", label: "语音", icon: "audio" },
  { value: "pdf", label: "PDF", icon: "file" },
];

export interface ModelConfigDrawerProps {
  readonly open: boolean;
  readonly narrow: boolean;
  /** 编辑时为原模型 ID；新增自定义模型时为空串。 */
  readonly modelId: string;
  readonly existingSetting?: Partial<ModelSetting>;
  readonly existingModels: readonly string[];
  readonly isSaving?: boolean;
  readonly testID?: string;
  readonly onSave: (
    previousId: string,
    nextId: string,
    setting: ModelSetting,
  ) => void | boolean | Promise<void | boolean>;
  readonly onRemove?: (modelId: string) => void | boolean | Promise<void | boolean>;
  readonly onClose: () => void;
}

export function ModelConfigDrawer(props: ModelConfigDrawerProps): JSX.Element {
  const c = () => palette();
  const isEdit = () => props.modelId !== "";
  const draftId = signal(props.modelId);
  const setting = signal<ModelSetting>(normalizeModelSetting(props.existingSetting));
  const contextText = signal("");
  const outputText = signal("");
  const customLevelOpen = signal(false);
  const customLevel = signal("");
  const error = signal<string | null>(null);

  const syncNumericText = (next: ModelSetting): void => {
    contextText.set(next.contextWindow === null ? "" : String(next.contextWindow));
    outputText.set(next.maxOutputTokens === null ? "" : String(next.maxOutputTokens));
  };

  effect(() => {
    if (!props.open) return;
    const normalized = normalizeModelSetting(props.existingSetting);
    draftId.set(props.modelId);
    setting.set(normalized);
    syncNumericText(normalized);
    customLevelOpen.set(false);
    customLevel.set("");
    error.set(null);
  });

  const patch = (partial: Partial<ModelSetting>): void => {
    setting.set({ ...setting(), ...partial });
  };

  const toggleInputType = (value: Exclude<ModelInputType, "text">): void => {
    const current = setting().inputTypes;
    const base: readonly ModelInputType[] = current.includes("text")
      ? current
      : ["text", ...current];
    patch({
      inputTypes: base.includes(value)
        ? base.filter((item) => item !== value)
        : [...base, value],
    });
  };

  const toggleLevel = (level: string): void => {
    const current = setting().reasoningLevels;
    patch({
      reasoningLevels: current.includes(level)
        ? current.filter((item) => item !== level)
        : [...current, level],
    });
  };

  const commitCustomLevel = (): void => {
    const level = customLevel().trim();
    if (level.length === 0) {
      customLevelOpen.set(false);
      return;
    }
    if (!setting().reasoningLevels.includes(level)) {
      patch({ reasoningLevels: [...setting().reasoningLevels, level] });
    }
    customLevel.set("");
    customLevelOpen.set(false);
  };

  const handleSave = async (): Promise<void> => {
    if (props.isSaving === true) return;
    const trimmedId = draftId().trim();
    if (trimmedId.length === 0) {
      error.set("请填写模型 ID");
      return;
    }
    const renamed = isEdit() && trimmedId !== props.modelId;
    if ((!isEdit() || renamed) && props.existingModels.includes(trimmedId)) {
      error.set(`模型 ${trimmedId} 已存在`);
      return;
    }
    const contextRaw = contextText().trim();
    const contextWindow = contextRaw.length === 0 ? null : Number(contextRaw);
    if (
      contextWindow !== null &&
      (!Number.isInteger(contextWindow) || contextWindow < MIN_CONTEXT_WINDOW)
    ) {
      error.set(`max_token（上下文窗口）需为不小于 ${MIN_CONTEXT_WINDOW} 的整数`);
      return;
    }
    const outputRaw = outputText().trim();
    const maxOutputTokens = outputRaw.length === 0 ? null : Number(outputRaw);
    if (
      maxOutputTokens !== null &&
      (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0)
    ) {
      error.set("max_output_token 需为正整数");
      return;
    }
    const base = setting();
    const nextSetting: ModelSetting = {
      ...base,
      contextWindow,
      maxOutputTokens,
      inputTypes: base.inputTypes.includes("text")
        ? base.inputTypes
        : ["text", ...base.inputTypes],
      reasoningDialect: base.supportsReasoning
        ? normalizeReasoningDialect(base.reasoningDialect, "openai")
        : base.reasoningDialect,
      reasoningEffort: base.supportsReasoning ? base.reasoningEffort : null,
    };
    error.set(null);
    const result = await props.onSave(props.modelId, trimmedId, nextSetting);
    if (result !== false) props.onClose();
  };

  const allLevels = () =>
    Array.from(new Set([...MODEL_REASONING_LEVEL_OPTIONS, ...setting().reasoningLevels]));
  const dialectHint = () =>
    REASONING_DIALECT_OPTIONS.find((option) => option.value === setting().reasoningDialect)?.hint ??
    "";
  const numericInput = (inputProps: {
    readonly label: string;
    readonly value: () => string;
    readonly placeholder: string;
    readonly accessibilityLabel: string;
    readonly onChange: (value: string) => void;
  }): JSX.Element => (
    <View class="flex-col" style={{ gap: 5, flex: 1, minWidth: 130 }}>
      <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
        {inputProps.label}
      </Text>
      <AppleTextField
        value={inputProps.value()}
        placeholder={inputProps.placeholder}
        accessibilityLabel={inputProps.accessibilityLabel}
        narrow={props.narrow}
        variant="filled"
        size="compact"
        mono
        clearable={false}
        onChange={(value) => {
          inputProps.onChange(value);
          if (error() !== null) error.set(null);
        }}
      />
    </View>
  );

  return (
    <FloatingSheet
      open={props.open}
      narrow={props.narrow}
      title={isEdit() ? "配置模型" : "新增模型"}
      desktopMaxWidth={520}
      testID={props.testID ?? "model-config-drawer"}
      primaryAction={{
        label: props.isSaving === true ? "保存中…" : "保存",
        disabled: props.isSaving === true,
        onPress: () => void handleSave(),
      }}
      onClose={props.onClose}
    >
      <Scroll
        contentStyle={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 4,
          paddingBottom: 18,
          gap: 16,
        }}
      >
        <If when={error() !== null}>
          <AppleNoticeBanner tone="danger" text={error() ?? ""} narrow={props.narrow} />
        </If>

        <View class="flex-col" style={{ gap: 5 }}>
          <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>Model ID</Text>
          <AppleTextField
            value={draftId()}
            placeholder="例如 gpt-4o-mini"
            accessibilityLabel="Model ID"
            narrow={props.narrow}
            variant="filled"
            size="compact"
            mono
            clearable={false}
            onChange={(value) => {
              draftId.set(value);
              if (error() !== null) error.set(null);
            }}
          />
        </View>

        <View class="flex-row" style={{ gap: 10, flexWrap: "wrap" }}>
          {numericInput({
            label: "max_token（上下文窗口）",
            value: contextText,
            placeholder: "留空继承供应商默认",
            accessibilityLabel: "max_token 上下文窗口",
            onChange: (value) => contextText.set(value),
          })}
          {numericInput({
            label: "max_output_token",
            value: outputText,
            placeholder: "留空用服务端默认",
            accessibilityLabel: "max_output_token 最大输出",
            onChange: (value) => outputText.set(value),
          })}
        </View>

        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>多模态支持</Text>
          <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
            {MODALITY_TOGGLES.map((item) => {
              const selected = () => setting().inputTypes.includes(item.value);
              return (
                <View
                  role="button"
                  accessibilityLabel={`多模态支持 ${item.label}`}
                  accessibilityState={{ selected: selected() }}
                  focusVisibleStyle={focusRing()}
                  onPress={() => toggleInputType(item.value)}
                  class="flex-row items-center"
                  style={{
                    minHeight: props.narrow ? 40 : 34,
                    paddingLeft: 12,
                    paddingRight: 12,
                    gap: 6,
                    borderRadius: 999,
                    backgroundColor: selected() ? c().accent : c().fill3,
                  }}
                  hoverStyle={{ backgroundColor: selected() ? c().accent : c().fill4 }}
                  activeStyle={{ transform: [{ scale: 0.97 }] }}
                >
                  <Icon
                    name={item.icon}
                    size={14}
                    color={selected() ? c().accentContrast : c().label2}
                  />
                  <Text
                    style={{
                      color: selected() ? c().accentContrast : c().label1,
                      fontSize: 13,
                      fontWeight: "500",
                    }}
                  >
                    {item.label}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>

        <View
          class="flex-col"
          style={{
            gap: 12,
            padding: METRICS.cardPad,
            borderRadius: 14,
            backgroundColor: c().fill2,
          }}
        >
          <View class="flex-row items-center justify-between" style={{ gap: 12 }}>
            <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: c().label1, fontSize: 14, fontWeight: "500" }}>支持思考</Text>
              <Text style={{ color: c().label2, fontSize: 12, lineHeight: 17 }}>
                开启后可配置推理参数格式、字段名与支持档位。
              </Text>
            </View>
            <AppleToggle
              checked={setting().supportsReasoning}
              narrow={props.narrow}
              accessibilityLabel="支持思考"
              onChange={(checked) =>
                patch({
                  supportsReasoning: checked,
                  reasoningEffort: checked ? setting().reasoningEffort : null,
                  reasoningDialect:
                    checked && setting().reasoningDialect === "none"
                      ? "openai"
                      : setting().reasoningDialect,
                })
              }
            />
          </View>

          <If when={setting().supportsReasoning}>
            <View
              class="flex-col"
              style={{
                gap: 12,
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: c().separator,
              }}
            >
              <SelectRow
                label="推理参数格式"
                value={setting().reasoningDialect}
                options={REASONING_DIALECT_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
                hint={dialectHint()}
                narrow={props.narrow}
                testID="model-reasoning-dialect"
                onChange={(value) =>
                  patch({ reasoningDialect: value as ModelReasoningDialect })
                }
              />

              <View class="flex-col" style={{ gap: 5 }}>
                <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
                  推理字段名
                </Text>
                <AppleTextField
                  value={setting().reasoningParamName ?? ""}
                  placeholder="reasoning_effort"
                  accessibilityLabel="推理字段名"
                  narrow={props.narrow}
                  variant="filled"
                  size="compact"
                  mono
                  clearable={false}
                  onChange={(value) =>
                    patch({ reasoningParamName: value.trim().length > 0 ? value : null })
                  }
                />
                <Text style={{ color: c().label3, fontSize: 11.5 }}>
                  留空时按上面的参数格式自动映射。
                </Text>
              </View>

              <View class="flex-col" style={{ gap: 7 }}>
                <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500" }}>
                  思考支持档位
                </Text>
                <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                  {allLevels().map((level) => {
                    const selected = () => setting().reasoningLevels.includes(level);
                    const builtin = (MODEL_REASONING_LEVEL_OPTIONS as readonly string[]).includes(level);
                    return (
                      <View
                        role="button"
                        accessibilityLabel={`思考档位 ${findReasoningLevelLabel(level)}`}
                        accessibilityState={{ selected: selected() }}
                        focusVisibleStyle={focusRing()}
                        onPress={() => toggleLevel(level)}
                        class="items-center justify-center"
                        style={{
                          minHeight: 30,
                          paddingLeft: 12,
                          paddingRight: 12,
                          borderRadius: 15,
                          backgroundColor: selected() ? c().accent : c().panelBg,
                        }}
                        hoverStyle={{ backgroundColor: selected() ? c().accent : c().fill4 }}
                        activeStyle={{ transform: [{ scale: 0.96 }] }}
                      >
                        <Text
                          style={{
                            color: selected() ? c().accentContrast : c().label2,
                            fontSize: 12.5,
                            fontWeight: "500",
                            fontFamily: builtin ? undefined : MONO_FONT,
                          }}
                        >
                          {findReasoningLevelLabel(level)}
                        </Text>
                      </View>
                    );
                  })}
                  <If
                    when={customLevelOpen()}
                    else={
                      <View
                        role="button"
                        accessibilityLabel="添加自定义思考档位"
                        focusVisibleStyle={focusRing()}
                        onPress={() => customLevelOpen.set(true)}
                        class="items-center justify-center"
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 15,
                          borderWidth: 1,
                          borderColor: c().fill5,
                          borderStyle: "dashed",
                        }}
                        hoverStyle={{ backgroundColor: c().fill3 }}
                      >
                        <Icon name="plus" size={14} color={c().label2} />
                      </View>
                    }
                  >
                    <View style={{ width: 112 }}>
                      <AppleTextField
                        value={customLevel()}
                        placeholder="如 minimal"
                        accessibilityLabel="自定义思考档位"
                        narrow={props.narrow}
                        variant="filled"
                        size="compact"
                        mono
                        autoFocus
                        clearable={false}
                        onChange={(value) => customLevel.set(value)}
                        onSubmit={commitCustomLevel}
                      />
                    </View>
                  </If>
                </View>
              </View>
            </View>
          </If>
        </View>

        <If when={isEdit() && props.onRemove !== undefined}>
          <View class="flex-row">
            <AppleButton
              label="移除模型"
              icon="trash"
              narrow={props.narrow}
              size="small"
              tone="danger"
              disabled={props.isSaving === true}
              onPress={() => {
                void (async () => {
                  const result = await props.onRemove?.(props.modelId);
                  if (result !== false) props.onClose();
                })();
              }}
            />
          </View>
        </If>
      </Scroll>
    </FloatingSheet>
  );
}
