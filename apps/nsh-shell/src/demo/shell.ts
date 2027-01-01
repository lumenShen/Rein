// 壳的骨架：侧栏分组、账号、同步胶囊、工具栏、标签栏、AI 停靠区。
//
// 这些是「页面之外」的东西——与日程/番茄钟的具体业务无关，却原来和业务投影
// 混在一个文件里。拆开之后，「哪些改动会影响全局布局」一目了然。

import type { AccountFacts, DemoPlugin, DemoState } from "./types";
import type { ShellNavItem } from "../nav";
import type {
  AiDockView,
  RailAccountView,
  RailGroupView,
  SyncView,
  TabBarView,
} from "../view";
import type { ToolbarInput } from "../toolbar";
import { activeTabFor, resolveShell, shellBackLabel } from "../shell/registry.ts";
import { DEMO_TABS, MODE_LABEL, NAV_GROUPS } from "./fixtures";
import { agendaPeriodShortTitle, agendaPeriodTitle } from "./time";
import { shortId } from "./settings";
import { projected } from "./agenda";
import { todayKey } from "./time";
import { aiPluginActive, isPluginActive } from "./ai";
import {
  extraPluginNavItems,
  isAiDockVisible,
  isCoreNavItemVisible,
  type ManagedPlugin,
} from "../lib/plugins";

/**
 * 二级页在导航里归属哪个一级页。
 *
 * 「全部记录」与「历史统计」不是导航项：让侧栏 / Tab Bar 留空会比「高亮运动」
 * 更像页面丢了。页面 id 仍保持二级页自己的（路由、工具栏标题都靠它）。
 *
 * 归属关系不再写在这里：它是页面壳注册表的一条（`src/shell/registry.ts` 的
 * `parent`），`activeTabFor` 就是那份数据的读法——避免「导航高亮」与「返回键」
 * 各记一份父页。
 */
export function ownerPage(page: string): string {
  return activeTabFor(page);
}



export function navItems(
  state: DemoState,
  managedPlugins?: readonly ManagedPlugin[],
): readonly ShellNavItem[] {
  const base = NAV_GROUPS.flatMap((group) =>
    managedPlugins
      ? group.items.filter((item) => isCoreNavItemVisible(item.id, managedPlugins))
      : group.items,
  );
  const extras = managedPlugins ? extraPluginNavItems(managedPlugins) : [];
  return base.concat(extras).concat(DEMO_TABS.slice(0, state.demoTabCount));
}

export function navLabel(
  state: DemoState,
  managedPlugins?: readonly ManagedPlugin[],
): string {
  const nav = navItems(state, managedPlugins).find((item) => item.id === state.page);
  if (nav) return nav.label;
  // 插件明细：名字是该插件自己的。
  if (state.page.startsWith("plugin:")) {
    return managedPlugins?.find((p) => `plugin:${p.id}` === state.page)?.name ?? "插件";
  }
  // 二级 / 三级页（以及主页这种不在 NAV_GROUPS 里的页面）的名字只写在页面壳注册表里，
  // 这里不再抄一份：以前 `SUBPAGE_LABEL` 与 `registry.title` 是两张要同步的表。
  return resolveShell(state.page).title;
}

export function demoNavGroups(
  state: DemoState,
  managedPlugins?: readonly ManagedPlugin[],
): readonly RailGroupView[] {
  const conflicts = projected(state.items, todayKey()).filter((item) => item.conflict).length;
  const inactive = managedPlugins
    ? managedPlugins.filter((plugin) => !plugin.active).length
    : state.plugins.filter((plugin) => !isPluginActive(plugin)).length;
  const groups: RailGroupView[] = NAV_GROUPS.map((group) => ({
    title: group.title,
    items: group.items
      .filter((item) => !managedPlugins || isCoreNavItemVisible(item.id, managedPlugins))
      .map((item) => ({
        ...item,
        badgeLabel:
          item.id === "agenda"
            ? conflicts
              ? `${conflicts} 冲突`
              : undefined
            : item.id === "plugins"
              ? inactive
                ? `${inactive} 未激活`
                : undefined
              : undefined,
        live: item.id === "timer" ? state.timer.status === "running" : undefined,
      })),
  }));
  const extras = managedPlugins ? extraPluginNavItems(managedPlugins) : [];
  if (extras.length > 0) {
    // 插在「工作区」与「系统」之间，让用户清晰感知新挂载的插件入口。
    groups.splice(1, 0, { title: "插件视图", items: extras });
  }
  if (state.demoTabCount > 0) {
    groups.push({ title: "演示标签", items: DEMO_TABS.slice(0, state.demoTabCount) });
  }
  return groups;
}

export function demoAccount(facts: AccountFacts): RailAccountView {
  const account = facts.accountId;
  // 本机模式：身份是本机设备，不是账号。写成「未连接宿主」会让用户以为丢了登录态。
  if (facts.localMode === true) {
    return {
      avatarLabel: "本",
      nameLabel: "本机用户",
      subLabel: "本机模式 · 数据保存在这台设备",
      connected: false,
      serverLabel: "本机模式",
    };
  }
  if (account === null) {
    return {
      avatarLabel: "?",
      nameLabel: "账号未知",
      subLabel: "未连接宿主",
      connected: false,
      serverLabel: facts.serverName,
    };
  }
  const deviceLabel =
    facts.deviceCount === null
      ? facts.devicesError
        ? "设备数未知（读取失败）"
        : "设备数未知"
      : `${facts.deviceCount} 台设备`;
  return {
    // 头像字母取自账号 id 的首字符（`acc_…` → `A`）：它不是身份信息，只是占位。
    avatarLabel: account.slice(0, 1).toUpperCase(),
    nameLabel: shortId(account),
    subLabel: facts.connected ? `已登录 · ${deviceLabel}` : "未连接宿主",
    connected: facts.connected,
    serverLabel: facts.serverName,
  };
}

export function demoSync(
  connected: boolean,
  local = false,
  pending: string | null = null,
): SyncView {
  // 三档：已连接 / 本机模式 / 未连接宿主（理由见 `SyncView.state` 的注释）。
  if (!connected && local) {
    return { state: "local", label: pending === null ? "本机模式" : "本机 · 待同步" };
  }
  return connected
    ? { state: "online", label: "已连接" }
    : { state: "offline", label: "未连接宿主" };
}

export interface TimetableToolbarSummary {
  readonly title: string;
  readonly tab: "week" | "exams" | "courses";
  readonly examCount: number;
  readonly connected: boolean;
  readonly syncing: boolean;
}

export function demoToolbarInput(
  state: DemoState,
  narrow: boolean,
  agendaCompact = false,
  managedPlugins?: readonly ManagedPlugin[],
  timetable?: TimetableToolbarSummary,
  timerSoundOn = true,
  ai?: ToolbarInput["ai"],
): ToolbarInput {
  const managed = managedPlugins?.find((item) => item.id === state.selPlugin);
  const plugin = managed ?? state.plugins.find((item) => item.id === state.selPlugin);
  return {
    page: state.page,
    pane: state.pane,
    narrow,
    navLabel: navLabel(state, managedPlugins),
    // 返回胶囊的文案同样来自注册表（父页名字），不再在这里数页面 id。
    backLabel: shellBackLabel(state.page, navLabel(state, managedPlugins)),
    dateLabel: narrow
      ? agendaPeriodTitle(state.agendaView, state.dayOffset)
      : agendaPeriodShortTitle(state.agendaView, state.dayOffset),
    agendaView: state.agendaView,
    agendaCompact,
    searchQuery: state.query,
    mobileSearchOpen: state.mobileSearchOpen,
    aiHistoryOpen: state.aiHistOpen,
    ai,
    timerStatus: state.timer.status,
    timerModeLabel: MODE_LABEL[state.timer.mode],
    timerSoundOn,
    pluginTitleLabel: plugin ? `${plugin.name} · v${plugin.version}` : "插件",
    pluginFilter: state.pluginFilter,
    timetableTitle: timetable?.title,
    timetableTab: timetable?.tab,
    timetableExamCount: timetable?.examCount,
    timetableConnected: timetable?.connected,
    timetableSyncing: timetable?.syncing,
  };
}

export function demoTabBar(
  state: DemoState,
  managedPlugins?: readonly ManagedPlugin[],
): TabBarView {
  return {
    items: navItems(state, managedPlugins),
    activeId: ownerPage(state.page),
    homeLabel: "主页",
    homeActive: ownerPage(state.page) === "home",
  };
}

export function demoDock(
  state: DemoState,
  managedPlugins?: readonly ManagedPlugin[],
): AiDockView {
  return {
    enabled: managedPlugins ? isAiDockVisible(managedPlugins) : aiPluginActive(state),
    placeholder: "发送消息…",
    value: state.composer,
    streaming: state.aiStreaming,
  };
}
