// 工具审批卡（1:1 复刻 AI-Bulter `features/chat/tool_call_card.tsx` 的审批分支）：
// AI 想动你的数据，先问一句。
//
// 三个按钮的位置是刻意的：「同意这一次」在最左、最常用；「以后都不用问」在中间并且
// 必须先过一层确认——它是账号级、覆盖这个工具的任何参数；「拒绝」在最右。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import type { ApprovalRequestView } from "../../host/http";
import { cardIconTileStyle, messageCardStyle } from "../../lib/messageCardStyle";
import { palette } from "../../theme";
import { AppleButton, type AppleButtonTone } from "../../ui/controls";
import { Icon } from "../Icon";

export interface ApprovalCardState {
  readonly request: ApprovalRequestView;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly onDecide: (decision: "once" | "always" | "deny") => void;
  readonly onCancelConfirm: () => void;
}

export function ApprovalCard(props: ApprovalCardState & { readonly narrow?: boolean }): JSX.Element {
  const c = () => palette();
  const request = () => props.request;
  const riskLabel = () => {
    if (request().risk === "destructive") return "不可撤销";
    if (request().risk === "writes_own_data") return "会修改你的数据";
    return "只读";
  };

  const actionButton = (
    label: string,
    tone: AppleButtonTone,
    onPress: () => void,
  ) => (
    <AppleButton
      label={label}
      accessibilityLabel={label}
      accessibilityState={{ disabled: props.busy }}
      disabled={props.busy}
      narrow={props.narrow}
      tone={tone}
      onPress={props.busy ? undefined : onPress}
      style={{ height: 36, borderRadius: 18 }}
    />
  );

  return (
    <View
      class="flex-col"
      style={[
        messageCardStyle("approval", c()),
        {
          marginTop: 8,
          marginBottom: 4,
          gap: 10,
          borderColor: c().warning,
        },
      ]}
    >
      <If
        when={props.confirming}
        else={
          <View class="flex-col" style={{ gap: 8 }}>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <View style={cardIconTileStyle("warning", c())}>
                <Icon name="spark" size={14} color={c().warning} />
              </View>
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text style={{ color: c().warningText, fontSize: 11.5, fontWeight: "600" }}>
                  {props.busy ? "正在提交…" : "需要你同意"}
                </Text>
                <Text style={{ color: c().label1, fontSize: 13.5, fontWeight: "600" }}>
                  {request().title}
                </Text>
              </View>
            </View>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              {`${request().tool} · ${riskLabel()}`}
            </Text>
            <View class="flex-row flex-wrap" style={{ gap: 8, marginTop: 2 }}>
              {actionButton("同意这一次", "primary", () => props.onDecide("once"))}
              {actionButton("以后都不用问", "default", () => props.onDecide("always"))}
              {actionButton("拒绝", "danger", () => props.onDecide("deny"))}
            </View>
          </View>
        }
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().warningText, fontSize: 13, fontWeight: "600" }}>
            以后都不用问？
          </Text>
          <Text style={{ color: c().label2, fontSize: 12, lineHeight: 18 }}>
            {`「${request().tool}」以后做任何事都不再询问你——包括参数完全不同的时候。这个决定只作用于你的账号，可以随时在设置里撤销。`}
          </Text>
          <View class="flex-row flex-wrap" style={{ gap: 8, marginTop: 2 }}>
            {actionButton("我确定", "primary", () => props.onDecide("always"))}
            {actionButton("再想想", "default", () => props.onCancelConfirm())}
          </View>
        </View>
      </If>
    </View>
  );
}
