// AI-Bulter 风格模型卡片组件（1:1 复刻 `ModelCardContent` / `ModelPickerCard` / `formatContextTierPill`）：
// - 供 ModelPickerSheet 网格卡片与配置模型页「当前默认模型」共用；
// - 第一行：品牌图标 + MarqueeText（溢出跑马灯）+ 右侧勾选框或 `>` 箭头；
// - 第二行：能力小圆徽章（视觉 / 工具 / 推理）+ 上下文档位胶囊（≥2M / ≥1M / ≥512K / ≥256K / ≥128K）+ 可选右侧供应商名。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import type { ProviderView } from "../host/http";
import { Icon } from "./Icon";
import { MarqueeText } from "./MarqueeText";
import { formatTokenCount } from "../lib/aiModel";
import { focusRing, palette } from "../theme";

export type ModelItemView = ProviderView["models"][number];

/** 将上下文窗口长度映射成胶囊档位标签：支持 `≥2M` / `≥1M` / `≥512K` / `≥256K` / `≥128K`。 */
export function formatContextTierPill(contextWindow: number | null | undefined): string {
  if (contextWindow === null || contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return "";
  }
  if (contextWindow >= 2_000_000) return "≥2M";
  if (contextWindow >= 1_000_000) return "≥1M";
  if (contextWindow >= 512_000) return "≥512K";
  if (contextWindow >= 256_000) return "≥256K";
  if (contextWindow >= 128_000) return "≥128K";
  return formatTokenCount(contextWindow);
}

export interface ModelCardContentProps {
  readonly model: ModelItemView;
  readonly isCommitted?: boolean;
  readonly providerLabel?: string;
  readonly trailing?: JSX.Element;
  readonly titleSize?: number;
}

export function ModelCardContent(props: ModelCardContentProps): JSX.Element {
  const c = () => palette();
  const committed = () => props.isCommitted === true;
  const caps = () => props.model.capabilities ?? [];
  const hasVision = () => caps().includes("vision") || caps().includes("image");
  const hasVideo = () => caps().includes("video");
  const hasReasoning = () => caps().includes("reasoning");
  const hasTools = () => props.model.supports_tools || caps().includes("fc");
  const contextPill = () => formatContextTierPill(props.model.max_tokens);

  // 已选卡是蓝底：能力图标徽章用白底蓝图标（白压白 20% 底对比不够）。
  const badgeBg = () => (committed() ? c().onBrand : c().fill3);
  const badgeFg = () => (committed() ? c().accent : c().label2);

  return (
    <View class="flex-col" style={{ width: "100%", minWidth: 0, gap: 10 }}>
      {/* 第一行：图标 + MarqueeText + 右侧槽位 */}
      <View class="flex-row items-center" style={{ width: "100%", minWidth: 0, gap: 6 }}>
        <View
          class="items-center justify-center"
          style={{
            width: 18,
            height: 18,
            borderRadius: 9,
            backgroundColor: committed() ? c().onBrand : c().accentSoft,
            flexShrink: 0,
          }}
        >
          <Icon
            name="spark"
            size={11}
            color={c().accent}
          />
        </View>
        <MarqueeText
          text={props.model.display_name || props.model.id}
          style={{
            color: committed() ? c().accentContrast : c().label1,
            fontSize: props.titleSize ?? 13,
            fontWeight: 600,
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
          gap: 5,
          flexWrap: "wrap",
        }}
      >
        <If when={hasVision()}>
          <View
            tooltip="支持视觉输入"
            class="items-center justify-center"
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              backgroundColor: badgeBg(),
            }}
          >
            <Icon name="image" size={11.5} color={badgeFg()} />
          </View>
        </If>
        <If when={hasVideo()}>
          <View
            tooltip="支持视频输入"
            class="items-center justify-center"
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              backgroundColor: badgeBg(),
            }}
          >
            <Icon name="video" size={11.5} color={badgeFg()} />
          </View>
        </If>
        <If when={hasTools()}>
          <View
            tooltip="支持工具调用"
            class="items-center justify-center"
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              backgroundColor: badgeBg(),
            }}
          >
            <Icon name="plugin" size={11.5} color={badgeFg()} />
          </View>
        </If>
        <If when={hasReasoning()}>
          <View
            tooltip="支持深度思考"
            class="items-center justify-center"
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              backgroundColor: badgeBg(),
            }}
          >
            <Icon name="spark" size={11.5} color={badgeFg()} />
          </View>
        </If>
        <If when={contextPill().length > 0}>
          <View
            class="items-center justify-center"
            style={{
              height: 20,
              paddingLeft: 6,
              paddingRight: 6,
              borderRadius: 10,
              backgroundColor: badgeBg(),
            }}
          >
            <Text style={{ color: badgeFg(), fontSize: 10.5, fontWeight: 500 }}>
              {contextPill()}
            </Text>
          </View>
        </If>
        <If when={(props.providerLabel ?? "").length > 0}>
          <Text
            class="truncate"
            style={{
              marginLeft: "auto",
              color: committed() ? "rgba(255,255,255,0.82)" : c().label3,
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
  readonly loading?: boolean;
  readonly emptyTitle?: string;
  readonly emptyHint?: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
}

/** 全宽已选模型卡片（1:1 复刻 AI-Bulter `ModelPickerCard`：rounded 12 + 右侧 `>` 箭头）。 */
export function ModelPickerCard(props: ModelPickerCardProps): JSX.Element {
  const c = () => palette();
  return (
    <View
      role="button"
      focusVisibleStyle={focusRing()}
      disabled={props.disabled === true || props.onPress === undefined}
      onPress={() => props.onPress?.()}
      class="flex-col"
      style={{
        width: "100%",
        borderRadius: 12,
        padding: 12,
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
              <View class="flex-row items-center justify-between" style={{ gap: 8, paddingTop: 2, paddingBottom: 2 }}>
                <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text class="truncate" style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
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
              providerLabel={props.providerName}
              titleSize={14}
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
