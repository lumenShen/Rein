// AI 会话页：单一超长会话流（微信 / Telegram 式）。输入框由壳的常驻输入区提供。
// 本文件只渲染宿主提供的会话视图模型：不建立连接、不订阅流、不做重试、去重或增量合帧。

import { List, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import type { ApprovalRequestView, MemoriesResponse } from "../host/http";
import type { AiSettingsTab } from "./AiSettingsPage";
import { glass } from "../lib/glassRuntime";
import { focusRing, METRICS, inputThemeColors, palette } from "../theme";

/**
 * 消息作者。
 *
 * `system` 也保留：服务端会下发系统提示（例如"这条回复被中断"），把它降级成
 * `user` 会让用户以为那句话是自己说的。
 */
export type AiMessageRole = "user" | "assistant" | "system";

/**
 * 消息里的一段内容。与线上 `MessagePartDto` 一一对应，但**只保留渲染需要的字段**：
 * 页面不该知道 `grant_id`、`args_digest` 这些协议细节。
 *
 * 未知 `kind` 在转换阶段就被丢掉，不会走到这里——宁可少显示一段，
 * 也不要把"工具调用"当正文念给用户。
 */
export type AiPart =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "step";
      readonly title: string;
      readonly tool: string;
      readonly status: "running" | "completed" | "failed";
    }
  | {
      readonly kind: "approval";
      readonly name: string;
      readonly risk: "read_only" | "writes_own_data" | "destructive";
      readonly state: "pending" | "granted" | "denied" | "expired";
    }
  | { readonly kind: "card"; readonly title: string; readonly body: string; readonly route?: string }
  | { readonly kind: "attachment"; readonly name: string; readonly size: number };

export interface AiMessageView {
  readonly id: string;
  readonly role: AiMessageRole;
  /** 纯文本投影。`parts` 存在时以它为准——两者是同一份内容的不同粒度。 */
  readonly text: string;
  /** 结构化内容；为空表示"这条消息只有一句话"。 */
  readonly parts?: readonly AiPart[];
  readonly timeLabel: string;
  /** 日期分隔文案（如「今天」「昨天」「12月2日 周二」）；相邻消息不同才插入分隔 */
  readonly dayLabel?: string;
  readonly streaming?: boolean;
  readonly stopped?: boolean;
  /** 跳回原文时的高亮态 */
  readonly highlighted?: boolean;
}

/** 会话切换条上的一项。 */
export interface AiConversationChip {
  readonly id: string;
  readonly title: string;
  readonly active: boolean;
}

export interface AiPageProps {
  readonly messages: readonly AiMessageView[];
  /**
   * 最近的几个会话。壳没有独立的会话侧栏，所以用顶部一行 chips 提供切换入口——
   * 比新开一栏的改动小，也不占窄屏的宽度。
   */
  readonly conversations?: readonly AiConversationChip[];
  readonly onSelectConversation?: (conversationId: string) => void;
  /** AI 插件四态不满足时展示的说明；此时不渲染消息 */
  readonly disabledHint?: string;
  readonly emptyHint?: string;
  /** AI 记住的东西。`undefined` 表示还没拿到（不渲染入口）。 */
  readonly memories?: MemoriesResponse;
  readonly memoryOpen?: boolean;
  readonly memoryBusy?: boolean;
  readonly memoryNotice?: string | null;
  readonly onToggleMemory?: () => void;
  readonly onCreateMemory?: (content: string) => Promise<boolean>;
  readonly onDeleteMemory?: (memoryId: string) => void;
  readonly onRunReflect?: (force: boolean) => void;
  readonly reflectBusy?: boolean;
  /** 打开 AI 控制中心并定位到指定分区。 */
  readonly onOpenAiSettings?: (tab: AiSettingsTab) => void;
  /** 当前等着用户点头的步骤。`null` 表示没有待办。 */
  readonly approval?: ApprovalRequestView | null;
  /** 正在确认"以后都不用问"（显示警告弹窗）。 */
  readonly approvalConfirming?: boolean;
  /** 正在提交决定，按钮置灰。 */
  readonly approvalBusy?: boolean;
  readonly onApproval?: (decision: "once" | "always" | "deny") => void;
  readonly onCancelApprovalConfirm?: () => void;
  /** 窄窗口：气泡换玻璃材质、圆角 20 */
  readonly narrow?: boolean;
}

/** 同侧连续消息收平内侧圆角形成一组；换人或换天才出现尾巴。 */
function hasTail(messages: readonly AiMessageView[], index: number): boolean {
  const next = messages[index + 1];
  if (!next) return true;
  return next.role !== messages[index].role || next.dayLabel !== messages[index].dayLabel;
}

/**
 * 一段内容的渲染器（注册表按 `kind` 分派）。
 *
 * 为什么用 if/else 而不是查表：NSH 的组件是函数，查表拿不到稳定的组件身份，
 * 反而会让每次渲染都重建子树。五种 kind 用分支判断最直观，加新 kind 也只多一支。
 */
function PartView(props: {
  readonly part: AiPart;
  readonly user: boolean;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const part = () => props.part;
  const user = () => props.user;
  const narrow = () => props.narrow;

  // 步骤行的状态点：跑着/完成/失败各有颜色。用户看不懂"工具名"，所以主文案是
  // `title`（"查看今天的日程"），工具名只在第二行做技术溯源。
  const stepTone = () => {
    const status = (part() as { status: string }).status;
    if (status === "completed") return c().success;
    if (status === "failed") return c().danger;
    return c().warning;
  };
  const approvalTone = () => {
    const state = (part() as { state: string }).state;
    if (state === "granted") return c().success;
    if (state === "denied") return c().danger;
    if (state === "expired") return c().label3;
    return c().accent;
  };
  const approvalLabel = () => {
    const state = (part() as { state: string }).state;
    if (state === "granted") return "已允许";
    if (state === "denied") return "已拒绝";
    if (state === "expired") return "已过期";
    return "需要你确认";
  };

  return (
    <View class="flex-col">
      <If when={part().kind === "text"}>
        <Text
          style={{
            color: user() ? c().accentContrast : c().label1,
            fontSize: narrow() ? 14 : 13,
            lineHeight: narrow() ? 21 : 20,
          }}
        >
          {(part() as { text: string }).text}
        </Text>
      </If>

      <If when={part().kind === "step"}>
        <View class="flex-row items-center" style={{ gap: 7 }}>
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: stepTone(),
            }}
          />
          <Text style={{ color: c().label2, fontSize: narrow() ? 13 : 12 }}>
            {(part() as { title: string; tool: string }).title ||
              (part() as { title: string; tool: string }).tool}
          </Text>
          <Text style={{ color: c().label3, fontSize: 10 }}>
            {(part() as { tool: string }).tool}
          </Text>
        </View>
      </If>

      <If when={part().kind === "approval"}>
        <View
          class="flex-col"
          style={{
            gap: 2,
            paddingLeft: 9,
            borderLeftWidth: 2,
            borderLeftColor: approvalTone(),
          }}
        >
          <Text style={{ color: approvalTone(), fontSize: 11 }}>{approvalLabel()}</Text>
          <Text style={{ color: c().label1, fontSize: narrow() ? 13 : 12 }}>
            {(part() as { name: string }).name}
          </Text>
        </View>
      </If>

      <If when={part().kind === "card"}>
        <View
          class="flex-col"
          style={{
            gap: 3,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 10,
            backgroundColor: user() ? undefined : c().fill2,
          }}
        >
          <Text style={{ color: c().label1, fontSize: narrow() ? 13 : 12 }}>
            {(part() as { title: string }).title}
          </Text>
          <Text style={{ color: c().label2, fontSize: narrow() ? 12 : 11 }}>
            {(part() as { body: string }).body}
          </Text>
        </View>
      </If>

      <If when={part().kind === "attachment"}>
        <View class="flex-row items-center" style={{ gap: 6 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>📎</Text>
          <Text style={{ color: c().label1, fontSize: narrow() ? 13 : 12 }}>
            {(part() as { name: string }).name}
          </Text>
        </View>
      </If>
    </View>
  );
}

/**
 * 审批卡：AI 想动你的数据，先问一句。
 *
 * # 三个按钮的位置是刻意的
 *
 * 「同意这一次」在最左、最常用；「以后都不用问」在中间并且**要先过一层确认**——
 * 它是账号级、覆盖这个工具的**任何参数**，误点一次的代价很大；「拒绝」在最右。
 *
 * 没有做成"只在日志里记一笔"的静默模式：用户有权在每一步之前知道 AI 要做什么。
 */
function ApprovalCard(props: {
  readonly request: ApprovalRequestView;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly onDecide: (decision: "once" | "always" | "deny") => void;
  readonly onCancelConfirm: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const request = () => props.request;
  const riskLabel = () => {
    if (request().risk === "destructive") return "不可撤销";
    if (request().risk === "writes_own_data") return "会修改你的数据";
    return "只读";
  };
  const pill = (label: string, tone: string, onPress: () => void) => (
    <View hitSlop={7} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: props.busy }}
      disabled={props.busy}
      onPress={props.busy ? undefined : onPress}
      class="items-center justify-center"
      style={{
        height: 30,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: 15,
        backgroundColor: c().fill3,
        opacity: props.busy ? 0.5 : 1,
      }}
    >
      <Text style={{ color: tone, fontSize: 12 }}>{label}</Text>
    </View>
  );

  return (
    <View
      class="flex-col"
      style={{
        marginLeft: 12,
        marginRight: 12,
        marginTop: 8,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 10,
        paddingBottom: 10,
        gap: 8,
        borderRadius: 14,
        backgroundColor: c().fill2,
        borderWidth: 1,
        borderColor: c().warning,
      }}
    >
      <If
        when={props.confirming}
        else={
          <View class="flex-col" style={{ gap: 8 }}>
            <Text style={{ color: c().warningText, fontSize: 11 }}>
              {props.busy ? "正在提交…" : "需要你同意"}
            </Text>
            <Text style={{ color: c().label1, fontSize: 13 }}>{request().title}</Text>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              {`${request().tool} · ${riskLabel()}`}
            </Text>
            <View class="flex-row" style={{ gap: 8, marginTop: 2 }}>
              {pill("同意这一次", c().accentText, () => props.onDecide("once"))}
              {pill("以后都不用问", c().label2, () => props.onDecide("always"))}
              {pill("拒绝", c().dangerText, () => props.onDecide("deny"))}
            </View>
          </View>
        }
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().warningText, fontSize: 12 }}>以后都不用问？</Text>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            {`「${request().tool}」以后做任何事都不再询问你——包括参数完全不同的时候。这个决定只作用于你的账号，可以随时在设置里撤销。`}
          </Text>
          <View class="flex-row" style={{ gap: 8, marginTop: 2 }}>
            {pill("我确定", c().warningText, () => props.onDecide("always"))}
            {pill("再想想", c().label2, () => props.onCancelConfirm())}
          </View>
        </View>
      </If>
    </View>
  );
}

/**
 * 「记忆」入口徽章：`🧠 12`。
 *
 * 为什么它必须常驻：记忆系统最容易失去信任的地方不是检索不准，而是
 * **用户不知道它记了什么**。把入口放在模型徽章旁边，用户随时能点开看一眼、删掉一条。
 */
function MemoryBadge(props: {
  readonly count: number;
  readonly open: boolean;
  readonly corrupt: number;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  const tone = () => (props.corrupt > 0 ? c().warning : c().label2);
  return (
    <View hitSlop={10} focusVisibleStyle={focusRing()}
      role="button"
      onPress={props.onPress}
      class="flex-row items-center"
      style={{
        gap: 5,
        height: 24,
        paddingLeft: 9,
        paddingRight: 9,
        borderRadius: 12,
        backgroundColor: c().fill2,
      }}
    >
      <Text style={{ color: tone(), fontSize: 11 }}>
        {`🧠 记忆 ${props.count}`}
      </Text>
      <If when={props.corrupt > 0}>
        <Text style={{ color: c().warningText, fontSize: 10 }}>
          {`· ${props.corrupt} 条读不出来`}
        </Text>
      </If>
      <Text style={{ color: c().label3, fontSize: 10 }}>{props.open ? "收起" : "查看"}</Text>
    </View>
  );
}

/**
 * 记忆面板：看得见、删得掉。
 *
 * 每条都标来源（`user_explicit` = 你自己说的；`model_candidate` = reflect 总结的）。
 * 这个区分很重要：用户有权知道某句话是"他说的"还是"AI 归纳的"。
 */
function MemoryPanel(props: {
  readonly view: MemoriesResponse;
  readonly busy: boolean;
  readonly reflectBusy: boolean;
  readonly notice: string | null;
  readonly onCreate?: (content: string) => Promise<boolean>;
  readonly onDelete: (memoryId: string) => void;
  readonly onRunReflect?: (force: boolean) => void;
  readonly onManage?: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const quickInput = signal("");
  const label = (source: string) => {
    if (source === "user_explicit") return "你指定的";
    if (source === "imported") return "导入的";
    return "AI 总结的";
  };
  const submitQuick = async () => {
    const content = quickInput().trim();
    if (!content || props.busy || !props.onCreate) return;
    const ok = await props.onCreate(content);
    if (ok) quickInput.set("");
  };
  return (
    <View
      class="flex-col"
      style={{
        marginLeft: 12,
        marginRight: 12,
        marginTop: 6,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 10,
        paddingBottom: 10,
        gap: 8,
        borderRadius: 12,
        backgroundColor: c().fill2,
      }}
    >
      <If when={props.onCreate !== undefined}>
        <View class="flex-row items-center" style={{ gap: 6 }}>
          <Input
            class="flex-1"
            value={quickInput()}
            placeholder="手动记一条偏好或事实…"
            accessibilityLabel="快速添加记忆"
            style={{
              height: 28,
              paddingLeft: 9,
              paddingRight: 9,
              borderRadius: 8,
              backgroundColor: c().fill3,
              ...inputThemeColors("solid", props.narrow),
              fontSize: 11,
            }}
            onChange={({ value }) => quickInput.set(value)}
          />
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            disabled={props.busy || quickInput().trim().length === 0}
            onPress={() => void submitQuick()}
            class="items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 10,
              paddingRight: 10,
              borderRadius: 8,
              backgroundColor: c().accent,
              opacity: props.busy || quickInput().trim().length === 0 ? 0.5 : 1,
            }}
          >
            <Text style={{ color: c().accentContrast, fontSize: 11, fontWeight: 600 }}>记住</Text>
          </View>
        </View>
      </If>

      <If
        when={props.view.memories.length > 0}
        else={
          <Text style={{ color: c().label3, fontSize: 11 }}>
            它还没记住任何事。聊几句之后每晚会自动总结，也可以直接在上方记一条。
          </Text>
        }
      >
        <View class="flex-col" style={{ gap: 4 }}>
          {props.view.memories.map((entry) => (
            <View class="flex-row items-start" style={{ gap: 8 }}>
              <View class="flex-col" style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: c().label1, fontSize: 12 }}>{entry.content}</Text>
                <Text style={{ color: c().label3, fontSize: 9 }}>
                  {`${label(entry.source)} · 置信度 ${Math.round(entry.confidence * 100)}%`}
                </Text>
              </View>
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="删除这条记忆"
                hitSlop={12}
                onPress={() => props.onDelete(entry.memory_id)}
                class="items-center justify-center"
                style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: c().fill3 }}
              >
                <Text style={{ color: c().label3, fontSize: 13 }}>×</Text>
              </View>
            </View>
          ))}
        </View>
      </If>

      <If when={props.notice !== null}>
        <Text style={{ color: c().warningText, fontSize: 10 }}>{props.notice ?? ""}</Text>
      </If>

      <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: c().label3, fontSize: 9, flex: 1 }}>{props.view.config_path}</Text>
        <View class="flex-row items-center" style={{ gap: 6 }}>
          <If when={props.onRunReflect !== undefined}>
            <View hitSlop={11} focusVisibleStyle={focusRing()}
              role="button"
              disabled={props.reflectBusy}
              onPress={() => props.onRunReflect?.(false)}
              class="items-center justify-center"
              style={{
                height: 22,
                paddingLeft: 9,
                paddingRight: 9,
                borderRadius: 11,
                backgroundColor: c().fill3,
                opacity: props.reflectBusy ? 0.5 : 1,
              }}
            >
              <Text style={{ color: c().accentText, fontSize: 10 }}>
                {props.reflectBusy ? "总结中…" : "总结今天"}
              </Text>
            </View>
          </If>
          <If when={props.onManage !== undefined}>
            <View hitSlop={11} focusVisibleStyle={focusRing()}
              role="button"
              onPress={() => props.onManage?.()}
              class="items-center justify-center"
              style={{
                height: 22,
                paddingLeft: 9,
                paddingRight: 9,
                borderRadius: 11,
                backgroundColor: c().fill3,
              }}
            >
              <Text style={{ color: c().label2, fontSize: 10 }}>管理全部</Text>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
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

  // 有 parts 就按结构渲染；没有就退回纯文本——老消息、服务端还没提交的流式消息
  // 都只有 `text`，这条退路保证它们不会变成空白气泡。
  const hasParts = () => (message().parts?.length ?? 0) > 0;
  const plainTextFallback = () => (
    <Text style={{ color: user() ? c().accentContrast : c().label1, fontSize: narrow() ? 14 : 13 }}>
      {message().text}
    </Text>
  );
  const partViews = () =>
    (message().parts ?? []).map((part, index) => (
      // NSH 组件不接受 `key`（它是保留模式渲染，不是虚拟 DOM 差量），这里用闭包传参。
      <PartView part={part} user={user()} narrow={narrow()} />
    ));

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
        // 窄屏的助手气泡是玻璃材质：低档位时它是实色，不会留下一层「没模糊的灰」。
        ...(narrow() && !user()
          ? glass("panel")
          : { backgroundColor: user() ? (narrow() ? c().iosAccent : c().accent) : c().fill3 }),
        boxShadow: message().highlighted
          ? `0 0 0 3px ${c().accent}`
          : user()
            ? undefined
            : narrow()
              ? c().hairlineShadow
              : `0 0 0 0.5px ${c().separator}`,
      }}
    >
      <If when={hasParts()} else={plainTextFallback()}>
        <View class="flex-col" style={{ gap: narrow() ? 6 : 5 }}>
          {partViews()}
        </View>
      </If>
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
          style={{
            width: "100%",
            maxWidth: 760,
            alignSelf: "center",
            // 窄屏顶部让出悬浮工具栏那一行（上内边距 8 + 圆键 48 + 4）：列表滚到
            // 开头时第一条消息不会被玻璃圆键盖住。状态栏那一条由壳统一让出。
            paddingTop: narrow() ? METRICS.narrowHeadH : 0,
          }}
        >
          <If when={props.memories !== undefined}>
            <View
              class="flex-row items-center"
              style={{
                gap: 6,
                flexWrap: "wrap",
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 8,
              }}
            >
              <MemoryBadge
                count={props.memories?.memories.length ?? 0}
                open={props.memoryOpen === true}
                corrupt={props.memories?.corrupt_lines ?? 0}
                onPress={() => props.onToggleMemory?.()}
              />
            </View>
          </If>
          <If when={props.memoryOpen === true && props.memories !== undefined}>
            <MemoryPanel
              view={props.memories!}
              busy={props.memoryBusy === true}
              reflectBusy={props.reflectBusy === true}
              notice={props.memoryNotice ?? null}
              onCreate={props.onCreateMemory}
              onDelete={(memoryId) => props.onDeleteMemory?.(memoryId)}
              onRunReflect={props.onRunReflect}
              onManage={
                props.onOpenAiSettings ? () => props.onOpenAiSettings?.("memory") : undefined
              }
              narrow={narrow()}
            />
          </If>

          <If when={(props.conversations?.length ?? 0) > 0}>
            <View
              class="flex-row"
              style={{
                gap: 8,
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 10,
                paddingBottom: 6,
              }}
            >
              {props.conversations?.map((chip) => (
                <View hitSlop={9} focusVisibleStyle={focusRing()}
                  role="button"
                  onPress={() => props.onSelectConversation?.(chip.id)}
                  class="items-center justify-center"
                  style={{
                    height: 26,
                    paddingLeft: 10,
                    paddingRight: 10,
                    borderRadius: 999,
                    backgroundColor: chip.active ? c().fill3 : "transparent",
                    borderWidth: 1,
                    borderColor: c().fill3,
                  }}
                >
                  <Text
                    style={{
                      color: chip.active ? c().label1 : c().label2,
                      fontSize: 12,
                    }}
                  >
                    {chip.title}
                  </Text>
                </View>
              ))}
            </View>
          </If>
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
              // 键盘弹出时会话区视口变矮（壳按键盘高度缩让位），
              // 贴着底部时让列表继续贴底，别把最后几条留在视口外。
              maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}
              contentStyle={{
                gap: 2,
                paddingLeft: 2,
                paddingRight: 2,
                paddingBottom: 12,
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

          <If when={props.approval}>
            <ApprovalCard
              request={props.approval!}
              busy={props.approvalBusy === true}
              confirming={props.approvalConfirming === true}
              onDecide={(decision) => props.onApproval?.(decision)}
              onCancelConfirm={() => props.onCancelApprovalConfirm?.()}
              narrow={narrow()}
            />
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
