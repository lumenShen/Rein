// 左二栏：当前视图的列表（邮箱式）。桌面端常驻，手机端作为列表屏。
// 行数据、徽标与选中态都由宿主投影后传入。

import { Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./Icon";
import { glass } from "../lib/glassRuntime";
import { METRICS, focusRing, inputThemeColors, palette, sourceColor } from "../theme";
import type { ListRowView, ListView } from "../view";

export interface ListPaneProps {
  readonly view: ListView;
  readonly searchQuery: string;
  /** 窄窗口：行变玻璃材质卡片，列表头隐藏 */
  readonly narrow: boolean;
  readonly onSearchChange: (value: string) => void;
  readonly onRow: (row: ListRowView) => void;
  /**
   * 列表顶部的自定义区块（目前只给「健身」放肌肉热力图）。
   *
   * 传 JSX 而不是把它塞进 `ListView`：热力图是图形，不是行数据；
   * 硬塞进 sections 会让它被当成可点行，还会继承列表的选中态。
   */
  readonly header?: unknown;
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
  /**
   * 整份清单里至少有一行带行首标记：那么**每一行**都要空出那个定宽盒子。
   *
   * 只给「本来就有标记」的行留盒子是不够的：同一份清单里有的标题在 46、有的在 14，
   * 左右参差比整体缩进更难看。按清单统一决定，行与行才落在同一条竖线上。
   */
  readonly reserveLeading: boolean;
  readonly onPress: (row: ListRowView) => void;
}) {
  const c = () => palette();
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
      <Text style={{ color: muted(), fontSize: narrow() ? 13 : 11, flexShrink: 0 }}>{row().meta}</Text>
    ) : null;

  return (
    <View
      role="button"
      accessibilityState={{ selected: selected(), disabled: disabled() }}
      disabled={disabled()}
      onPress={() => props.onPress(row())}
      class={narrow() ? "flex-row items-center" : "flex-row items-start"}
      style={
        narrow()
          ? {
              minHeight: METRICS.rowMinHNarrow,
              gap: 12,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 10,
              paddingBottom: 10,
              borderRadius: METRICS.rowRadiusNarrow,
              // 行是内容层：用标准材质（HIG《Materials》：液态玻璃只给悬浮控制面）。
              // 引擎对 panel 在三个档位都给出 `glassBg` 底，不画镜面与倒角，
              // 所以来源色只由行首色点承担，不再往镜面里掺色相。
              ...glass("panel"),
              ...(selected() ? { backgroundColor: c().iosSel } : {}),
              // 行是内容层：只保留发丝描边，不拿玻璃的层级投影（长列表上阴影很贵）。
              boxShadow: c().hairlineShadow,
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
      hoverStyle={{ backgroundColor: selected() ? (narrow() ? c().iosSel : c().accent) : narrow() ? c().iosSel : c().fill3 }}
    >
      {hasLeading() !== null || (narrow() && props.reserveLeading) ? (
        /* 行首标记（图标 / 连通点 / 来源色点）装进一个**定宽**的盒子：
           以前它们各自的宽度就是自己的宽度（20 / 8 / 8），于是「有图标」的行和
           「只有色点」的行标题差出 12px，长列表扫下去像两列参差的文字。
           定宽之后每一行的标题、副标题都从同一条竖线起排。 */
        <View
          /* 左对齐而不是居中：图标 / 色点各自的左边缘也落在卡片内边线的同一条竖线上，
             只有「标记 → 标题」这段距离是常数，整份清单才是两列整齐的网格。 */
          class={narrow() ? "flex-row items-center justify-start" : "flex-row items-start"}
          style={
            narrow()
              ? { width: METRICS.cardIconBox, flexShrink: 0, gap: 4 }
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
      {row().metaLast ? null : meta()}

      <View class="flex-col" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 1 }}>
        <Text
          class="truncate"
          style={{ color: fg(), fontSize: narrow() ? 15 : 13, fontWeight: 500 }}
        >
          {row().title}
        </Text>
        {row().sub ? (
          <Text
            class={narrow() ? "line-clamp-2" : "truncate"}
            style={{ color: muted(), fontSize: narrow() ? 13 : 11 }}
          >
            {row().sub}
          </Text>
        ) : null}
      </View>

      {row().metaLast ? meta() : null}
      <Each of={row().badges}>
        {(badge) => {
          const tone = () => badgeTone(row(), badge().label, "");
          const colors = () => {
            if (selected() && !narrow()) return { bg: c().onAccentBadge, fg: c().accentContrast };
            if (tone() === "danger") return { bg: c().dangerSoft, fg: c().dangerText };
            if (tone() === "accent") return { bg: c().accentSoft, fg: c().accentText };
            if (tone() === "warn") return { bg: c().warningSoft, fg: c().warningText };
            return { bg: c().fill4, fg: c().label2 };
          };
          return (
            <View
              class="flex-row items-center"
              style={{
                height: narrow() ? 22 : 16,
                paddingLeft: narrow() ? 9 : 6,
                paddingRight: narrow() ? 9 : 6,
                borderRadius: 999,
                backgroundColor: colors().bg,
              }}
            >
              <Text style={{ color: colors().fg, fontSize: narrow() ? 12 : 10 }}>{badge().label}</Text>
            </View>
          );
        }}
      </Each>
      {narrow() && row().kind !== "preset" ? (
        <View style={{ opacity: selected() ? 0.8 : 0.28 }}>
          <Icon name="chevR" size={13} color={fg()} strokeWidth={2} />
        </View>
      ) : null}
    </View>
  );
}

/** 左二栏列表。 */
export function ListPane(props: ListPaneProps) {
  const c = () => palette();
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
              <View
                class="flex-row items-center"
                style={{
                  height: METRICS.searchH,
                  width: 190,
                  minWidth: 0,
                  gap: 6,
                  paddingLeft: 8,
                  paddingRight: 8,
                  borderRadius: METRICS.searchRadius,
                  backgroundColor: c().fill3,
                }}
              >
                <Icon name="search" size={13} color={c().label2} />
                <Input
                  class="flex-1"
                  style={{
                    height: METRICS.searchH,
                    fontSize: METRICS.tbFont,
                    ...inputThemeColors("solid", false),
                    backgroundColor: "transparent",
                  }}
                  value={props.searchQuery}
                  placeholder={props.view.searchPlaceholder}
                  accessibilityLabel={props.view.searchPlaceholder}
                  onChange={({ value }) => props.onSearchChange(value)}
                />
              </View>
            ) : null}
          </View>
        </View>
      )}

      <Scroll class="flex-1">
        <View
          class="flex-col"
          style={
            narrow()
              ? {
                  gap: 8,
                  paddingLeft: 16,
                  paddingRight: 16,
                  paddingTop: METRICS.narrowHeadH,
                  paddingBottom: props.narrowBottomInset ?? 96,
                }
              : { gap: 2, paddingLeft: 8, paddingRight: 8, paddingBottom: 12 }
          }
        >
          {props.header === undefined ? null : (props.header as never)}

          <If when={hasRows()} else={<Text style={{ color: c().label2, fontSize: narrow() ? 13 : 12, textAlign: "center", paddingTop: 32, paddingBottom: 32 }}>{props.view.emptyHint ?? "没有内容。"}</Text>}>
            <Each of={props.view.sections}>
              {(section) => (
                <View class="flex-col" style={{ gap: narrow() ? 8 : 2 }}>
                  {section().title ? (
                    <Text
                      style={
                        narrow()
                          ? {
                              color: c().label2,
                              fontSize: 13,
                              fontWeight: 600,
                              paddingLeft: 4,
                              paddingRight: 4,
                              paddingTop: 14,
                              paddingBottom: 2,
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
                  <Each of={section().rows}>
                    {(row) => (
                      <ListRow
                        row={row}
                        narrow={narrow()}
                        reserveLeading={reserveLeading()}
                        onPress={props.onRow}
                      />
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
