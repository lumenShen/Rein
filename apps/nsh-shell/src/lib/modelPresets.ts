// 服务商预设（对齐 AI-Bulter `shared/lib/model_provider_presets.ts`，并保留 Rein 的本地免 Key 入口）。
//
// 预设只用于表单快速填充与品牌身份识别，不会自动写入 providers.json。

import type { ProviderView } from "../host/http";

export const CUSTOM_PROVIDER_ID = "custom";

export interface ModelProviderPreset {
  readonly id: string;
  /** 界面显示名。 */
  readonly label: string;
  /** 兼容旧调用方：与 label 相同的显示名称（自定义为空串）。 */
  readonly name: string;
  readonly baseUrl: string;
  /** 预设默认模型 ID（空串表示不预置）。 */
  readonly model: string;
  readonly contextWindow: number | null;
  /** 新建时的 LobeHub 模型清单语法。 */
  readonly modelList: string;
  readonly apiFormat: "chat" | "responses";
  readonly reasoningDialect: string;
  readonly reasoningEffort: string;
  readonly local: boolean;
}

interface PresetSeed {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly contextWindow: number | null;
  readonly reasoningDialect: string;
  readonly local?: boolean;
}

function preset(seed: PresetSeed): ModelProviderPreset {
  const modelList =
    seed.model.length === 0
      ? ""
      : seed.contextWindow !== null
        ? `-all,+${seed.model}<${seed.contextWindow}:fc>`
        : `-all,+${seed.model}<65536:fc>`;
  return {
    id: seed.id,
    label: seed.label,
    name: seed.id === CUSTOM_PROVIDER_ID ? "" : seed.label,
    baseUrl: seed.baseUrl,
    model: seed.model,
    contextWindow: seed.contextWindow,
    modelList,
    apiFormat: "chat",
    reasoningDialect: seed.reasoningDialect,
    reasoningEffort: "off",
    local: seed.local === true,
  };
}

/** 内置预设全表：8 个云端预设 + 自定义 + 4 个本地入口（与 Rust `PROVIDER_PRESETS` 同步）。 */
export const MODEL_PROVIDER_PRESETS: readonly ModelProviderPreset[] = [
  preset({
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    contextWindow: 128_000,
    reasoningDialect: "openai",
  }),
  preset({
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    contextWindow: 131_072,
    reasoningDialect: "deepseek",
  }),
  preset({
    id: "moonshot",
    label: "月之暗面 Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    contextWindow: 8_192,
    reasoningDialect: "none",
  }),
  preset({
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4-plus",
    contextWindow: 131_072,
    reasoningDialect: "none",
  }),
  preset({
    id: "dashscope",
    label: "阿里云百炼",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    contextWindow: 131_072,
    reasoningDialect: "none",
  }),
  preset({
    id: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V3",
    contextWindow: 65_536,
    reasoningDialect: "none",
  }),
  preset({
    id: "opencode_go",
    label: "OpenCode Go",
    baseUrl: "https://opencode.ai/zen/go/v1",
    model: "glm-5.3",
    contextWindow: 1_000_000,
    reasoningDialect: "none",
  }),
  preset({
    id: "amr_link",
    label: "AMR Link",
    baseUrl: "https://amr-link.open-design.ai/v1",
    model: "kimi-k3.2-flash-eco",
    contextWindow: 1_048_000,
    reasoningDialect: "none",
  }),
  preset({
    id: CUSTOM_PROVIDER_ID,
    label: "自定义",
    baseUrl: "",
    model: "",
    contextWindow: null,
    reasoningDialect: "none",
  }),
  preset({
    id: "ollama",
    label: "本地 Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "",
    contextWindow: null,
    reasoningDialect: "none",
    local: true,
  }),
  preset({
    id: "lmstudio",
    label: "本地 LM Studio",
    baseUrl: "http://localhost:1234/v1",
    model: "",
    contextWindow: null,
    reasoningDialect: "none",
    local: true,
  }),
  preset({
    id: "vllm",
    label: "本地 vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    model: "",
    contextWindow: null,
    reasoningDialect: "none",
    local: true,
  }),
  preset({
    id: "lan_openai",
    label: "局域网 OpenAI 服务",
    baseUrl: "http://192.168.1.100:8080/v1",
    model: "",
    contextWindow: null,
    reasoningDialect: "none",
    local: true,
  }),
];

export const CUSTOM_PROVIDER_PRESET: ModelProviderPreset =
  MODEL_PROVIDER_PRESETS.find((item) => item.id === CUSTOM_PROVIDER_ID) ?? MODEL_PROVIDER_PRESETS[0];

/** 按标识查预设。 */
export function findProviderPreset(providerId: string): ModelProviderPreset | null {
  const normalized = providerId.trim().toLowerCase();
  return MODEL_PROVIDER_PRESETS.find((item) => item.id === normalized) ?? null;
}

/** 按 Base URL 反推预设（忽略末尾斜杠与大小写）。 */
export function findProviderPresetByBaseUrl(baseUrl: string): ModelProviderPreset | null {
  const normalized = baseUrl.trim().replace(/\/+$/, "").toLowerCase();
  if (normalized.length === 0) return null;
  return (
    MODEL_PROVIDER_PRESETS.find(
      (item) =>
        item.id !== CUSTOM_PROVIDER_ID &&
        item.baseUrl.trim().replace(/\/+$/, "").toLowerCase() === normalized,
    ) ?? null
  );
}

/** 解析服务商对应预设：显式 preset_id 优先，其次 base_url，最后回退自定义。 */
export function resolveProviderPreset(config: {
  readonly presetId?: string | null;
  readonly preset_id?: string | null;
  readonly baseUrl?: string | null;
  readonly base_url?: string | null;
}): ModelProviderPreset {
  const explicit = config.presetId ?? config.preset_id ?? "";
  if (explicit.length > 0) {
    const byId = findProviderPreset(explicit);
    if (byId !== null) return byId;
  }
  const baseUrl = config.baseUrl ?? config.base_url ?? "";
  return findProviderPresetByBaseUrl(baseUrl) ?? CUSTOM_PROVIDER_PRESET;
}

/** 是否属于预设服务商（而非自定义）。 */
export function isPresetProviderConfig(config: {
  readonly presetId?: string | null;
  readonly preset_id?: string | null;
  readonly baseUrl?: string | null;
  readonly base_url?: string | null;
}): boolean {
  return resolveProviderPreset(config).id !== CUSTOM_PROVIDER_ID;
}

/** 为新建表单生成唯一的服务商标识（后端要求小写字母/数字/-/_）。 */
export function suggestProviderId(
  presetId: string | null | undefined,
  name: string,
  existingIds: readonly string[] = [],
): string {
  const base =
    (presetId && presetId !== CUSTOM_PROVIDER_ID ? presetId : "") ||
    slugifyProviderName(name) ||
    "provider";
  if (!existingIds.includes(base)) return base;
  let suffix = 2;
  while (existingIds.includes(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function slugifyProviderName(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii.length > 0 ? ascii.slice(0, 32) : "";
}

/** 把服务商视图转成预设选择状态（供编辑页预填）。 */
export type ProviderPresetLike = Pick<ProviderView, "id" | "name" | "base_url"> & {
  readonly preset_id?: string | null;
};
