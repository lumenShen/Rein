// 菜单 / 选项浮层统一后的交互夹具：直接挂载本次改动涉及的组件，
// 逐一验证打开、定位（fixed + 规范 gap）、选择、关闭与桌面/手机两套规范。

import { Text, View, mount, signal, windowSize } from "nsh";
import { AttachmentSheet } from "../src/components/chat/AttachmentSheet";
import { MessageActions } from "../src/components/chat/MessageActions";
import type { ConversationNode } from "../src/lib/chatDomain.ts";
import { IosMenu, IosPopover } from "../src/ui/ios27";

const node: ConversationNode = {
  id: "node-1",
  conversationId: "conv-1",
  parentId: null,
  role: "assistant",
  content: "这是一条用于验收菜单的示例回复。",
  reasoningContent: "",
  status: "complete",
  errorMessage: null,
  origin: "generated",
  copiedFromNodeId: null,
  toolCalls: [],
  blocks: [{ kind: "text", content: "这是一条用于验收菜单的示例回复。" }],
  attachments: [],
  createdAt: 1,
  updatedAt: 1,
  seq: 1,
};

function App() {
  const narrow = () => windowSize().width < 600;
  const msgOpen = signal(false);
  const msgEvent = signal("none");
  const attachOpen = signal(false);
  const attachPick = signal("none");
  const localMenuOpen = signal(false);
  const localEvent = signal("none");
  const popoverOpen = signal(false);

  return (
    <View style={{ flex: 1, padding: 16, gap: 12 }}>
      <Text testID="menu-fixture-status">
        {`MSG=${msgEvent()} ATTACH=${attachPick()} LOCAL=${localEvent()}`}
      </Text>

      <View style={{ minHeight: 72 }}>
        <MessageActions
          node={node}
          is_menu_open={msgOpen()}
          on_menu_open_change={(open) => msgOpen.set(open)}
          is_generating={false}
          model_selection={{ config_id: "p", model: "m", reasoning_effort: null }}
          on_view_process={() => msgEvent.set("process")}
          on_edit={async () => true}
          on_delete={async () => true}
          on_regenerate={() => msgEvent.set("regen")}
          onNotify={(message) => msgEvent.set(`notify:${message}`)}
          narrow={narrow()}
          trigger={
            <View
              testID="msg-trigger"
              role="button"
              accessibilityLabel="测试消息"
              onContextMenu={() => msgOpen.set(true)}
              onLongPress={() => msgOpen.set(true)}
              style={{ padding: 10, borderRadius: 12, backgroundColor: "#dde6ff" }}
            >
              <Text>示例消息</Text>
            </View>
          }
        />
      </View>

      <View
        testID="open-attach"
        role="button"
        accessibilityLabel="打开附件"
        onPress={() => attachOpen.set(true)}
        style={{ height: 36, paddingLeft: 12, paddingRight: 12, backgroundColor: "#eef" }}
      >
        <Text>打开附件</Text>
      </View>
      <AttachmentSheet
        open={attachOpen()}
        narrow={narrow()}
        cameraAvailable
        onPick={(kind) => attachPick.set(kind)}
        onClose={() => attachOpen.set(false)}
      />

      <View
        testID="open-local-menu"
        role="button"
        accessibilityLabel="打开本地菜单"
        onPress={() => localMenuOpen.set(true)}
        style={{ height: 36, paddingLeft: 12, paddingRight: 12, backgroundColor: "#efe" }}
      >
        <Text>本地菜单</Text>
      </View>
      <IosMenu
        testID="local-menu"
        open={localMenuOpen()}
        density={narrow() ? "phone" : "desktop"}
        accessibilityLabel="测试菜单"
        anchorStyle={{ left: 160, top: 180 }}
        onClose={() => localMenuOpen.set(false)}
        footer="底部说明"
        sections={[
          {
            title: "操作",
            items: [
              {
                id: "pin",
                label: "置顶",
                icon: "pin",
                selected: true,
                shortcut: "⌘P",
                testID: "local-pin",
                onPress: () => {
                  localEvent.set("pin");
                  localMenuOpen.set(false);
                },
              },
              {
                id: "copy",
                label: "复制",
                icon: "copy",
                testID: "local-copy",
                onPress: () => {
                  localEvent.set("copy");
                  localMenuOpen.set(false);
                },
              },
              {
                id: "disabled",
                label: "禁用项",
                icon: "lock",
                disabled: true,
                testID: "local-disabled",
                onPress: () => localEvent.set("disabled"),
              },
            ],
          },
          {
            items: [
              {
                id: "delete",
                label: "删除",
                icon: "trash",
                role: "destructive",
                testID: "local-delete",
                onPress: () => {
                  localEvent.set("delete");
                  localMenuOpen.set(false);
                },
              },
            ],
          },
        ]}
      />

      <View
        testID="open-popover"
        role="button"
        accessibilityLabel="打开气泡"
        onPress={() => popoverOpen.set(true)}
        style={{ height: 36, paddingLeft: 12, paddingRight: 12, backgroundColor: "#ffe" }}
      >
        <Text>打开气泡</Text>
      </View>
      <IosPopover
        testID="fixture-popover"
        open={popoverOpen()}
        arrow="none"
        density={narrow() ? "ios" : "macos"}
        width={220}
        anchorStyle={{ left: 160, top: 280 }}
        onClose={() => popoverOpen.set(false)}
      >
        <View style={{ padding: 12 }}>
          <Text>气泡内容</Text>
        </View>
      </IosPopover>
    </View>
  );
}

mount(App);
