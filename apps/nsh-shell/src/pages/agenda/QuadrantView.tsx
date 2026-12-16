// 四象限：按已投影的 quadrant 字段分桶，壳不推导「重要 / 紧急」。
// 四象限字段属于来源插件/用户编辑器；缺失时归入第四象限，并在页脚说明。

import { Text, View } from "nsh";
import { focusRing, palette, withAlpha } from "../../theme";
import type { Palette } from "../../theme";
import { SourceDot } from "./shared";
import type { AgendaQuadrantPeriod } from "./types";

export interface QuadrantViewProps {
  readonly quadrant: AgendaQuadrantPeriod;
  readonly narrow: boolean;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}

function bucketTone(c: Palette, quadrant: number): string {
  if (quadrant === 1) return c.danger;
  if (quadrant === 2) return c.accent;
  if (quadrant === 3) return c.warning;
  return c.label2;
}

function QuadrantCard(props: {
  readonly bucket: () => AgendaQuadrantPeriod["buckets"][number];
  readonly narrow: boolean;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const bucket = () => props.bucket();
  const tone = () => bucketTone(c(), bucket().quadrant);
  return (
    <View
      class="flex-col"
      style={{
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: 0,
        minHeight: props.narrow ? 132 : 172,
        padding: props.narrow ? 10 : 12,
        gap: 7,
        borderRadius: 14,
        backgroundColor: c().panelBg,
        boxShadow: `0 0 0 0.5px ${c().separator}`,
      }}
    >
      <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tone() }} />
        <Text style={{ color: c().label1, fontSize: props.narrow ? 12 : 13, fontWeight: 600 }}>
          {bucket().label}
        </Text>
        <Text style={{ marginLeft: "auto", color: c().label2, fontSize: 10 }}>{`${bucket().items.length} 项`}</Text>
      </View>
      <Text style={{ color: c().label3, fontSize: 10 }}>{bucket().hint}</Text>

      {bucket().items.length === 0 ? (
        <Text style={{ color: c().label3, fontSize: props.narrow ? 11 : 12, paddingTop: 4 }}>没有事项</Text>
      ) : (
        <View class="flex-col" style={{ gap: 4, minWidth: 0 }}>
          {bucket().items.map((item) => (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={`${item.title}，${item.startLabel} 到 ${item.endLabel}`}
              onPress={() => props.onSelectItem(item.id, item.dateKey)}
              class="flex-row items-center"
              style={{
                gap: 6,
                minWidth: 0,
                paddingTop: 3,
                paddingBottom: 3,
                paddingLeft: 5,
                paddingRight: 5,
                borderRadius: 6,
                backgroundColor: withAlpha(tone(), 0.07),
              }}
              hoverStyle={{ backgroundColor: withAlpha(tone(), 0.14) }}
            >
              <SourceDot sourceId={item.sourceId} size={5} />
              <Text class="truncate" style={{ color: c().label1, fontSize: props.narrow ? 11.5 : 12, minWidth: 0, flexGrow: 1 }}>
                {item.title}
              </Text>
              <Text style={{ color: c().label2, fontSize: 9.5, flexShrink: 0 }}>
                {item.allDay ? "全天" : item.startLabel}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function QuadrantView(props: QuadrantViewProps) {
  const c = () => palette();
  const top = () => props.quadrant.buckets.slice(0, 2);
  const bottom = () => props.quadrant.buckets.slice(2, 4);
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          按来源提供的象限分组，壳不推导。
        </Text>
        <Text style={{ marginLeft: "auto", color: c().label3, fontSize: 10 }}>
          {`${props.quadrant.buckets.reduce((sum, bucket) => sum + bucket.items.length, 0)} 项`}
        </Text>
      </View>

      <View class="flex-row" style={{ gap: 10 }}>
        {top().map((bucket) => (
          <QuadrantCard bucket={() => bucket} narrow={props.narrow} onSelectItem={props.onSelectItem} />
        ))}
      </View>
      <View class="flex-row" style={{ gap: 10 }}>
        {bottom().map((bucket) => (
          <QuadrantCard bucket={() => bucket} narrow={props.narrow} onSelectItem={props.onSelectItem} />
        ))}
      </View>

      <Text style={{ color: c().label3, fontSize: 10.5 }}>
        重要 / 紧急是事项自身的两轴，不能由一维优先级映射；没有象限字段的来源归入「不重要且不紧急」。
      </Text>
    </View>
  );
}
