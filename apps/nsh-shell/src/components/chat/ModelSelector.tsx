// 模型选择器（1:1 复刻 AI-Bulter `features/chat/model_selector.tsx`，适配 Rein ProviderView）：
// - 触发器三级宽度：tier1 厂商·模型+强度 / tier2 模型+强度 / tier3 仅模型；
// - 一级 Sheet「选择模型」无搜索框、`browsingConfigId` 与已提交选择解耦、点模型不关 Sheet；
// - 2（窄）/ 3（宽）列模型卡：品牌字符 + 名称 + 17px 勾选框 + Eye/Video/Brain 能力圆点 + 上下文胶囊；
// - 选中 `bg-accent`、禁用模型 opacity 0.55 仍可点、长按（原生 `onLongPress`，位移取消由系统保证）开编辑抽屉；
// - 二级 Sheet「选择供应商」；底部「管理模型配置」跳 AI 控制中心 providers tab；
// - 思考强度持久化到 `ai-bulter:model-reasoning-efforts`，新会话模型偏好持久化到 `ai-bulter:new-session-model-preference`。

import { Scroll, Storage, Text, View, cleanup, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import { focusRing, palette } from "../../theme";
import { EMPTY_MODEL_SELECTION, type ChatModelSelection } from "../../lib/chatDomain.ts";
import { Input } from "nsh/base";
import {
  findEffectiveEffort,
  findModelSetting,
  findReasoningLevelLabel,
  formatContextWindowLabel,
  formatContextTierPill,
  hasVideoSupport,
  hasVisionSupport,
  isReasoningEnabled,
  modelBrandMark,
  modelEffortKey,
  parseModelEffortMap,
  pickModelTriggerTier,
  serializeModelEffortMap,
  STORAGE_KEY_MODEL_EFFORTS,
  STORAGE_KEY_NEW_SESSION_MODEL,
  type ProviderConfigLike,
} from "../../lib/modelSelectorModel.ts";

/* ── 进程内缓存 + Storage 持久化的强度/别名/隐藏模型状态 ── */

const effortMapCache = signal<Record<string, string>>({});
const aliasesCache = signal<Record<string, string>>({});
const hiddenModelsCache = signal<Record<string, true>>({});
let persistenceLoaded = false;

export function rememberModelEffort(configId: string | null, model: string | null, effort: string | null): void {
  const key = modelEffortKey(configId, model);
  if (!key) return;
  const next = { ...effortMapCache() };
  if (effort === null) delete next[key];
  else next[key] = effort;
  effortMapCache.set(next);
  void Storage.setItem(STORAGE_KEY_MODEL_EFFORTS, serializeModelEffortMap(next)).catch(() => undefined);
}

export function preferredEffortFor(configId: string | null, model: string | null): string | null {
  const key = modelEffortKey(configId, model);
  if (!key) return null;
  return effortMapCache()[key] ?? null;
}

export function modelDisplayLabel(config: ProviderConfigLike | undefined, modelId: string): string {
  if (!config) return modelId;
  const alias = aliasesCache()[modelEffortKey(config.id, modelId) ?? ""];
  if (alias) return alias;
  const found = config.models.find((m) => m.id === modelId);
  return found?.display_name || modelId;
}

function ensurePersistenceLoaded(): void {
  if (persistenceLoaded) return;
  persistenceLoaded = true;
  void Storage.getItem(STORAGE_KEY_MODEL_EFFORTS)
    .then((raw) => effortMapCache.set(parseModelEffortMap(raw)))
    .catch(() => undefined);
}

function visibleModelsOf(config: ProviderConfigLike): ProviderConfigLike["models"] {
  const hidden = hiddenModelsCache();
  return config.models.filter((m) => !hidden[modelEffortKey(config.id, m.id) ?? ""]);
}

export interface ModelSelectorProps {
  readonly providers: readonly ProviderConfigLike[];
  readonly selection: ChatModelSelection;
  readonly onSelectionChange: (selection: ChatModelSelection) => void;
  readonly onManageConfigs: () => void;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly narrow?: boolean;
  readonly triggerTestID?: string;
}

function effortBadgeLabel(
  config: ProviderConfigLike | undefined,
  modelId: string | null,
  selectionEffort: string | null,
): string | null {
  if (!config || !modelId) return null;
  const effective = findEffectiveEffort(config, modelId, selectionEffort);
  return effective ? findReasoningLevelLabel(effective) : null;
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
  const gridWidth = signal(0);
  const providersSheetOpen = signal(false);
  const editingTarget = signal<{ configId: string; modelId: string } | null>(null);
  const editNameDraft = signal("");
  const browsingConfigId = signal<string | null>(props.selection.config_id);

  // 外部受控选择变化时同步浏览供应商（不覆盖用户在 Sheet 内手动切到的浏览厂商）
  effect(() => {
    if (!open()) {
      browsingConfigId.set(props.selection.config_id);
    }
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

  const browsingConfig = () => {
    const fromList = configFor(browsingConfigId());
    return (
      fromList ??
      selectedConfig() ??
      props.providers.find((p) => p.enabled !== false) ??
      props.providers[0]
    );
  };

  const chooseModel = (config: ProviderConfigLike, modelId: string) => {
    const setting = findModelSetting(config, modelId);
    const remembered = preferredEffortFor(config.id, modelId);
    const effort =
      remembered && setting.reasoningLevels.includes(remembered)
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
    editNameDraft.set(modelDisplayLabel(configFor(configId), modelId));
  };

  const saveEditAlias = () => {
    const target = editingTarget();
    if (!target) return;
    const key = modelEffortKey(target.configId, target.modelId)!;
    const trimmed = editNameDraft().trim();
    const next = { ...aliasesCache() };
    if (trimmed && trimmed !== target.modelId) next[key] = trimmed;
    else delete next[key];
    aliasesCache.set(next);
    editingTarget.set(null);
  };

  const removeModelFromList = (config: ProviderConfigLike, modelId: string) => {
    const key = modelEffortKey(config.id, modelId)!;
    hiddenModelsCache.set({ ...hiddenModelsCache(), [key]: true });
    const remaining = visibleModelsOf(config);
    if (props.selection.config_id === config.id && props.selection.model === modelId) {
      props.onSelectionChange({
        config_id: remaining.length > 0 ? config.id : null,
        model: remaining[0]?.id ?? null,
        reasoning_effort: null,
      });
    }
    editingTarget.set(null);
  };

  const columns = () => (props.narrow ? 2 : 3);
  const cardWidth = () => {
    const total = gridWidth() > 0 ? gridWidth() - 24 : 520;
    const cols = columns();
    return Math.max(120, Math.floor((total - (cols - 1) * 10) / cols));
  };

  const effortOptionsForSelected = () => {
    const config = selectedConfig();
    const modelId = selectedModelId();
    if (!config || !modelId) return null;
    const setting = findModelSetting(config, modelId);
    if (!isReasoningEnabled(setting)) return null;
    return { config, modelId, levels: setting.reasoningLevels };
  };

  return (
    <View
      style={{ minWidth: 0, maxWidth: "100%", flexShrink: 1 }}
      onLayout={(event) => {
        const w = event.bounds.size.width;
        if (w > 0) slotWidth.set(w);
      }}
    >
      {/* 触发器（由外部容器宽度决定 tier） */}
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
          backgroundColor: open() ? c().accentSoft : c().fill2,
          minWidth: 0,
          maxWidth: "100%",
        }}
        hoverStyle={{ backgroundColor: c().fill3 }}
        activeStyle={{ transform: [{ scale: 0.98 }] }}
        focusVisibleStyle={focusRing()}
      >
        <View
          class="items-center justify-center"
          style={{
            width: 20,
            height: 20,
            borderRadius: 6,
            backgroundColor: c().sheetBg,
            flexShrink: 0,
          }}
        >
          <Text style={{ color: c().accentText, fontSize: 10.5, fontWeight: "700" }}>
            {modelBrandMark(selectedProviderLabel() || "M", selectedModelId())}
          </Text>
        </View>

        <If when={tier() === 1}>
          <View class="flex-row items-center" style={{ gap: 4, minWidth: 0, flexShrink: 1 }}>
            <If when={selectedProviderLabel().length > 0}>
              <Text class="truncate" style={{ color: c().label3, fontSize: 12.5 }}>
                {selectedProviderLabel()}
              </Text>
              <Text style={{ color: c().label3, fontSize: 12 }}>·</Text>
            </If>
            <Text class="truncate" style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>
              {selectedModelLabel()}
            </Text>
          </View>
        </If>
        <If when={tier() >= 2}>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>
            {selectedModelLabel()}
          </Text>
        </If>

        <If when={selectedEffortLabel() !== null}>
          <View
            style={{
              height: 20,
              paddingLeft: 6,
              paddingRight: 6,
              borderRadius: 10,
              backgroundColor: c().accentSoft,
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Text style={{ color: c().accentText, fontSize: 11, fontWeight: "500" }}>
              {selectedEffortLabel()}
            </Text>
          </View>
        </If>
        <Icon name="chevD" size={13} color={c().label3} />
      </View>

      {/* 一级 Sheet：选择模型 */}
      <FloatingSheet
        open={open()}
        narrow={props.narrow === true}
        title="选择模型"
        desktopMaxWidth={640}
        showGrabber={false}
        testID="model-selector-sheet"
        onClose={() => setOpen(false)}
      >
        <View
          class="flex-col"
          style={{ paddingLeft: 12, paddingRight: 12, paddingBottom: 16, gap: 12 }}
          onLayout={(event) => {
            const w = event.bounds.size.width;
            if (w > 0) gridWidth.set(w);
          }}
        >
          {/* 供应商浏览行：browsingConfigId 与已选模型解耦 */}
          <View
            class="flex-row items-center justify-between"
            style={{
              minHeight: 44,
              paddingLeft: 12,
              paddingRight: 10,
              borderRadius: 12,
              backgroundColor: c().fill2,
              gap: 8,
            }}
            onPress={() => providersSheetOpen.set(true)}
            role="button" focusVisibleStyle={focusRing()}
            accessibilityLabel="选择供应商"
            tooltip="选择供应商"
          >
            <View class="flex-row items-center" style={{ gap: 8, minWidth: 0, flex: 1 }}>
              <Icon name="plug" size={15} color={c().label2} />
              <Text class="truncate" style={{ color: c().label1, fontSize: 13.5, fontWeight: "500" }}>
                {browsingConfig()?.name ?? "暂无供应商"}
              </Text>
              <If when={browsingConfig() && browsingConfig()!.enabled === false}>
                <Text style={{ color: c().label3, fontSize: 11 }}>（已停用）</Text>
              </If>
            </View>
            <View class="flex-row items-center" style={{ gap: 4 }}>
              <Text style={{ color: c().label3, fontSize: 12 }}>切换</Text>
              <Icon name="chevR" size={14} color={c().label3} />
            </View>
          </View>

          {/* 模型卡网格（2/3 列，无搜索框） */}
          <Scroll horizontal={false} style={{ maxHeight: 380 }}>
            <View class="flex-row flex-wrap" style={{ gap: 10, width: "100%" }}>
              <Each of={browsingConfig() ? visibleModelsOf(browsingConfig()!) : []}>
                {(model) => {
                  const config = browsingConfig()!;
                  const isCommitted = () =>
                    props.selection.config_id === config.id && props.selection.model === model().id;
                  const setting = () => findModelSetting(config, model().id);
                  const contextPill = () => formatContextTierPill(setting().contextWindow);
                  const vision = () => hasVisionSupport(config, model().id);
                  const video = () => hasVideoSupport(model().id, config);
                  const reasoning = () => isReasoningEnabled(setting());
                  const cardFg = () => (isCommitted() ? c().accentContrast : c().label1);
                  // 已选卡是蓝底：品牌小方块做成白底蓝字（白字 + 白 20% 底在小字上对比度不够）。
                  const dotBg = () => (isCommitted() ? c().onBrand : c().fill2);
                  const dotFg = () => (isCommitted() ? c().accent : c().label2);
                  const disabledModel = () => model().enabled === false || config.enabled === false;
                  return (
                    <View
                      testID={`model-card-${model().id}`}
                      role="button" focusVisibleStyle={focusRing()}
                      accessibilityLabel={`${model().display_name || model().id}`}
                      accessibilityState={{ selected: isCommitted() }}
                      onPress={() => chooseModel(config, model().id)}
                      onLongPress={() => openEditDrawer(config.id, model().id)}
                      onContextMenu={() => openEditDrawer(config.id, model().id)}
                      class="flex-col justify-between"
                      style={{
                        width: cardWidth(),
                        minHeight: 78,
                        gap: 10,
                        padding: 10,
                        borderRadius: 12,
                        backgroundColor: isCommitted() ? c().accent : "rgba(0,0,0,0.045)",
                        opacity: disabledModel() && !isCommitted() ? 0.55 : 1,
                        boxSizing: "border-box",
                      }}
                      hoverStyle={{ backgroundColor: isCommitted() ? c().accent : c().fill2 }}
                      activeStyle={{ transform: [{ scale: 0.97 }] }}
                    >
                      <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 6,
                            backgroundColor: dotBg(),
                            flexShrink: 0,
                          }}
                        >
                          <Text style={{ color: dotFg(), fontSize: 10, fontWeight: "700" }}>
                            {modelBrandMark(config.name, model().id)}
                          </Text>
                        </View>
                        <Text class="truncate" style={{ color: cardFg(), fontSize: 13, fontWeight: "500", flex: 1, minWidth: 0 }}>
                          {modelDisplayLabel(config, model().id)}
                        </Text>
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 17,
                            height: 17,
                            borderRadius: 9,
                            borderWidth: isCommitted() ? 0 : 1.5,
                            borderColor: c().separator,
                            backgroundColor: isCommitted() ? c().onBrand : "transparent",
                            flexShrink: 0,
                          }}
                        >
                          <If when={isCommitted()}>
                            <Icon name="check" size={11} color={c().accent} strokeWidth={2.6} />
                          </If>
                        </View>
                      </View>
                      <View class="flex-row items-center" style={{ gap: 4, flexWrap: "wrap" }}>
                        <If when={vision()}>
                          <View class="items-center justify-center" style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: dotBg() }} tooltip="支持图片输入">
                            <Icon name="eye" size={12.5} color={dotFg()} strokeWidth={2.1} />
                          </View>
                        </If>
                        <If when={video()}>
                          <View class="items-center justify-center" style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: dotBg() }} tooltip="支持视频输入">
                            <Icon name="video" size={12.5} color={dotFg()} strokeWidth={2.1} />
                          </View>
                        </If>
                        <If when={reasoning()}>
                          <View class="items-center justify-center" style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: dotBg() }} tooltip="支持深度思考">
                            <Icon name="brain" size={12.5} color={dotFg()} strokeWidth={2.1} />
                          </View>
                        </If>
                        <If when={contextPill().length > 0}>
                          <View
                            class="items-center justify-center"
                            style={{ height: 20, paddingLeft: 6, paddingRight: 6, borderRadius: 10, backgroundColor: dotBg() }}
                            tooltip={setting().contextWindow ? `上下文窗口 ${formatContextWindowLabel(setting().contextWindow)}` : undefined}
                          >
                            <Text style={{ color: dotFg(), fontSize: 10.5, fontWeight: "500" }}>
                              {contextPill()}
                            </Text>
                          </View>
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>

          <If when={props.providers.length === 0}>
            <Text style={{ color: c().label3, fontSize: 13, textAlign: "center", paddingTop: 16, paddingBottom: 16 }}>
              还没有配置模型服务商
            </Text>
          </If>

          {/* 思考深度分段控件 */}
          <If when={effortOptionsForSelected() !== null}>
            <View class="flex-col" style={{ gap: 6 }}>
              <Text style={{ color: c().label3, fontSize: 12, fontWeight: "500" }}>思考深度</Text>
              <View class="flex-row flex-wrap" style={{ gap: 6 }}>
                <View
                  role="button" focusVisibleStyle={focusRing()}
                  onPress={() =>
                    chooseEffort(
                      effortOptionsForSelected()!.config,
                      effortOptionsForSelected()!.modelId,
                      null,
                    )
                  }
                  style={{
                    height: 28,
                    paddingLeft: 10,
                    paddingRight: 10,
                    borderRadius: 14,
                    justifyContent: "center",
                    backgroundColor: props.selection.reasoning_effort === null ? c().accentSoft : c().fill2,
                  }}
                >
                  <Text style={{ fontSize: 12, color: props.selection.reasoning_effort === null ? c().accentText : c().label2 }}>
                    默认
                  </Text>
                </View>
                <Each of={effortOptionsForSelected()!.levels}>
                  {(level) => {
                    const active = () => props.selection.reasoning_effort === level();
                    return (
                      <View
                        role="button" focusVisibleStyle={focusRing()}
                        onPress={() =>
                          chooseEffort(
                            effortOptionsForSelected()!.config,
                            effortOptionsForSelected()!.modelId,
                            level(),
                          )
                        }
                        style={{
                          height: 28,
                          paddingLeft: 10,
                          paddingRight: 10,
                          borderRadius: 14,
                          justifyContent: "center",
                          backgroundColor: active() ? c().accentSoft : c().fill2,
                        }}
                      >
                        <Text style={{ fontSize: 12, color: active() ? c().accentText : c().label2 }}>
                          {findReasoningLevelLabel(level())}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </If>

          <View class="flex-row justify-end" style={{ paddingTop: 2 }}>
            <View
              role="button" focusVisibleStyle={focusRing()}
              accessibilityLabel="管理模型配置"
              onPress={() => {
                setOpen(false);
                props.onManageConfigs();
              }}
              class="flex-row items-center"
              style={{
                height: 34,
                paddingLeft: 12,
                paddingRight: 12,
                borderRadius: 17,
                backgroundColor: c().fill2,
                gap: 6,
              }}
              hoverStyle={{ backgroundColor: c().fill3 }}
            >
              <Icon name="gear" size={14} color={c().label2} />
              <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>管理模型配置</Text>
            </View>
          </View>
        </View>
      </FloatingSheet>

      {/* 二级 Sheet：选择供应商 */}
      <FloatingSheet
        open={providersSheetOpen()}
        narrow={props.narrow === true}
        title="选择供应商"
        desktopMaxWidth={420}
        showGrabber={false}
        testID="model-provider-sheet"
        onClose={() => providersSheetOpen.set(false)}
      >
        <View class="flex-col" style={{ gap: 6, paddingLeft: 12, paddingRight: 12, paddingBottom: 16 }}>
          <Each of={props.providers}>
            {(provider) => (
              <View
                role="button" focusVisibleStyle={focusRing()}
                onPress={() => {
                  browsingConfigId.set(provider().id);
                  providersSheetOpen.set(false);
                }}
                class="flex-row items-center justify-between"
                style={{
                  minHeight: 48,
                  paddingLeft: 12,
                  paddingRight: 12,
                  borderRadius: 12,
                  backgroundColor: browsingConfig()?.id === provider().id ? c().accentSoft : c().fill2,
                }}
              >
                <View class="flex-col" style={{ gap: 2 }}>
                  <Text style={{ color: c().label1, fontSize: 14, fontWeight: "500" }}>{provider().name}</Text>
                  <Text style={{ color: c().label3, fontSize: 11.5 }}>
                    {`${visibleModelsOf(provider()).length} 个模型`}
                  </Text>
                </View>
                <If when={browsingConfig()?.id === provider().id}>
                  <Icon name="check" size={15} color={c().accentText} />
                </If>
              </View>
            )}
          </Each>
        </View>
      </FloatingSheet>

      {/* 长按模型卡编辑抽屉 */}
      <FloatingSheet
        open={editingTarget() !== null}
        narrow={props.narrow === true}
        title="编辑模型"
        desktopMaxWidth={380}
        showGrabber={false}
        onClose={() => editingTarget.set(null)}
      >
        <View class="flex-col" style={{ gap: 12, paddingLeft: 16, paddingRight: 16, paddingBottom: 20 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>显示名称备注（仅本机展示）</Text>
          <Input
            value={editNameDraft()}
            onChange={(event) => editNameDraft.set(event.value)}
            placeholder="输入显示名称"
            submitBehavior="blurAndSubmit"
            onSubmit={() => saveEditAlias()}
            style={{
              height: 40,
              borderRadius: 10,
              backgroundColor: c().fill2,
              paddingLeft: 10,
              paddingRight: 10,
              color: c().label1,
              fontSize: 14,
            }}
          />
          <View class="flex-row justify-end" style={{ gap: 8 }}>
            <View
              role="button" focusVisibleStyle={focusRing()}
              onPress={saveEditAlias}
              style={{ height: 34, paddingLeft: 12, paddingRight: 12, borderRadius: 17, backgroundColor: c().accent, justifyContent: "center" }}
            >
              <Text style={{ fontSize: 12.5, color: c().accentContrast }}>保存</Text>
            </View>
            <If when={editingTarget()}>
              <View
                role="button" focusVisibleStyle={focusRing()}
                onPress={() => {
                  const target = editingTarget()!;
                  const config = configFor(target.configId);
                  if (config) removeModelFromList(config, target.modelId);
                }}
                style={{ height: 34, paddingLeft: 12, paddingRight: 12, borderRadius: 17, backgroundColor: c().dangerSoft, justifyContent: "center" }}
              >
                <Text style={{ fontSize: 12.5, color: c().dangerText }}>从列表移除</Text>
              </View>
            </If>
          </View>
        </View>
      </FloatingSheet>
    </View>
  );
}

export { preferredEffortFor as resolvePreferredEffort };
export { EMPTY_MODEL_SELECTION };
