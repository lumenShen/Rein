// 心率视图：状态板里的一张小卡 + 点开后的抽屉。
//
// v2 的心率卡只有版式（大号读数 + 五段等高区间条 + 设备抽屉），v3 在这里把
// 真数据接上：
// - 读数来自 `HeartRateRecorder` 每秒轮询的桥接层样本；
// - 折线图是 `HeartRateChart`（Canvas），断档不连线、尖峰不平均；
// - 区间时长由摘要给出（Rust 口径，壳只显示），不再由 UI 自己算。
//
// 没有数据时仍然不编读数：卡片显示「—」，抽屉显示空态与原因。心率是会被
// 当成事实读的数字，占位符可以空，但不能看起来像真的。
//
// 五档区间与 v2 一致：热身 <60% / 燃脂 60–70% / 有氧 70–80% / 无氧 80–90% / 极限 ≥90%。

import { Scroll, Text, View } from "nsh";
import {
  HeartRateChart,
  HeartRateSparkline,
  HeartRateZoneLegend,
  zoneColor,
} from "../../components/HeartRateChart";
import { Icon } from "../../components/Icon";
import { DrawerGrabber, createDrawerDrag, sheetSurface } from "../../components/Drawer";
import {
  ZONES,
  formatDuration,
  zoneIndexFor,
  type HeartRateSample,
  type HeartRateSummary,
} from "../../lib/heartRate";
import type { BleHeartRateState } from "../../host/ble";
import { palette } from "../../theme";
import { card } from "./surface";

export interface HeartRateViewProps {
  readonly narrow: boolean;
  /** 抽屉是否打开 */
  readonly open: boolean;
  readonly onOpen?: () => void;
  readonly onClose?: () => void;
  /**
   * 抽屉右边要让出的宽度（pt）。
   *
   * 分栏里抽屉只盖住左栏信息区：右边是操控区，看心率的时候还能接着按。
   * 竖屏传 0（铺满整个安全区）。
   */
  readonly insetRight?: number;
  /** 本次训练的样本（可能为空）。 */
  readonly samples?: readonly HeartRateSample[];
  /** 当前读数；没有读数时 `null`。 */
  readonly liveBpm?: number | null;
  /** 桥接层状态。缺省按「未接入」显示。 */
  readonly state?: BleHeartRateState;
  /** 设备名（`Polar H10`）。 */
  readonly deviceName?: string | null;
  /** 出错原因或引导文案。 */
  readonly message?: string | null;
  /** 本次训练的摘要；只在结算后/历史回看时有。 */
  readonly summary?: HeartRateSummary | null;
  /** 计算区间用的最大心率。 */
  readonly maxHrBpm?: number;
  /** 连接心率带；没有桥接层时不传。 */
  readonly onConnect?: () => void;
  /** 断开。 */
  readonly onDisconnect?: () => void;
}

/**
 * 最大心率来源的文案。
 *
 * 区间是「占最大心率的百分比」，分母错了整张表都会错。默认值必须写明是估算，
 * 否则用户会以为「极限 10 分钟」是设备算出来的。
 */
function maxHrSourceLabel(source: HeartRateSummary["maxHrSource"] | undefined): string {
  if (source === "manual") {
    return "你填的";
  }
  if (source === "age") {
    return "按年龄估算";
  }
  return "默认估算，建议在设置里填写";
}

/** 状态文案：不把「未接入」写成「连接中」，也不把「连接失败」藏起来。 */
function stateLabel(state: BleHeartRateState | undefined): string {
  switch (state) {
    case "connected":
      return "实时";
    case "connecting":
      return "连接中";
    case "scanning":
      return "搜索中";
    case "idle":
      return "未连接";
    case "error":
      return "连接失败";
    case "unsupported":
      return "未接入";
    default:
      return "未接入";
  }
}

function emptyReason(props: HeartRateViewProps): string {
  if (props.state === "unsupported") {
    return "这个构建没有蓝牙心率桥接层。";
  }
  if (props.state === "error") {
    return props.message ?? "心率带连接失败，可以重试或换一台设备。";
  }
  if (props.state === "connecting" || props.state === "scanning") {
    return "正在连接心率带…";
  }
  if (props.state === "idle") {
    return "还没有连接心率带。";
  }
  return "还没有收到心率读数。";
}

/** 当前读数落在哪一档；没有读数时返回 -1。 */
function currentZone(props: HeartRateViewProps): number {
  const bpm = props.liveBpm ?? null;
  if (bpm === null) {
    return -1;
  }
  return zoneIndexFor(bpm, props.maxHrBpm ?? 190);
}

/** 等高五段色条：有读数时点亮当前档，没有读数时整条淡成图例（v2 的做法）。 */
function ZoneBar(props: HeartRateViewProps) {
  const c = () => palette();
  const zone = () => currentZone(props);
  return (
    <View class="flex-row" style={{ gap: 2, height: 10 }}>
      <Each of={ZONES}>
        {(item, index) => (
          <View
            style={{
              flex: 1,
              height: 10,
              opacity: zone() < 0 ? 0.35 : zone() === index() ? 1 : 0.22,
              backgroundColor: zoneColor(index(), c()),
            }}
          />
        )}
      </Each>
    </View>
  );
}

export function HeartRateCard(props: HeartRateViewProps) {
  const c = () => palette();
  const bpm = () => props.liveBpm ?? null;
  const zone = () => currentZone(props);
  const zoneMeta = () => (zone() < 0 ? null : (ZONES[zone()] ?? null));
  return (
    <View
      role="button"
      testID="status-heart"
      accessibilityLabel={
        bpm() === null ? "心率未接入，打开心率详情" : `心率 ${bpm()}，打开详情`
      }
      onPress={() => props.onOpen?.()}
      class="flex-col"
      style={[card(props.narrow), { gap: 8, flex: 1, minWidth: 0 }]}
    >
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Icon name="heart" size={14} color={c().label2} />
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>心率</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 11 }}>{stateLabel(props.state)}</Text>
        <Icon name="chevR" size={12} color={c().label3} />
      </View>

      {/* 读数位：没有数据时是「—」，不是编出来的数字。 */}
      <View class="flex-row items-baseline" style={{ gap: 6 }}>
        <Text
          style={{
            color: bpm() === null ? c().label3 : c().label1,
            fontSize: 28,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {bpm() === null ? "—" : String(bpm())}
        </Text>
        <Text style={{ color: c().label3, fontSize: 12 }}>次/分</Text>
        <View style={{ flex: 1 }} />
        <If when={zoneMeta() !== null}>
          <Text style={{ color: zoneColor(zone(), c()), fontSize: 11, fontWeight: "600" }}>
            {zoneMeta()?.label ?? ""}
          </Text>
        </If>
      </View>

      <If when={(props.samples?.length ?? 0) > 0}>
        <HeartRateSparkline
          samples={props.samples ?? []}
          maxHrBpm={props.maxHrBpm}
          live={props.state === "connected"}
        />
      </If>
      <If when={(props.samples?.length ?? 0) === 0}>
        <ZoneBar {...props} />
      </If>

      {/* NSH 没有 `numberOfLines`：行数限制走 Tailwind 式的 `line-clamp-1`。 */}
      <Text class="line-clamp-1" style={{ color: c().label3, fontSize: 10 }}>
        {props.deviceName ?? emptyReason(props)}
      </Text>
    </View>
  );
}

/** 一行区间时长：标签 + 彩色条 + 时间。 */
function ZoneDurationRow(props: {
  readonly zoneIndex: number;
  readonly seconds: number;
  readonly total: number;
}) {
  const c = () => palette();
  const ratio = () => (props.total <= 0 ? 0 : Math.min(1, props.seconds / props.total));
  return (
    <View class="flex-row items-center" style={{ gap: 8 }}>
      <Text style={{ width: 44, color: c().label2, fontSize: 11 }}>
        {ZONES[props.zoneIndex]?.label ?? ""}
      </Text>
      <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c().fill4 }}>
        <View
          style={{
            width: `${Math.round(ratio() * 100)}%`,
            height: 6,
            borderRadius: 3,
            backgroundColor: zoneColor(props.zoneIndex, c()),
            opacity: 0.9,
          }}
        />
      </View>
      <Text
        style={{
          width: 48,
          textAlign: "right",
          color: props.seconds > 0 ? c().label1 : c().label3,
          fontSize: 11,
          fontVariant: ["tabular-nums"],
        }}
      >
        {formatDuration(props.seconds)}
      </Text>
    </View>
  );
}

/** 抽屉：读数 / 曲线 / 区间 / 设备。 */
export function HeartRateSheet(props: HeartRateViewProps) {
  const c = () => palette();
  const insetRight = () => (props.insetRight ?? 0) + 8;
  // 与动作详情抽屉同一套：纯色淡灰 + 投影，把手能拖。
  const drag = createDrawerDrag({ onDismiss: () => props.onClose?.() });
  const bpm = () => props.liveBpm ?? null;
  const zone = () => currentZone(props);
  const zoneMeta = () => (zone() < 0 ? null : (ZONES[zone()] ?? null));
  const summary = () => props.summary ?? null;
  const tracked = () => summary()?.zoneSeconds.reduce((sum, value) => sum + value, 0) ?? 0;
  const connected = () => props.state === "connected";
  const canConnect = () => props.onConnect !== undefined && props.state !== "unsupported";
  const connectLabel = () => {
    if (connected()) {
      return "断开";
    }
    if (props.state === "connecting") {
      return "连接中…";
    }
    return "连接心率带";
  };
  const onToggle = () => {
    if (connected()) {
      props.onDisconnect?.();
    } else {
      props.onConnect?.();
    }
  };

  return (
    <If when={props.open}>
      <View
        class="flex-col"
        accessibilityLabel="心率详情"
        onLayout={drag.onLayout}
        style={[
          sheetSurface(),
          {
            position: "absolute",
            left: 8,
            // 分栏里让出右边的操控区；竖屏是 8（左右对称）。
            right: insetRight(),
            bottom: 8,
            zIndex: 9,
            maxWidth: 560,
            maxHeight: "84%",
            gap: 10,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 0,
            paddingBottom: 16,
            borderRadius: 26,
          },
          drag.panelStyle(),
        ]}
      >
        <DrawerGrabber drag={drag} />

        <View class="flex-row items-center" style={{ gap: 8 }}>
          <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>心率</Text>
          <View style={{ flex: 1 }} />
          <Text style={{ color: c().label3, fontSize: 11 }}>{stateLabel(props.state)}</Text>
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

        {/* 横屏只有 ~360pt 高：分区自己滚，别把「设备」挤到看不见的地方。 */}
        <Scroll
          scrollbar={false}
          style={{ flexShrink: 1, minHeight: 0 }}
          contentStyle={{ gap: 12 }}
        >
          <View class="flex-col" style={{ gap: 8 }}>
            <View class="flex-row items-baseline" style={{ gap: 6 }}>
              <Text
                style={{
                  color: bpm() === null ? c().label3 : c().label1,
                  fontSize: 34,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {bpm() === null ? "—" : String(bpm())}
              </Text>
              <Text style={{ color: c().label3, fontSize: 13 }}>次/分</Text>
              <View style={{ flex: 1 }} />
              <If when={zoneMeta() !== null}>
                <Text style={{ color: zoneColor(zone(), c()), fontSize: 12, fontWeight: "600" }}>
                  {zoneMeta()?.label ?? ""}
                </Text>
              </If>
            </View>
            <ZoneBar {...props} />
            <HeartRateZoneLegend />
          </View>

          <View class="flex-col" style={{ gap: 6 }}>
            <View class="flex-row items-center" style={{ gap: 6 }}>
              <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>本次曲线</Text>
              <View style={{ flex: 1 }} />
              <If when={summary() !== null}>
                <Text style={{ color: c().label3, fontSize: 10 }}>
                  平均 {summary()?.avgBpm ?? 0} · 最高 {summary()?.maxBpm ?? 0}
                </Text>
              </If>
            </View>
            <HeartRateChart
              samples={props.samples ?? []}
              maxHrBpm={props.maxHrBpm}
              height={props.narrow ? 132 : 156}
              live={connected()}
              emptyLabel={emptyReason(props)}
            />
          </View>

          <View style={{ height: 1, backgroundColor: c().separator }} />

          <View class="flex-col" style={{ gap: 6 }}>
            <View class="flex-row items-center" style={{ gap: 6 }}>
              <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                本次区间时长
              </Text>
              <View style={{ flex: 1 }} />
              <Text style={{ color: c().label3, fontSize: 10 }}>
                {summary() === null ? "还没有样本" : `计 ${formatDuration(tracked())}`}
              </Text>
            </View>
            <Each of={ZONES}>
              {(item, index) => (
                <ZoneDurationRow
                  zoneIndex={index()}
                  seconds={summary()?.zoneSeconds[index()] ?? 0}
                  total={tracked()}
                />
              )}
            </Each>
            <If when={(summary()?.gapSeconds ?? 0) > 0}>
              <Text style={{ color: c().label3, fontSize: 10 }}>
                另有 {formatDuration(summary()?.gapSeconds ?? 0)} 没有读数（断档不计入区间）。
              </Text>
            </If>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              {`区间按最大心率 ${props.maxHrBpm ?? 190} 计算 · ${maxHrSourceLabel(summary()?.maxHrSource)}`}
            </Text>
          </View>

          <View style={{ height: 1, backgroundColor: c().separator }} />

          <View class="flex-col" style={{ gap: 6 }}>
            <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>设备</Text>
            <Text style={{ color: c().label3, fontSize: 12 }}>
              {props.deviceName === null || props.deviceName === undefined
                ? emptyReason(props)
                : props.deviceName}
            </Text>
            <View
              role="button"
              testID="heart-connect"
              accessibilityLabel={connected() ? "断开心率带" : "连接心率带"}
              onPress={canConnect() ? onToggle : undefined}
              class="flex-row items-center justify-center"
              style={{
                marginTop: 2,
                height: 34,
                borderRadius: 10,
                backgroundColor: canConnect() ? c().fill4 : c().fill3,
                opacity: canConnect() ? 1 : 0.6,
              }}
              hoverStyle={canConnect() ? { backgroundColor: c().fill5 } : undefined}
            >
              <Text
                style={{
                  color: canConnect() ? c().label1 : c().label3,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                {canConnect() ? connectLabel() : "这个构建未接入蓝牙心率"}
              </Text>
            </View>
            <If
              when={
                props.message !== null && props.message !== undefined && props.message.length > 0
              }
            >
              <Text style={{ color: c().danger, fontSize: 10 }}>{props.message}</Text>
            </If>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              支持标准蓝牙心率服务（GATT 0x180D）的胸带/臂带；数据默认只保存在本机。
            </Text>
          </View>
        </Scroll>
      </View>
    </If>
  );
}
