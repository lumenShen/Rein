// NSH 绑定待 M0 验证后接入。
// 本文件只包含插件加载失败时的展示视图：不 import 任何 NSH 模块，不执行插件代码。

export interface PluginErrorViewProps {
  readonly pluginLabel: string;
  readonly reason: string;
  readonly retryable: boolean;
  readonly detail?: string;
  readonly onRetry?: () => void;
}

/**
 * 插件错误视图。插件异常、签名校验失败、版本不兼容或权限拒绝都应进入这里，
 * 主壳保持可用；是否重试由宿主依据错误类型决定，本组件不自行判断。
 */
export function PluginErrorView(props: PluginErrorViewProps) {
  return (
    <section className="rein-page rein-plugin-error" role="alert">
      <header className="rein-page__header">
        <h1 className="rein-page__title">插件不可用</h1>
        <p className="rein-page__subtitle">{props.pluginLabel}</p>
      </header>

      <p className="rein-plugin-error__reason">{props.reason}</p>

      {props.detail ? (
        <pre className="rein-plugin-error__detail">{props.detail}</pre>
      ) : null}

      <div className="rein-plugin-error__actions">
        <button
          type="button"
          className="rein-plugin-error__retry"
          disabled={!props.retryable || props.onRetry === undefined}
          onClick={props.onRetry}
        >
          重试
        </button>
        <span className="rein-plugin-error__hint">
          {props.retryable ? "可重试，失败不会影响其他页面。" : "当前错误不可重试，请返回日程。"}
        </span>
      </div>
    </section>
  );
}
