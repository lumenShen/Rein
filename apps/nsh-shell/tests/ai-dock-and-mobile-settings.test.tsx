// 底部 AI 输入框（默认与导航栏等高、点击展开、左「+」常驻附件菜单）
// 与手机端打开 AI 控制中心 / 配置模型（永不落进「页面还没有列表投影」）的端到端验收。

import { open, expect, test } from "nsh/test";
import type { StubRequest, StubResponse } from "nsh/test";

const BASE = "http://127.0.0.1:8080";

function stubHost(configured = false): Record<string, (request: StubRequest) => StubResponse> {
  return {
    [`GET ${BASE}/v1/agenda`]: () => ({
      body: { items: [], cursor: 0, has_more: false },
    }),
    [`GET ${BASE}/v1/conversations`]: () => ({
      body: { conversations: [], cursor: 0, has_more: false },
    }),
    [`GET ${BASE}/v1/providers`]: () => ({
      body: configured
        ? {
            configured: true,
            providers: [
              {
                id: "opencode",
                name: "OpenCode",
                base_url: "https://opencode.ai/inference/go/openai/v1",
                enabled: true,
                has_key: true,
                api_key: "oc_s••••••qNQ2",
                models: [
                  {
                    id: "deepseek-v4.1-flash",
                    display_name: "DeepSeek V4 Flash",
                    deployment: null,
                    max_tokens: 1_048_576,
                    supports_tools: true,
                    capabilities: ["fc"],
                  },
                ],
              },
            ],
            active: { provider: "opencode", model: "deepseek-v4.1-flash", requested_missing: null },
            warnings: [],
            config_path: "C:/data/providers.json",
          }
        : {
            configured: false,
            providers: [],
            active: null,
            warnings: [],
            config_path: "C:/data/providers.json",
          },
    }),
    [`GET ${BASE}/v1/memories`]: () => ({
      body: { memories: [], config_path: "C:/data/memory.jsonl", corrupt_lines: 0 },
    }),
    [`GET ${BASE}/v1/approvals/standing`]: () => ({
      body: { standing: [], tools: [] },
    }),
    [`GET ${BASE}/v1/profile`]: () => ({
      body: { profile: "", config_path: "C:/data/profile.json", updated_at_ms: 0 },
    }),
    [`GET ${BASE}/v1/ai/connectors`]: () => ({
      body: { connectors: [], config_path: "C:/data/connectors.json" },
    }),
  };
}

test("窄屏 AI 输入框默认与底栏等高，点击展开更多高度，左侧「+」常驻且打开附件菜单", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: stubHost(false),
  });
  await app.wait(500);

  const tabbar = app.layout("id:tabbar-main");
  const dockCollapsed = app.layout("id:ai-dock-surface");
  const attachCollapsed = app.layout("id:ai-dock-attach");
  const inputCollapsed = app.layout("id:composer-editor");

  expect(tabbar === null).toBe(false);
  expect(dockCollapsed === null).toBe(false);
  expect(attachCollapsed === null).toBe(false);
  expect(inputCollapsed === null).toBe(false);

  // 默认折叠态与底部导航栏主胶囊等高（62pt），「+」键常驻在输入框左侧。
  expect(dockCollapsed!.height).toBe(56);
  expect(attachCollapsed!.x < inputCollapsed!.x).toBe(true);
  expect(app.layout("id:ai-dock-collapse") === null).toBe(true);

  // 折叠态点「+」即可打开附件菜单（图片 / 视频 / 文件与附件）。
  await app.press("id:ai-dock-attach");
  await app.waitFor("id:attachment-sheet");
  expect(app.texts()).toContain("图片");
  expect(app.texts()).toContain("上传文件");

  // 点关闭键收起附件抽屉。
  await app.press("label:关闭添加附件");
  await app.waitUntil(() => app.layout("id:attachment-sheet") === null);

  // 点击输入框展开更多高度，出现底部操作行，左侧「+」依然常驻。
  await app.press("id:composer-editor");
  await app.waitFor("id:ai-dock-collapse");
  const dockExpanded = app.layout("id:ai-dock-surface");
  const attachExpanded = app.layout("id:ai-dock-attach");
  expect(dockExpanded === null).toBe(false);
  expect(attachExpanded === null).toBe(false);
  expect(dockExpanded!.height > dockCollapsed!.height + 40).toBe(true);
  expect(attachExpanded!.x).toBeLessThan(dockExpanded!.x + 40);

  // 点收起键恢复到与导航栏一致的高度。
  await app.press("id:ai-dock-collapse");
  await app.waitUntil(() => app.layout("id:ai-dock-collapse") === null);
  const dockRestored = app.layout("id:ai-dock-surface");
  expect(dockRestored!.height).toBe(56);
});

test("手机端从 AI 页、列表屏、重复进入打开 AI 控制中心与配置模型都不出现「还没有列表投影」", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: stubHost(false),
  });
  await app.wait(500);

  const assertNoMissingProjection = () => {
    expect(app.texts().some((t) => t.includes("还没有列表投影"))).toBe(false);
  };

  // 路径 1：从设置列表屏（pane="list"）展开输入框，经 ModelSelector 的「管理模型配置」去添加服务商。
  await app.press("更多");
  await app.waitFor("label:设置");
  await app.press("label:设置");
  await app.wait(300);

  await app.press("id:composer-editor");
  await app.waitFor("id:ai-dock-collapse");
  await app.press("id:model-selector-trigger");
  await app.waitFor("还没有配置模型服务商");
  await app.press("管理模型配置");
  await app.waitFor("AI 控制中心");
  assertNoMissingProjection();
  // 验证 AI 控制中心内容非空且真实布局可见（防止嵌套 Scroll 坍缩为 0 高白屏）。
  const addProviderLayout = app.layout("text:添加服务商");
  expect(addProviderLayout === null).toBe(false);
  expect(addProviderLayout!.height > 0).toBe(true);

  // 路径 2：从 AI 控制中心点底栏回 AI，再经模型选择 Sheet 回控制中心（验证 router 不同步 bug 已修）。
  await app.press("id:tabbar-main >> AI");
  await app.waitFor("id:ai-proactive-shell");
  await app.press("id:composer-editor");
  await app.waitFor("id:ai-dock-collapse");
  await app.press("id:model-selector-trigger");
  await app.waitFor("管理模型配置");
  await app.press("管理模型配置");
  await app.waitFor("AI 控制中心");
  assertNoMissingProjection();
  expect(app.texts()).toContain("添加服务商");

  // 路径 3：已配置模型时，重复经模型选择进控制中心，绝不落入列表屏。
  const app2 = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: stubHost(true),
  });
  await app2.wait(500);
  await app2.press("id:tabbar-main >> AI");
  await app2.waitFor("id:ai-proactive-shell");
  await app2.press("id:composer-editor");
  await app2.waitFor("id:ai-dock-collapse");
  await app2.press("id:model-selector-trigger");
  await app2.waitFor("管理模型配置");
  await app2.press("管理模型配置");
  await app2.waitFor("AI 控制中心");
  expect(app2.texts().some((t) => t.includes("还没有列表投影"))).toBe(false);
  expect(app2.texts()).toContain("OpenCode");
});

test("桌面端 AI 输入框默认与顶栏等高，左侧「+」常驻，点击展开更多高度", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: stubHost(true),
  });
  await app.wait(500);

  const dockCollapsed = app.layout("id:ai-dock-surface");
  const attachCollapsed = app.layout("id:ai-dock-attach");
  const inputCollapsed = app.layout("id:composer-editor");

  expect(dockCollapsed === null).toBe(false);
  expect(attachCollapsed === null).toBe(false);
  expect(inputCollapsed === null).toBe(false);
  expect(dockCollapsed!.height).toBe(56);
  expect(attachCollapsed!.x < inputCollapsed!.x).toBe(true);

  await app.press("id:composer-editor");
  await app.waitFor("id:ai-dock-collapse");
  const dockExpanded = app.layout("id:ai-dock-surface");
  expect(dockExpanded!.height > dockCollapsed!.height + 40).toBe(true);
});
