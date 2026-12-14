// 临时：AI 页截图（验收用，完成后删除）。
import { open, test } from "nsh/test";
import type { StubRequest, StubResponse } from "nsh/test";

const BASE = "http://127.0.0.1:8080";
const OUT = "C:/Users/Administrator/.gemini/antigravity/brain/c3b4763c-cb41-4d9b-b253-ae87896b8df7/scratch/shots";

function online(): Record<string, (request: StubRequest) => StubResponse> {
  const providers = {
    configured: true,
    providers: [
      {
        id: "opencode",
        name: "OpenCode",
        base_url: "https://opencode.ai/inference/go/openai/v1/very/long/path/that/should/wrap",
        enabled: true,
        has_key: true,
        api_key: "oc_s••••••qNQ2",
        models: [
          { id: "deepseek-v4.1-flash", display_name: "DeepSeek V4 Flash（快）", deployment: null, max_tokens: 1048576, supports_tools: true, capabilities: ["fc", "reasoning"] },
          { id: "deepseek-v4.1-pro", display_name: "DeepSeek V4 Pro", deployment: null, max_tokens: 1048576, supports_tools: true, capabilities: ["fc"] },
          { id: "qwen3-coder-480b-a35b-instruct-super-long-name", display_name: "", deployment: null, max_tokens: 262144, supports_tools: true, capabilities: ["fc"] },
        ],
      },
    ],
    active: { provider: "opencode", model: "deepseek-v4.1-flash", requested_missing: null },
    warnings: ["「bogus<9999」的 < 没有闭合，已忽略"],
    config_path: "C:/Users/Administrator/AppData/Roaming/rein/server/data/providers/providers.json",
  };
  return {
    [`GET ${BASE}/v1/conversations`]: () => ({ body: { conversations: [], cursor: 0, has_more: false } }),
    [`GET ${BASE}/v1/providers`]: () => ({ body: providers }),
    [`GET ${BASE}/v1/memories`]: () => ({ body: { memories: [], config_path: "C:/data/memory.jsonl", corrupt_lines: 0 } }),
    [`GET ${BASE}/v1/approvals/standing`]: () => ({ body: { standing: [], tools: [] } }),
  };
}

for (const mode of ["offline", "online"] as const) {
  for (const size of [
    { name: "wide", width: 1280, height: 820, platform: "windows" as const },
    { name: "narrow", width: 390, height: 844, platform: "windows" as const },
  ]) {
    test(`shots ${mode} ${size.name}`, async () => {
      const app = await open("../App.tsx", {
        platform: size.platform,
        width: size.width,
        height: size.height,
        network: mode === "online" ? online() : {},
      });
      await app.wait(800);
      await app.press("AI");
      await app.wait(800);
      await app.screenshot(`${OUT}/${mode}-${size.name}-ai.png`);
      try {
        await app.press("AI 设置");
        await app.wait(800);
        await app.screenshot(`${OUT}/${mode}-${size.name}-settings.png`);
        await app.press("添加服务商");
        await app.wait(500);
        await app.screenshot(`${OUT}/${mode}-${size.name}-settings-form.png`);
      } catch (error) {
        console.log(`settings nav failed: ${String(error)}`);
      }
    });
  }
}
