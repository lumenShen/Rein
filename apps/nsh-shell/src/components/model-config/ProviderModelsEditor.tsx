// 供应商编辑页的「添加模型」区块：搜索、多选批量操作、逐模型配置抽屉与「拉取模型」工作表。

import { Text, View, signal } from "nsh";
import type { JSX, Signal } from "nsh";
import { Icon } from "../Icon";
import { ModelCardContent } from "../ModelCard";
import { AppleButton, AppleTextField, MacCheckbox } from "../../ui/controls";
import { focusRing, palette } from "../../theme";
import { groupedSurfaceStyle } from "../../ui/surfaces";
import type { ProviderCustomHeader, ProviderView, RemoteProviderModel } from "../../host/http";
import {
  createDefaultModelSetting,
  inferModelDefaults,
  modelSettingFromProviderModel,
  normalizeModelSetting,
  normalizeReasoningDialect,
  previewModelFromSetting,
  type ModelSetting,
} from "../../lib/modelConfig.ts";
import type { ModelProviderPreset } from "../../lib/modelPresets.ts";
import { ModelConfigDrawer } from "./ModelConfigDrawer";
import { AvailableModelsSheet } from "./AvailableModelsSheet";

export interface ProviderModelsEditorProps {
  readonly narrow: boolean;
  readonly provider?: ProviderView;
  readonly preset: ModelProviderPreset;
  readonly providerContextWindow: number;
  readonly models: Signal<readonly string[]>;
  readonly settings: Signal<Readonly<Record<string, ModelSetting>>>;
  readonly busy: boolean;
  readonly baseUrl: () => string;
  readonly apiKey: () => string;
  readonly customHeaders: () => readonly ProviderCustomHeader[];
  readonly onFetchModels: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly ProviderCustomHeader[];
  }) => Promise<RemoteProviderModel[]>;
}

export function ProviderModelsEditor(props: ProviderModelsEditorProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow;
  const modelQuery = signal("");
  const batchMode = signal(false);
  const batchSelected = signal<readonly string[]>([]);
  const editingModelId = signal<string | null>(null);
  const pullSheetOpen = signal(false);

  const settingOf = (modelId: string): ModelSetting => {
    const current = props.settings()[modelId];
    if (current !== undefined) return normalizeModelSetting(current);
    const view = props.provider?.models.find((model) => model.id === modelId);
    return view
      ? modelSettingFromProviderModel(view, props.providerContextWindow)
      : createDefaultModelSetting();
  };

  const updateSetting = (modelId: string, next: ModelSetting): void => {
    props.settings.set({ ...props.settings(), [modelId]: normalizeModelSetting(next) });
  };

  const filteredModels = (): readonly string[] => {
    const keyword = modelQuery().trim().toLowerCase();
    const list = props.models();
    if (keyword.length === 0) return list;
    return list.filter((id) => id.toLowerCase().includes(keyword));
  };

  const toggleBatchSelect = (modelId: string): void => {
    const current = batchSelected();
    batchSelected.set(
      current.includes(modelId)
        ? current.filter((item) => item !== modelId)
        : [...current, modelId],
    );
  };

  const toggleEnabled = (modelId: string): void => {
    const current = settingOf(modelId);
    updateSetting(modelId, { ...current, enabled: !current.enabled });
  };

  const handleDrawerSave = (
    previousId: string,
    nextId: string,
    nextSetting: ModelSetting,
  ): boolean => {
    if (previousId.length === 0) {
      if (!props.models().includes(nextId)) props.models.set([...props.models(), nextId]);
      updateSetting(nextId, nextSetting);
      return true;
    }
    if (previousId !== nextId) {
      props.models.set(props.models().map((item) => (item === previousId ? nextId : item)));
      const nextMap = { ...props.settings() };
      delete nextMap[previousId];
      nextMap[nextId] = normalizeModelSetting(nextSetting);
      props.settings.set(nextMap);
    } else {
      updateSetting(nextId, nextSetting);
    }
    return true;
  };

  const handleRemoveModel = (modelId: string): boolean => {
    props.models.set(props.models().filter((item) => item !== modelId));
    const nextMap = { ...props.settings() };
    delete nextMap[modelId];
    props.settings.set(nextMap);
    batchSelected.set(batchSelected().filter((item) => item !== modelId));
    return true;
  };

  const applyBatchEnabled = (enabled: boolean): void => {
    const selected = batchSelected();
    if (selected.length === 0) return;
    const next = { ...props.settings() };
    for (const id of selected) next[id] = { ...settingOf(id), enabled };
    props.settings.set(next);
  };

  const applyBatchDelete = (): void => {
    const selected = new Set(batchSelected());
    if (selected.size === 0) return;
    props.models.set(props.models().filter((id) => !selected.has(id)));
    const next = { ...props.settings() };
    for (const id of selected) delete next[id];
    props.settings.set(next);
    batchSelected.set([]);
  };

  const handlePullSave = (
    fetched: readonly RemoteProviderModel[],
    selectedIds: readonly string[],
  ): void => {
    const fetchedIds = fetched.map((info) => info.id);
    const fetchedSet = new Set(fetchedIds);
    const selectedSet = new Set(selectedIds);
    const keptCustom = props.models().filter((id) => !fetchedSet.has(id));
    const keptFetched = props.models().filter((id) => fetchedSet.has(id) && selectedSet.has(id));
    const newlyAdded = selectedIds.filter((id) => !props.models().includes(id));
    const nextModels = Array.from(new Set([...keptFetched, ...newlyAdded, ...keptCustom]));
    const nextSettings: Record<string, ModelSetting> = {};
    for (const id of nextModels) {
      const previous = props.settings()[id];
      if (previous !== undefined) {
        nextSettings[id] = normalizeModelSetting(previous);
        continue;
      }
      const info = fetched.find((item) => item.id === id);
      const inferred = inferModelDefaults(id);
      nextSettings[id] = normalizeModelSetting({
        ...createDefaultModelSetting(),
        contextWindow: info?.context_window ?? inferred.contextWindow,
        inputTypes: inferred.inputTypes,
        supportsReasoning: inferred.supportsReasoning,
        reasoningDialect: inferred.supportsReasoning
          ? inferred.reasoningDialect
          : normalizeReasoningDialect(props.preset.reasoningDialect, "none"),
        reasoningLevels: inferred.supportsReasoning ? inferred.reasoningLevels : [],
      });
    }
    props.models.set(nextModels);
    props.settings.set(nextSettings);
  };

  return (
    <>
      <View class="flex-col" style={{ gap: 10 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 13, fontWeight: "600", paddingLeft: 4 }}>
            添加模型
          </Text>
          <AppleButton
            label="拉取模型"
            icon="download"
            accessibilityLabel="拉取模型"
            narrow={narrow()}
            size="small"
            onPress={() => pullSheetOpen.set(true)}
          />
        </View>

        <View
          class="flex-col"
          style={{
            ...groupedSurfaceStyle(narrow()),
            padding: narrow() ? 12 : 14,
            gap: 12,
          }}
        >
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <AppleTextField
              grow
              narrow={narrow()}
              variant="filled"
              size="compact"
              leadingIcon="search"
              value={modelQuery()}
              placeholder="搜索模型"
              accessibilityLabel="搜索已添加模型"
              onChange={(value) => modelQuery.set(value)}
            />
            <AppleButton
              icon="list"
              accessibilityLabel={batchMode() ? "退出多选" : "多选批量操作"}
              narrow={narrow()}
              size="small"
              tone={batchMode() ? "tinted" : "default"}
              selected={batchMode()}
              onPress={() => {
                batchMode.set(!batchMode());
                batchSelected.set([]);
              }}
            />
          </View>

          <If when={batchMode()}>
            <View
              class="flex-row items-center"
              style={{
                gap: 6,
                flexWrap: "wrap",
                padding: 10,
                borderRadius: 11,
                backgroundColor: c().fill2,
              }}
            >
              <Text style={{ color: c().label2, fontSize: 12.5, fontWeight: "500", marginRight: "auto" }}>
                {`已选 ${batchSelected().length} 项`}
              </Text>
              <AppleButton
                label="全选"
                narrow={narrow()}
                size="small"
                tone="borderless"
                onPress={() => {
                  const visible = filteredModels();
                  const allSelected = visible.every((id) => batchSelected().includes(id));
                  batchSelected.set(allSelected ? [] : [...visible]);
                }}
              />
              <AppleButton
                label="启用"
                narrow={narrow()}
                size="small"
                disabled={batchSelected().length === 0}
                onPress={() => applyBatchEnabled(true)}
              />
              <AppleButton
                label="停用"
                narrow={narrow()}
                size="small"
                disabled={batchSelected().length === 0}
                onPress={() => applyBatchEnabled(false)}
              />
              <AppleButton
                label="删除"
                narrow={narrow()}
                size="small"
                tone="danger"
                disabled={batchSelected().length === 0}
                onPress={applyBatchDelete}
              />
            </View>
          </If>

          <If
            when={filteredModels().length === 0}
            else={
              <View class="flex-col" style={{ gap: 8 }}>
                {filteredModels().map((modelId) => {
                  const setting = settingOf(modelId);
                  const existing = props.provider?.models.find((item) => item.id === modelId);
                  const checked = () =>
                    batchMode() ? batchSelected().includes(modelId) : setting.enabled;
                  const preview = previewModelFromSetting(
                    modelId,
                    setting,
                    existing,
                    props.providerContextWindow,
                  );
                  return (
                    <View
                      class="flex-row items-center"
                      style={{
                        gap: 10,
                        padding: 10,
                        borderRadius: 12,
                        backgroundColor: c().fill2,
                        opacity: !batchMode() && !setting.enabled ? 0.6 : 1,
                      }}
                    >
                      <MacCheckbox
                        checked={checked()}
                        size="small"
                        accessibilityLabel={
                          batchMode()
                            ? `选中 ${modelId}`
                            : setting.enabled
                              ? `停用 ${modelId}`
                              : `启用 ${modelId}`
                        }
                        onChange={() => {
                          if (batchMode()) toggleBatchSelect(modelId);
                          else toggleEnabled(modelId);
                        }}
                      />
                      <View
                        role="button"
                        accessibilityLabel={`配置模型 ${modelId}`}
                        focusVisibleStyle={focusRing()}
                        onPress={() => {
                          if (batchMode()) toggleBatchSelect(modelId);
                          else editingModelId.set(modelId);
                        }}
                        class="flex-col"
                        style={{ flex: 1, minWidth: 0 }}
                        hoverStyle={{ opacity: 0.85 }}
                      >
                        <ModelCardContent
                          model={preview}
                          providerName={props.provider?.name ?? props.preset.label}
                          providerBaseUrl={props.baseUrl()}
                          titleSize={14}
                          trailing={
                            <If when={!batchMode()}>
                              <Icon name="chevR" size={16} color={c().label3} />
                            </If>
                          }
                        />
                      </View>
                    </View>
                  );
                })}
              </View>
            }
          >
            <Text
              style={{
                color: c().label3,
                fontSize: 13,
                textAlign: "center",
                paddingTop: 20,
                paddingBottom: 20,
              }}
            >
              {props.models().length === 0
                ? "还没有模型，可点击「拉取模型」或「新增自定义模型」"
                : "未找到匹配的模型"}
            </Text>
          </If>

          <View class="flex-row">
            <AppleButton
              label="新增自定义模型"
              icon="plus"
              narrow={narrow()}
              fullWidth
              tone="default"
              onPress={() => editingModelId.set("")}
            />
          </View>
        </View>
      </View>

      <AvailableModelsSheet
        open={pullSheetOpen()}
        narrow={narrow()}
        baseUrl={props.baseUrl()}
        apiKey={props.apiKey()}
        configId={props.provider?.id ?? null}
        customHeaders={props.customHeaders()}
        existingModels={props.models()}
        onFetch={props.onFetchModels}
        onSave={handlePullSave}
        onClose={() => pullSheetOpen.set(false)}
      />

      <ModelConfigDrawer
        open={editingModelId() !== null}
        narrow={narrow()}
        modelId={editingModelId() ?? ""}
        existingSetting={
          editingModelId() !== null && editingModelId() !== ""
            ? settingOf(editingModelId() ?? "")
            : undefined
        }
        existingModels={props.models()}
        isSaving={props.busy}
        onSave={handleDrawerSave}
        onRemove={handleRemoveModel}
        onClose={() => editingModelId.set(null)}
      />
    </>
  );
}
