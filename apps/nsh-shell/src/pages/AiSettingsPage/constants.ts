// 分段定义与服务商预设（纯数据；预设表已迁到 `lib/modelPresets.ts`，与本地/服务端共用）。

import type { AiSettingsTab } from "./types";
import { MODEL_PROVIDER_PRESETS } from "../../lib/modelPresets.ts";

export const TABS: readonly { readonly id: AiSettingsTab; readonly label: string }[] = [
  { id: "providers", label: "模型与服务商" },
  { id: "selection", label: "选用模型" },
  { id: "memory", label: "记忆与画像" },
  { id: "approvals", label: "自动放行" },
  { id: "connectors", label: "连接器" },
];

export const PROVIDER_PRESETS = MODEL_PROVIDER_PRESETS;

