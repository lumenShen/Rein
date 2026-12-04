// NSH 绑定待 M0 验证后接入。
// 本文件只渲染宿主提供的会话视图模型：不 import 任何 NSH 模块，
// 不建立连接、不订阅流、不做重试、去重或增量合帧。
// AI 只有一条会话：不做会话列表、不做重命名；历史用顶部的搜索定位。

import type { SlotNode } from "../slot";

export type AiMessageRole = "user" | "assistant";

export interface AiMessageView {
  readonly id: string;
  readonly role: AiMessageRole;
  readonly text: string;
  readonly timeLabel: string;
  /** 日期分隔文案（如「今天」「昨天」「12月2日 周二」）；相邻消息不同才插入分隔 */
  readonly dayLabel?: string;
  readonly streaming?: boolean;
  readonly stopped?: boolean;
  /** 跳回原文时的高亮态 */
  readonly highlighted?: boolean;
}

export interface AiPageProps {
  readonly messages: readonly AiMessageView[];
  /** AI 插件四态不满足时展示的说明；此时不渲染消息 */
  readonly disabledHint?: string;
  readonly emptyHint?: string;
}

/** 同侧连续消息收平内侧圆角形成一组；换人或换天才出现尾巴。 */
function hasTail(messages: readonly AiMessageView[], index: number): boolean {
  const next = messages[index + 1];
  if (!next) return true;
  return next.role !== messages[index].role || next.dayLabel !== messages[index].dayLabel;
}

/** AI 会话页：单一超长会话流（微信 / Telegram 式）。输入框由壳的常驻输入区提供。 */
export function AiPage(props: AiPageProps) {
  if (props.disabledHint) {
    return (
      <section className="rein-page" data-page="ai" data-active="true" aria-label="AI">
        <div className="rein-empty">{props.disabledHint}</div>
      </section>
    );
  }
  /* 日期分隔与气泡必须是 .rein-msgs 的直接子节点：包一层 div 会破坏 flex 的左右对齐与间距 */
  const nodes: SlotNode[] = [];
  props.messages.forEach((message, index) => {
    if (message.dayLabel && message.dayLabel !== props.messages[index - 1]?.dayLabel) {
      nodes.push(
        <div className="rein-day" key={`day-${message.id}`}>
          {message.dayLabel}
        </div>,
      );
    }
    nodes.push(
      <div
        className={message.highlighted ? "rein-msg rein-msg--hit" : "rein-msg"}
        key={message.id}
        id={`rein-msg-${message.id}`}
        data-role={message.role}
        data-tail={hasTail(props.messages, index)}
        data-stopped={message.stopped ? "true" : undefined}
      >
        {message.text}
        {message.streaming ? <span className="rein-caret" /> : null}
        <span className="rein-msg__time">
          {message.timeLabel}
          {message.stopped ? " · 已停止" : ""}
        </span>
      </div>,
    );
  });

  return (
    <section className="rein-page" data-page="ai" data-active="true" aria-label="AI">
      <div className="rein-msgs" role="log" aria-label="AI 会话历史">
        {props.messages.length === 0 ? (
          <div className="rein-empty">{props.emptyHint ?? "还没有消息。直接在下面说一句。"}</div>
        ) : (
          nodes
        )}
      </div>
    </section>
  );
}
