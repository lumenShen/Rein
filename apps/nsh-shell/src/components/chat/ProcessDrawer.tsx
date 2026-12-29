// 对话过程检查工作表（1:1 复刻 AI-Bulter `features/chat/process_drawer.tsx`）：
//
// - 顶部：图标 + 「查看过程」+ 当前轮次（第 N 轮 · 用户提示片段）+ 处理中徽标 + 关闭键；
// - 多轮次时显示横向轮次切换条（第 N 轮，流式轮带脉冲点）；
// - 列表沿用摘要行结构：行为图标 + 文本 + 状态点 + 展开箭头；点击展开：
//   行为/状态标签、思考原文、输出正文（Markdown）、工具调用意图 / 参数 / 结果；
// - 桌面端右侧/居中悬浮卡片、窄屏底部工作表（统一走 FloatingSheet）。

import { Scroll, Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import { MarkdownContent } from "./MarkdownContent";
import { focusRing, palette } from "../../theme";
import { IosBadge, IosEmptyState, type Ios27BadgeTone } from "../../ui/controls";
import { resolveSummaryIcon } from "../../lib/processItems";
import type {
  ProcessRoundArchive,
  ProcessToolStatus,
  SummaryItem,
} from "../../lib/aiChatTypes";

export interface ProcessDrawerProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly rounds: readonly ProcessRoundArchive[];
  readonly activeRoundId: string | null;
  readonly onSelectRound?: (roundId: string) => void;
  readonly onClose: () => void;
  readonly testID?: string;
}

const TOOL_STATUS_LABEL: Readonly<Record<ProcessToolStatus, string>> = {
  running: "执行中",
  awaiting_approval: "等待确认",
  success: "已完成",
  failed: "失败",
  canceled: "已取消",
  killed: "已终止",
};

function statusBadgeTone(status: ProcessToolStatus): Ios27BadgeTone {
  if (status === "failed" || status === "killed") return "danger";
  if (status === "running" || status === "awaiting_approval") return "accent";
  return "neutral";
}

function formatJson(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function DetailSection(props: { readonly label: string; readonly children: JSX.Element }) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 4 }}>
      <Text style={{ color: c().label3, fontSize: 11, fontWeight: "500" }}>
        {props.label}
      </Text>
      {props.children}
    </View>
  );
}

function ProcessItemDetailView(props: { readonly item: SummaryItem }): JSX.Element {
  const c = () => palette();
  const item = () => props.item;
  const detail = () => item().detail;
  const tool = () => detail()?.toolCalling;

  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
        <IosBadge label={item().behavior} tone="neutral" variant="soft" size="micro" />
        <If when={tool()?.status !== undefined}>
          <IosBadge
            label={TOOL_STATUS_LABEL[tool()!.status!]}
            tone={statusBadgeTone(tool()!.status!)}
            variant="soft"
            size="micro"
          />
        </If>
        <If when={Boolean(tool()?.name) && tool()?.name !== "assistant_text"}>
          <Text class="truncate" style={{ color: c().label3, fontSize: 11 }}>
            {tool()?.name ?? ""}
          </Text>
        </If>
      </View>

      <If when={(detail()?.thinking ?? "").trim().length > 0}>
        <DetailSection label="思考过程">
          <View
            style={{
              borderRadius: 12,
              backgroundColor: c().fill2,
              padding: 10,
            }}
          >
            <MarkdownContent
              content={detail()?.thinking ?? ""}
              style={{ fontSize: 13, lineHeight: 20, color: c().label2 }}
            />
          </View>
        </DetailSection>
      </If>

      <If when={(detail()?.mainContent ?? "").trim().length > 0}>
        <DetailSection label="输出正文">
          <View
            style={{
              borderRadius: 12,
              backgroundColor: c().fill2,
              padding: 10,
            }}
          >
            <MarkdownContent
              content={detail()?.mainContent ?? ""}
              style={{ fontSize: 13, lineHeight: 20 }}
            />
          </View>
        </DetailSection>
      </If>

      <If when={tool() !== undefined}>
        <If when={Boolean(tool()?.intent)}>
          <DetailSection label="调用意图">
            <Text style={{ color: c().label1, fontSize: 12.5, lineHeight: 19 }}>
              {tool()?.intent ?? ""}
            </Text>
          </DetailSection>
        </If>
        <If when={tool()?.args !== undefined && tool()?.args !== null}>
          <DetailSection label="调用参数">
            <View
              style={{
                borderRadius: 12,
                backgroundColor: c().fill2,
                padding: 10,
                maxHeight: 190,
              }}
            >
              <Scroll scrollbar>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 11.5,
                    lineHeight: 17,
                    fontFamily: "monospace",
                  }}
                >
                  {formatJson(tool()?.args)}
                </Text>
              </Scroll>
            </View>
          </DetailSection>
        </If>
        <If when={tool()?.result !== undefined && tool()?.result !== null}>
          <DetailSection label="调用结果">
            <View
              style={{
                borderRadius: 12,
                backgroundColor: c().fill2,
                padding: 10,
                maxHeight: 190,
              }}
            >
              <Scroll scrollbar>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 11.5,
                    lineHeight: 17,
                    fontFamily: "monospace",
                  }}
                >
                  {formatJson(tool()?.result)}
                </Text>
              </Scroll>
            </View>
          </DetailSection>
        </If>
        <If when={Boolean(tool()?.errorMessage)}>
          <DetailSection label="错误">
            <Text style={{ color: c().dangerText, fontSize: 12.5, lineHeight: 19 }}>
              {tool()?.errorMessage ?? ""}
            </Text>
          </DetailSection>
        </If>
      </If>
    </View>
  );
}

function ProcessSummaryRow(props: {
  readonly item: SummaryItem;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): JSX.Element {
  const c = () => palette();
  const item = () => props.item;
  const tool = () => item().detail?.toolCalling;
  const hasDetail = () =>
    Boolean(
      (item().detail?.thinking ?? "").trim() ||
        (item().detail?.mainContent ?? "").trim() ||
        item().detail?.toolCalling,
    );
  const status = () => tool()?.status;

  return (
    <View
      style={{
        borderRadius: 12,
        backgroundColor: c().fill2,
        overflow: "hidden",
      }}
    >
      <View
        role="button"
        accessibilityLabel={item().text}
        accessibilityState={{ expanded: props.expanded, disabled: !hasDetail() }}
        disabled={!hasDetail()}
        tooltip={hasDetail() ? (props.expanded ? "收起详情" : "展开详情") : undefined}
        onPress={() => {
          if (hasDetail()) props.onToggle();
        }}
        class="flex-row items-center"
        style={{
          minHeight: 40,
          gap: 8,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 8,
          paddingBottom: 8,
        }}
        hoverStyle={hasDetail() ? { backgroundColor: c().fill3 } : undefined}
        focusVisibleStyle={focusRing()}
      >
        <View class="items-center justify-center" style={{ width: 20, height: 20, flexShrink: 0 }}>
          <Icon name={resolveSummaryIcon(item().behavior, item().icon)} size={14} color={c().label2} />
        </View>
        <Text class="truncate" style={{ color: c().label1, fontSize: 13.5, flex: 1, minWidth: 0 }}>
          {item().text}
        </Text>

        <If when={status() === "running" || status() === "awaiting_approval"}>
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: c().accent,
              opacity: 0.6,
              animationName: "pulse",
              animationDuration: 1200,
              animationIterationCount: "infinite",
            }}
          />
        </If>
        <If when={status() === "failed" || status() === "killed"}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c().danger }} />
        </If>

        <If when={hasDetail()}>
          <View style={{ transform: props.expanded ? [{ rotate: "90deg" }] : [], flexShrink: 0 }}>
            <Icon name="chevR" size={14} color={c().label3} />
          </View>
        </If>
      </View>

      <If when={hasDetail() && props.expanded}>
        <View
          style={{
            borderTopWidth: 0.5,
            borderTopColor: c().separator,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 10,
            paddingBottom: 10,
          }}
        >
          <ProcessItemDetailView item={item()} />
        </View>
      </If>
    </View>
  );
}

export function ProcessDrawer(props: ProcessDrawerProps): JSX.Element {
  const c = () => palette();
  const expandedIds = signal<Readonly<Record<string, boolean>>>({});

  effect(() => {
    if (!props.open) expandedIds.set({});
  });

  const currentRound = () => {
    const rounds = props.rounds;
    if (rounds.length === 0) return null;
    return (
      rounds.find((round) => round.roundId === props.activeRoundId) ??
      rounds[rounds.length - 1] ??
      null
    );
  };

  const subtitle = () => {
    const round = currentRound();
    if (!round) return "";
    return round.userPrompt
      ? `第 ${round.roundIndex} 轮 · ${round.userPrompt}`
      : `第 ${round.roundIndex} 轮`;
  };

  const toggle = (id: string) => {
    expandedIds.update((current) => ({ ...current, [id]: !current[id] }));
  };

  return (
    <FloatingSheet
      open={props.open}
      narrow={props.narrow}
      title="查看过程"
      subtitle={subtitle()}
      desktopMaxWidth={460}
      testID={props.testID ?? "process-drawer"}
      onClose={props.onClose}
    >
      <View class="flex-col" style={{ minHeight: 0, flexGrow: 1, flexShrink: 1 }}>
        <If when={props.rounds.length > 1}>
          <Scroll horizontal scrollbar={false}>
            <View
              class="flex-row items-center"
              style={{
                gap: 6,
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: 6,
                paddingBottom: 8,
              }}
            >
              <Each of={props.rounds}>
                {(round: () => ProcessRoundArchive) => {
                  const selected = () =>
                    round().roundId === (currentRound()?.roundId ?? null);
                  return (
                    <View
                      role="button"
                      accessibilityLabel={`第 ${round().roundIndex} 轮`}
                      accessibilityState={{ selected: selected() }}
                      tooltip={round().userPrompt || `第 ${round().roundIndex} 轮`}
                      onPress={() => props.onSelectRound?.(round().roundId)}
                      class="flex-row items-center"
                      style={{
                        flexShrink: 0,
                        height: 28,
                        gap: 5,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: 14,
                        backgroundColor: selected() ? c().accentSoft : c().fill2,
                      }}
                      hoverStyle={{ backgroundColor: selected() ? c().accentSoft : c().fill3 }}
                      focusVisibleStyle={focusRing()}
                    >
                      <Text
                        style={{
                          color: selected() ? c().accentText : c().label2,
                          fontSize: 12,
                          fontWeight: "500",
                        }}
                      >
                        {`第 ${round().roundIndex} 轮`}
                      </Text>
                      <If when={round().isStreaming}>
                        <View
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: c().accent,
                            animationName: "pulse",
                            animationDuration: 1200,
                            animationIterationCount: "infinite",
                          }}
                        />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </If>

        <Scroll
          style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}
          contentStyle={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 6,
            paddingBottom: 20,
            gap: 6,
          }}
        >
          <If
            when={currentRound() !== null && (currentRound()?.items.length ?? 0) > 0}
            else={
              <IosEmptyState
                title={
                  currentRound()?.isStreaming === true
                    ? "正在收集本轮处理过程…"
                    : "本轮暂无可展示的过程记录"
                }
                variant="titleOnly"
                density="inline"
                style={{ paddingTop: 44, paddingBottom: 44 }}
              />
            }
          >
            <View class="flex-col" style={{ gap: 6 }}>
              <Each of={currentRound()?.items ?? []}>
                {(item: () => SummaryItem) => (
                  <ProcessSummaryRow
                    item={item()}
                    expanded={expandedIds()[item().id] === true}
                    onToggle={() => toggle(item().id)}
                  />
                )}
              </Each>
            </View>
          </If>
        </Scroll>
      </View>
    </FloatingSheet>
  );
}
