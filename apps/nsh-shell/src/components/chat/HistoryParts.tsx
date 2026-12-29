// 全部历史聊天合成页的展示子部件：时间/话题分段标签、空态、错误态、加载态与底部上拉提示。
// 所有指示器、空态与操作按钮统一委托至 Apple Design 原语。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { HISTORY_COPY } from "../../lib/historyModel.ts";
import { palette } from "../../theme";
import { AppleButton, IosActivityIndicator, IosEmptyState } from "../../ui/controls";

function formatHistoryTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** 非连续消息的分段标签：主题在上、时间在下，灰色小字居中。 */
export function HistorySegmentDivider(props: {
  readonly timestamp: number;
  readonly title: string;
  readonly dateLabel?: string | null;
  readonly onOpen?: () => void;
}): JSX.Element {
  const c = () => palette();
  const clock = formatHistoryTime(props.timestamp);
  const time = props.dateLabel ? `${props.dateLabel} ${clock}` : clock;
  return (
    <View
      accessibilityLabel={props.onOpen ? `${props.title}，${time}，打开会话` : `${props.title}，${time}`}
      role={props.onOpen ? "button" : undefined}
      tooltip={props.onOpen ? "打开会话与分支结构" : undefined}
      onPress={props.onOpen}
      class="flex-col items-center"
      hoverStyle={props.onOpen ? { opacity: 0.75 } : undefined}
      style={{ width: "100%", marginTop: 12, marginBottom: 20, paddingLeft: 8, paddingRight: 8 }}
    >
      <Text
        class="truncate"
        style={{ color: c().label2, fontSize: 12, lineHeight: 20, textAlign: "center" }}
      >
        {props.title}
      </Text>
      <Text style={{ color: c().label3, fontSize: 12, lineHeight: 20, textAlign: "center" }}>
        {time}
      </Text>
    </View>
  );
}

export function AiHistoryEmptyState(): JSX.Element {
  return (
    <View class="flex-1 items-center justify-center">
      <IosEmptyState
        icon="spark"
        variant="symbolInCircle"
        density="inline"
        title={HISTORY_COPY.emptyTitle}
        subtitle={HISTORY_COPY.emptyDescription}
      />
    </View>
  );
}

export function AiHistoryErrorState(props: {
  readonly error: string;
  readonly narrow: boolean;
  readonly onRetry?: () => void;
}): JSX.Element {
  const c = () => palette();
  return (
    <View class="flex-1 flex-col items-center justify-center" style={{ gap: 10 }}>
      <View
        class="items-center justify-center"
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          backgroundColor: c().dangerSoft,
        }}
      >
        <Text style={{ color: c().dangerText, fontSize: 18 }}>!</Text>
      </View>
      <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>
        {HISTORY_COPY.errorTitle}
      </Text>
      <Text style={{ color: c().label3, fontSize: 12, textAlign: "center" }}>
        {props.error}
      </Text>
      <If when={props.onRetry !== undefined}>
        <AppleButton
          label="重试"
          accessibilityLabel="重试"
          narrow={props.narrow}
          onPress={() => props.onRetry?.()}
        />
      </If>
    </View>
  );
}

export function AiHistoryLoadingState(): JSX.Element {
  return (
    <View class="flex-1 items-center justify-center">
      <IosActivityIndicator size="regular" label={HISTORY_COPY.loading} />
    </View>
  );
}

export function HistoryPullIndicator(props: { readonly visible: boolean }): JSX.Element {
  const c = () => palette();
  return (
    <If when={props.visible}>
      <View
        class="items-center justify-center"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 12,
          pointerEvents: "none",
        }}
      >
        <View
          style={{
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 6,
            paddingBottom: 6,
            borderRadius: 14,
            backgroundColor: c().fill2,
          }}
        >
          <Text style={{ color: c().label2, fontSize: 12 }}>继续上拉回到首页</Text>
        </View>
      </View>
    </If>
  );
}
