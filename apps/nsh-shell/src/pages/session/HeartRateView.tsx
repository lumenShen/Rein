// 心率视图：状态板里的一张小卡 + 点开后的抽屉。
//
// **v3 没有心率模型**（`docs/v2-migration-analysis.md`：`hr_json` 不迁），所以这里
// 只有结构没有数据：版式照 v2 的 `SessionHeartRateCard` / `HeartRateSheet`
// （大号读数 + 五段等高区间条 + 设备抽屉），读数一律显示「未接入」。
// 不编一个 BPM 出来——编出来的读数会被当成真的。
//
// 五档区间与 v2 一致：热身 <60% / 燃脂 60–70% / 有氧 70–80% / 无氧 80–90% / 极限 ≥90%。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import { palette } from "../../theme";
import { card, floating } from "./surface";
import type { ViewStyle } from "nsh";

export interface HeartRateViewProps {
  readonly narrow: boolean;
  /** 抽屉是否打开 */
  readonly open: boolean;
  readonly onOpen?: () => void;
  readonly onClose?: () => void;
}

interface ZoneMeta {
  readonly label: string;
  readonly range: string;
  readonly color: (c: ReturnType<typeof palette>) => string;
}

const ZONES: readonly ZoneMeta[] = [
  { label: "热身", range: "< 60%", color: (c) => c.accent },
  { label: "燃脂", range: "60–70%", color: (c) => c.success },
  { label: "有氧", range: "70–80%", color: (c) => c.warning },
  { label: "无氧", range: "80–90%", color: (c) => c.danger },
  { label: "极限", range: "≥ 90%", color: (c) => c.hrPeak },
];

/** 等高五段色条：没有实时样本时整条淡成图例（v2 的做法），不画位置三角。 */
function ZoneBar() {
  const c = () => palette();
  return (
    <View class="flex-row" style={{ gap: 2, height: 10 }}>
      <Each of={ZONES}>
        {(zone) => (
          <View
            style={{
              flex: 1,
              height: 10,
              opacity: 0.35,
              backgroundColor: zone().color(c()),
            }}
          />
        )}
      </Each>
    </View>
  );
}

function zoneRowStyle(): ViewStyle {
  return { gap: 10, alignItems: "center" };
}

export function HeartRateCard(props: HeartRateViewProps) {
  const c = () => palette();
  return (
    <View
      role="button"
      testID="status-heart"
      accessibilityLabel="心率未接入，打开心率详情"
      onPress={() => props.onOpen?.()}
      class="flex-col"
      style={[card(props.narrow), { gap: 10, flex: 1, minWidth: 0 }]}
    >
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Icon name="heart" size={14} color={c().label2} />
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>心率</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 11 }}>未接入</Text>
        <Icon name="chevR" size={12} color={c().label3} />
      </View>

      {/* 读数位留着：数据源接上之前不显示数字，避免「—」被当成加载中。 */}
      <View class="flex-row items-baseline" style={{ gap: 6 }}>
        <Text
          style={{
            color: c().label3,
            fontSize: 28,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          —
        </Text>
        <Text style={{ color: c().label3, fontSize: 12 }}>次/分</Text>
      </View>

      <ZoneBar />

      <Text style={{ color: c().label3, fontSize: 10 }}>v3 还没有心率数据源</Text>
    </View>
  );
}

/** 抽屉：照 v2 的心率设备抽屉分区（读数 / 设备 / 区间），全部是未接入的空态。 */
export function HeartRateSheet(props: HeartRateViewProps) {
  const c = () => palette();
  return (
    <If when={props.open}>
      <View
        class="flex-col"
        accessibilityLabel="心率详情"
        style={[
          floating(),
          {
            position: "absolute",
            left: 8,
            right: 8,
            bottom: 8,
            zIndex: 9,
            maxHeight: "72%",
            gap: 12,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: 20,
            borderRadius: 26,
          },
        ]}
      >
        <View style={{ width: 36, height: 5, borderRadius: 3, alignSelf: "center", backgroundColor: c().fill5 }} />

        <View class="flex-row items-center" style={{ gap: 8 }}>
          <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>心率</Text>
          <View style={{ flex: 1 }} />
          <View
            role="button"
            testID="sheet-heart-close"
            accessibilityLabel="关闭心率详情"
            onPress={() => props.onClose?.()}
            class="items-center justify-center"
            style={{ width: 30, height: 30, borderRadius: 8 }}
            hoverStyle={{ backgroundColor: c().fill4 }}
          >
            <Icon name="x" size={15} color={c().label1} />
          </View>
        </View>

        <View class="flex-col" style={{ gap: 8 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>实时读数</Text>
          <View class="flex-row items-baseline" style={{ gap: 6 }}>
            <Text style={{ color: c().label3, fontSize: 34, fontWeight: "600" }}>—</Text>
            <Text style={{ color: c().label3, fontSize: 13 }}>次/分</Text>
          </View>
          <ZoneBar />
          <View class="flex-row" style={{ gap: 10, flexWrap: "wrap" }}>
            <Each of={ZONES}>
              {(zone) => (
                <View class="flex-row" style={zoneRowStyle()}>
                  <View
                    style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: zone().color(c()) }}
                  />
                  <Text style={{ color: c().label3, fontSize: 10 }}>
                    {zone().label} {zone().range}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </View>

        <View style={{ height: 1, backgroundColor: c().separator }} />

        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>设备</Text>
          <Text style={{ color: c().label3, fontSize: 12 }}>
            还没有接入蓝牙心率。v2 的心率设备与区间统计没有迁到 v3，接入前这里不显示任何读数。
          </Text>
        </View>

        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>本次区间时长</Text>
          <Text style={{ color: c().label3, fontSize: 12 }}>没有样本可统计。</Text>
        </View>
      </View>
    </If>
  );
}
