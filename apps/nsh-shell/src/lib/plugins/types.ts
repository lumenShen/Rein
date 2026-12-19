// 插件域的公共类型。
//
// 与运行时无关，供类型推导使用。

import type { IconName } from "../../icons";
import type { PluginViewDto } from "../../host/http";

export type ManagedPlugin = PluginViewDto;

export interface PluginExtensionTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon: IconName;
  readonly manifest: Record<string, unknown>;
}

