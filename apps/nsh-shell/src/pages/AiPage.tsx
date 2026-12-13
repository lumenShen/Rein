// AI 会话页：单一超长会话流（微信 / Telegram 式）。输入框由壳的常驻输入区提供。
// 本文件只渲染宿主提供的会话视图模型：不建立连接、不订阅流、不做重试、去重或增量合帧。

import { List, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import type {
  ApprovalRequestView,
  MemoriesResponse,
  ProvidersResponse,
} from "../host/http";
import type { AiSettingsTab } from "./AiSettingsPage";
import { METRICS, palette } from "../theme";
import { keyboardLift } from "../lib/systemBars";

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

/**
 * 当前生效的模型，供顶部徽章展示。
 *
 * 只放"用户需要一眼看到"的三件事：叫什么、支不支持工具、上下文多大。
 * 详细信息（服务商、密钥尾号、模型清单、配置警告）在展开面板里。
 */
export interface AiModelBadge {
  readonly configured: boolean;
  /** 展示名，未配置时为空。 */
  readonly label: string;
  /** 服务商名（小字）。 */
  readonly providerName: string;
  readonly supportsTools: boolean;
  /** 形如 "1M" / "128K"；服务商没声明时为空。 */
  readonly contextLabel: string;
  /** 被忽略的配置条目数量。>0 时徽章上带一个提醒点。 */
  readonly warningCount: number;
  /** 用户点名要但没找到的模型（服务端已退回默认模型）。 */
  readonly requestedMissing: string | null;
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
  /**
   * 读模型配置失败的原因。
   *
   * 为什么要单独一个字段：之前 `getProviders()` 失败被 `.catch(() => {})` 吞掉，
   * 界面什么都不显示——用户在真机上看到的是"没有徽章"，完全不知道服务端根本没起
   * 或者路由不存在（实测踩到：旧服务端进程占着端口，`/v1/providers` 一直 404）。
   */
  readonly modelError?: string | null;
  /** 当前模型。缺省表示"壳还没拿到服务商信息"，此时不渲染徽章。 */
  readonly model?: AiModelBadge;
  /** 展开模型详情面板。 */
  readonly modelPanelOpen?: boolean;
  readonly onToggleModelPanel?: () => void;
  /** 服务商全量视图。面板据此渲染模型清单与测试按钮。 */
  readonly modelProviders?: ProvidersResponse;
  /** 正在请求（测试/切换）时为真，按钮置灰。 */
  readonly modelBusy?: boolean;
  /** 上一次操作的结果。失败时是**上游原文**，不是"操作失败"。 */
  readonly modelNotice?: { readonly ok: boolean; readonly text: string } | null;
  readonly onSelectModel?: (modelId: string) => void;
  readonly onTestProvider?: (providerId: string) => void;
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
          <Text style={{ color: c().label4, fontSize: 10 }}>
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
 * 顶部模型徽章。
 *
 * 存在的理由（设计文档准则 A「自证」）：用户改了配置之后，最需要的不是再发一条
 * 消息试试，而是**直接看到系统现在用的是谁**。
 *
 * 未配置时不说"出错了"，而是说"还没配"——那是状态，不是错误。
 */
function ModelBadge(props: {
  readonly badge: AiModelBadge;
  readonly open: boolean;
  readonly onPress: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const badge = () => props.badge;
  const dotColor = () => {
    if (!badge().configured) return c().label4;
    if (badge().warningCount > 0 || badge().requestedMissing !== null) return c().warning;
    return c().success;
  };
  return (
    <View
      role="button"
      onPress={props.onPress}
      class="flex-row items-center"
      style={{
        gap: 6,
        height: 24,
        paddingLeft: 9,
        paddingRight: 9,
        borderRadius: 12,
        backgroundColor: c().fill2,
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dotColor() }} />
      <Text style={{ color: c().label1, fontSize: 11 }}>
        {badge().configured ? badge().label : "还没有配置模型 · 点这里看怎么配"}
      </Text>
      <If when={badge().configured && badge().supportsTools}>
        <Text style={{ color: c().label3, fontSize: 10 }}>· 可用工具</Text>
      </If>
      <If when={badge().configured && badge().contextLabel.length > 0}>
        <Text style={{ color: c().label3, fontSize: 10 }}>
          {`· ${badge().contextLabel} 上下文`}
        </Text>
      </If>
      <Text style={{ color: c().label3, fontSize: 10 }}>{props.open ? "收起" : "详情"}</Text>
    </View>
  );
}

/**
 * 模型详情面板（内联展开，不做浮层）。
 *
 * 为什么内联而不做底部抽屉：这一屏已经有模型徽章与消息流，再叠一层浮层会让
 * "我在看什么"变模糊；而这块内容只有几百像素高，展开即可读。
 */
function ModelPanel(props: {
  readonly badge: AiModelBadge;
  readonly view?: ProvidersResponse;
  readonly busy: boolean;
  readonly notice: { readonly ok: boolean; readonly text: string } | null;
  readonly onSelectModel: (modelId: string) => void;
  readonly onTestProvider: (providerId: string) => void;
  readonly onManage?: () => void;
  readonly narrow: boolean;
}) {
  const c = () => palette();
  const badge = () => props.badge;
  const view = () => props.view;
  const activeModelId = () => view()?.active?.model ?? "";

  // 当前生效的服务商对象。
  //
  // 之前直接渲染 `active.provider`，那是**标识**（`opencode`），不是给人看的名字；
  // 用户看到一串小写 slug，会以为是程序内部的东西。名字在 `providers[].name` 里。
  const activeProvider = () => {
    const current = view();
    if (!current) return undefined;
    const id = current.active?.provider;
    return current.providers.find((item) => item.id === id) ?? current.providers[0];
  };
  const noticeColor = () => (props.notice?.ok ? c().success : c().danger);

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
        borderRadius: 12,
        backgroundColor: c().fill2,
      }}
    >
      <If
        when={badge().configured}
        else={
          <View class="flex-col" style={{ gap: 6 }}>
            <Text style={{ color: c().label1, fontSize: 13 }}>还没有配置模型</Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              配置一个 OpenAI 兼容服务商（地址到 /v1、API Key、模型列表）即可启用真实模型与工具调用。
            </Text>
            <If when={props.onManage !== undefined}>
              <View
                role="button"
                onPress={() => props.onManage?.()}
                class="items-center justify-center"
                style={{
                  alignSelf: "flex-start",
                  height: 26,
                  paddingLeft: 12,
                  paddingRight: 12,
                  borderRadius: 13,
                  backgroundColor: c().accent,
                }}
              >
                <Text style={{ color: c().accentContrast, fontSize: 11, fontWeight: 600 }}>
                  去配置模型服务商
                </Text>
              </View>
            </If>
          </View>
        }
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>服务商</Text>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 13 }}>
              {activeProvider()?.name || activeProvider()?.id || badge().providerName}
            </Text>
            <View
              role="button"
              onPress={() => props.onTestProvider(activeProvider()?.id ?? "")}
              class="items-center justify-center"
              style={{
                height: 22,
                paddingLeft: 9,
                paddingRight: 9,
                borderRadius: 11,
                backgroundColor: c().fill3,
                opacity: props.busy ? 0.5 : 1,
              }}
            >
              <Text style={{ color: c().accent, fontSize: 11 }}>
                {props.busy ? "测试中…" : "测试连接"}
              </Text>
            </View>
          </View>
          <Text style={{ color: c().label3, fontSize: 10 }}>
            {activeProvider()?.base_url ?? ""}
          </Text>
          <Text style={{ color: c().label4, fontSize: 10 }}>
            {`密钥 ${activeProvider()?.api_key ?? ""}`}
          </Text>
        </View>

        <If when={props.notice !== null}>
          <Text style={{ color: noticeColor(), fontSize: 11 }}>
            {props.notice?.text ?? ""}
          </Text>
        </If>

        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>可用模型（点一下切换）</Text>
          {(activeProvider()?.models ?? []).map((model) => (
            <View
              role="button"
              onPress={() => props.onSelectModel(model.id)}
              class="flex-row items-center"
              style={{ gap: 6, height: 26 }}
            >
              <Text
                style={{
                  color: model.id === activeModelId() ? c().accent : c().label4,
                  fontSize: 12,
                }}
              >
                {model.id === activeModelId() ? "●" : "○"}
              </Text>
              <Text
                style={{
                  color: model.id === activeModelId() ? c().label1 : c().label2,
                  fontSize: 12,
                }}
              >
                {model.display_name || model.id}
              </Text>
              <If when={model.supports_tools}>
                <Text style={{ color: c().label3, fontSize: 10 }}>· 工具</Text>
              </If>
              <If when={model.max_tokens !== null}>
                <Text style={{ color: c().label4, fontSize: 10 }}>
                  {`· ${formatTokens(model.max_tokens ?? 0)}`}
                </Text>
              </If>
            </View>
          ))}
        </View>
      </If>

      <If when={badge().requestedMissing !== null}>
        <Text style={{ color: c().warning, fontSize: 11 }}>
          {`你指定的模型 ${badge().requestedMissing ?? ""} 不存在，当前退回使用 ${badge().label}`}
        </Text>
      </If>

      <If when={badge().warningCount > 0}>
        <View class="flex-col" style={{ gap: 3 }}>
          <Text style={{ color: c().warning, fontSize: 11 }}>
            {`有 ${badge().warningCount} 条配置被忽略：`}
          </Text>
          {(view()?.warnings ?? []).map((w) => (
            <Text style={{ color: c().label2, fontSize: 10 }}>{`• ${w}`}</Text>
          ))}
        </View>
      </If>

      <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
        <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
          <Text style={{ color: c().label3, fontSize: 11 }}>配置文件</Text>
          <Text style={{ color: c().label4, fontSize: 10 }}>{view()?.config_path ?? ""}</Text>
        </View>
        <If when={props.onManage !== undefined}>
          <View
            role="button"
            onPress={() => props.onManage?.()}
            class="items-center justify-center"
            style={{
              height: 24,
              paddingLeft: 10,
              paddingRight: 10,
              borderRadius: 12,
              backgroundColor: c().fill3,
            }}
          >
            <Text style={{ color: c().accent, fontSize: 11 }}>管理服务商</Text>
          </View>
        </If>
      </View>
    </View>
  );
}

/** 把 token 数写成 "1M" / "128K"，避免详情里出现 1048576 这种数字。 */
function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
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
    <View
      role="button"
      onPress={onPress}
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
            <Text style={{ color: c().warning, fontSize: 11 }}>需要你同意</Text>
            <Text style={{ color: c().label1, fontSize: 13 }}>{request().title}</Text>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              {`${request().tool} · ${riskLabel()}`}
            </Text>
            <View class="flex-row" style={{ gap: 8, marginTop: 2 }}>
              {pill("同意这一次", c().accent, () => props.onDecide("once"))}
              {pill("以后都不用问", c().label2, () => props.onDecide("always"))}
              {pill("拒绝", c().danger, () => props.onDecide("deny"))}
            </View>
          </View>
        }
      >
        <View class="flex-col" style={{ gap: 6 }}>
          <Text style={{ color: c().warning, fontSize: 12 }}>以后都不用问？</Text>
          <Text style={{ color: c().label2, fontSize: 11 }}>
            {`「${request().tool}」以后做任何事都不再询问你——包括参数完全不同的时候。这个决定只作用于你的账号，可以随时在设置里撤销。`}
          </Text>
          <View class="flex-row" style={{ gap: 8, marginTop: 2 }}>
            {pill("我确定", c().warning, () => props.onDecide("always"))}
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
    <View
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
        <Text style={{ color: c().warning, fontSize: 10 }}>
          {`· ${props.corrupt} 条读不出来`}
        </Text>
      </If>
      <Text style={{ color: c().label4, fontSize: 10 }}>{props.open ? "收起" : "查看"}</Text>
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
              color: c().label1,
              fontSize: 11,
            }}
            onChange={({ value }) => quickInput.set(value)}
          />
          <View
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
                <Text style={{ color: c().label4, fontSize: 9 }}>
                  {`${label(entry.source)} · 置信度 ${Math.round(entry.confidence * 100)}%`}
                </Text>
              </View>
              <View
                role="button"
                onPress={() => props.onDelete(entry.memory_id)}
                class="items-center justify-center"
                style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: c().fill3 }}
              >
                <Text style={{ color: c().label3, fontSize: 12 }}>×</Text>
              </View>
            </View>
          ))}
        </View>
      </If>

      <If when={props.notice !== null}>
        <Text style={{ color: c().warning, fontSize: 10 }}>{props.notice ?? ""}</Text>
      </If>

      <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: c().label4, fontSize: 9, flex: 1 }}>{props.view.config_path}</Text>
        <View class="flex-row items-center" style={{ gap: 6 }}>
          <If when={props.onRunReflect !== undefined}>
            <View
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
              <Text style={{ color: c().accent, fontSize: 10 }}>
                {props.reflectBusy ? "总结中…" : "总结今天"}
              </Text>
            </View>
          </If>
          <If when={props.onManage !== undefined}>
            <View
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
            // 键盘是窗口级的，不是这一页的属性：打开时把会话区整体缩掉键盘高度，
            // 视口底边正好落在输入框上沿，最后一条消息才跟得上输入。
            paddingBottom: keyboardLift(),
          }}
        >
          <If when={props.model === undefined && props.modelError}>
            <View
              class="flex-row items-center"
              style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8 }}
            >
              <Text style={{ color: palette().danger, fontSize: 11 }}>
                {`模型信息读取失败：${props.modelError ?? ""}`}
              </Text>
            </View>
          </If>
          <If when={props.model !== undefined || props.memories !== undefined}>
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
              <If when={props.model}>
                <ModelBadge
                  badge={props.model!}
                  open={props.modelPanelOpen === true}
                  onPress={() => props.onToggleModelPanel?.()}
                  narrow={narrow()}
                />
              </If>
              <If when={props.memories !== undefined}>
                <MemoryBadge
                  count={props.memories?.memories.length ?? 0}
                  open={props.memoryOpen === true}
                  corrupt={props.memories?.corrupt_lines ?? 0}
                  onPress={() => props.onToggleMemory?.()}
                />
              </If>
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

          <If when={props.modelPanelOpen === true && props.model}>
            <ModelPanel
              badge={props.model!}
              view={props.modelProviders}
              busy={props.modelBusy === true}
              notice={props.modelNotice ?? null}
              onSelectModel={(id) => props.onSelectModel?.(id)}
              onTestProvider={(id) => props.onTestProvider?.(id)}
              onManage={
                props.onOpenAiSettings ? () => props.onOpenAiSettings?.("providers") : undefined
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
                <View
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
