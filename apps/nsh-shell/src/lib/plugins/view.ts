// 插件视图的派生字段：四态折叠成 blockers / active，Host API 目录汇总。
//
// 服务端下发的插件记录只带原始状态，界面要的「可不可用、为什么不可用、能调哪些 API」
// 都由这里算出来。

import type {
  HostApiSummaryDto,
  InstallPluginRequestDto,
  PatchPluginRequestDto,
  PluginCapabilityDto,
  PluginConfigFieldDto,
  PluginSlotDto,
  PluginViewDto,
} from "../../host/http";
import type { ManagedPlugin } from "./types";

const HOST_API_CATALOG: readonly Omit<HostApiSummaryDto, "authorized">[] = [
  { name: "agenda.query", capability: "agenda.read", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "agenda.project", capability: "agenda.project", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "agenda.write", capability: "agenda.write", version: 1, timeout_ms: 5000, max_payload_bytes: 131072 },
  { name: "notification.request", capability: "notification.schedule", version: 1, timeout_ms: 1000, max_payload_bytes: 131072 },
  { name: "plugin.data_read", capability: "plugin.data.read", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "plugin.data_write", capability: "plugin.data.write", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "fitness.add_workout", capability: "fitness.write", version: 1, timeout_ms: 5000, max_payload_bytes: 131072 },
  { name: "timetable.query", capability: "timetable.read", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
];

export function recomputePluginView(plugin: ManagedPlugin): ManagedPlugin {
  const { installed, enabled, entitled, supported } = plugin.states;
  const active = installed && enabled && entitled && supported;
  const blockers: string[] = [];
  if (!installed) blockers.push("插件包未安装");
  if (!enabled) blockers.push("用户已停用该插件");
  if (!entitled) blockers.push("当前账号未授予该插件授权");
  if (!supported) blockers.push("当前运行平台不受支持");

  const grantedSet = new Set(plugin.capabilities.filter((c) => c.granted).map((c) => c.id));
  const slots: PluginSlotDto[] = plugin.slots.map((slot) => {
    if (slot.kind === "nav_entry") {
      const showNav = plugin.config.show_in_nav !== false;
      const mounted = active && showNav;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "插件未激活，入口已从侧栏与底栏卸载"
          : !showNav
            ? "已在插件配置中关闭导航入口显示"
            : `已挂载到侧栏与底部导航（${slot.route ?? ""}）`,
      };
    }
    if (slot.kind === "agenda_projection") {
      const hasCap = grantedSet.has("agenda.project");
      const showAgenda = plugin.config.show_in_agenda !== false;
      const mounted = active && hasCap && showAgenda;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "插件未激活，日程投影已暂停"
          : !hasCap
            ? "未授予 agenda.project 能力，投影已拦截"
            : !showAgenda
              ? "已在配置中关闭日程时间轴投影"
              : "已挂载到日程日/周/月/四象限时间轴",
      };
    }
    if (slot.kind === "agenda_detail_slot") {
      const hasCap = grantedSet.has("agenda.project");
      const mounted = active && hasCap;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "插件未激活"
          : !hasCap
            ? "缺少 agenda.project 能力"
            : "已挂载到日程详情面板",
      };
    }
    if (slot.kind === "shell_dock") {
      const hasChat = grantedSet.has("ai.chat");
      const showDock = plugin.config.show_dock !== false;
      const mounted = active && hasChat && showDock;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "AI 插件未激活，底部输入栏已隐藏"
          : !hasChat
            ? "未授予 ai.chat 能力"
            : !showDock
              ? "已在配置中隐藏底部常驻输入栏"
              : "已挂载到应用壳底部",
      };
    }
    return {
      ...slot,
      mounted: active,
      status_reason: active ? "已就绪" : "插件未激活",
    };
  });

  const host_apis: HostApiSummaryDto[] = HOST_API_CATALOG.map((api) => ({
    ...api,
    authorized: active && grantedSet.has(api.capability),
  }));

  return {
    ...plugin,
    active,
    blockers,
    slots,
    host_apis,
  };
}

