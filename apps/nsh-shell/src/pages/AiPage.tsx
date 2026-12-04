// AI 会话页：单一超长会话流（微信 / Telegram 式）。输入框由壳的常驻输入区提供。
// 本文件只渲染宿主提供的会话视图模型：不建立连接、不订阅流、不做重试、去重或增量合帧。

import { List, Text, View } from "nsh";
import { METRICS, palette } from "../theme";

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
  /** 窄窗口：气泡换玻璃材质、圆角 20 */
  readonly narrow?: boolean;
}

const GLASS_BLUR = "saturate(180%) blur(24px)";

/** 同侧连续消息收平内侧圆角形成一组；换人或换天才出现尾巴。 */
function hasTail(messages: readonly AiMessageView[], index: number): boolean {
  const next = messages[index + 1];
  if (!next) return true;
  return next.role !== messages[index].role || next.dayLabel !== messages[index].dayLabel;
}

function Message(props: {
  readonly message: () => AiMessageView;
  readonly index: () => number;
  readonly narrow: boolean;
  readonly all: readonly AiMessageView[];
}) {
  const c = () => palette();
  const message = () => props.message();
  const narrow = () => props.narrow;
  const user = () => message().role === "user";
  const tail = () => hasTail(props.all, props.index());

  const radius = () => (narrow() ? METRICS.msgRadiusNarrow : METRICS.msgRadius);
  const inner = () => (narrow() ? 6 : 6);

  return (
    <View
      class="flex-col"
      style={{
        alignSelf: user() ? "flex-end" : "flex-start",
        maxWidth: narrow() ? "84%" : METRICS.msgMaxW,
        paddingLeft: narrow() ? 14 : 12,
        paddingRight: narrow() ? 14 : 12,
        paddingTop: narrow() ? 8 : 7,
        paddingBottom: narrow() ? 7 : 6,
        borderTopLeftRadius: radius(),
        borderTopRightRadius: radius(),
        borderBottomLeftRadius: user() ? radius() : tail() ? inner() : radius(),
        borderBottomRightRadius: user() ? (tail() ? inner() : radius()) : radius(),
        backgroundColor: user()
          ? narrow()
            ? c().iosAccent
            : c().accent
          : narrow()
            ? c().glassBg
            : c().fill3,
        boxShadow: message().highlighted
          ? `0 0 0 3px ${c().accent}`
          : user()
            ? undefined
            : narrow()
              ? c().hairlineShadow
              : `0 0 0 0.5px ${c().separator}`,
        backdropFilter: !user() && narrow() ? GLASS_BLUR : undefined,
      }}
    >
      <Text style={{ color: user() ? c().accentContrast : c().label1, fontSize: narrow() ? 14 : 13 }}>
        {message().text}
      </Text>
      <View class="flex-row items-center justify-end" style={{ gap: 2, marginTop: narrow() ? 3 : 2 }}>
        {message().streaming ? (
          <View
            style={{
              width: 6,
              height: 13,
              borderRadius: 1,
              backgroundColor: user() ? c().accentContrast : c().label1,
            }}
          />
        ) : null}
        <Text
          style={{
            fontSize: narrow() ? 10.5 : 10,
            color: message().stopped
              ? c().warning
              : user()
                ? "rgba(255,255,255,0.72)"
                : c().label3,
          }}
        >
          {`${message().timeLabel}${message().stopped ? " · 已停止" : ""}`}
        </Text>
      </View>
    </View>
  );
}

/** AI 会话页。 */
export function AiPage(props: AiPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;

  return (
    <If
      when={props.disabledHint}
      else={
        <View
          class="flex-1"
          style={{ width: "100%", maxWidth: 760, alignSelf: "center" }}
        >
          <If
            when={props.messages.length > 0}
            else={
              <Text
                style={{
                  color: c().label2,
                  fontSize: 12,
                  textAlign: "center",
                  paddingTop: 22,
                  paddingBottom: 22,
                }}
              >
                {props.emptyHint ?? "还没有消息。直接在下面说一句。"}
              </Text>
            }
          >
            <List
              class="flex-1"
              each={props.messages}
              keyExtractor={(message) => message.id}
              estimatedItemSize={80}
              initialScrollAtEnd
              contentStyle={{
                gap: 2,
                paddingLeft: 2,
                paddingRight: 2,
                paddingBottom: narrow() ? 72 : 76,
              }}
            >
              {(message, index) => (
                <View class="flex-col" style={{ width: "100%" }}>
                  {message().dayLabel &&
                  message().dayLabel !== props.messages[index() - 1]?.dayLabel ? (
                    <View
                      class="items-center justify-center"
                      style={{
                        alignSelf: "center",
                        marginTop: 12,
                        marginBottom: 8,
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: narrow() ? 3 : 2,
                        paddingBottom: narrow() ? 3 : 2,
                        borderRadius: 999,
                        backgroundColor: c().fill3,
                      }}
                    >
                      <Text style={{ color: c().label2, fontSize: narrow() ? 12 : 11 }}>
                        {message().dayLabel}
                      </Text>
                    </View>
                  ) : null}
                  <Message
                    message={message}
                    index={index}
                    narrow={narrow()}
                    all={props.messages}
                  />
                </View>
              )}
            </List>
          </If>
        </View>
      }
    >
      <View class="items-center justify-center" style={{ paddingTop: 22, paddingBottom: 22 }}>
        <Text style={{ color: c().label2, fontSize: 12, textAlign: "center" }}>
          {props.disabledHint}
        </Text>
      </View>
    </If>
  );
}
