// 分段定义与服务商预设（纯数据）。


import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import type {
  ConnectorsResponse,
  MemoriesResponse,
  ProfileResponse,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "../../host/http";
import { glass } from "../../lib/glassRuntime";
import {
  capabilityLabel,
  formatTokenCount,
  modelMeta,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} from "../../lib/aiModel";
import { cardOutline, focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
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
}[] = [
  {
    label: "DeepSeek 官方",
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    modelList: "-all,+deepseek-chat=DeepSeek Chat<65536:fc>,+deepseek-reasoner=DeepSeek R1<65536:reasoning>",
  },
  {
    label: "OpenAI 兼容网关",
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    modelList: "-all,+gpt-4o-mini=GPT-4o mini<128000:fc:vision>,+gpt-4o=GPT-4o<128000:fc:vision>",
  },
  {
    label: "本地 vLLM / Ollama",
    id: "local",
    name: "本地模型",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelList: "-all,+qwen2.5:14b=Qwen 2.5 14B<32768:fc>",
  },
];

