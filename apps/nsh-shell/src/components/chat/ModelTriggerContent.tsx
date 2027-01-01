// 模型触发器内层：品牌角标 + 分档标签 + 思考强度胶囊（从 ModelSelector.tsx 拆出）。
// 视觉对齐 AI-Bulter 输入条模型选择器：13px medium 标签 + 10.5px accent 强度胶囊。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { palette } from "../../theme";
import { ModelBrandIcon } from "../ModelBrandIcon";

export function ModelTriggerContent(props: {
  readonly tier: number;
  readonly providerLabel: string;
  readonly providerId?: string;
  readonly providerBaseUrl?: string;
  readonly modelId: string | null;
  readonly modelLabel: string;
  readonly effortLabel: string | null;
}): JSX.Element {
  const c = () => palette();
  return (
    <>
      <ModelBrandIcon
        modelId={props.modelId}
        providerName={props.providerLabel}
        providerId={props.providerId}
        providerBaseUrl={props.providerBaseUrl}
        size={16}
      />

      <If when={props.tier === 1}>
        <View class="flex-row items-center" style={{ gap: 4, minWidth: 0, flexShrink: 1 }}>
          <If when={props.providerLabel.length > 0}>
            <Text class="truncate" style={{ color: c().label3, fontSize: 13, fontWeight: "500" }}>
              {props.providerLabel}
            </Text>
            <Text style={{ color: c().label3, fontSize: 13 }}>·</Text>
          </If>
          <Text class="truncate" style={{ color: c().label1, fontSize: 13, fontWeight: "500" }}>
            {props.modelLabel}
          </Text>
        </View>
      </If>
      <If when={props.tier >= 2}>
        <Text class="truncate" style={{ color: c().label1, fontSize: 13, fontWeight: "500" }}>
          {props.modelLabel}
        </Text>
      </If>

      <If when={props.effortLabel !== null}>
        <View
          style={{
            height: 18,
            paddingLeft: 6,
            paddingRight: 6,
            borderRadius: 9,
            backgroundColor: c().accentSoft,
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Text style={{ color: c().accentText, fontSize: 10.5, fontWeight: "500" }}>
            {props.effortLabel}
          </Text>
        </View>
      </If>
    </>
  );
}
