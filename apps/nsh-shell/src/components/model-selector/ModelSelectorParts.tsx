// 模型选择器抽屉的共享小件（一级模型网格卡、思考深度分段、底部管理按钮）。
//
// 视觉对齐 AI-Bulter `features/chat/model_selector.tsx`：
// - 模型卡：20px 能力圆徽章 + 17px 圆角方形勾选框 + 选中 accent 底 + 轻投影；
// - 思考深度：Apple 分段胶囊（`IosSegmentedControl` / PillTrack），非思考模型显示说明；
// - 底部操作：居中 accent 文字按钮（齿轮 + 文案 + ›）。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { Icon } from "../Icon";
import { ModelCardContent } from "../ModelCard";
import type { ModelItemView } from "../ModelCard";
import { IosSegmentedControl } from "../../ui/ios27";
import {
  findModelSetting,
  findReasoningLevelLabel,
  isOffLevel,
  isReasoningEnabled,
  type ProviderConfigLike,
} from "../../lib/modelSelectorModel.ts";
import { focusRing, palette, withAlpha } from "../../theme";

export interface ModelGridCardProps {
  readonly provider: ProviderConfigLike;
  readonly model: ModelItemView;
  readonly displayName?: string;
  readonly width?: number;
  readonly isCommitted: boolean;
  readonly enabled: boolean;
  readonly busy?: boolean;
  readonly onSelect: () => void;
  readonly onLongPress?: () => void;
}

export function ModelGridCard(props: ModelGridCardProps): JSX.Element {
  const c = () => palette();
  const committed = () => props.isCommitted;
  const disabled = () => props.busy === true;
  const label = () => props.displayName || props.model.display_name || props.model.id;
  return (
    <View
      testID={`model-card-${props.model.id}`}
      role="button"
      focusVisibleStyle={focusRing()}
      accessibilityLabel={label()}
      accessibilityState={{ selected: committed(), disabled: disabled() }}
      disabled={disabled()}
      onPress={() => {
        if (!disabled()) props.onSelect();
      }}
      onLongPress={() => props.onLongPress?.()}
      onContextMenu={() => props.onLongPress?.()}
      class="flex-col justify-between"
      style={{
        width: props.width,
        minWidth: 0,
        gap: 10,
        padding: 10,
        borderRadius: 12,
        boxSizing: "border-box",
        backgroundColor: committed() ? c().accent : c().fill3,
        boxShadow: committed()
          ? `0 2px 10px -3px ${withAlpha(c().accent, 0.55)}`
          : undefined,
        opacity: disabled() ? 0.6 : !props.enabled && !committed() ? 0.55 : 1,
      }}
      hoverStyle={{ backgroundColor: committed() ? c().accent : c().fill4 }}
      activeStyle={{ transform: [{ scale: 0.97 }] }}
    >
      <ModelCardContent
        model={props.model}
        displayName={props.displayName}
        isCommitted={committed()}
        providerName={props.provider.name}
        providerBaseUrl={props.provider.base_url}
        trailing={
          <View
            class="items-center justify-center"
            style={{
              width: 17,
              height: 17,
              borderRadius: 5,
              flexShrink: 0,
              borderWidth: committed() ? 0 : 1,
              borderColor: c().fill5,
              backgroundColor: committed() ? c().onAccentBadge : "transparent",
            }}
          >
            <If when={committed()}>
              <Icon name="check" size={11} color={c().accentContrast} strokeWidth={3} />
            </If>
          </View>
        }
      />
    </View>
  );
}

export interface ReasoningDepthSectionProps {
  readonly provider?: ProviderConfigLike;
  readonly modelId: string | null;
  readonly current: string | null;
  readonly onSelect: (level: string | null) => void;
}

export function ReasoningDepthSection(props: ReasoningDepthSectionProps): JSX.Element {
  const c = () => palette();
  const provider = () => props.provider;
  const modelId = () => props.modelId;
  const setting = () => {
    const current = provider();
    return current && modelId() ? findModelSetting(current, modelId()!) : null;
  };
  const levels = () => setting()?.reasoningLevels ?? [];
  const DEFAULT_ID = "__default__";
  const options = () => [
    { id: DEFAULT_ID, label: "默认" },
    ...levels().map((level) => ({ id: level, label: findReasoningLevelLabel(level) })),
  ];
  const activeId = () => {
    const current = props.current;
    return current === null || isOffLevel(current) || !levels().includes(current)
      ? DEFAULT_ID
      : current;
  };

  const Note = (noteProps: { readonly text: string }): JSX.Element => (
    <View
      style={{
        borderRadius: 11,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 8,
        paddingBottom: 8,
        backgroundColor: c().fill2,
      }}
    >
      <Text style={{ color: c().label3, fontSize: 12.5 }}>{noteProps.text}</Text>
    </View>
  );

  return (
    <View class="flex-col" style={{ gap: 6, flexShrink: 0 }}>
      <Text style={{ color: c().label3, fontSize: 12, fontWeight: "500" }}>思考深度</Text>
      <If
        when={provider() !== undefined && modelId() !== null && setting() !== null}
        else={
          <Note text={`先在上方选择「${provider()?.name || provider()?.id || ""}」的模型`} />
        }
      >
        <If
          when={setting() !== null && isReasoningEnabled(setting()!)}
          else={<Note text="当前模型未开启思考深度调节" />}
        >
          <If
            when={levels().length > 0}
            else={<Note text="未配置思考档位，可在设置 → 模型配置中勾选" />}
          >
            <IosSegmentedControl
              items={options()}
              activeId={activeId()}
              onChange={(id) => props.onSelect(id === DEFAULT_ID ? null : id)}
              size="small"
              variant="surface"
              accessibilityLabel="思考深度"
              style={{ width: "100%" }}
            />
          </If>
        </If>
      </If>
    </View>
  );
}

export function ManageActionButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly accessibilityLabel?: string;
}): JSX.Element {
  const c = () => palette();
  return (
    <View class="flex-row justify-center" style={{ flexShrink: 0 }}>
      <View
        role="button"
        focusVisibleStyle={focusRing()}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        onPress={props.onPress}
        class="flex-row items-center justify-center"
        style={{
          minHeight: 40,
          paddingLeft: 14,
          paddingRight: 14,
          gap: 6,
          borderRadius: 20,
        }}
        hoverStyle={{ backgroundColor: c().accentSoft }}
        activeStyle={{ transform: [{ scale: 0.96 }] }}
      >
        <Icon name="gear" size={15} color={c().accent} />
        <Text style={{ color: c().accentText, fontSize: 13.5, fontWeight: "500" }}>
          {props.label}
        </Text>
        <Icon name="chevR" size={15} color={c().accent} />
      </View>
    </View>
  );
}
