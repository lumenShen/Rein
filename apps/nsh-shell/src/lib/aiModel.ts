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

/**
 * 「可用」的口径：有密钥且至少声明了一个模型。
 *
 * 不把「配置存在」当成「可用」——停用、没填密钥或没有声明模型的服务商
 * 在列表里照样显示，只是不计入「可用」数，也不被当成当前模型。
 */
export function providerIsUsable(provider: ProviderView): boolean {
  return provider.enabled && provider.has_key && provider.models.length > 0;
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
