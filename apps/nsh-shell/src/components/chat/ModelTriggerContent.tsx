// 模型触发器内层：品牌角标 + 分档标签 + 思考强度胶囊（从 ModelSelector.tsx 拆出）。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { palette } from "../../theme";
import { modelBrandMark } from "../../lib/modelSelectorModel.ts";
import { Icon } from "../Icon";

export function ModelTriggerContent(props: {
  readonly tier: number;
  readonly providerLabel: string;
  readonly modelId: string | null;
  readonly modelLabel: string;
  readonly effortLabel: string | null;
}): JSX.Element {
  const c = () => palette();
  return (
    <>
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
          {modelBrandMark(props.providerLabel || "M", props.modelId)}
        </Text>
      </View>

      <If when={props.tier === 1}>
        <View class="flex-row items-center" style={{ gap: 4, minWidth: 0, flexShrink: 1 }}>
          <If when={props.providerLabel.length > 0}>
            <Text class="truncate" style={{ color: c().label3, fontSize: 12.5 }}>
              {props.providerLabel}
            </Text>
            <Text style={{ color: c().label3, fontSize: 12 }}>·</Text>
          </If>
          <Text class="truncate" style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>
            {props.modelLabel}
          </Text>
        </View>
      </If>
      <If when={props.tier >= 2}>
        <Text class="truncate" style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>
          {props.modelLabel}
        </Text>
      </If>

      <If when={props.effortLabel !== null}>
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
            {props.effortLabel}
          </Text>
        </View>
      </If>
    </>
  );
}
