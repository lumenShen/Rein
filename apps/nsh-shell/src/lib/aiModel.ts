// AI 模型视图的纯函数：上下文/能力文案、服务商首字、可用数量与模型清单摘要。
//
// 输入形状与 `/v1/providers` 的视图一致，但只做展示推导，不访问网络、不读信号，
// 可以直接用 `node --test` 验证。AI 对话页的输入条与 AI 控制中心共用同一份算法，
// 避免「聊天里写 1M、设置页写 1048576」这种不一致。

import type {
  ProviderModelView,
  ProviderView,
  ProvidersResponse,
} from "../host/http";

/** 把 token 数写成 "1M" / "128K"，避免界面出现 1048576 这种数字。 */
export function formatTokenCount(tokens: number | null): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

/** 能力标签（与 LobeHub 的模型清单语法对应）。未知能力原样显示，不吞掉。 */
export function capabilityLabel(cap: string): string {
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
    case "image_output":
      return "生图";
    case "video":
      return "视频";
    case "file":
      return "文件";
    default:
      return cap;
  }
}

/** 服务商列表里的首字母头像。空名称退到 id，再退到问号，不渲染空白圆。 */
export function providerInitial(provider: Pick<ProviderView, "name" | "id">): string {
  const label = (provider.name || provider.id || "?").trim();
  return (label[0] ?? "?").toUpperCase();
}

/** 判断基址是否指向本机回环（localhost / 127.* / [::1]）。 */
export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl.trim()).hostname.toLowerCase();
    return host === "localhost" || host === "::1" || host === "[::1]" || /^127(?:\.\d+){3}$/.test(host);
  } catch {
    return false;
  }
}

/** 判断基址是否指向私有局域网 IPv4（10.* / 192.168.* / 172.16-31.*）。 */
export function isLanBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl.trim()).hostname.toLowerCase();
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  } catch {
    return false;
  }
}

/** 本机回环或私网自托管服务（Ollama / LM Studio / vLLM 等）允许免 API Key。 */
export function allowsKeylessBaseUrl(baseUrl: string): boolean {
  return isLocalBaseUrl(baseUrl) || isLanBaseUrl(baseUrl);
}

/**
 * 「可用」的口径：已启用、至少声明一个模型，并且（有密钥 或 属于可免 Key 的本机/局域网地址）。
 *
 * 云端地址没填密钥仍视为不可用（与服务端门禁一致）。
 */
export function providerIsUsable(provider: ProviderView): boolean {
  const keyOk = provider.has_key || provider.is_local === true || allowsKeylessBaseUrl(provider.base_url);
  return provider.enabled && keyOk && provider.models.length > 0;
}

/** 列表页副标题：`N 个服务商 · M 个可用`。 */
export function providerCountLabel(view: ProvidersResponse | undefined): string {
  const providers = view?.providers ?? [];
  const usable = providers.filter(providerIsUsable).length;
  return `${providers.length} 个服务商 · ${usable} 个可用`;
}

/** 模型行的第二行：`id · 上下文 1M · 工具 · 深度思考`。 */
export function modelMeta(model: ProviderModelView): string {
  const parts: string[] = [];
  if (model.max_tokens !== null && model.max_tokens > 0) {
    parts.push(`${formatTokenCount(model.max_tokens)} 上下文`);
  }
  if (model.supports_tools) parts.push("工具");
  for (const cap of model.capabilities) {
    // `fc` 与 supports_tools 是同一件事；重复一次只会把一行挤得更长。
    if (cap === "fc") continue;
    parts.push(capabilityLabel(cap));
  }
  return parts.length > 0 ? `${model.id} · ${parts.join(" · ")}` : model.id;
}

/** 当前生效的服务商与模型。活动项缺失时退回第一个服务商，与旧面板的行为一致。 */
export function activeModelPair(view: ProvidersResponse | undefined): {
  readonly provider?: ProviderView;
  readonly model?: ProviderModelView;
} {
  if (!view) return {};
  const active = view.active;
  const provider = active
    ? view.providers.find((item) => item.id === active.provider)
    : view.providers[0];
  const model =
    provider && active ? provider.models.find((item) => item.id === active.model) : undefined;
  return { provider, model };
}

/** LobeHub 条目里的模型 ID（`+id->deploy=Name<...>` 取 `+` 到 `=`/`<`/`->` 前的部分）。 */
function modelEntryId(entry: string): string {
  const trimmed = entry.trim().replace(/^\+/, "");
  const stop = trimmed.search(/[=<>]|->/);
  return (stop >= 0 ? trimmed.slice(0, stop) : trimmed).trim();
}

/**
 * 把从上游 `/models` 拉到的模型合并进 LobeHub 模型列表：
 * 已有的自定义别名/能力参数原样保留，新模型以 `+id<ctx:fc>` 追加（`-all` 前缀保留）。
 */
export function mergeFetchedModels(
  currentList: string,
  fetched: readonly { id: string; context_window: number | null; supports_tools: boolean }[],
): string {
  const existingEntries = currentList
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("+"));
  const seen = new Set(existingEntries.map(modelEntryId).filter((id) => id.length > 0));
  const merged = [...existingEntries];
  for (const model of fetched) {
    const id = model.id.trim();
    if (id.length === 0 || id.includes(",") || seen.has(id)) continue;
    seen.add(id);
    const meta = model.supports_tools
      ? model.context_window && model.context_window > 0
        ? `<${model.context_window}:fc>`
        : "<fc>"
      : model.context_window && model.context_window > 0
        ? `<${model.context_window}>`
        : "";
    merged.push(`+${id}${meta}`);
  }
  return merged.length > 0 ? `-all,${merged.join(",")}` : "";
}
