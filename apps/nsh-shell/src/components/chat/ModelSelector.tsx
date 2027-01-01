// 模型选择器（触发器 + 统一抽屉，对齐 AI-Bulter `features/chat/model_selector.tsx`）：
// - 触发器三级宽度：tier1 厂商·模型+强度 / tier2 模型+强度 / tier3 仅模型；
// - 抽屉统一走 `components/ModelPickerSheet`（与根壳、设置页同一份 UI 与交互）；
// - 一级 Sheet「选择模型」：供应商入口 + 2（窄）/ 3（宽）列模型卡 + 思考深度分段 + 管理模型配置；
// - 二级 Sheet「选择供应商」；长按模型卡打开「配置模型」编辑抽屉（本机显示名 / 隐藏）；
// - 思考强度持久化到 `ai-bulter:model-reasoning-efforts`，新会话模型偏好持久化到 `ai-bulter:new-session-model-preference`。

import { View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { focusRing, palette } from "../../theme";
import { EMPTY_MODEL_SELECTION, type ChatModelSelection } from "../../lib/chatDomain.ts";
import {
  aliasesCache,
  effortBadgeLabel,
  ensurePersistenceLoaded,
  hiddenModelsCache,
  modelDisplayLabel,
  preferredEffortFor,
  rememberModelEffort,
  visibleModelsOf,
} from "./modelSelectorPrefs.ts";
import { ModelTriggerContent } from "./ModelTriggerContent.tsx";
import { ModelPickerSheet } from "../ModelPickerSheet";
import { ModelEditSheet } from "./ModelEditSheet.tsx";
import { ModelConfigDrawer } from "../model-config/ModelConfigDrawer";
import { Icon } from "../Icon";
import {
  findModelSetting,
  modelEffortKey,
  pickModelTriggerTier,
  type ProviderConfigLike,
} from "../../lib/modelSelectorModel.ts";
import {
  modelSettingFromProviderModel,
  normalizeModelSetting,
  type ModelSetting,
} from "../../lib/modelConfig.ts";
import type { ProviderModelView } from "../../host/http";

export { rememberModelEffort, preferredEffortFor, modelDisplayLabel, preferredEffortFor as resolvePreferredEffort } from "./modelSelectorPrefs.ts";

export interface ModelSelectorProps {
  readonly providers: readonly ProviderConfigLike[];
  readonly selection: ChatModelSelection;
  readonly onSelectionChange: (selection: ChatModelSelection) => void;
  readonly onManageConfigs: () => void;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly narrow?: boolean;
  readonly triggerTestID?: string;
  /** 是否显示底部「管理模型配置」与二级「管理供应商」入口（默认 true）。 */
  readonly showManageConfigs?: boolean;
  /** 是否显示抽屉里的思考深度分段（默认 true）。 */
  readonly showReasoning?: boolean;
  /** 长按模型卡打开完整配置抽屉并持久化（缺省时退回本机别名/隐藏旧抽屉）。 */
  readonly onSaveModelConfig?: (
    providerId: string,
    previousId: string,
    nextId: string,
    setting: ModelSetting,
  ) => Promise<boolean>;
  readonly onRemoveModelConfig?: (providerId: string, modelId: string) => Promise<boolean>;
}

export function ModelSelector(props: ModelSelectorProps): JSX.Element {
  ensurePersistenceLoaded();
  const c = () => palette();
  const internalOpen = signal(false);
  const open = () => props.open !== undefined ? props.open : internalOpen();
  const setOpen = (next: boolean) => {
    internalOpen.set(next);
    props.onOpenChange?.(next);
  };

  const slotWidth = signal(0);
  const editingTarget = signal<{ configId: string; modelId: string } | null>(null);

  // 外部受控选择变化时同步，不打断已打开的抽屉。
  effect(() => {
    if (!open()) editingTarget.set(null);
  });

  const configFor = (id: string | null): ProviderConfigLike | undefined => {
    if (!id) return undefined;
    return props.providers.find((p) => p.id === id);
  };

  const selectedConfig = () => configFor(props.selection.config_id);
  const selectedModelId = () => props.selection.model;
  const selectedModelLabel = () => {
    const modelId = selectedModelId();
    if (!modelId) return "选择模型";
    return selectedConfig() ? modelDisplayLabel(selectedConfig(), modelId) : modelId;
  };
  const selectedProviderLabel = () => selectedConfig()?.name || "";
  const selectedEffortLabel = () =>
    effortBadgeLabel(selectedConfig(), selectedModelId(), props.selection.reasoning_effort);

  const tier = () =>
    pickModelTriggerTier({
      availableWidth: slotWidth(),
      providerLabel: selectedProviderLabel(),
      modelLabel: selectedModelLabel(),
      effortLabel: selectedEffortLabel(),
    });

  const visibleProviders = () => {
    hiddenModelsCache();
    return props.providers.map((provider) => ({
      ...provider,
      models: visibleModelsOf(provider),
    }));
  };

  const chooseModel = (config: ProviderConfigLike, modelId: string) => {
    const setting = findModelSetting(config, modelId);
    const remembered = preferredEffortFor(config.id, modelId);
    const effort =
      remembered !== null &&
      remembered !== "" &&
      setting.reasoningLevels.includes(remembered)
        ? remembered
        : null;
    props.onSelectionChange({
      config_id: config.id,
      model: modelId,
      reasoning_effort: effort,
    });
    // 点模型不关 Sheet（原版行为）
  };

  const chooseEffort = (config: ProviderConfigLike, modelId: string, level: string | null) => {
    const normalized = level === null || level === "" ? null : level;
    rememberModelEffort(config.id, modelId, normalized);
    if (props.selection.config_id === config.id && props.selection.model === modelId) {
      props.onSelectionChange({ ...props.selection, reasoning_effort: normalized });
    } else {
      props.onSelectionChange({
        config_id: config.id,
        model: modelId,
        reasoning_effort: normalized,
      });
    }
  };

  const openEditDrawer = (configId: string, modelId: string) => {
    editingTarget.set({ configId, modelId });
  };

  const saveEditAlias = (name: string) => {
    const target = editingTarget();
    if (!target) return;
    const key = modelEffortKey(target.configId, target.modelId);
    const trimmed = name.trim();
    const next = { ...aliasesCache() };
    if (key) {
      if (trimmed && trimmed !== target.modelId) next[key] = trimmed;
      else delete next[key];
    }
    aliasesCache.set(next);
    editingTarget.set(null);
  };

  const editingConfig = (): ProviderConfigLike | undefined =>
    editingTarget() ? configFor(editingTarget()!.configId) : undefined;
  const editingExistingSetting = (): Partial<ModelSetting> | undefined => {
    const target = editingTarget();
    const config = editingConfig();
    if (!target || !config) return undefined;
    const model = config.models.find((item) => item.id === target.modelId);
    if (!model) return undefined;
    return normalizeModelSetting(
      modelSettingFromProviderModel(
        model as unknown as ProviderModelView,
        config.contextWindow ?? null,
      ),
    );
  };

  const removeModelFromList = (target: { configId: string; modelId: string }) => {
    const config = configFor(target.configId);
    const key = modelEffortKey(target.configId, target.modelId);
    if (key) hiddenModelsCache.set({ ...hiddenModelsCache(), [key]: true });
    editingTarget.set(null);
    if (!config) return;
    const remaining = visibleModelsOf(config);
    if (props.selection.config_id === config.id && props.selection.model === target.modelId) {
      props.onSelectionChange({
        config_id: remaining.length > 0 ? config.id : null,
        model: remaining[0]?.id ?? null,
        reasoning_effort: null,
      });
    }
  };

  return (
    <View
      style={{ minWidth: 0, maxWidth: "100%", flexShrink: 1 }}
      onLayout={(event) => {
        const w = event.bounds.size.width;
        if (w > 0) slotWidth.set(w);
      }}
    >
      {/* 触发器（由外部容器宽度决定 tier；AI-Bulter 透明胶囊风格） */}
      <View
        testID={props.triggerTestID ?? "model-selector-trigger"}
        role="button"
        accessibilityLabel={`选择模型，当前 ${selectedProviderLabel()} ${selectedModelLabel()}`}
        accessibilityState={{ expanded: open() }}
        tooltip={`${selectedProviderLabel() || "模型"} · ${selectedModelLabel()}`}
        onPress={() => {
          setOpen(!open());
        }}
        class="flex-row items-center"
        style={{
          height: 36,
          gap: 6,
          paddingLeft: 10,
          paddingRight: 10,
          borderRadius: 18,
          backgroundColor: open() ? c().fill4 : "transparent",
          minWidth: 0,
          maxWidth: "100%",
        }}
        hoverStyle={{ backgroundColor: c().fill3 }}
        activeStyle={{ transform: [{ scale: 0.98 }] }}
        focusVisibleStyle={focusRing()}
      >
        <ModelTriggerContent
          tier={tier()}
          providerLabel={selectedProviderLabel()}
          providerId={selectedConfig()?.id}
          providerBaseUrl={selectedConfig()?.base_url}
          modelId={selectedModelId()}
          modelLabel={selectedModelLabel()}
          effortLabel={selectedEffortLabel()}
        />
        <Icon name="chevD" size={13} color={c().label3} />
      </View>

      {/* 统一模型选择抽屉（与根壳共用同一份实现） */}
      <ModelPickerSheet
        open={open()}
        narrow={props.narrow === true}
        providers={visibleProviders()}
        selection={props.selection}
        modelLabel={(provider, modelId) => {
          aliasesCache();
          return modelDisplayLabel(provider, modelId);
        }}
        showReasoning={props.showReasoning !== false}
        showManage={props.showManageConfigs !== false}
        onSelectModel={(modelId, providerId) => {
          const config = configFor(providerId);
          if (config) chooseModel(config, modelId);
        }}
        onSelectEffort={(providerId, modelId, level) => {
          const config = configFor(providerId);
          if (config) chooseEffort(config, modelId, level);
        }}
        onManage={() => {
          setOpen(false);
          props.onManageConfigs();
        }}
        onLongPressModel={(provider, modelId) => openEditDrawer(provider.id, modelId)}
        onClose={() => setOpen(false)}
        testID="model-selector-sheet"
        providerSheetTestID="model-provider-sheet"
      />

      {/* 长按模型卡打开配置模型抽屉（有宿主回调时走完整模型设置并持久化） */}
      <If
        when={props.onSaveModelConfig !== undefined}
        else={
          <ModelEditSheet
            open={editingTarget() !== null}
            narrow={props.narrow === true}
            modelId={editingTarget()?.modelId ?? ""}
            providerName={
              editingTarget() ? (configFor(editingTarget()!.configId)?.name ?? "") : ""
            }
            initialName={
              editingTarget()
                ? modelDisplayLabel(configFor(editingTarget()!.configId), editingTarget()!.modelId)
                : ""
            }
            onSave={saveEditAlias}
            onRemove={() => {
              const target = editingTarget();
              if (target) removeModelFromList(target);
            }}
            onClose={() => editingTarget.set(null)}
          />
        }
      >
        <ModelConfigDrawer
          open={editingTarget() !== null}
          narrow={props.narrow === true}
          modelId={editingTarget()?.modelId ?? ""}
          existingSetting={editingExistingSetting()}
          existingModels={editingConfig()?.models.map((model) => model.id) ?? []}
          testID="model-config-drawer-picker"
          onSave={async (previousId, nextId, setting) => {
            const target = editingTarget();
            if (!target || !props.onSaveModelConfig) return false;
            const ok = await props.onSaveModelConfig(target.configId, previousId, nextId, setting);
            if (ok && previousId !== nextId && props.selection.model === previousId) {
              props.onSelectionChange({ ...props.selection, model: nextId });
            }
            return ok;
          }}
          onRemove={
            props.onRemoveModelConfig
              ? async (modelId) => {
                  const target = editingTarget();
                  const removeModel = props.onRemoveModelConfig;
                  if (!target || removeModel === undefined) return false;
                  const ok = await removeModel(target.configId, modelId);
                  if (ok && props.selection.model === modelId) {
                    const remaining = editingConfig()?.models
                      .map((model) => model.id)
                      .filter((id) => id !== modelId) ?? [];
                    props.onSelectionChange({
                      config_id: remaining.length > 0 ? target.configId : null,
                      model: remaining[0] ?? null,
                      reasoning_effort: null,
                    });
                  }
                  return ok;
                }
              : undefined
          }
          onClose={() => editingTarget.set(null)}
        />
      </If>
    </View>
  );
}

export { EMPTY_MODEL_SELECTION };
