// 模型 / 供应商品牌角标（对应 AI-Bulter `ModelBrandIcon` / `ProviderBrandIcon` 的视觉位）。
//
// AI-Bulter 使用 `@lobehub/icons` 的彩色品牌 SVG；Rein 的 NSH 宿主不引入该依赖，
// 这里用「品牌色软底 + 品牌首字符」保持同一套尺寸、圆角、单色选中态与排布节奏，
// 同时避免在界面里伪造官方 SVG。所有模型选择器、设置卡片与触发器共用这一份。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { palette, withAlpha } from "../theme";

interface BrandSpec {
  readonly glyph: string;
  /** 空串表示使用中性填充，不强行套品牌色。 */
  readonly color: string;
}

const MODEL_BRAND_RULES: readonly (readonly [RegExp, string, string])[] = [
  [/deepseek/, "D", "#4d6bfe"],
  [/claude|anthropic/, "C", "#d97757"],
  [/gemini|google|gemma/, "G", "#4285f4"],
  [/qwen|qwq|通义/, "Q", "#615ced"],
  [/kimi|moonshot/, "K", "#1677ff"],
  [/glm|zhipu|chatglm|智谱/, "Z", "#3859ff"],
  [/gpt|openai|^o[134]|chatgpt/, "O", "#10a37f"],
  [/llama|meta/, "L", "#0866ff"],
  [/mistral|mixtral|codestral/, "M", "#f97316"],
  [/grok|xai/, "X", "#64748b"],
  [/doubao|volc/, "V", "#1664ff"],
  [/minimax|abab/, "M", "#e11d48"],
];

const PROVIDER_BRAND_RULES: readonly (readonly [RegExp, string, string])[] = [
  [/opencode.*go/, "O", "#6366f1"],
  [/opencode/, "O", "#6366f1"],
  [/deepseek/, "D", "#4d6bfe"],
  [/anthropic|claude/, "C", "#d97757"],
  [/openai/, "O", "#10a37f"],
  [/moonshot|kimi|月之暗面/, "K", "#1677ff"],
  [/bigmodel|zhipu|智谱/, "Z", "#3859ff"],
  [/dashscope|bailian|百炼|阿里云|qwen|通义/, "Q", "#615ced"],
  [/siliconflow|siliconcloud|硅基/, "S", "#6d4aff"],
  [/amr.?link|open-design|newapi/, "A", "#0ea5e9"],
  [/openrouter/, "R", "#6467f2"],
  [/gemini|generativelanguage|google|vertex/, "G", "#4285f4"],
  [/xai|x\.ai|grok/, "X", "#64748b"],
  [/volc|doubao|火山|豆包/, "V", "#1664ff"],
  [/minimax/, "M", "#e11d48"],
  [/stepfun|阶跃/, "S", "#2563eb"],
  [/ollama|lm.?studio|local|本地|局域网|vllm/, "L", "#475569"],
  [/groq/, "G", "#f97316"],
  [/together/, "T", "#0ea5e9"],
  [/mistral/, "M", "#f97316"],
  [/azure/, "A", "#0078d4"],
  [/hunyuan|腾讯/, "H", "#0052d9"],
];

function firstGlyph(raw: string | null | undefined, fallback: string): string {
  const text = (raw ?? "").trim();
  const first = Array.from(text)[0];
  return first === undefined ? fallback : first.toUpperCase();
}

function matchBrand(
  source: string,
  rules: readonly (readonly [RegExp, string, string])[],
  fallbackGlyph: string,
): BrandSpec {
  for (const [pattern, glyph, color] of rules) {
    if (pattern.test(source)) return { glyph, color };
  }
  return { glyph: fallbackGlyph, color: "" };
}

export function resolveModelBrand(modelId: string | null | undefined): BrandSpec {
  const source = (modelId ?? "").toLowerCase();
  return matchBrand(source, MODEL_BRAND_RULES, firstGlyph(modelId, "M"));
}

export function resolveProviderBrand(input: {
  readonly name?: string | null;
  readonly id?: string | null;
  readonly baseUrl?: string | null;
}): BrandSpec {
  const source = `${input.name ?? ""} ${input.id ?? ""} ${input.baseUrl ?? ""}`.toLowerCase();
  const fallback = firstGlyph(input.name ?? input.id, firstGlyph(input.id, "?"));
  return matchBrand(source, PROVIDER_BRAND_RULES, fallback);
}

export interface BrandIconProps {
  readonly size?: number;
  readonly mono?: boolean;
}

interface BrandGlyphProps extends BrandIconProps {
  readonly spec: BrandSpec;
  readonly testID?: string;
}

function BrandGlyph(props: BrandGlyphProps): JSX.Element {
  const c = () => palette();
  const size = () => props.size ?? 16;
  const mono = () => props.mono === true;
  const hasBrandColor = () => props.spec.color.length > 0;
  return (
    <View
      testID={props.testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      class="items-center justify-center"
      style={{
        width: size(),
        height: size(),
        borderRadius: Math.max(4, Math.round(size() * 0.28)),
        backgroundColor: mono()
          ? c().onAccentBadge
          : hasBrandColor()
            ? withAlpha(props.spec.color, 0.14)
            : c().fill3,
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          color: mono()
            ? c().accentContrast
            : hasBrandColor()
              ? props.spec.color
              : c().label2,
          fontSize: Math.max(8, Math.round(size() * 0.52)),
          fontWeight: "700",
          textAlign: "center",
        }}
      >
        {props.spec.glyph}
      </Text>
    </View>
  );
}

export function ModelBrandIcon(
  props: BrandIconProps & {
    readonly modelId?: string | null;
    readonly providerName?: string;
    readonly providerId?: string;
    readonly providerBaseUrl?: string;
    readonly testID?: string;
  },
): JSX.Element {
  const spec = () =>
    props.modelId
      ? resolveModelBrand(props.modelId)
      : resolveProviderBrand({
          name: props.providerName,
          id: props.providerId,
          baseUrl: props.providerBaseUrl,
        });
  return (
    <BrandGlyph
      testID={props.testID}
      spec={spec()}
      size={props.size}
      mono={props.mono}
    />
  );
}

export function ProviderBrandIcon(
  props: BrandIconProps & {
    readonly name?: string | null;
    readonly id?: string | null;
    readonly baseUrl?: string | null;
    readonly testID?: string;
  },
): JSX.Element {
  return (
    <BrandGlyph
      testID={props.testID}
      spec={resolveProviderBrand({ name: props.name, id: props.id, baseUrl: props.baseUrl })}
      size={props.size}
      mono={props.mono}
    />
  );
}
