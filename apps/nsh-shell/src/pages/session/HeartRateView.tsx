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

import { Scroll, Text, View, createMotion, effect } from "nsh";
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

/** 状态文案：搜索中 / 没找到 / 连接中 / 连接失败 各说各的，别糊成一句「未接入」。 */
function stateLabel(state: BleHeartRateState | undefined): string {
  switch (state) {
    case "connected":
      return "实时";
    case "connecting":
      return "连接中";
    case "scanning":
      return "搜索中";
    case "not-found":
      return "没找到";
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

function deviceLabel(props: HeartRateViewProps): string {
  return props.deviceName ?? "心率设备";
}

/** 桥接层正在忙：搜索或连接。按钮上转圈用。 */
function isBusy(props: HeartRateViewProps): boolean {
  return props.state === "scanning" || props.state === "connecting";
}

/**
 * 当前状态该跟用户说的话。
 *
 * `null` 表示不用额外解释：没连上时按钮本身就是入口，再写一行「还没有连接」
 * 只是把空状态又说了一遍。
 */
function statusLine(props: HeartRateViewProps): string | null {
  switch (props.state) {
    case "unsupported":
      return "这个构建没有蓝牙心率桥接层。";
    case "scanning":
      return "搜索中：正在找附近的心率带，请让它贴身并已开机。";
    case "connecting":
      return `连接中：正在连接 ${deviceLabel(props)}…`;
    case "not-found":
      return "没找到心率设备：确认心率带已开机、已佩戴，并且在这台设备 1 米内。";
    case "error":
      return props.message ?? "连接失败，可以重试或换一台设备。";
    case "connected":
      return props.deviceName === null || props.deviceName === undefined
        ? null
        : `已连接 ${props.deviceName}，读数每秒刷新。`;
    default:
      return null;
  }
}

/** 按钮上写什么：搜索中/连接中要一眼看出在等，失败后是「重新连接」。 */
function connectLabel(props: HeartRateViewProps): string {
  if (props.state === "scanning") {
    return "搜索中…";
  }
  if (props.state === "connecting") {
    return "连接中…";
  }
  if (props.state === "connected") {
    return "断开连接";
  }
  if (props.state === "not-found" || props.state === "error") {
    return "重新连接";
  }
  return "连接最近的心率设备";
}

/**
 * 加载转圈：一圈环 + 一个亮着的缺口，用原生 `spin` 循环转。
 *
 * 用原生 motion 而不是 JS 定时器改角度：扫描/连接是同步的原生调用，JS 那时正堵在
 * 里面，只有原生动画还能继续转。
 */
function Spinner(props: {
  readonly size: number;
  readonly color: string;
  readonly testID?: string;
}) {
  const c = () => palette();
  const motion = createMotion();
  effect(() => {
    // 「减少动效」的系统设置下也照转：它是「在做事」的提示，不是装饰。
    void motion.play("spin", { ignoreReduceMotion: true });
    return () => motion.stop();
  });
  return (
    <View
      testID={props.testID}
      style={[
        {
          width: props.size,
          height: props.size,
          borderRadius: props.size / 2,
          borderWidth: 2,
          borderColor: c().fill5,
          borderTopColor: props.color,
        },
        motion.style,
      ]}
    />
  );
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
  const samples = () => props.samples ?? [];
  const line = () => statusLine(props);
  const device = () => props.deviceName ?? null;
  return (
    <View
      role="button"
      testID="status-heart"
      accessibilityLabel={
        bpm() === null
          ? `心率${stateLabel(props.state)}，打开心率详情`
          : `心率 ${bpm()}，打开详情`
      }
      onPress={() => props.onOpen?.()}
      class="flex-col"
      style={[card(props.narrow), { gap: 8, flex: 1, minWidth: 0 }]}
    >
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Icon name="heart" size={14} color={c().label2} />
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>心率</Text>
        <View style={{ flex: 1 }} />
        <If when={isBusy(props)}>
          <Spinner size={11} color={c().accent} />
        </If>
        <Text style={{ color: c().label3, fontSize: 11 }}>{stateLabel(props.state)}</Text>
        <Icon name="chevR" size={12} color={c().label3} />
      </View>

      {/*
        没有读数就不出现读数位：占位的「—」看着像测出了 0。
        数字只在连接上、并且真的收到样本之后才出现。
      */}
      <If when={bpm() !== null}>
        <View class="flex-row items-baseline" style={{ gap: 6 }}>
          <Text
            style={{
              color: c().label1,
              fontSize: 28,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {String(bpm())}
          </Text>
          <Text style={{ color: c().label3, fontSize: 12 }}>次/分</Text>
          <View style={{ flex: 1 }} />
          <If when={zoneMeta() !== null}>
            <Text style={{ color: zoneColor(zone(), c()), fontSize: 11, fontWeight: "600" }}>
              {zoneMeta()?.label ?? ""}
            </Text>
          </If>
        </View>
      </If>

      <If when={samples().length > 0}>
        <HeartRateSparkline
          samples={samples()}
          maxHrBpm={props.maxHrBpm}
          live={props.state === "connected"}
        />
      </If>
      {/* 连上但第一帧曲线还没来时用区间条当强度表；没连上就不占位。 */}
      <If when={samples().length === 0 && props.state === "connected"}>
        <ZoneBar {...props} />
      </If>

      {/* 状态说明：搜索中 / 没找到 / 连接中 / 连接失败各有各的话。 */}
      <If when={line() !== null}>
        <Text
          class="line-clamp-2"
          style={{
            color:
              props.state === "error" || props.state === "not-found" ? c().warning : c().label3,
            fontSize: 10,
          }}
        >
          {line() ?? ""}
        </Text>
      </If>
      <If when={device() !== null}>
        <Text class="line-clamp-1" style={{ color: c().label3, fontSize: 10 }}>
          {device() ?? ""}
        </Text>
      </If>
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

/** 抽屉：设备与连接入口常驻；读数 / 曲线 / 区间只在真有数据时出现。 */
export function HeartRateSheet(props: HeartRateViewProps) {
  const c = () => palette();
  const insetRight = () => (props.insetRight ?? 0) + 8;
  // 与动作详情抽屉同一套：纯色淡灰 + 投影，把手能拖。
  const drag = createDrawerDrag({ onDismiss: () => props.onClose?.() });
  const bpm = () => props.liveBpm ?? null;
  const zone = () => currentZone(props);
  const zoneMeta = () => (zone() < 0 ? null : (ZONES[zone()] ?? null));
  const summary = () => props.summary ?? null;
  const samples = () => props.samples ?? [];
  const device = () => props.deviceName ?? null;
  const tracked = () => summary()?.zoneSeconds.reduce((sum, value) => sum + value, 0) ?? 0;
  const connected = () => props.state === "connected";
  const canConnect = () => props.onConnect !== undefined && props.state !== "unsupported";
  const line = () => statusLine(props);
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
          <If when={isBusy(props)}>
            <Spinner size={12} color={c().accent} testID="heart-spinner" />
          </If>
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
          {/*
            读数区跟着「有没有数字」走：没连上就整块不出现，
            而不是先摆一个「— 次/分」再挂一句空状态。
          */}
          <If when={bpm() !== null}>
            <View class="flex-col" style={{ gap: 8 }}>
              <View class="flex-row items-baseline" style={{ gap: 6 }}>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 34,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {String(bpm())}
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
          </If>

          {/* 曲线：有样本才画；没样本不画空图。 */}
          <If when={samples().length > 0}>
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
                samples={samples()}
                maxHrBpm={props.maxHrBpm}
                height={props.narrow ? 132 : 156}
                live={connected()}
              />
            </View>
          </If>

          {/* 区间时长：结算摘要到了才有，之前连行都不出现。 */}
          <If when={summary() !== null}>
            <View class="flex-col" style={{ gap: 6 }}>
              <View style={{ height: 1, backgroundColor: c().separator }} />
              <View class="flex-row items-center" style={{ gap: 6 }}>
                <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
                  本次区间时长
                </Text>
                <View style={{ flex: 1 }} />
                <Text style={{ color: c().label3, fontSize: 10 }}>
                  {`计 ${formatDuration(tracked())}`}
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
          </If>

          <View style={{ height: 1, backgroundColor: c().separator }} />

          {/* 设备：进出都靠这里，所以常驻。 */}
          <View class="flex-col" style={{ gap: 6 }}>
            <View class="flex-row items-center" style={{ gap: 6 }}>
              <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>设备</Text>
              <View style={{ flex: 1 }} />
              <If when={device() !== null}>
                <Text style={{ color: c().label1, fontSize: 12 }}>{device() ?? ""}</Text>
              </If>
            </View>
            <View
              role="button"
              testID="heart-connect"
              accessibilityLabel={connected() ? "断开心率带" : "连接最近的心率设备"}
              onPress={canConnect() ? onToggle : undefined}
              class="flex-row items-center justify-center"
              style={{
                marginTop: 2,
                height: 36,
                gap: 6,
                borderRadius: 10,
                backgroundColor: canConnect() ? c().fill4 : c().fill3,
                opacity: canConnect() ? 1 : 0.6,
              }}
              hoverStyle={canConnect() ? { backgroundColor: c().fill5 } : undefined}
            >
              <If when={canConnect() && isBusy(props)}>
                <Spinner size={12} color={c().accent} testID="heart-spinner" />
              </If>
              <Text
                style={{
                  color: canConnect() ? c().label1 : c().label3,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                {canConnect() ? connectLabel(props) : "这个构建未接入蓝牙心率"}
              </Text>
            </View>
            <If when={line() !== null}>
              <Text
                style={{
                  color:
                    props.state === "error" || props.state === "not-found"
                      ? c().warning
                      : c().label3,
                  fontSize: 11,
                }}
              >
                {line() ?? ""}
              </Text>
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
