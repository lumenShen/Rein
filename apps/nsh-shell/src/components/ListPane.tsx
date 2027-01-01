// 左二栏：当前视图的列表（桌面端 macOS 27 邮箱式侧栏列表；
// 窄窗口 1:1 对照 `Apple iOS 27 UI Kit.sketch` · `Lists / Grouped Table View`：
// 34pt 大标题 + r=26 分组卡片 + 52pt 行 + 0.5px 内缩发丝分隔线）。
// 行数据、徽标与选中态都由宿主投影后传入。

import { Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { Icon } from "./Icon";
import { RubberBandScrollView } from "./RubberBandScrollView.tsx";
import { METRICS, cardOutline, focusRing, palette, sourceColor } from "../theme";
import { IOS27_METRICS, IosBadge, IosEmptyState, IosSearchField, ios27 } from "../ui/ios27";
import { MobileLargeTitle } from "../shell/mobile/MobileNavBar";
import type { ListRowView, ListView } from "../view";
import { measureMotionRect } from "../lib/containerMotionRuntime";
import type { MotionRect } from "../ui/containerMotionTokens";

export interface ListPaneProps {
  readonly view: ListView;
  readonly searchQuery: string;
  /** 窄窗口：iOS 27 Inset Grouped 分组列表（r=26 容器 + 52pt 行 + 内缩发丝线） */
  readonly narrow: boolean;
  readonly onSearchChange: (value: string) => void;
  /** origin = 被点行的矩形（容器遮罩过渡从行起跳）；量不到时为 null。 */
  readonly onRow: (row: ListRowView, origin?: MotionRect | null) => void;
  /** 列表顶部的自定义区块（如健身页的肌肉热力图）。 */
  readonly header?: unknown;
  /** 窄屏大标题（与悬浮顶栏联动收敛）。 */
  readonly largeTitle?: string;
  readonly largeTitleCollapse?: number;
  /** 窄屏滚动偏移回传，驱动大标题收敛。 */
  readonly onScrollY?: (y: number) => void;
  /**
   * 窄屏列表底部的让位高度：底部浮层（Tab Bar / 常驻输入）盖住的高度。
   * 缺省按只算 Tab Bar 的 96，壳有输入区或悬浮行时传实测值，否则最后一行被压住。
   */
  readonly narrowBottomInset?: number;
}

function badgeTone(row: ListRowView, label: string, fallback: string): string {
  const tone = row.badges?.find((badge) => badge.label === label)?.tone;
  if (tone === "danger") return "danger";
  if (tone === "accent") return "accent";
  if (tone === "warn") return "warn";
  return fallback;
}

function ListRow(props: {
  readonly row: () => ListRowView;
  readonly narrow: boolean;
  readonly last?: boolean;
  /**
   * 整份清单里至少有一行带行首标记：那么**每一行**都要空出那个定宽盒子，
   * 保证长列表扫下去标题起排落在同一条竖线上。
   */
  readonly reserveLeading: boolean;
  readonly onPress: (row: ListRowView, origin?: MotionRect | null) => void;
}) {
  const c = () => palette();
  let rowRef: ViewRef | undefined;
  const handlePress = (): void => {
    const current = row();
    const node = rowRef;
    if (node === undefined) {
      props.onPress(current, null);
      return;
    }
    void measureMotionRect(node).then(
      (origin) => props.onPress(current, origin),
      () => props.onPress(current, null),
    );
  };
  const k = () => ios27();
  const row = () => props.row();
  const selected = () => row().selected === true;
  const disabled = () => row().disabled === true;
  const narrow = () => props.narrow;

  const fg = () => (selected() && !narrow() ? c().accentContrast : c().label1);
  const muted = () => (selected() && !narrow() ? c().onAccentMuted : c().label2);

  /** 行首有没有标记：图标 / 连通点 / 来源色点任一即可。 */
  const hasLeading = () => (row().icon || row().dotOn !== undefined || row().swatchSource ? true : null);

  const meta = () =>
    row().meta ? (
      <Text style={{ color: muted(), fontSize: narrow() ? 14 : 11, flexShrink: 0 }}>{row().meta}</Text>
    ) : null;

  return (
    <View
      ref={(node: ViewRef | null) => {
        rowRef = node ?? undefined;
      }}
      role="button"
      accessibilityState={{ selected: selected(), disabled: disabled() }}
      disabled={disabled()}
      onPress={handlePress}
      class={narrow() ? "flex-row items-center" : "flex-row items-start"}
      style={
        narrow()
          ? {
              minHeight: IOS27_METRICS.listRowH,
              gap: 12,
              paddingLeft: IOS27_METRICS.listInsetX,
              paddingRight: IOS27_METRICS.listInsetX,
              backgroundColor: selected() ? c().iosSel : "transparent",
              opacity: disabled() ? 0.45 : 1,
            }
          : {
              gap: 8,
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 7,
              paddingBottom: 7,
              borderRadius: METRICS.radiusRow,
              backgroundColor: selected() ? c().accent : "transparent",
              opacity: disabled() ? 0.45 : 1,
            }
      }
      focusVisibleStyle={focusRing()}
      hoverStyle={{ backgroundColor: selected() ? (narrow() ? c().iosSel : c().accent) : narrow() ? c().fill2 : c().fill3 }}
      activeStyle={narrow() ? { backgroundColor: c().fill3 } : undefined}
    >
      {hasLeading() !== null || (narrow() && props.reserveLeading) ? (
        <View
          class={narrow() ? "flex-row items-center justify-start" : "flex-row items-start"}
          style={
            narrow()
              ? { minWidth: METRICS.cardIconBox, flexShrink: 0, gap: 5 }
              : { gap: 6, marginTop: 2 }
          }
        >
          {row().icon ? (
            <Icon
              name={row().icon!}
              size={narrow() ? 20 : 16}
              color={selected() && !narrow() ? c().accentContrast : c().accent}
            />
          ) : null}
          {row().dotOn === undefined ? null : (
            <View
              style={{
                width: narrow() ? 8 : 7,
                height: narrow() ? 8 : 7,
                borderRadius: 4,
                backgroundColor:
                  selected() && !narrow() ? c().accentContrast : row().dotOn ? c().success : c().label3,
              }}
            />
          )}
          {row().swatchSource ? (
            <View
              style={{
                width: narrow() ? 8 : 6,
                height: narrow() ? 8 : 6,
                borderRadius: 4,
                backgroundColor:
                  selected() && !narrow() ? c().accentContrast : sourceColor(row().swatchSource!, c()),
              }}
            />
          ) : null}
        </View>
      ) : null}

      {/* 窄屏行内内容容器承担 0.5px 内缩发丝分隔线（与 Sketch Grouped Table View 对齐）。 */}
      <View
        class="flex-row items-center"
        style={
          narrow()
            ? {
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                minHeight: IOS27_METRICS.listRowH,
                paddingTop: 10,
                paddingBottom: 10,
                gap: 10,
                borderBottomWidth: props.last === true ? 0 : 0.5,
                borderBottomColor: k().separators.nonOpaque,
              }
            : {
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                gap: 8,
              }
        }
      >
        {row().metaLast ? null : meta()}

        <View class="flex-col" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 2 }}>
          <Text
            class="truncate"
            style={{ color: fg(), fontSize: narrow() ? 16 : 13, lineHeight: narrow() ? 21 : undefined, fontWeight: narrow() ? 500 : 500 }}
          >
            {row().title}
          </Text>
          {row().sub ? (
            <Text
              class={narrow() ? "line-clamp-2" : "truncate"}
              style={{ color: muted(), fontSize: narrow() ? 13.5 : 11, lineHeight: narrow() ? 18 : undefined }}
            >
              {row().sub}
            </Text>
          ) : null}
        </View>

        {row().metaLast ? meta() : null}
        <Each of={row().badges}>
          {(badge) => {
            const tone = () => badgeTone(row(), badge().label, "");
            if (selected() && !narrow()) {
              return (
                <View
                  class="flex-row items-center"
                  style={{
                    height: 16,
                    paddingLeft: 6,
                    paddingRight: 6,
                    borderRadius: 999,
                    // 白字压蓝底：徽章改用细描边，不再垫一层半透明白（白压白会没对比度）。
                    borderWidth: 0.5,
                    borderColor: c().onAccentBadge,
                  }}
                >
                  <Text style={{ color: c().accentContrast, fontSize: 10 }}>{badge().label}</Text>
                </View>
              );
            }
            const mappedTone = () =>
              tone() === "danger"
                ? ("danger" as const)
                : tone() === "accent"
                  ? ("accent" as const)
                  : tone() === "warn"
                    ? ("warning" as const)
                    : ("neutral" as const);
            return (
              <IosBadge
                label={badge().label}
                variant="soft"
                size="compact"
                tone={mappedTone()}
                style={{
                  height: narrow() ? 22 : 16,
                  minWidth: narrow() ? 22 : 16,
                  paddingLeft: narrow() ? 9 : 6,
                  paddingRight: narrow() ? 9 : 6,
                }}
              />
            );
          }}
        </Each>
        {narrow() && row().kind !== "preset" ? (
          <View style={{ opacity: selected() ? 0.85 : 0.35 }}>
            <Icon name="chevR" size={14} color={fg()} strokeWidth={2.2} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** 左二栏列表（宽屏） / iOS 27 Grouped Table View 列表屏（窄屏）。 */
export function ListPane(props: ListPaneProps) {
  const c = () => palette();
  const k = () => ios27();
  const narrow = () => props.narrow;
  const hasRows = () => props.view.sections.some((section) => section.rows.length > 0);
  /** 清单里有没有行首标记：有就每行都留出同一个定宽盒子（见 `ListRow.reserveLeading`）。 */
  const reserveLeading = () =>
    props.view.sections.some((section) =>
      section.rows.some(
        (row) => row.icon !== undefined || row.dotOn !== undefined || row.swatchSource !== undefined,
      ),
    );

  return (
    <View
      class="flex-col"
      accessibilityLabel="列表"
      style={
        narrow()
          ? { flexGrow: 1, minWidth: 0 }
          : {
              width: METRICS.listW,
              backgroundColor: c().listBg,
              borderRightWidth: 1,
              borderRightColor: c().separator,
            }
      }
    >
      {narrow() ? null : (
        <View
          class="flex-row items-center"
          style={{ height: METRICS.headH, gap: 8, paddingLeft: 12, paddingRight: 12 }}
        >
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>{props.view.title}</Text>
          {props.view.count ? (
            <Text style={{ color: c().label2, fontSize: 11 }}>{props.view.count}</Text>
          ) : null}
          <View class="flex-row items-center justify-end" style={{ flexGrow: 1, minWidth: 0 }}>
            {props.view.searchPlaceholder ? (
              <IosSearchField
                variant="filled"
                height={METRICS.searchH}
                value={props.searchQuery}
                placeholder={props.view.searchPlaceholder}
                accessibilityLabel={props.view.searchPlaceholder}
                onChange={props.onSearchChange}
                style={{ width: 190, minWidth: 0 }}
              />
            ) : null}
          </View>
        </View>
      )}

      <RubberBandScrollView
        class="flex-1"
        onScroll={(event) => {
          if (narrow()) props.onScrollY?.(Math.max(0, event.offset.y));
        }}
      >
        <View
          class="flex-col"
          style={
            narrow()
              ? {
                  gap: 16,
                  paddingLeft: METRICS.gutterNarrow,
                  paddingRight: METRICS.gutterNarrow,
                  paddingTop: METRICS.narrowHeadH,
                  paddingBottom: props.narrowBottomInset ?? 96,
                }
              : { gap: 2, paddingLeft: 8, paddingRight: 8, paddingBottom: 12 }
          }
        >
          <If when={narrow() && (props.largeTitle ?? "").length > 0}>
            <MobileLargeTitle
              title={props.largeTitle ?? ""}
              subtitle={props.view.count}
              collapseProgress={props.largeTitleCollapse}
            />
          </If>

          {props.header === undefined ? null : (props.header as never)}

          <If
            when={hasRows()}
            else={
              <IosEmptyState
                title={props.view.emptyHint ?? "没有内容。"}
                variant="titleOnly"
                density="inline"
                style={{ paddingTop: 32, paddingBottom: 32 }}
              />
            }
          >
            <Each of={props.view.sections}>
              {(section) => (
                <View class="flex-col" style={{ gap: narrow() ? 0 : 2 }}>
                  {section().title ? (
                    <Text
                      style={
                        narrow()
                          ? {
                              color: c().label2,
                              fontSize: 13,
                              lineHeight: 18,
                              fontWeight: 600,
                              paddingLeft: IOS27_METRICS.listInsetX,
                              paddingRight: IOS27_METRICS.listInsetX,
                              paddingTop: 4,
                              paddingBottom: 8,
                            }
                          : {
                              color: c().label3,
                              fontSize: 11,
                              fontWeight: 600,
                              paddingLeft: 8,
                              paddingRight: 8,
                              paddingTop: 10,
                              paddingBottom: 4,
                            }
                      }
                    >
                      {section().title}
                    </Text>
                  ) : null}

                  <If
                    when={narrow()}
                    else={
                      <Each of={section().rows}>
                        {(row) => (
                          <ListRow
                            row={row}
                            narrow={false}
                            reserveLeading={reserveLeading()}
                            onPress={props.onRow}
                          />
                        )}
                      </Each>
                    }
                  >
                    <View
                      class="flex-col"
                      style={{
                        borderRadius: IOS27_METRICS.listGroupRadius,
                        backgroundColor: k().backgrounds.groupedSecondary,
                        boxShadow: cardOutline(),
                        overflow: "hidden",
                      }}
                    >
                      <Each of={section().rows}>
                        {(row, idx) => (
                          <ListRow
                            row={row}
                            narrow
                            last={idx() === section().rows.length - 1}
                            reserveLeading={reserveLeading()}
                            onPress={props.onRow}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </If>
        </View>
      </RubberBandScrollView>
    </View>
  );
}
