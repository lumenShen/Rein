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
import { DEMO_SETTINGS, DEMO_TABS, MODE_LABEL, NAV_GROUPS } from "./fixtures";
import { agendaPeriodShortTitle, agendaPeriodTitle } from "./time";
import { shortId } from "./settings";
import { projected } from "./agenda";
import { todayKey } from "./time";
import { aiPluginActive, isPluginActive } from "./ai";

export function navItems(state: DemoState): readonly ShellNavItem[] {
  const base = NAV_GROUPS.flatMap((group) => group.items);
  return base.concat(DEMO_TABS.slice(0, state.demoTabCount));
}

export function navLabel(state: DemoState): string {
  return navItems(state).find((item) => item.id === state.page)?.label ?? "";
}

export function demoNavGroups(state: DemoState): readonly RailGroupView[] {
  const conflicts = projected(state.items, todayKey()).filter((item) => item.conflict).length;
  const inactive = state.plugins.filter((plugin) => !isPluginActive(plugin)).length;
  const groups: RailGroupView[] = NAV_GROUPS.map((group) => ({
    title: group.title,
    items: group.items.map((item) => ({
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
  if (state.demoTabCount > 0) {
    groups.push({ title: "演示标签", items: DEMO_TABS.slice(0, state.demoTabCount) });
  }
  return groups;
}

export function demoAccount(facts: AccountFacts): RailAccountView {
  const account = facts.accountId;
  if (account === null) {
    return { avatarLabel: "?", nameLabel: "账号未知", subLabel: "未连接宿主" };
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
  };
}

export function demoSync(connected: boolean): SyncView {
  return connected
    ? { state: "online", label: "已连接" }
    : { state: "offline", label: "未连接宿主" };
}

export function demoToolbarInput(state: DemoState, narrow: boolean, agendaCompact = false): ToolbarInput {
  const plugin = state.plugins.find((item) => item.id === state.selPlugin);
  const setting = DEMO_SETTINGS.find((item) => item.id === state.selSetting);
  return {
    page: state.page,
    pane: state.pane,
    narrow,
    navLabel: navLabel(state),
    dateLabel: narrow
      ? agendaPeriodTitle(state.agendaView, state.dayOffset)
      : agendaPeriodShortTitle(state.agendaView, state.dayOffset),
    agendaView: state.agendaView,
    agendaCompact,
    searchQuery: state.query,
    mobileSearchOpen: state.mobileSearchOpen,
    aiHistoryOpen: state.aiHistOpen,
    timerStatus: state.timer.status,
    timerModeLabel: MODE_LABEL[state.timer.mode],
    pluginTitleLabel: plugin ? `${plugin.name} · v${plugin.version}` : "插件",
    pluginFilter: state.pluginFilter,
    settingTitleLabel: setting ? setting.label : "设置",
  };
}

export function demoTabBar(state: DemoState): TabBarView {
  return {
    items: navItems(state),
    activeId: state.page,
    searchKeyPressed: state.mobileSearchOpen,
    searchKeyLabel: "搜索",
  };
}

export function demoDock(state: DemoState): AiDockView {
  return {
    enabled: aiPluginActive(state),
    placeholder: "给 AI 发消息…",
    value: state.composer,
    streaming: state.aiStreaming,
    streamLabel: state.aiStreaming ? "正在生成…" : undefined,
  };
}
