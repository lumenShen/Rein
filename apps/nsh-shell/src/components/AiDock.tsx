// NSH 绑定待 M0 验证后接入。
// 本文件只渲染常驻 AI 输入区：不 import 任何 NSH 模块，不建立连接、不订阅流、不做重试或去重。
// 输入框节点常驻不重建，因此「点一下就切到 AI 会话并聚焦」不会因页面重绘丢焦点。

import { Icon } from "./Icon";
import { ICONS } from "../icons";
import type { AiDockView } from "../view";

export interface AiDockProps {
  readonly view: AiDockView;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onFocus: () => void;
  readonly onStop: () => void;
}

/**
 * 常驻输入：停在窗口底部，AI 页时就是会话输入框，其余视图点一下跳进会话。
 * AI 插件四态不满足时整条隐藏（由 view.enabled 决定）。
 */
export function AiDock(props: AiDockProps) {
  const { view } = props;
  return (
    <div className="rein-aidock" hidden={!view.enabled}>
      <div className="rein-streambar" hidden={!view.streaming}>
        <span>{view.streamLabel ?? "正在生成…"}</span>
        <button type="button" className="rein-btn" onClick={props.onStop}>
          停止
        </button>
      </div>
      <form
        className="rein-composer"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSubmit();
        }}
      >
        <span className="rein-composer__lead" aria-hidden="true">
          <Icon path={ICONS.spark} />
        </span>
        <input
          value={view.value}
          placeholder={view.placeholder}
          aria-label="给 AI 发消息"
          onChange={(event) => props.onChange(event.target.value)}
          onFocus={props.onFocus}
        />
        <button
          type="submit"
          className="rein-btn"
          data-variant="primary"
          aria-label="发送"
          title="发送"
          disabled={view.streaming}
        >
          <Icon path={ICONS.send} />
        </button>
      </form>
    </div>
  );
}
