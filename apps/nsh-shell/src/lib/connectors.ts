// AI 连接器：本机模式的连接器库与账号（本机）开关。
//
// 与服务端 `apps/server/src/connector_store.rs` 保持同一套 id 与工具名语义，方便
// 切换连接方式时界面不跳变；本机有 focus 工具、没有服务端的目标循环，所以库不是
// 逐字相同，但决定工具是否可用的规则完全相同：installed 且 enabled。

import type { ConnectorToolView, ConnectorView } from "../host/http";

export interface LocalConnectorDef {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly is_loop: boolean;
  readonly default_installed: boolean;
  readonly default_enabled: boolean;
  readonly tools: readonly ConnectorToolView[];
}

export interface LocalConnectorOverride {
  readonly installed: boolean;
  readonly enabled: boolean;
}

export type LocalConnectorOverrides = Record<string, LocalConnectorOverride>;

const tool = (
  name: string,
  summary: string,
  risk: string,
): ConnectorToolView => ({
  name,
  summary,
  risk,
  needs_approval: risk !== "read_only",
  registered: true,
});

export const LOCAL_CONNECTOR_LIBRARY: readonly LocalConnectorDef[] = [
  {
    id: "rein.time",
    name: "时间",
    description: "读取当前时间与日期。回答“今天/明天”这类相对时间时的锚点。",
    icon: "timer",
    is_loop: false,
    default_installed: true,
    default_enabled: true,
    tools: [tool("time.now", "获取当前本地时间与日期", "read_only")],
  },
  {
    id: "rein.agenda",
    name: "日程",
    description: "查询日程、在用户确认后添加日程。",
    icon: "calendar",
    is_loop: false,
    default_installed: true,
    default_enabled: true,
    tools: [
      tool("agenda.list_day", "查询指定日期的日程安排", "read_only"),
      tool("agenda.add_item", "向日程中添加一条新安排", "writes_own_data"),
    ],
  },
  {
    id: "rein.focus",
    name: "专注",
    description: "查询今天的专注记录，并在用户确认后补录一条专注记录。",
    icon: "timer",
    is_loop: false,
    default_installed: true,
    default_enabled: true,
    tools: [
      tool("focus.list_records", "查询今天的专注记录与时长统计", "read_only"),
      tool("focus.save_record", "补录一条已完成的专注记录", "writes_own_data"),
    ],
  },
  {
    id: "rein.notes",
    name: "笔记",
    description: "把用户让 AI 记下的内容写进笔记（需要用户确认）。",
    icon: "note",
    is_loop: false,
    default_installed: true,
    default_enabled: true,
    tools: [tool("notes.save", "把用户让 AI 记下的内容写进笔记", "writes_own_data")],
  },
  {
    id: "rein.profile",
    name: "用户画像",
    description: "让 AI 把用户明确说出的长期事实写进画像（需要用户确认），下次聊天会自动注入。",
    icon: "user",
    is_loop: false,
    // 与服务端一致：画像始终会被完整读到，是否允许 AI 反过来写由用户从库里导入决定。
    default_installed: false,
    default_enabled: false,
    tools: [tool("profile.remember", "把用户明确说出的长期事实写入用户画像", "writes_own_data")],
  },
  {
    id: "rein.memory",
    name: "长期记忆检索",
    description: "允许 AI 在对话中按需搜索长期记忆（只读、免确认），配合对话前选择性预注入。",
    icon: "spark",
    is_loop: false,
    default_installed: true,
    default_enabled: true,
    tools: [
      tool(
        "search_memory",
        "按需检索用户长期记忆（只读免确认；返回宽松 Top-K 候选供判断相关性）",
        "read_only",
      ),
    ],
  },
];

function stateOf(
  def: LocalConnectorDef,
  overrides: LocalConnectorOverrides | null | undefined,
): LocalConnectorOverride {
  const override = overrides?.[def.id];
  if (
    override &&
    typeof override.installed === "boolean" &&
    typeof override.enabled === "boolean"
  ) {
    return override;
  }
  return { installed: def.default_installed, enabled: def.default_enabled };
}

/** 合并库默认值与本机保存的覆盖；返回界面用的连接器视图。 */
export function resolveLocalConnectors(
  overrides: LocalConnectorOverrides | null | undefined,
): ConnectorView[] {
  return LOCAL_CONNECTOR_LIBRARY.map((def) => {
    const state = stateOf(def, overrides);
    return {
      id: def.id,
      name: def.name,
      description: def.description,
      icon: def.icon,
      is_loop: def.is_loop,
      source: "library",
      installed: state.installed,
      enabled: state.enabled,
      default_installed: def.default_installed,
      tools: def.tools.map((entry) => ({ ...entry })),
    };
  });
}

/** 本机当前启用的工具名。界面开关与执行门禁都从这里派生。 */
export function localEnabledTools(
  overrides: LocalConnectorOverrides | null | undefined,
): Set<string> {
  const names = new Set<string>();
  for (const def of LOCAL_CONNECTOR_LIBRARY) {
    const state = stateOf(def, overrides);
    if (state.installed && state.enabled) {
      for (const entry of def.tools) names.add(entry.name);
    }
  }
  return names;
}

/**
 * 应用一次连接器修改。
 *
 * - 导入（installed=true 且未显式 disabled）默认顺带启用；
 * - 卸载会同时禁用；
 * - 未导入的连接器不能直接启用。
 */
export function applyLocalConnectorPatch(
  overrides: LocalConnectorOverrides | null | undefined,
  connectorId: string,
  patch: { installed?: boolean; enabled?: boolean },
): { overrides: LocalConnectorOverrides; connector: ConnectorView } {
  const def = LOCAL_CONNECTOR_LIBRARY.find((entry) => entry.id === connectorId);
  if (!def) {
    throw new Error(`连接器不存在：${connectorId}`);
  }
  const current = stateOf(def, overrides);
  let installed = patch.installed ?? current.installed;
  let enabled = patch.enabled ?? current.enabled;
  if (patch.installed === true && patch.enabled === undefined && !current.installed) {
    enabled = true;
  }
  if (patch.enabled === true && !installed) {
    throw new Error(`连接器 ${connectorId} 还未导入，不能直接启用`);
  }
  if (!installed) enabled = false;
  const next: LocalConnectorOverrides = {
    ...(overrides ?? {}),
    [connectorId]: { installed, enabled },
  };
  const view = resolveLocalConnectors(next).find((entry) => entry.id === connectorId);
  if (!view) throw new Error(`连接器不存在：${connectorId}`);
  return { overrides: next, connector: view };
}
