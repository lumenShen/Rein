// 运动主页纯计算小工具看板：配速/完赛换算、GAP、心率区间、周训练负荷速算。
// 全部走 `src/lib/tools/calculators.ts` 纯函数，无网络请求；输入与切换控件统一委托至 Apple Design 原语。

import { Text, View, computed, signal } from "nsh";
import type { JSX } from "nsh";
import { formatPace } from "../../lib/run";
import {
  estimateMaxHeartRate,
  gradeAdjustedPaceForGrade,
  heartRateZones,
  paceSecondsPerKmFromTarget,
  parseDuration,
  weeklyLoadFromSessions,
  type MaxHeartRateFormula,
} from "../../lib/tools/calculators";
import { palette } from "../../theme";
import { AppleButton, AppleTextField } from "../../ui/controls";
import { insetCard } from "../../ui/surfaces";

export interface CalculatorBoardProps {
  readonly narrow: boolean;
}

export function CalculatorBoard(props: CalculatorBoardProps): JSX.Element {
  const c = () => palette();

  const distanceKmText = signal("10");
  const targetTimeText = signal("50:00");
  const paceResult = computed(() => {
    const km = Number(distanceKmText());
    const target = parseDuration(targetTimeText());
    if (!Number.isFinite(km) || km <= 0 || target === null) return null;
    const pace = paceSecondsPerKmFromTarget(km, target);
    return pace === null ? null : { pace, time: formatPace(pace) };
  });

  const gapPaceText = signal("5:30");
  const gapGradeText = signal("3");
  const gapResult = computed(() => {
    const pace = parseDuration(gapPaceText());
    const grade = Number(gapGradeText());
    if (pace === null || pace <= 0 || !Number.isFinite(grade)) return null;
    const gap = gradeAdjustedPaceForGrade(pace, grade);
    return gap === null ? null : { original: pace, gap };
  });

  const ageText = signal("30");
  const hrFormula = signal<MaxHeartRateFormula>("tanaka");
  const hrResult = computed(() => {
    const age = Number(ageText());
    if (!Number.isFinite(age)) return null;
    const max = estimateMaxHeartRate(age, hrFormula());
    if (max === null) return null;
    return { max, zones: heartRateZones(max) };
  });

  const loadDurationText = signal("45");
  const loadIntensityText = signal("1");
  const loadCountText = signal("4");
  const loadResult = computed(() => {
    const duration = Number(loadDurationText());
    const intensity = Number(loadIntensityText());
    const count = Math.round(Number(loadCountText()));
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(intensity) || intensity <= 0) return null;
    if (!Number.isFinite(count) || count < 1 || count > 50) return null;
    const sessions = Array.from({ length: count }, () => ({
      durationMinutes: duration,
      intensityFactor: intensity,
    }));
    const summary = weeklyLoadFromSessions(sessions);
    return summary === null ? null : summary;
  });

  const cardWidth = () => (props.narrow ? "100%" : "48.5%");

  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row items-center" style={{ paddingLeft: 2, paddingRight: 2 }}>
        <View class="flex-col" style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>运动计算小工具</Text>
          <Text style={{ color: c().label3, fontSize: 11 }}>配速 / GAP / 心率区间 / 周负荷速算</Text>
        </View>
      </View>

      <View class="flex-row" style={{ gap: 10, flexWrap: "wrap" }}>
        {/* 配速换算 */}
        <View style={[insetCard({ gap: 8 }), { width: cardWidth() }]}>
          <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>配速 / 完赛换算</Text>
          <View class="flex-row" style={{ gap: 8 }}>
            <View class="flex-col" style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>距离 km</Text>
              <AppleTextField
                value={distanceKmText()}
                onChange={(v) => distanceKmText.set(v)}
                placeholder="10"
                accessibilityLabel="距离 km"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
            <View class="flex-col" style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>目标时间 mm:ss</Text>
              <AppleTextField
                value={targetTimeText()}
                onChange={(v) => targetTimeText.set(v)}
                placeholder="50:00"
                accessibilityLabel="目标时间"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
          </View>
          <Text style={{ color: c().accentText, fontSize: 20, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {paceResult() === null ? "—" : `${paceResult()?.time ?? "—"} /km`}
          </Text>
          <Text style={{ color: c().label3, fontSize: 10 }}>所需平均配速（按目标时间反推）</Text>
        </View>

        {/* GAP */}
        <View style={[insetCard({ gap: 8 }), { width: cardWidth() }]}>
          <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>坡度 GAP 计算</Text>
          <View class="flex-row" style={{ gap: 8 }}>
            <View class="flex-col" style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>实际配速 mm:ss</Text>
              <AppleTextField
                value={gapPaceText()}
                onChange={(v) => gapPaceText.set(v)}
                placeholder="5:30"
                accessibilityLabel="实际配速"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
            <View class="flex-col" style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>坡度 %（上坡为正）</Text>
              <AppleTextField
                value={gapGradeText()}
                onChange={(v) => gapGradeText.set(v)}
                placeholder="3"
                accessibilityLabel="坡度百分比"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
          </View>
          <Text style={{ color: c().accentText, fontSize: 20, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {gapResult() === null ? "—" : formatPace(gapResult()?.gap ?? 0)}
          </Text>
          <Text style={{ color: c().label3, fontSize: 10 }}>
            {gapResult() === null
              ? "输入合法配速与坡度"
              : `等效平路配速 · 原配速 ${formatPace(gapResult()?.original ?? 0)}`}
          </Text>
        </View>

        {/* 心率区间 */}
        <View style={[insetCard({ gap: 8 }), { width: cardWidth() }]}>
          <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>最大心率 / 区间</Text>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <View class="flex-col" style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>年龄</Text>
              <AppleTextField
                value={ageText()}
                onChange={(v) => ageText.set(v)}
                placeholder="30"
                accessibilityLabel="年龄"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
            <View class="flex-row" style={{ gap: 6, alignItems: "flex-end", paddingBottom: 4 }}>
              <AppleButton
                label="208-0.7×年龄"
                accessibilityLabel="Tanaka 公式"
                narrow={props.narrow}
                size="small"
                tone={hrFormula() === "tanaka" ? "primary" : "default"}
                selected={hrFormula() === "tanaka"}
                onPress={() => hrFormula.set("tanaka")}
              />
              <AppleButton
                label="220-年龄"
                accessibilityLabel="220 减年龄公式"
                narrow={props.narrow}
                size="small"
                tone={hrFormula() === "classic" ? "primary" : "default"}
                selected={hrFormula() === "classic"}
                onPress={() => hrFormula.set("classic")}
              />
            </View>
          </View>
          <Text style={{ color: c().accentText, fontSize: 20, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {hrResult() === null ? "—" : `${hrResult()?.max} bpm`}
          </Text>
          <If when={hrResult() !== null}>
            <View class="flex-col" style={{ gap: 4 }}>
              {(hrResult()?.zones ?? []).map((zone) => (
                <View class="flex-row items-center" style={{ gap: 6 }}>
                  <Text style={{ color: c().label2, fontSize: 10, width: 34 }}>{zone.name}</Text>
                  <Text style={{ color: c().label1, fontSize: 10.5, fontVariant: ["tabular-nums"], flex: 1 }}>
                    {`${zone.lowerPercent}%–${zone.upperPercent}%`}
                  </Text>
                  <Text style={{ color: c().label3, fontSize: 10.5, fontVariant: ["tabular-nums"] }}>
                    {`${zone.lowerBpm}–${zone.upperBpm} bpm`}
                  </Text>
                </View>
              ))}
            </View>
          </If>
        </View>

        {/* 周训练负荷 */}
        <View style={[insetCard({ gap: 8 }), { width: cardWidth() }]}>
          <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>周训练负荷速算</Text>
          <View class="flex-row" style={{ gap: 6 }}>
            <View class="flex-col" style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>每次分钟</Text>
              <AppleTextField
                value={loadDurationText()}
                onChange={(v) => loadDurationText.set(v)}
                placeholder="45"
                accessibilityLabel="每次分钟"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
            <View class="flex-col" style={{ flex: 0.8, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>强度系数</Text>
              <AppleTextField
                value={loadIntensityText()}
                onChange={(v) => loadIntensityText.set(v)}
                placeholder="1"
                accessibilityLabel="强度系数"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
            <View class="flex-col" style={{ flex: 0.7, gap: 3 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>每周次数</Text>
              <AppleTextField
                value={loadCountText()}
                onChange={(v) => loadCountText.set(v)}
                placeholder="4"
                accessibilityLabel="每周次数"
                narrow={props.narrow}
                size="compact"
                variant="filled"
                mono
              />
            </View>
          </View>
          <Text style={{ color: c().accentText, fontSize: 20, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {loadResult() === null ? "—" : `${loadResult()?.load} 负荷`}
          </Text>
          <Text style={{ color: c().label3, fontSize: 10 }}>
            {loadResult() === null
              ? "输入合法分钟/系数/次数"
              : `共 ${loadResult()?.totalMinutes} 分钟 · 估算口径 Σ(时长×强度)，仅供参考`}
          </Text>
        </View>
      </View>
    </View>
  );
}
