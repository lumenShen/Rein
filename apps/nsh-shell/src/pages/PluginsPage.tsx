// NSH 绑定待 M0 验证后接入。
// 本文件只渲染宿主提供的插件视图模型：不 import 任何 NSH 模块，
// 不执行插件代码、不判定四态、不缓存授权结果；四态与已授予能力都由宿主传入。

export type PluginStateKey = "installed" | "enabled" | "entitled" | "supported";

export interface PluginStateView {
  readonly key: PluginStateKey;
  readonly label: string;
  readonly on: boolean;
}

export interface PluginCapabilityView {
  readonly label: string;
  readonly granted: boolean;
}

export interface PluginDetailView {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  /** 四态全满足才为 true；由宿主判定，壳不自行计算 */
  readonly active: boolean;
  readonly states: readonly PluginStateView[];
  readonly capabilities: readonly PluginCapabilityView[];
}

export interface HostApiCallView {
  readonly id: string;
  readonly label: string;
}

export interface HostApiDemoView {
  readonly title: string;
  readonly note: string;
  readonly calls: readonly HostApiCallView[];
  readonly log: string;
}

export interface PluginsPageProps {
  readonly detail: PluginDetailView;
  readonly hostApiDemo?: HostApiDemoView;
  readonly footnote?: string;
  readonly onToggleState: (pluginId: string, key: "enabled" | "entitled") => void;
  readonly onHostApiCall?: (id: string) => void;
}

/** 插件页：四态展示 + 能力清单 + Host API 鉴权演示。 */
export function PluginsPage(props: PluginsPageProps) {
  const { detail } = props;
  return (
    <section className="rein-page" data-page="plugins" data-active="true" aria-label="插件">
      <div className="rein-card">
        <div className="rein-card__head">
          <h2>
            {detail.name}{" "}
            <span className="rein-muted rein-small">
              {detail.id} · v{detail.version}
            </span>
          </h2>
          <span className="rein-badge" data-tone={detail.active ? "accent" : "warn"}>
            {detail.active ? "活跃" : "未激活"}
          </span>
        </div>
        <div className="rein-states">
          {detail.states.map((state) => (
            <span className="rein-state" data-on={state.on} key={state.key}>
              {state.label} {state.on ? "✓" : "✕"}
            </span>
          ))}
        </div>
        <div className="rein-caps">
          {detail.capabilities.map((capability) => (
            <span className="rein-cap" data-granted={capability.granted} key={capability.label}>
              {capability.label}
            </span>
          ))}
        </div>
        <div className="rein-btnrow" style={{ marginTop: "12px" }}>
          <button type="button" className="rein-btn" onClick={() => props.onToggleState(detail.id, "enabled")}>
            {detail.states.find((state) => state.key === "enabled")?.on ? "停用" : "启用"}
          </button>
          <button type="button" className="rein-btn" onClick={() => props.onToggleState(detail.id, "entitled")}>
            {detail.states.find((state) => state.key === "entitled")?.on ? "撤销账号授权" : "授予账号授权"}
          </button>
        </div>
      </div>

      {props.hostApiDemo ? (
        <div className="rein-card">
          <div className="rein-card__head">
            <h2>{props.hostApiDemo.title}</h2>
            <span className="rein-muted rein-small">{props.hostApiDemo.note}</span>
          </div>
          <div className="rein-btnrow">
            {props.hostApiDemo.calls.map((call) => (
              <button key={call.id} type="button" className="rein-btn" onClick={() => props.onHostApiCall?.(call.id)}>
                {call.label}
              </button>
            ))}
          </div>
          <div className="rein-log" style={{ marginTop: "8px" }}>
            {props.hostApiDemo.log}
          </div>
        </div>
      ) : null}

      {props.footnote ? <p className="rein-muted rein-small">{props.footnote}</p> : null}
    </section>
  );
}
