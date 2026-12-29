// 模型强度、别名与隐藏模型的进程内缓存及 Storage 持久化（从 ModelSelector.tsx 拆出）。

import { Storage, signal } from "nsh";
import {
  findEffectiveEffort,
  findReasoningLevelLabel,
  modelEffortKey,
  parseModelEffortMap,
  serializeModelEffortMap,
  STORAGE_KEY_MODEL_EFFORTS,
  type ProviderConfigLike,
} from "../../lib/modelSelectorModel.ts";

/* ── 进程内缓存 + Storage 持久化的强度/别名/隐藏模型状态 ── */

const effortMapCache = signal<Record<string, string>>({});
export const aliasesCache = signal<Record<string, string>>({});
export const hiddenModelsCache = signal<Record<string, true>>({});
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

function effortBadgeLabel(
  config: ProviderConfigLike | undefined,
  modelId: string | null,
  selectionEffort: string | null,
): string | null {
  if (!config || !modelId) return null;
  const effective = findEffectiveEffort(config, modelId, selectionEffort);
  return effective ? findReasoningLevelLabel(effective) : null;
}

export { effortBadgeLabel, visibleModelsOf, ensurePersistenceLoaded };
