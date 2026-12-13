// 仅测试用心率入口：用真实样本渲染 `HeartRateCard` / `HeartRateSheet`。
//
// 这里要验证的是「有样本时不会崩」：Canvas 的 draw 会真的跑一遍
// `chartGeometry`（600 个点、一个尖峰、一段断档），空态则渲染引导文案。
// 纯函数的数值口径在 `heart-rate.test.mjs` 里，这里只管渲染路径。

import { View, mount } from "nsh";

import { summarize } from "../src/lib/heartRate";
import { HeartRateCard, HeartRateSheet } from "../src/pages/session/HeartRateView";

const START = 1_700_000_000_000;

function sampleAt(second: number, bpm: number) {
  return { atMs: START + second * 1_000, bpm };
}

const samples = Array.from({ length: 600 }, (_, second) =>
  sampleAt(second, 108 + Math.round(22 * Math.sin(second / 45))),
);
// 一个尖峰：摘要的 max_bpm 必须能在图上找到。
samples[300] = sampleAt(300, 178);
// 一段断档：休息时设备停止上报，曲线应当断开。
samples.splice(420, 30);

const summary = summarize(samples, { kind: "manual", bpm: 190 });

function Harness() {
  return (
    <View class="flex-col" style={{ gap: 12, padding: 12 }}>
      <HeartRateCard
        narrow={false}
        open
        samples={samples}
        liveBpm={178}
        state="connected"
        deviceName="Polar H10"
        maxHrBpm={190}
        summary={summary}
      />
      <HeartRateCard
        narrow={false}
        open
        samples={[]}
        liveBpm={null}
        state="idle"
        deviceName={null}
        maxHrBpm={190}
        summary={null}
      />
      <HeartRateSheet
        narrow={false}
        open
        insetRight={0}
        samples={samples}
        liveBpm={178}
        state="connected"
        deviceName="Polar H10"
        maxHrBpm={190}
        summary={summary}
        onClose={() => undefined}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
      />
    </View>
  );
}

mount(Harness);
