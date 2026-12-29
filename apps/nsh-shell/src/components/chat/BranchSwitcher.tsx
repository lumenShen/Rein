// 分支切换器 `n/m`（1:1 复刻 AI-Bulter `features/chat/branch_switcher.tsx`）。
import { Text, View } from "nsh";
import type { JSX } from "nsh";
import type { ConversationNode } from "../../lib/chatDomain.ts";
import { findBranchInfo } from "../../lib/branch.ts";
import { focusRing, palette, withAlpha } from "../../theme";
import { Icon } from "../Icon";

export interface BranchSwitcherProps {
  readonly node_id: string;
  readonly disabled?: boolean;
  readonly nodes?: readonly ConversationNode[];
  readonly on_activate?: (node_id: string) => Promise<boolean> | void;
  readonly onActivate?: (node_id: string) => Promise<boolean> | void;
}

export function BranchSwitcher(props: BranchSwitcherProps): JSX.Element | null {
  const c = () => palette();
  const info = findBranchInfo([...(props.nodes ?? [])], props.node_id);
  if (!info || info.sibling_count <= 1) return null;

  const { sibling_ids, sibling_index, sibling_count } = info;
  const isFirst = sibling_index <= 1;
  const isLast = sibling_index >= sibling_count;
  const activate = (id: string | undefined) => {
    if (!id) return;
    void (props.on_activate ?? props.onActivate)?.(id);
  };

  const arrow = (dir: "prev" | "next", isEdge: boolean) => (
    <View
      role="button" focusVisibleStyle={focusRing()}
      accessibilityLabel={dir === "prev" ? "上一个分支" : "下一个分支"}
      tooltip={
        props.disabled
          ? "生成中暂不可切换分支"
          : dir === "prev"
            ? "上一个分支"
            : "下一个分支"
      }
      onPress={
        props.disabled || isEdge
          ? undefined
          : () => activate(dir === "prev" ? sibling_ids[sibling_index - 2] : sibling_ids[sibling_index])
      }
      class="items-center justify-center"
      style={{
        width: 24,
        height: 24,
        borderRadius: 12,
        opacity: props.disabled || isEdge ? 0.35 : 1,
      }}
      hoverStyle={{ backgroundColor: withAlpha(c().label1, 0.06) }}
    >
      <Icon
        name={dir === "prev" ? "chevL" : "chevR"}
        size={13}
        color={c().label2}
        strokeWidth={2}
      />
    </View>
  );

  return (
    <View
      testID={`branch-switcher-${props.node_id}`}
      class="flex-row items-center"
      style={{
        gap: 2,
        paddingLeft: 4,
        paddingRight: 4,
        borderRadius: 999,
        backgroundColor: c().fill2,
      }}
    >
      {arrow("prev", isFirst)}
      <Text style={{ fontSize: 11, color: c().label3, fontVariant: ["tabular-nums"] }}>
        {`${sibling_index}/${sibling_count}`}
      </Text>
      {arrow("next", isLast)}
    </View>
  );
}
