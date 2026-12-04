// NSH 绑定待 M0 验证后接入。
// 本文件只渲染按平台区分的窗口控件外观：不 import 任何 NSH 模块，
// 不调用任何原生窗口 API；真实窗口行为由 crates/windows-integration 与原生宿主负责。

export type ShellPlatform = "macos" | "windows" | "linux";

export interface WindowControlsProps {
  readonly platform: ShellPlatform;
}

/** macOS：左上角 14px 圆点；Windows：右上角 46×32 文字按钮；Linux（GNOME）：右上角 26px 圆键。 */
export function WindowControls(props: WindowControlsProps) {
  if (props.platform === "macos") {
    return (
      <div className="rein-wc rein-wc--macos" role="group" aria-label="窗口控件（macOS）">
        <button className="rein-wc-mac rein-wc-mac--close" aria-label="关闭" title="关闭" />
        <button className="rein-wc-mac rein-wc-mac--min" aria-label="最小化" title="最小化" />
        <button className="rein-wc-mac rein-wc-mac--max" aria-label="全屏" title="全屏" />
      </div>
    );
  }
  if (props.platform === "windows") {
    return (
      <div className="rein-wc rein-wc--windows" role="group" aria-label="窗口控件（Windows）">
        <button className="rein-wc-win" aria-label="最小化" title="最小化">
          <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
            <path d="M0 5h10" />
          </svg>
        </button>
        <button className="rein-wc-win" aria-label="最大化" title="最大化">
          <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
            <rect x=".5" y=".5" width="9" height="9" rx="1" />
          </svg>
        </button>
        <button className="rein-wc-win rein-wc-win--close" aria-label="关闭" title="关闭">
          <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
            <path d="M0 0l10 10M10 0L0 10" />
          </svg>
        </button>
      </div>
    );
  }
  return (
    <div className="rein-wc rein-wc--gnome" role="group" aria-label="窗口控件（Linux）">
      <button className="rein-wc-gnome" aria-label="最小化" title="最小化">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
          <path d="M2.5 6h7" />
        </svg>
      </button>
      <button className="rein-wc-gnome" aria-label="最大化" title="最大化">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
          <rect x="2.5" y="2.5" width="7" height="7" rx="1" />
        </svg>
      </button>
      <button className="rein-wc-gnome rein-wc-gnome--close" aria-label="关闭" title="关闭">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
          <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
        </svg>
      </button>
    </div>
  );
}
