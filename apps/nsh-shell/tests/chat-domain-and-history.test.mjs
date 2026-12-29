import assert from "node:assert/strict";
import test from "node:test";
import {
  appendChildNode,
  deleteNodeSubtree,
  editNodeCopySubtree,
  fetchAllMessagesPages,
  flattenTree,
  mergeBackendMessages,
  regenerateSiblingNode,
} from "../src/lib/conversationTree.ts";
import { buildActivePath, findBranchInfo } from "../src/lib/branch.ts";
import {
  TOPIC_CONTINUITY_GAP_MS,
  isWithinTopicContinuityWindow,
} from "../src/lib/topicContinuity.ts";
import {
  buildAllHistoryRounds,
  buildHistoryItems,
  buildHistoryRounds,
  mergeLiveBoundRounds,
} from "../src/lib/historyModel.ts";
import { MessageFlightController } from "../src/lib/messageFlight.ts";
import { SummaryRoundController } from "../src/lib/summaryQueue.ts";
import {
  composerHeight,
  insertMentionIntoText,
  removeMentionById,
  sortAttachments,
  uniqueAttachmentName,
} from "../src/lib/composerModel.ts";
import { buildPromptWithAttachments } from "../src/lib/attachmentDisplay.ts";
import {
  findEffectiveEffort,
  findHighestLevel,
  formatContextTierPill,
  findReasoningLevelLabel,
} from "../src/lib/modelSelectorModel.ts";

let uid = 0;
function node(id, role, parentId = null, extra = {}) {
  uid += 1;
  return {
    id,
    conversationId: "c1",
    parentId,
    role,
    content: id,
    reasoningContent: "",
    status: "complete",
    errorMessage: null,
    origin: "generated",
    copiedFromNodeId: null,
    toolCalls: [],
    attachments: [],
    createdAt: 1000 + uid,
    updatedAt: 1000 + uid,
    seq: uid,
    ...extra,
  };
}

test("editNodeCopySubtree: 新根 edited_copy、后代 copied、active 停新根且不改原树", () => {
  const u1 = node("u1", "user");
  const a1 = node("a1", "assistant", "u1", { reasoningContent: "思考", blocks: [{ kind: "text", id: "b", content: "a1", createdAt: 1 }] });
  const u2 = node("u2", "user", "a1");
  const other = node("u1b", "user", null, { seq: 5 });
  const res = editNodeCopySubtree([u1, a1, u2, other], "u1", "改后的问题", { now: 9000, makeId: (() => { let n = 0; return () => `new_${++n}`; })() });
  assert.ok(res);
  const root = res.nodes.find((n) => n.id === res.activeNodeId);
  assert.equal(root.content, "改后的问题");
  assert.equal(root.origin, "edited_copy");
  assert.equal(root.parentId, null);
  assert.equal(root.copiedFromNodeId, "u1");
  assert.equal(root.seq, 6);
  assert.deepEqual(root.toolCalls, []);
  assert.equal(root.reasoningContent, "");
  const children = res.nodes.filter((n) => n.parentId === root.id);
  assert.equal(children.length, 1);
  assert.equal(children[0].origin, "copied");
  assert.equal(children[0].reasoningContent, "思考");
  assert.equal(children[0].copiedFromNodeId, "a1");
  const grandChildren = res.nodes.filter((n) => n.parentId === children[0].id);
  assert.equal(grandChildren.length, 1);
  assert.equal(grandChildren[0].origin, "copied");
  assert.equal(buildActivePath(res.nodes, root.id).length, 1, "active 停在新根本身");
  assert.equal(u2.content, "u2", "原节点不受影响");
});

test("regenerateSiblingNode: 同父兄弟 streaming + active；非助手拒绝", () => {
  const u1 = node("u1", "user");
  const a1 = node("a1", "assistant", "u1");
  const res = regenerateSiblingNode([u1, a1], "a1", { id: "a2", now: 5000 });
  assert.ok(res);
  assert.equal(res.activeNodeId, "a2");
  assert.equal(res.node.parentId, "u1");
  assert.equal(res.node.status, "streaming");
  assert.equal(res.node.origin, "regenerated");
  assert.equal(findBranchInfo(res.nodes, "a1").sibling_count, 2);
  assert.equal(regenerateSiblingNode(res.nodes, "u1"), null);
});

test("deleteNodeSubtree: 删子树并在 active 命中时回退父节点；activate 下钻由 branch.ts 完成", () => {
  const u1 = node("u1", "user");
  const a1 = node("a1", "assistant", "u1");
  const u2 = node("u2", "user", "a1");
  const res = deleteNodeSubtree([u1, a1, u2], "u2", "a1");
  assert.deepEqual(res.nodes.map((n) => n.id), ["u1"]);
  assert.equal(res.activeNodeId, "u1");
});

test("mergeBackendMessages: 循环分页无 5 页截断 + 分支保留 + 墓碑屏蔽", async () => {
  const pages = Array.from({ length: 8 }, (_, i) => ({
    messages: [{ message_id: `m${i}`, conversation_id: "c1", role: i % 2 === 0 ? "user" : "assistant", text: `t${i}`, seq: i + 1, created_at: 1000 * (i + 1) }],
    cursor: i + 1,
    has_more: i < 7,
  }));
  let calls = 0;
  const all = await fetchAllMessagesPages(async (after) => {
    calls += 1;
    return pages[after] ?? { messages: [], cursor: after, has_more: false };
  });
  assert.equal(all.length, 8);
  assert.equal(calls, 8);

  const first = mergeBackendMessages("c1", pages.slice(0, 2).map((p) => p.messages[0]));
  assert.equal(first.nodes.length, 2);
  const a0 = first.nodes.find((n) => n.role === "assistant");
  const edited = editNodeCopySubtree(first.nodes, a0.id, "改过的回复");
  assert.ok(edited);
  const more = mergeBackendMessages("c1", pages.map((p) => p.messages[0]), {
    existingNodes: edited.nodes,
    activeNodeId: edited.activeNodeId,
    deletedIds: ["m2"],
  });
  assert.equal(more.activeNodeId, edited.activeNodeId);
  assert.ok(!more.nodes.some((n) => n.id === "m2"));
  assert.ok(more.nodes.some((n) => n.id === "m7"));
});

test("historyModel: 1199999 vs 1200000 阈值、跨会话 previous_user_prompt_at、compact_bottom、不重排", () => {
  const t0 = 1_700_000_000_000;
  const nodes1 = [
    node("u1", "user", null, { conversationId: "c1", createdAt: t0, content: "第一句" }),
    node("a1", "assistant", "u1", { conversationId: "c1", createdAt: t0, content: "回答1" }),
    node("u2", "user", "a1", { conversationId: "c1", createdAt: t0 + 1000, content: "连续追问" }),
    node("a2", "assistant", "u2", { conversationId: "c1", createdAt: t0, content: "回答2" }),
  ];
  const nodes2 = [
    node("x1", "user", null, { conversationId: "c2", createdAt: t0 + 1000 + TOPIC_CONTINUITY_GAP_MS - 1, content: "差一点" }),
    node("x2", "user", "x1", { conversationId: "c2", createdAt: t0 + 1000 + TOPIC_CONTINUITY_GAP_MS * 2 - 1, content: "跨线" }),
  ];
  const rounds = [
    ...buildHistoryRounds({ id: "c1", title: "话题A", nodes: nodes1, activeNodeId: "a2" }),
    ...buildHistoryRounds({ id: "c2", title: "话题B", nodes: nodes2, activeNodeId: "x2" }),
  ];
  const items = buildHistoryItems(rounds, { currentYear: new Date(t0).getFullYear() });
  assert.deepEqual(items.map((i) => i.key), ["u1", "a1", "u2", "a2", "x1", "x2"]);
  assert.equal(items[0].segment_label, null, "首条不带分段");
  assert.equal(items[1].segment_label, null);
  assert.equal(items[2].compact_bottom, undefined);
  assert.equal(items[4].segment_label, null, "差 1ms 不到 20 分钟，跨会话也不插入标签，仍连续更新锚点");
  assert.equal(items[5].segment_label?.title, "话题B", "x2 与上一用户 prompt x1 恰差 GAP ms，触发分段标签");
});

test("compact_bottom: 相邻皆 user 且同会话且下一条无分段标签", () => {
  const t = 1_700_000_000_000;
  const uA = node("adjA", "user", null, { createdAt: t });
  const uB = node("adjB", "user", "adjA", { createdAt: t + 1000 });
  const adj = buildHistoryItems([
    { userNodeId: "adjA", conversationId: "c1", title: "话题", sortAt: t, nodes: [uA, uB] },
  ]);
  assert.equal(adj[0].compact_bottom, true);
  assert.equal(adj[1].compact_bottom, undefined);
});

test("topicContinuity: 严格 < 1200000ms", () => {
  assert.equal(isWithinTopicContinuityWindow(1000, 1000 + 1199999), true);
  assert.equal(isWithinTopicContinuityWindow(1000, 1000 + 1200000), false);
});

test("messageFlight: 认领幂等、baseline/时间/会话/附件匹配与 pending 独占", () => {
  const ctrl = new MessageFlightController(() => false);
  const att = [{ name: "a.png", kind: "image", image_count: 0 }];
  const id = ctrl.start({
    conversation_id: null,
    content: "  你好  ",
    attachments: att,
    source: { text: { x: 1, y: 2 }, attachments: [{ x: 3, y: 4 }] },
    baseline_ids: ["old"],
  });
  assert.ok(id);
  assert.equal(ctrl.claim({ node_id: "old", conversation_id: "c1", content: "你好", attachments: att, created_at: Date.now() }), false);
  assert.equal(ctrl.claim({ node_id: "n1", conversation_id: "c1", content: "别的", attachments: att, created_at: Date.now() }), false);
  assert.equal(ctrl.claim({ node_id: "n1", conversation_id: "c1", content: "你好", attachments: att, created_at: Date.now() }), true);
  assert.equal(ctrl.getSnapshot().conversation_id, "c1");
  assert.equal(ctrl.claim({ node_id: "other", conversation_id: "c1", content: "你好", attachments: att, created_at: Date.now() }), false);

  ctrl.start({ conversation_id: "c1", content: "排队", attachments: [], source: { text: null, attachments: [] }, baseline_ids: [], variant: "pending", target_pending_id: "p1" });
  assert.equal(ctrl.claim({ node_id: "p1", conversation_id: "c1", content: "排队", attachments: [], created_at: Date.now() }), false);
  assert.equal(ctrl.claimPending({ node_id: "p2", conversation_id: "c1", content: "排队", attachments: [], created_at: Date.now() }), false);
  assert.equal(ctrl.claimPending({ node_id: "p1", conversation_id: "c1", content: "排队", attachments: [], created_at: Date.now() }), true);
});

test("SummaryRoundController: 占位、最小驻留、结束立即隐藏与保留策略", async () => {
  let snap = null;
  const ctrl = new SummaryRoundController("r1", { minShowMs: 10, hideImmediatelyOnRoundEnd: true }, (s) => { snap = s; });
  ctrl.startRound();
  assert.equal(snap.visible, true);
  assert.equal(snap.current.text, "正在思考…");
  ctrl.enqueue({ id: "i1", roundId: "r1", text: "读取日程", behavior: "读与写", source: "toolCalling", createdAt: 1 });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(snap.current.id, "i1");
  ctrl.endRound();
  assert.equal(snap.visible, false);
  ctrl.dispose();
});

test("composerModel & attachments & model efforts", () => {
  assert.equal(composerHeight({ expanded: false, editorLayerHeight: 100 }), 56);
  assert.equal(composerHeight({ expanded: true, editorLayerHeight: 50 }), 108);
  assert.equal(composerHeight({ expanded: true, editorLayerHeight: 88 }), 146);
  assert.equal(uniqueAttachmentName("a.txt", ["a.txt"]), "a (2).txt");
  assert.equal(uniqueAttachmentName(".hidden", [".hidden"]), ".hidden (2)");
  assert.deepEqual(sortAttachments([{ kind: "file" }, { kind: "image" }]).map((x) => x.kind), ["image", "file"]);
  const m = insertMentionIntoText("hello世界", 5, "a.txt");
  assert.equal(m.text, "hello @a.txt 世界");
  const m2 = insertMentionIntoText("hello", 5, "a.txt");
  assert.equal(m2.text, "hello @a.txt ");
  const doc = {
    segments: [{ type: "mention", attachmentId: "1", label: "a.txt" }, { type: "text", text: " hi" }],
    text: "@a.txt hi",
  };
  assert.equal(removeMentionById(doc, "1").text, "hi");
  const prompt = buildPromptWithAttachments("总结", [{ name: "a.txt", text: "正文", kind: "text" }]);
  assert.match(prompt, /正文/);
  assert.match(prompt, /总结/);

  assert.equal(findReasoningLevelLabel("xhigh"), "超高");
  assert.equal(findHighestLevel(["low", "high", "max"]), "max");
  assert.equal(formatContextTierPill(1_048_576), "≥1M");
  const provider = { id: "p", name: "DS", models: [{ id: "deepseek-r1", capabilities: ["reasoning"], max_tokens: 1_000_000 }] };
  assert.equal(findEffectiveEffort(provider, "deepseek-r1", null), "max");
});
