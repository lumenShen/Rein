// AI-Bulter 风格模型卡片组件（对齐 `features/chat/model_selector.tsx` 的
// `ModelCardContent` / `ModelPickerCard`）：
// - 供模型选择器网格卡片、配置页「当前生效模型」与渠道详情模型清单共用；
// - 第一行：品牌角标 + MarqueeText（溢出跑马灯）+ 右侧勾选框或 `>` 箭头；
// - 第二行：视觉 / 视频 / 语音 / 深度思考能力圆徽章 + 上下文档位胶囊 + 可选供应商名；
// - 选中态使用 accent 实底 + 白字，未选中态使用同款浅填充卡片并保留 hover / active 反馈。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { Icon } from "./Icon";
import { MarqueeText } from "./MarqueeText";
import { ModelBrandIcon } from "./ModelBrandIcon";
import {
  findModelSetting,
  formatContextWindowLabel,
  formatContextTierPill,
  hasAudioSupport,
  hasVideoSupport,
  hasVisionSupport,
  isReasoningEnabled,
  type ProviderConfigLike,
  type ProviderModelLike,
} from "../lib/modelSelectorModel.ts";
import { focusRing, palette } from "../theme";

/** 模型视图（兼容 `/v1/providers` 的完整模型与选择器的轻量模型形状）。 */
export type ModelItemView = ProviderModelLike;

export { formatContextTierPill };

export interface ModelCardContentProps {
  readonly model: ModelItemView;
  readonly isCommitted?: boolean;
  readonly providerLabel?: string;
  readonly providerName?: string;
  readonly providerBaseUrl?: string;
  readonly displayName?: string;
  readonly trailing?: JSX.Element;
  readonly titleSize?: number;
}

function syntheticConfig(model: ModelItemView, providerName?: string): ProviderConfigLike {
  return {
    id: "",
    name: providerName ?? "",
    models: [
      {
        id: model.id,
        display_name: model.display_name,
        max_tokens: model.max_tokens,
        supports_tools: model.supports_tools,
        capabilities: model.capabilities,
        enabled: model.enabled,
        reasoning_levels: model.reasoning_levels,
        reasoning_dialect: model.reasoning_dialect,
        supports_reasoning: model.supports_reasoning,
        input_types: model.input_types,
      },
    ],
  };
}

export function ModelCardContent(props: ModelCardContentProps): JSX.Element {
  const c = () => palette();
  const committed = () => props.isCommitted === true;
  const config = () => syntheticConfig(props.model, props.providerName);
  const setting = () => findModelSetting(config(), props.model.id);
  const hasVision = () => hasVisionSupport(config(), props.model.id);
  const hasVideo = () => hasVideoSupport(props.model.id, config());
  const hasAudio = () => hasAudioSupport(props.model.id, config());
  const hasReasoning = () => isReasoningEnabled(setting());
  const contextWindow = () => setting().contextWindow;
  const contextPill = () => formatContextTierPill(contextWindow());

  // 已选卡是 accent 实底：能力徽章用白色半透明底 + 白图标（对齐 AI-Bulter bg-white/20）。
  const badgeBg = () => (committed() ? c().onAccentBadge : c().fill3);
  const badgeFg = () => (committed() ? c().accentContrast : c().label2);
  const title = () => props.displayName || props.model.display_name || props.model.id;

  const CapabilityBadge = (badgeProps: {
    readonly icon: "eye" | "video" | "audio" | "brain";
    readonly tooltip: string;
  }): JSX.Element => (
    <View
      tooltip={badgeProps.tooltip}
      class="items-center justify-center"
      style={{
        width: 20,
        height: 20,
        borderRadius: 10,
        backgroundColor: badgeBg(),
      }}
    >
      <Icon name={badgeProps.icon} size={12.5} color={badgeFg()} strokeWidth={2.1} />
    </View>
  );

  return (
    <View class="flex-col" style={{ width: "100%", minWidth: 0, gap: 10 }}>
      {/* 第一行：品牌角标 + MarqueeText + 右侧槽位 */}
      <View class="flex-row items-center" style={{ width: "100%", minWidth: 0, gap: 6 }}>
        <ModelBrandIcon modelId={props.model.id} size={16} mono={committed()} />
        <MarqueeText
          text={title()}
          style={{
            color: committed() ? c().accentContrast : c().label1,
            fontSize: props.titleSize ?? 13,
            fontWeight: "500",
          }}
          containerStyle={{ flex: 1, minWidth: 0 }}
        />
        {props.trailing}
      </View>

      {/* 第二行：能力圆形徽章 + 上下文档位胶囊 + 可选供应商名 */}
      <View
        class="flex-row items-center"
        style={{
          width: "100%",
          minHeight: 20,
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        <If when={hasVision()}>
          <CapabilityBadge icon="eye" tooltip="支持视觉输入" />
        </If>
        <If when={hasVideo()}>
          <CapabilityBadge icon="video" tooltip="支持视频输入" />
        </If>
        <If when={hasAudio()}>
          <CapabilityBadge icon="audio" tooltip="支持语音输入" />
        </If>
        <If when={hasReasoning()}>
          <CapabilityBadge icon="brain" tooltip="支持深度思考" />
        </If>
        <If when={contextPill().length > 0}>
          <View
            tooltip={
              (contextWindow() ?? 0) > 0
                ? `上下文窗口 ${formatContextWindowLabel(contextWindow())}`
                : undefined
            }
            class="items-center justify-center"
            style={{
              height: 20,
              paddingLeft: 6,
              paddingRight: 6,
              borderRadius: 10,
              backgroundColor: badgeBg(),
            }}
          >
            <Text style={{ color: badgeFg(), fontSize: 10.5, fontWeight: "500" }}>
              {contextPill()}
            </Text>
          </View>
        </If>
        <If when={(props.providerLabel ?? "").length > 0}>
          <Text
            class="truncate"
            style={{
              marginLeft: "auto",
              color: committed() ? c().onAccentMuted : c().label3,
              fontSize: 11.5,
            }}
          >
            {props.providerLabel ?? ""}
          </Text>
        </If>
      </View>
    </View>
  );
}

export interface ModelPickerCardProps {
  readonly model?: ModelItemView;
  readonly fallbackModelId?: string;
  readonly providerName?: string;
  readonly providerId?: string;
  readonly providerBaseUrl?: string;
  readonly loading?: boolean;
  readonly emptyTitle?: string;
  readonly emptyHint?: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly titleSize?: number;
  readonly displayName?: string;
  readonly accessibilityLabel?: string;
}

/** 全宽已选模型卡片（对齐 AI-Bulter `ModelPickerCard`：rounded 12 + 右侧 `>` 箭头）。 */
export function ModelPickerCard(props: ModelPickerCardProps): JSX.Element {
  const c = () => palette();
  const modelLabel = () =>
    props.displayName || props.model?.display_name || props.model?.id || "";
  const accessibleLabel = () =>
    props.accessibilityLabel ??
    (props.model
      ? `选择模型，当前：${props.providerName ? `${props.providerName} ` : ""}${modelLabel()}`
      : props.emptyTitle || "未选择模型");
  return (
    <View
      role="button"
      focusVisibleStyle={focusRing()}
      disabled={props.disabled === true || props.onPress === undefined}
      accessibilityLabel={accessibleLabel()}
      accessibilityState={{ disabled: props.disabled === true || props.onPress === undefined }}
      onPress={() => props.onPress?.()}
      class="flex-col justify-between"
      style={{
        width: "100%",
        borderRadius: 12,
        padding: 12,
        gap: 10,
        backgroundColor: c().fill2,
        opacity: props.disabled === true ? 0.65 : 1,
      }}
      hoverStyle={{ backgroundColor: c().fill3 }}
      activeStyle={{ transform: [{ scale: 0.99 }] }}
    >
      <If
        when={props.loading === true}
        else={
          <If
            when={props.model !== undefined}
            else={
              <View class="flex-row items-center justify-between" style={{ gap: 8, paddingTop: 4, paddingBottom: 4 }}>
                <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text class="truncate" style={{ color: c().label1, fontSize: 14, fontWeight: "500" }}>
                    {props.fallbackModelId || props.emptyTitle || "未选择模型"}
                  </Text>
                  <Text class="truncate" style={{ color: c().label3, fontSize: 12 }}>
                    {props.emptyHint || "点此选择模型"}
                  </Text>
                </View>
                <Icon name="chevR" size={16} color={c().label3} />
              </View>
            }
          >
            <ModelCardContent
              model={props.model!}
              displayName={props.displayName}
              providerName={props.providerName}
              providerLabel={props.providerName}
              providerBaseUrl={props.providerBaseUrl}
              titleSize={props.titleSize ?? 14}
              trailing={<Icon name="chevR" size={16} color={c().label3} />}
            />
          </If>
        }
      >
        <View class="flex-row items-center justify-between" style={{ gap: 8, paddingTop: 4, paddingBottom: 4 }}>
          <Text style={{ color: c().label3, fontSize: 13 }}>正在加载模型…</Text>
          <Icon name="chevR" size={16} color={c().label3} />
        </View>
      </If>
    </View>
  );
}
