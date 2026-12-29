// 助手 Run 流式执行与审批轮询（从 chatRuntime.ts 拆出，方法体保持原语义）。

import type { ChatSessionRuntime } from "./chatRuntime.ts";
import type { ChatModelSelection, ConversationAttachment, SummaryItem, ToolApprovalRequest, ToolCallView } from "./chatDomain.ts";
import type { ActiveRunControl } from "./chatRuntimeTypes.ts";

export async function runAssistantForNodeImpl(rt: ChatSessionRuntime,
  conversationId: string,
  assistantNodeId: string,
  prompt: string,
  selection: ChatModelSelection,
  pendingUser?: {
    readonly userNodeId: string;
    readonly userContent: string;
    readonly userAttachments: readonly ConversationAttachment[];
    readonly baselineIds: ReadonlySet<string>;
  },): Promise<boolean> {
const api = rt.adapters.getApi();
if (!api) {
  rt.patchNode(conversationId, assistantNodeId, (n) => ({
    ...n,
    status: "error",
    errorMessage: "未配置宿主地址，无法连接 AI 服务",
    updatedAt: rt.now(),
  }));
  return false;
}
const control: ActiveRunControl = { runId: null, assistantNodeId, cancelled: false, steeredOnce: false };
rt.activeRuns.set(conversationId, control);
rt.emit();

let mutatedByTool = false;
let fullText = "";
const upsertToolCall = (
  prev: readonly ToolCallView[],
  patch: Partial<ToolCallView> & { id: string },
  createDefaults?: { title: string; tool: string },
): ToolCallView[] => {
  const index = prev.findIndex((t) => t.id === patch.id);
  const base: ToolCallView =
    index >= 0
      ? prev[index]
      : {
          id: patch.id,
          serverId: "builtin",
          toolName: createDefaults?.tool ?? patch.toolName ?? "tool",
          modelName: createDefaults?.tool ?? patch.toolName ?? "tool",
          argumentsJson: "",
          intent: patch.intent ?? null,
          status: "running",
          resultPreview: null,
          errorMessage: null,
          startedAt: rt.now(),
          finishedAt: null,
        };
  const merged: ToolCallView = { ...base, ...patch };
  if (index >= 0) {
    const next = [...prev];
    next[index] = merged;
    return next;
  }
  return [...prev, merged];
};

try {
  const created = await api.createRun(conversationId, prompt);
  if (control.cancelled) {
    void api.cancelRun(created.run_id).catch(() => undefined);
    return false;
  }
  control.runId = created.run_id;
  // 轮询待审批请求（对齐壳内 `aiApproval` 轮询）：每秒查一次活跃 Run 快照
  const approvalTimer = setInterval(() => {
    void rt.syncPendingApproval(conversationId, created.run_id);
  }, 1000);
  void rt.syncPendingApproval(conversationId, created.run_id);

  let result: { status: "completed" | "interrupted"; text: string | null; reason: string | null };
  try {
    result = await rt.adapters.runStream(
      api,
      created.run_id,
      (chunk) => {
        if (control.cancelled) return;
        fullText += chunk;
        const now = rt.now();
        rt.patchNode(conversationId, assistantNodeId, (n) => ({
          ...n,
          content: fullText,
          blocks: rt.syncTextBlocks(n, fullText),
          updatedAt: now,
        }));
      },
      (full) => {
        if (control.cancelled) return;
        fullText = full;
        rt.patchNode(conversationId, assistantNodeId, (n) => ({
          ...n,
          content: full,
          blocks: rt.syncTextBlocks(n, full),
          updatedAt: rt.now(),
        }));
      },
      (step) => {
        if (control.cancelled) return;
        const now = rt.now();
        rt.patchNode(conversationId, assistantNodeId, (n) => {
          const toolCalls = upsertToolCall(
            n.toolCalls,
            {
              id: `live_${assistantNodeId}_${n.toolCalls.filter((t) => t.toolName === step.tool).length}_${step.tool}`,
              intent: step.title,
              status: "running",
              startedAt: now,
            },
            { title: step.title, tool: step.tool },
          );
          return { ...n, toolCalls, updatedAt: now };
        });
      },
      (step) => {
        if (control.cancelled) return;
        if (step.ok && (step.tool === "agenda.add_item" || step.tool === "focus.save_record")) {
          mutatedByTool = true;
        }
        const now = rt.now();
        rt.patchNode(conversationId, assistantNodeId, (n) => {
          let found = -1;
          for (let i = n.toolCalls.length - 1; i >= 0; i -= 1) {
            if (n.toolCalls[i].toolName === step.tool && n.toolCalls[i].status === "running") {
              found = i;
              break;
            }
          }
          const nextCalls = [...n.toolCalls];
          if (found >= 0) {
            nextCalls[found] = {
              ...nextCalls[found],
              status: step.ok ? "success" : "error",
              resultPreview: step.summary || null,
              errorMessage: step.ok ? null : step.summary || "工具执行失败",
              finishedAt: now,
            };
          } else {
            nextCalls.push({
              id: `live_done_${assistantNodeId}_${now}_${step.tool}`,
              serverId: "builtin",
              toolName: step.tool,
              modelName: step.tool,
              argumentsJson: "",
              intent: step.summary || step.tool,
              status: step.ok ? "success" : "error",
              resultPreview: step.summary || null,
              errorMessage: step.ok ? null : step.summary || null,
              startedAt: now,
              finishedAt: now,
            });
          }
          const toolItem: SummaryItem = {
            id: `proc_done_${assistantNodeId}_${now}_${nextCalls.length}`,
            roundId: assistantNodeId,
            text: step.summary || step.tool,
            behavior: "用其他工具",
            icon: "wrench",
            source: "toolCalling",
            detail: {
              toolCalling: {
                name: step.tool,
                intent: step.summary || step.tool,
                status: step.ok ? "success" : "failed",
              },
            },
            createdAt: now,
          };
          return {
            ...n,
            toolCalls: nextCalls,
            processItems: [...(n.processItems ?? []), toolItem],
            updatedAt: now,
          };
        });
      },
    );
  } finally {
    clearInterval(approvalTimer);
  }

  if (control.cancelled) return false;
  const stopped = result.status === "interrupted" || Boolean(control.cancelled);
  const finalText = result.text ?? fullText;
  rt.patchNode(conversationId, assistantNodeId, (n) => ({
    ...n,
    content: finalText || n.content,
    blocks: rt.syncTextBlocks(n, finalText || n.content),
    status: stopped ? "interrupted" : "complete",
    errorMessage: null,
    updatedAt: rt.now(),
  }));
  rt.pendingApprovalByConv.set(conversationId, null);
  return true;
} catch (error) {
  if (!control.cancelled) {
    rt.patchNode(conversationId, assistantNodeId, (n) => ({
      ...n,
      status: "error",
      errorMessage: String(error),
      updatedAt: rt.now(),
    }));
  }
  if (pendingUser) {
    // 标记失败节点保留在分支树里，输入恢复由 `submitFromShell` 上层处理
  }
  return false;
} finally {
  if (rt.activeRuns.get(conversationId) === control) {
    rt.activeRuns.delete(conversationId);
  }
  rt.pendingApprovalByConv.set(conversationId, null);
  rt.approvalBusyByConv.set(conversationId, false);
  rt.emit();
  void rt.refreshConversations();
  if (mutatedByTool) rt.adapters.onAgendaMutated?.();
  void Promise.resolve().then(() => rt.pumpQueue(conversationId));
}
}

export async function syncPendingApprovalImpl(rt: ChatSessionRuntime, conversationId: string, runId: string): Promise<void> {
if (!rt.adapters.pollPendingApproval || rt.pollingApprovals) return;
rt.pollingApprovals = true;
try {
  const raw = await rt.adapters.pollPendingApproval(runId);
  if (!raw) return;
  if (!rt.activeRuns.has(conversationId)) return;
  const approval: ToolApprovalRequest = {
    requestId: raw.request_id,
    toolCallId: raw.request_id,
    conversationId,
    serverId: "builtin",
    toolName: raw.tool,
    argumentsJson: "",
    summary: raw.title,
  };
  const prev = rt.pendingApprovalByConv.get(conversationId);
  if (prev?.requestId === approval.requestId) return;
  rt.pendingApprovalByConv.set(conversationId, approval);
  // 对齐 `snapshotNodesWithPending`：toolCallId 不在任何 toolCalls 时补 awaiting_approval 占位
  const nodes = rt.getNodes(conversationId);
  const activeId = rt.getActiveNodeId(conversationId);
  const hasToolCall = nodes.some((n) => n.toolCalls.some((t) => t.id === approval.toolCallId));
  if (!hasToolCall && activeId) {
    rt.patchNode(conversationId, activeId, (n) =>
      n.role === "assistant"
        ? {
            ...n,
            toolCalls: [
              ...n.toolCalls,
              {
                id: approval.toolCallId,
                serverId: "builtin",
                toolName: approval.toolName,
                modelName: approval.toolName,
                argumentsJson: approval.argumentsJson,
                intent: approval.summary ?? approval.toolName,
                status: "awaiting_approval",
                resultPreview: null,
                errorMessage: null,
                approvalSummary: approval.summary ?? null,
                approvalRequestedAt: rt.now(),
                startedAt: rt.now(),
                finishedAt: null,
              },
            ],
          }
        : n,
    );
  }
  rt.emit();
} catch {
  // 忽略轮询失败
} finally {
  rt.pollingApprovals = false;
}
}

