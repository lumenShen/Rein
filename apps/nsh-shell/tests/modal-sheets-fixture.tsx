// 统一 Sheet / 对话框 / 抽屉 / 检查器验收夹具：
// 在同一个根视图里逐一打开 FloatingSheet、ModelEditSheet、ProcessDrawer、Inspector，
// 并验证「Sheet 之上再开 AlertDialog」不会被 Sheet 的根 Overlay 盖住。

import { Text, View, mount, signal, windowSize } from "nsh";
import { AlertDialog } from "../src/components/AlertDialog";
import { FloatingSheet } from "../src/components/FloatingSheet";
import { Inspector } from "../src/components/Panels";
import { ModelEditSheet } from "../src/components/chat/ModelEditSheet";
import { ProcessDrawer } from "../src/components/chat/ProcessDrawer";

const rounds = [
  {
    roundId: "r1",
    roundIndex: 1,
    userPrompt: "帮我整理今天的安排",
    isStreaming: false,
    items: [
      {
        id: "item-1",
        roundId: "r1",
        text: "思考了 2 秒",
        behavior: "思考" as const,
        source: "thinking_summary" as const,
        detail: { thinking: "先看日程，再给建议。" },
        createdAt: 1,
      },
    ],
  },
];

function App() {
  const narrow = () => windowSize().width < 600;
  const sheetOpen = signal(false);
  const modelOpen = signal(false);
  const processOpen = signal(false);
  const inspectorOpen = signal(false);
  const alertOpen = signal(false);
  const saved = signal("未保存");

  const openBtn = (
    id: string,
    label: string,
    onPress: () => void,
  ) => (
    <View
      testID={id}
      role="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        height: 36,
        paddingLeft: 12,
        paddingRight: 12,
        justifyContent: "center",
        backgroundColor: "#e8eefc",
        borderRadius: 8,
      }}
    >
      <Text>{label}</Text>
    </View>
  );

  return (
    <View style={{ flex: 1, padding: 16, gap: 10 }}>
      <Text testID="fixture-status">{`SAVED=${saved()} SHEET=${sheetOpen() ? "open" : "closed"} ALERT=${alertOpen() ? "open" : "closed"}`}</Text>
      {openBtn("open-sheet", "打开统一工作表", () => sheetOpen.set(true))}
      {openBtn("open-model", "打开模型编辑", () => modelOpen.set(true))}
      {openBtn("open-process", "打开查看过程", () => processOpen.set(true))}
      {openBtn("open-inspector", "打开检查器", () => inspectorOpen.set(true))}
      {openBtn("open-alert-over-sheet", "在表上打开确认框", () => {
        sheetOpen.set(true);
        alertOpen.set(true);
      })}

      <FloatingSheet
        open={sheetOpen()}
        narrow={narrow()}
        title="统一工作表"
        subtitle="FloatingSheet / IosSheet 验收"
        desktopMaxWidth={420}
        footer={
          <View style={{ padding: 14, borderTopWidth: 0.5, borderTopColor: "#d0d4dc" }}>
            <Text testID="sheet-footer-text">底部操作</Text>
          </View>
        }
        onClose={() => sheetOpen.set(false)}
      >
        <View style={{ padding: 16, gap: 8 }}>
          <Text>工作表正文</Text>
          {openBtn("open-alert-inside", "打开确认框", () => alertOpen.set(true))}
        </View>
      </FloatingSheet>

      <ModelEditSheet
        open={modelOpen()}
        narrow={narrow()}
        modelId="deepseek-v4.1-flash"
        initialName="DeepSeek V4"
        providerName="OpenCode"
        onSave={(name) => {
          saved.set(name);
          modelOpen.set(false);
        }}
        onRemove={() => {
          saved.set("removed");
          modelOpen.set(false);
        }}
        onClose={() => modelOpen.set(false)}
      />

      <ProcessDrawer
        open={processOpen()}
        narrow={narrow()}
        rounds={rounds}
        activeRoundId="r1"
        onClose={() => processOpen.set(false)}
      />

      <Inspector
        narrow={narrow()}
        view={inspectorOpen() ? { open: true, title: "AI 设置", sub: "长记忆 / 跨端续接 / 完成通知" } : undefined}
        onClose={() => inspectorOpen.set(false)}
      >
        <View style={{ gap: 6 }}>
          <Text>长记忆</Text>
          <Text>跨端续接</Text>
        </View>
      </Inspector>

      <AlertDialog
        open={alertOpen()}
        narrow={narrow()}
        title="删除这条日程？"
        message="删除后无法恢复。"
        testID="fixture-alert"
        onDismiss={() => alertOpen.set(false)}
        actions={[
          { id: "cancel", label: "取消", tone: "default", onPress: () => alertOpen.set(false) },
          {
            id: "confirm",
            label: "删除",
            tone: "danger",
            onPress: () => {
              saved.set("deleted");
              alertOpen.set(false);
            },
          },
        ]}
      />
    </View>
  );
}

mount(App);
