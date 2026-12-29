// 分支结构弹层（1:1 复刻 AI-Bulter `features/chat/branch_tree_dialog.tsx`）。
import { Scroll, Text, View, signal } from "nsh";
import type { JSX } from "nsh";
import type { ConversationNode } from "../../lib/chatDomain.ts";
import { buildActivePath, flattenTree } from "../../lib/conversationTree.ts";
import { palette, withAlpha } from "../../theme";
import { FloatingSheet } from "../FloatingSheet";
import { focusRing } from "../../theme";

const ROLE_LABEL: Readonly<Record<string, string>> = {
  user: "你",
  assistant: "AI",
  tool: "工具",
  system: "系统",
};

export interface BranchTreeDialogProps {
  readonly open?: boolean;
  readonly narrow?: boolean;
  readonly nodes: readonly ConversationNode[];
  readonly activeNodeId: string | null;
  readonly isGenerating?: boolean;
  readonly onActivate: (nodeId: string) => Promise<boolean> | void;
  readonly onClose: () => void;
}

export function BranchTreeDialog(props: BranchTreeDialogProps): JSX.Element {
  const c = () => palette();
  const switching = signal(false);
  const rows = flattenTree([...props.nodes]);
  const activePathIds = new Set(
    buildActivePath([...props.nodes], props.activeNodeId).map((n) => n.id),
  );

  const select = async (node: ConversationNode) => {
    if (props.isGenerating || switching()) return;
    switching.set(true);
    try {
      await props.onActivate(node.id);
    } finally {
      switching.set(false);
    }
    props.onClose();
  };

  return (
    <FloatingSheet
      open={props.open !== false}
      narrow={props.narrow === true}
      title="分支结构"
      subtitle="点击任意消息可切换到该支线的最新位置；当前活跃路径以强调色标出。编辑后的复制子树也在这里，可回看旧支线。"
      desktopMaxWidth={640}
      desktopMaxHeight={620}
      showGrabber={false}
      testID="branch-tree-dialog"
      onClose={props.onClose}
    >
      <View class="flex-col" style={{ paddingLeft: 16, paddingRight: 16, paddingBottom: 16, gap: 8 }}>
        <If when={props.isGenerating}>
          <View
            style={{
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: 10,
              backgroundColor: c().accentSoft,
            }}
          >
            <Text style={{ color: c().accentText, fontSize: 12.5 }}>
              生成过程中暂不可切换分支，请等待回复结束。
            </Text>
          </View>
        </If>

        <Scroll style={{ maxHeight: 440 }}>
          <View class="flex-col" style={{ gap: 4 }}>
            <If
              when={rows.length === 0}
              else={
                <Each of={rows}>
                  {(row) => {
                    const node = () => row().node;
                    const onPath = () => activePathIds.has(node().id);
                    const isCurrent = () => node().id === props.activeNodeId;
                    const preview = () =>
                      node().content.replace(/\s+/g, " ").trim() || "（空消息）";
                    return (
                      <View
                        testID={`branch-tree-row-${node().id}`}
                        role="button"
                        accessibilityLabel={`${ROLE_LABEL[node().role] ?? "消息"}：${preview()}`}
                        onPress={() => void select(node())}
                        class="flex-row items-center"
                        style={{
                          paddingLeft: 8 + row().depth * 14,
                          paddingRight: 10,
                          paddingTop: 8,
                          paddingBottom: 8,
                          borderRadius: 10,
                          gap: 8,
                          backgroundColor: onPath() ? c().fill2 : "transparent",
                          opacity: props.isGenerating || switching() ? 0.6 : 1,
                        }}
                        hoverStyle={{ backgroundColor: onPath() ? c().fill3 : c().fill1 }}
                        focusVisibleStyle={focusRing()}
                      >
                        <View
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: onPath() ? c().accent : withAlpha(c().label3, 0.45),
                            flexShrink: 0,
                          }}
                        />
                        <Text style={{ fontSize: 11.5, color: c().label3, flexShrink: 0 }}>
                          {ROLE_LABEL[node().role] ?? node().role}
                        </Text>
                        <Text
                          class="truncate"
                          style={{
                            flex: 1,
                            minWidth: 0,
                            fontSize: 13,
                            color: onPath() ? c().label1 : c().label2,
                          }}
                        >
                          {preview()}
                        </Text>
                        <If when={isCurrent()}>
                          <View
                            style={{
                              paddingLeft: 6,
                              paddingRight: 6,
                              paddingTop: 1,
                              paddingBottom: 1,
                              borderRadius: 999,
                              backgroundColor: c().accentSoft,
                              flexShrink: 0,
                            }}
                          >
                            <Text style={{ fontSize: 10.5, color: c().accentText }}>当前</Text>
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              }
            >
              <Text style={{ paddingTop: 24, paddingBottom: 24, textAlign: "center", fontSize: 13, color: c().label3 }}>
                当前会话还没有消息
              </Text>
            </If>
          </View>
        </Scroll>

        <View class="flex-row justify-end" style={{ paddingTop: 4 }}>
          <View
            role="button" focusVisibleStyle={focusRing()}
            onPress={props.onClose}
            style={{
              height: 34,
              paddingLeft: 14,
              paddingRight: 14,
              borderRadius: 17,
              backgroundColor: c().fill2,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ fontSize: 13, color: c().label1 }}>关闭</Text>
          </View>
        </View>
      </View>
    </FloatingSheet>
  );
}
