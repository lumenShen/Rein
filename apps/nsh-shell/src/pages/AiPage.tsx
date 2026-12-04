// NSH 绑定待 M0 验证后接入。
// 本文件只渲染宿主提供的会话视图模型：不 import 任何 NSH 模块，不建立连接、不订阅流、不做重试或去重。

export type AiMessageRole = "user" | "assistant" | "system";

export interface AiMessageView {
  readonly id: string;
  readonly role: AiMessageRole;
  readonly roleLabel: string;
  readonly text: string;
  readonly statusLabel?: string;
}

export interface AiPageProps {
  readonly conversationTitle: string;
  readonly connectionLabel: string;
  readonly runStatusLabel?: string;
  readonly messages: readonly AiMessageView[];
  readonly composerPlaceholder: string;
  readonly streaming: boolean;
  readonly notice?: string;
}

/**
 * AI 会话页占位。conversation 与 run 的游标、快照、增量合帧和终态恢复均由
 * client-core / client-sync 负责；本页只按入参顺序展示消息与运行状态。
 */
export function AiPage(props: AiPageProps) {
  return (
    <section className="rein-page rein-ai" aria-label="AI 会话">
      <header className="rein-page__header">
        <div>
          <h1 className="rein-page__title">{props.conversationTitle}</h1>
          <p className="rein-page__subtitle">{props.connectionLabel}</p>
        </div>
        {props.runStatusLabel ? (
          <p
            className="rein-ai__run-status"
            data-streaming={props.streaming ? "true" : "false"}
            role="status"
          >
            {props.runStatusLabel}
          </p>
        ) : null}
      </header>

      {props.notice ? (
        <p className="rein-page__notice" role="note">
          {props.notice}
        </p>
      ) : null}

      {props.messages.length === 0 ? (
        <p className="rein-page__empty">尚无消息</p>
      ) : (
        <ol className="rein-ai__messages" aria-live={props.streaming ? "polite" : "off"}>
          {props.messages.map((message) => (
            <li
              key={message.id}
              className="rein-ai__message"
              data-role={message.role}
            >
              <span className="rein-ai__role">{message.roleLabel}</span>
              <span className="rein-ai__text">{message.text}</span>
              {message.statusLabel ? (
                <span className="rein-ai__message-status">{message.statusLabel}</span>
              ) : null}
            </li>
          ))}
        </ol>
      )}

      <div className="rein-ai__composer" role="note" aria-label="输入区占位">
        {props.composerPlaceholder}
      </div>
    </section>
  );
}
