// 分段定义与服务商预设（纯数据）。

import type { AiSettingsTab } from "./types";

export const TABS: readonly { readonly id: AiSettingsTab; readonly label: string }[] = [
  { id: "providers", label: "模型与服务商" },
  { id: "memory", label: "记忆与画像" },
  { id: "approvals", label: "自动放行" },
  { id: "connectors", label: "连接器" },
];

export const PROVIDER_PRESETS: readonly {
  readonly label: string;
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly modelList: string;
  readonly apiFormat: string;
  readonly reasoningDialect: string;
  readonly local: boolean;
}[] = [
  {
    label: "OpenAI",
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    modelList: "-all,+gpt-4o-mini=GPT-4o mini<128000:fc:vision>,+gpt-4o=GPT-4o<128000:fc:vision>",
    apiFormat: "chat",
    reasoningDialect: "openai",
    local: false,
  },
  {
    label: "DeepSeek",
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    modelList: "-all,+deepseek-chat=DeepSeek Chat<131072:fc>,+deepseek-reasoner=DeepSeek R1<131072:reasoning>",
    apiFormat: "chat",
    reasoningDialect: "deepseek",
    local: false,
  },
  {
    label: "月之暗面 Kimi",
    id: "moonshot",
    name: "月之暗面 Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    modelList: "-all,+moonshot-v1-8k=Moonshot v1 8K<8192:fc>",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: false,
  },
  {
    label: "智谱 GLM",
    id: "zhipu",
    name: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    modelList: "-all,+glm-4-plus=GLM-4 Plus<131072:fc>",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: false,
  },
  {
    label: "阿里云百炼",
    id: "dashscope",
    name: "阿里云百炼",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    modelList: "-all,+qwen-plus=Qwen Plus<131072:fc>",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: false,
  },
  {
    label: "硅基流动",
    id: "siliconflow",
    name: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    modelList: "-all,+deepseek-ai/DeepSeek-V3=DeepSeek V3<65536:fc>",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: false,
  },
  {
    label: "OpenCode Go",
    id: "opencode_go",
    name: "OpenCode Go",
    baseUrl: "https://opencode.ai/zen/go/v1",
    modelList: "-all,+glm-5.3=GLM-5.3<1000000:fc>",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: false,
  },
  {
    label: "AMR Link",
    id: "amr_link",
    name: "AMR Link",
    baseUrl: "https://amr-link.open-design.ai/v1",
    modelList: "-all,+kimi-k3.2-flash-eco=Kimi K3.2 Flash<1048576:fc>",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: false,
  },
  {
    label: "本地 Ollama（免 Key）",
    id: "ollama",
    name: "本地 Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelList: "",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: true,
  },
  {
    label: "本地 LM Studio（免 Key）",
    id: "lmstudio",
    name: "本地 LM Studio",
    baseUrl: "http://localhost:1234/v1",
    modelList: "",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: true,
  },
  {
    label: "本地 vLLM（免 Key）",
    id: "vllm",
    name: "本地 vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    modelList: "",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: true,
  },
  {
    label: "局域网 OpenAI 服务",
    id: "lan_openai",
    name: "局域网 OpenAI 服务",
    baseUrl: "http://192.168.1.100:8080/v1",
    modelList: "",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: true,
  },
  {
    label: "自定义",
    id: "custom",
    name: "",
    baseUrl: "",
    modelList: "",
    apiFormat: "chat",
    reasoningDialect: "none",
    local: false,
  },
];

