// NSH 绑定待 M0 验证后接入。
// 本文件只包含纯展示的路由出口：不 import 任何 NSH 模块，不含业务规则或数据访问。

import { AgendaPage } from "./pages/AgendaPage";
import type { AgendaPageProps } from "./pages/AgendaPage";
import { FitnessPage } from "./pages/FitnessPage";
import { FitnessHome } from "./pages/FitnessHome";
import type { FitnessHomeProps } from "./pages/FitnessHome";
import type { FitnessPageProps } from "./pages/FitnessPage";
import { FitnessStatsPage } from "./pages/FitnessStats";
import type { FitnessStatsPageProps } from "./pages/FitnessStats";
import { AiProactiveShell } from "./components/ai/AiProactiveShell";
import type { AiProactiveShellProps } from "./components/ai/AiProactiveShell";
import { AiSettingsPage } from "./pages/AiSettingsPage";
import type { AiSettingsPageProps } from "./pages/AiSettingsPage";
import { TimerPage } from "./pages/TimerPage";
import type { TimerPageProps } from "./pages/TimerPage";
import { TimetablePage } from "./pages/TimetablePage";
import type { TimetablePageProps } from "./pages/TimetablePage";
import { TimetableSettingsPage } from "./pages/TimetableSettingsPage";
import type { TimetableSettingsPageProps } from "./pages/TimetableSettingsPage";
import { PluginsPage } from "./pages/PluginsPage";
import type { PluginsPageProps } from "./pages/PluginsPage";
import { SettingsPage } from "./pages/SettingsPage";
import type { SettingsPageProps } from "./pages/SettingsPage";
import { HomePlaceholder } from "./pages/HomePlaceholder";
import type { HomePlaceholderProps } from "./pages/HomePlaceholder";
import { PluginErrorView } from "./pages/PluginErrorView";
import type { PluginErrorViewProps } from "./pages/PluginErrorView";
import type { ShellPageId } from "./view";

export type ShellRouteId = ShellPageId | "plugin-error";

export interface RoutesViewProps {
  readonly route: ShellRouteId;
  /** 主页（占位）：不再走宿主特例，和其他页面一样由路由出口渲染。 */
  readonly home: HomePlaceholderProps;
  readonly agenda: AgendaPageProps;
  readonly fitness: FitnessHomeProps;
  /** 二级页：全部训练记录。 */
  readonly "fitness-all": FitnessPageProps;
  /** 二级页 2：健身历史统计（日 / 周 / 月 / 年 / 总）。 */
  readonly "fitness-stats": FitnessStatsPageProps;
  readonly nutrition: FitnessPageProps;
  readonly ai: AiProactiveShellProps;
  /** 负一层：全部历史聊天合成页（与正一层共用持久舞台组件类型）。 */
  readonly "ai-history": AiProactiveShellProps;
  /** 二级页：AI 控制中心（模型服务商 / 记忆与每日 Reflect / 自动放行）。 */
  readonly "ai-settings": AiSettingsPageProps;
  /** 三级页：AI 控制中心里的模型服务商详情（壳同一个，标题栏写「服务商详情」）。 */
  readonly "ai-provider": AiSettingsPageProps;
  readonly timer: TimerPageProps;
  readonly timetable: TimetablePageProps;
  /** 二级页：课表设置（账号 / 时间校准 / 自动同步）。 */
  readonly "timetable-settings": TimetableSettingsPageProps;
  readonly plugins: PluginsPageProps;
  readonly settings: SettingsPageProps;
  readonly pluginError: PluginErrorViewProps;
}

/**
 * 壳级路由出口。真实路由参数、深链和多窗口规则由 NSH 适配层在 M0 后提供，
 * 这里只负责把已解析的路由标识映射到页面，不做鉴权或数据加载。
 */
/**
 * 壳级路由出口。props 只需要携带当前 `route` 对应的那一份页面 props（见 App.tsx 的
 * `pagePropsFor`）；其他页面 props 不会被读取，所以类型放宽为 Partial + 非空断言。
 * 直接传完整 `RoutesViewProps` 也兼容。
 */
export function RoutesView(props: Partial<RoutesViewProps> & { readonly route: ShellRouteId }) {
  switch (props.route) {
    case "home":
      return <HomePlaceholder {...props.home!} />;
    case "agenda":
      return <AgendaPage {...props.agenda!} />;
    case "fitness":
      return <FitnessHome {...props.fitness!} />;
    case "fitness-all":
      return <FitnessPage {...props["fitness-all"]!} />;
    case "fitness-stats":
      return <FitnessStatsPage {...props["fitness-stats"]!} />;
    case "nutrition":
      return <FitnessPage {...props.nutrition!} />;
    case "ai":
      return <AiProactiveShell {...props.ai!} activeLayer="home" />;
    case "ai-history":
      return <AiProactiveShell {...props["ai-history"]!} activeLayer="history" />;
    case "ai-settings":
      return <AiSettingsPage {...props["ai-settings"]!} />;
    case "ai-provider":
      // 同一个页面组件、同一套壳：差别只有「一进来就展开哪个服务商」。
      return <AiSettingsPage {...props["ai-provider"]!} />;
    case "timer":
      return <TimerPage {...props.timer!} />;
    case "timetable":
      return <TimetablePage {...props.timetable!} />;
    case "timetable-settings":
      return <TimetableSettingsPage {...props["timetable-settings"]!} />;
    case "plugins":
      return <PluginsPage {...props.plugins!} />;
    case "settings":
      return <SettingsPage {...props.settings!} />;
    case "plugin-error":
      return <PluginErrorView {...props.pluginError!} />;
    default: {
      // 未知路由按插件错误视图降级，避免空白页；不在此处猜测目标页面。
      const unknownRoute: never = props.route;
      return (
        <PluginErrorView
          pluginLabel="未知路由"
          reason={`未注册的壳级路由：${String(unknownRoute)}`}
          retryable={false}
        />
      );
    }
  }
}
