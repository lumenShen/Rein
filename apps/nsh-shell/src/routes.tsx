// NSH 绑定待 M0 验证后接入。
// 本文件只包含纯展示的路由出口：不 import 任何 NSH 模块，不含业务规则或数据访问。

import { AgendaPage } from "./pages/AgendaPage";
import type { AgendaPageProps } from "./pages/AgendaPage";
import { FitnessPage } from "./pages/FitnessPage";
import { FitnessHome } from "./pages/FitnessHome";
import type { FitnessHomeProps } from "./pages/FitnessHome";
import type { FitnessPageProps } from "./pages/FitnessPage";
import { AiPage } from "./pages/AiPage";
import type { AiPageProps } from "./pages/AiPage";
import { TimerPage } from "./pages/TimerPage";
import type { TimerPageProps } from "./pages/TimerPage";
import { PluginsPage } from "./pages/PluginsPage";
import type { PluginsPageProps } from "./pages/PluginsPage";
import { SettingsPage } from "./pages/SettingsPage";
import type { SettingsPageProps } from "./pages/SettingsPage";
import { PluginErrorView } from "./pages/PluginErrorView";
import type { PluginErrorViewProps } from "./pages/PluginErrorView";
import type { ShellPageId } from "./view";

export type ShellRouteId = ShellPageId | "plugin-error";

export interface RoutesViewProps {
  readonly route: ShellRouteId;
  readonly agenda: AgendaPageProps;
  readonly fitness: FitnessHomeProps;
  /** 二级页：全部训练记录。 */
  readonly "fitness-all": FitnessPageProps;
  readonly nutrition: FitnessPageProps;
  readonly ai: AiPageProps;
  readonly timer: TimerPageProps;
  readonly plugins: PluginsPageProps;
  readonly settings: SettingsPageProps;
  readonly pluginError: PluginErrorViewProps;
}

/**
 * 壳级路由出口。真实路由参数、深链和多窗口规则由 NSH 适配层在 M0 后提供，
 * 这里只负责把已解析的路由标识映射到页面，不做鉴权或数据加载。
 */
export function RoutesView(props: RoutesViewProps) {
  switch (props.route) {
    case "agenda":
      return <AgendaPage {...props.agenda} />;
    case "fitness":
      return <FitnessHome {...props.fitness} />;
    case "fitness-all":
      return <FitnessPage {...props["fitness-all"]} />;
    case "nutrition":
      return <FitnessPage {...props.nutrition} />;
    case "ai":
      return <AiPage {...props.ai} />;
    case "timer":
      return <TimerPage {...props.timer} />;
    case "plugins":
      return <PluginsPage {...props.plugins} />;
    case "settings":
      return <SettingsPage {...props.settings} />;
    case "plugin-error":
      return <PluginErrorView {...props.pluginError} />;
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
