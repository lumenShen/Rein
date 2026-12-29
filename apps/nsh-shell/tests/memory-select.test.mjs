// 两阶段长期记忆选择（纯 TS）与服务商可用性/模型合并的单元测试。
// 规则与 crates/agent-core/src/memory_select.rs 对齐。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || specifier.endsWith(".ts")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const {
  LOCAL_HASH_PREINJECT_MIN_SCORE,
  MIN_CORPUS_FOR_CENTERING,
  PREINJECT_BUDGET_CHARS,
  PREINJECT_ITEM_CHARS,
  RECALL_HEADER,
  TOOL_MIN_SEMANTIC_SCORE,
  cosineSimilarity,
  embedTextLocal,
  renderRecallBlock,
  searchTopKMemories,
  selectPreinjectMemories,
  semanticScores,
  topKFromScores,
} = await import("../src/lib/memorySelect.ts");

const {
  allowsKeylessBaseUrl,
  mergeFetchedModels,
  providerIsUsable,
} = await import("../src/lib/aiModel.ts");

test("冷启动 N=1~3 直接放行目标记忆，不触发 0.82 基线死锁", () => {
  for (const n of [1, 2, 3]) {
    const items = Array.from({ length: n }, (_, index) => ({
      content: index === 0 ? "用户对荞麦严重过敏，吃了荞麦面会起红疹" : "用户养了一只橘猫叫年糕",
    }));
    const hits = selectPreinjectMemories(items, "荞麦过敏会有什么症状");
    assert.ok(hits.some((item) => item.content.includes("荞麦")), `N=${n} 应召回过敏记忆`);
  }
  assert.equal(MIN_CORPUS_FOR_CENTERING, 4);
});

test("荞麦农业科普不误注过敏记忆；弱相关候选留给宽松工具甄别", () => {
  const items = [
    { content: "用户对荞麦严重过敏，吃了荞麦面或荞麦茶会起红疹并呼吸不畅" },
    { content: "用户家住在杭州西湖区，平时通勤坐地铁二号线" },
    { content: "用户的父亲是退休教师，周末喜欢去公园下棋" },
    { content: "用户偏好上午十点前处理深度工作，下午开会" },
    { content: "用户养了一只橘猫叫年糕，今年三岁" },
    { content: "用户每天喝咖啡不加糖，偶尔喝美式" },
  ];
  const agri = selectPreinjectMemories(items, "荞麦在我国怎么种，产量一般多少");
  assert.equal(agri.length, 0, `荞麦科普不得误注过敏，实际：${JSON.stringify(agri)}`);

  // 口语化弱重叠查询：严门控不打扰用户，但工具宽松 Top-K 必须把过敏记忆放到第一位。
  const weakQuery = "荞麦过敏怎么办";
  const strictHits = selectPreinjectMemories(items, weakQuery);
  assert.ok(!strictHits.some((item) => item.content.includes("过敏")), "弱居中分不预注入");
  const toolHits = searchTopKMemories(items, weakQuery, 5);
  assert.ok(toolHits[0].content.includes("荞麦"), `工具宽松检索应把过敏放首位：${JSON.stringify(toolHits)}`);
  assert.ok(toolHits[0].score < LOCAL_HASH_PREINJECT_MIN_SCORE);
  assert.ok(toolHits[0].score >= TOOL_MIN_SEMANTIC_SCORE);
});

test("0.4495 被 0.45 严门控拦截，而宽松 Top-K（0.01 下限）原样返回", () => {
  const scores = [0.4495, 0.4461, 0.3];
  assert.equal(topKFromScores(scores, 0.45, 5).length, 0);
  const relaxed = topKFromScores(scores, TOOL_MIN_SEMANTIC_SCORE, 5);
  assert.equal(relaxed.length, 3);
  assert.equal(relaxed[0].index, 0);
  assert.equal(TOOL_MIN_SEMANTIC_SCORE, 0.01);
});

test("N>=4 均值居中消除各向异性基线，无关背景分趋近 0", () => {
  const q = [10, 1, 0];
  const docs = [
    [10, 0.9, 0.1],
    [10, -0.3, 0.3],
    [10, -0.3, 0.3],
    [10, -0.3, 0.3],
  ];
  assert.ok(cosineSimilarity(q, docs[0]) > 0.95, "裸余弦受公共分量抬高");
  const scores = semanticScores(q, docs);
  assert.ok(scores[0] > 0.8 && scores[0] > scores[1]);
  assert.ok(scores[1] < 0.1);
});

test("召回块带保守提醒头，单条截 160 字、总长不超 800 字且长条不挤掉短条", () => {
  assert.equal(renderRecallBlock([]), null);
  const block = renderRecallBlock([
    { content: "长".repeat(300) },
    { content: "用户对荞麦过敏" },
    { content: "喜欢".repeat(100) },
    { content: "第三条事实" },
  ]);
  assert.ok(block !== null);
  assert.ok(block.startsWith("【相关长期记忆（自动召回，可能过时）】"));
  assert.ok(block.includes("若与用户当前说法冲突，以当前说法为准"));
  assert.equal(RECALL_HEADER, block.slice(0, RECALL_HEADER.length));
  assert.ok(block.includes("用户对荞麦过敏"));
  assert.ok([...block].length <= PREINJECT_BUDGET_CHARS);
  for (const line of block.split("\n").slice(2)) {
    assert.ok([...line].length - 2 <= PREINJECT_ITEM_CHARS);
  }
});

test("跨账号 / 已删除 / 已过期 / 敏感记忆对预注入与工具检索均不可见", () => {
  const nowMs = 1_700_000_000_000;
  const items = [
    { content: "我对荞麦过敏", account_id: "alice", status: "active" },
    { content: "我对花生过敏", account_id: "bob", status: "active" },
    { content: "我对芒果过敏", account_id: "alice", status: "deleted" },
    { content: "我对牛奶过敏", account_id: "alice", status: "active", expires_at: nowMs - 1000 },
    { content: "我的身份证密码是过敏暗号", account_id: "alice", status: "active", sensitivity: "sensitive" },
  ];
  const pre = selectPreinjectMemories(items, "荞麦过敏", { nowMs, accountId: "alice" });
  assert.deepEqual(pre.map((item) => item.content), ["我对荞麦过敏"]);
  // 小库直通也绝不放行不可见项；工具检索同样过滤。
  const tool = searchTopKMemories(items, "过敏", 10, { nowMs, accountId: "alice" });
  assert.deepEqual(tool.map((hit) => hit.content), ["我对荞麦过敏"]);
});

test("特征哈希保留杭州/父亲/喜欢/周末等实词，只跳过纯语气单字", () => {
  const withWords = embedTextLocal("杭州父亲喜欢周末");
  const particles = embedTextLocal("的 了 吗 呢 吧 啊");
  assert.ok(withWords.some((value) => value !== 0));
  assert.ok(particles.every((value) => value === 0), "纯语气词单字不产生特征");
});

test("本地/局域网免 Key 判定、providerIsUsable 与上游模型列表合并", () => {
  assert.equal(allowsKeylessBaseUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(allowsKeylessBaseUrl("http://localhost:1234/v1"), true);
  assert.equal(allowsKeylessBaseUrl("http://192.168.1.20:8000/v1"), true);
  assert.equal(allowsKeylessBaseUrl("https://api.deepseek.com/v1"), false);

  const base = {
    id: "ollama",
    name: "Ollama",
    base_url: "http://127.0.0.1:11434/v1",
    enabled: true,
    has_key: false,
    api_key: "",
    models: [{ id: "qwen2.5", display_name: "qwen2.5", deployment: null, max_tokens: null, capabilities: [], supports_tools: true }],
  };
  assert.equal(providerIsUsable(base), true);
  assert.equal(providerIsUsable({ ...base, base_url: "https://api.openai.com/v1" }), false);
  assert.equal(providerIsUsable({ ...base, enabled: false }), false);

  const merged = mergeFetchedModels("-all,+qwen2.5=Qwen 2.5<32768:fc>", [
    { id: "qwen2.5", context_window: 32768, supports_tools: true },
    { id: "llama3.1", context_window: 131072, supports_tools: true },
  ]);
  assert.equal(merged, "-all,+qwen2.5=Qwen 2.5<32768:fc>,+llama3.1<131072:fc>");
});
