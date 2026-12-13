// 跑步页的测试入口：不依赖 App，也不依赖 Service。
//
// 用 `ReplayRunSource` 把一条 5 分钟的轨迹按 100ms/帧推进，验证
// ready → running ⇄ paused → summary 的真实交互与 Canvas 绘制。
// 右上角的 `test-finish` 是测试专用按钮，生产页面没有。

import { Text, View, mount, signal } from "nsh";

import { RunPage } from "../src/pages/RunPage";
import type { RunPhase } from "../src/pages/RunPage";
import { formatKm, type RunPoint, type RunSummary } from "../src/lib/run";
import { ReplayRunSource, demoRunTrack } from "../src/lib/runSession";
import { palette } from "../src/theme";

function Harness() {
  const c = () => palette();
  const phase = signal<RunPhase>("ready");
  const elapsedMs = signal(0);
  const distanceM = signal(0);
  const pace = signal<number | null>(null);
  const autoPaused = signal(false);
  const points = signal<readonly RunPoint[]>([]);
  const summary = signal<RunSummary | null>(null);
  const source = new ReplayRunSource(demoRunTrack(300));
  let timer: ReturnType<typeof setInterval> | null = null;

  const tick = async () => {
    const next = await source.tick();
    elapsedMs.set(next.elapsedMs);
    distanceM.set(next.distanceM);
    pace.set(next.paceSPerKm);
    autoPaused.set(next.autoPaused);
    points.set(next.points);
  };

  const start = async () => {
    await source.start({ goal: { kind: "open" } });
    phase.set("running");
    if (timer === null) {
      timer = setInterval(() => {
        void tick();
      }, 100);
    }
    void tick();
  };

  const finish = async () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    const next = await source.finish();
    summary.set(next);
    elapsedMs.set(next.movingS * 1_000);
    distanceM.set(next.distanceM);
    phase.set("summary");
  };

  return (
    <View style={{ flex: 1 }}>
      <RunPage
        narrow={false}
        phase={phase()}
        elapsedMs={elapsedMs()}
        distanceM={distanceM()}
        paceSPerKm={pace()}
        autoPaused={autoPaused()}
        gpsText="演示轨迹 · 未接入定位"
        points={points()}
        goal={{ kind: "open" }}
        autoPause
        summary={summary()}
        demo
        error={null}
        saving={false}
        manualKm={formatKm(distanceM())}
        hr={{
          samples: [],
          liveBpm: null,
          state: "unsupported",
          deviceName: null,
          message: "测试环境没有心率桥接层",
          summary: null,
          maxHrBpm: 190,
        }}
        hrOpen={false}
        onGoal={() => undefined}
        onAutoPause={() => undefined}
        onStart={() => void start()}
        onPause={() => {
          void source.pause();
          phase.set("paused");
        }}
        onResume={() => {
          void source.resume();
          phase.set("running");
        }}
        onFinish={() => void finish()}
        onDiscard={() => {
          if (timer !== null) clearInterval(timer);
          phase.set("ready");
        }}
        onSave={() => undefined}
        onManualKm={() => undefined}
        onClose={() => {
          if (timer !== null) clearInterval(timer);
          phase.set("ready");
        }}
        onOpenHr={() => undefined}
        onCloseHr={() => undefined}
      />
      {/* 测试专用：跳过 5 秒长按，直接结算 */}
      <View
        role="button"
        testID="test-finish"
        accessibilityLabel="测试结算"
        onPress={() => void finish()}
        class="items-center justify-center"
        style={{
          position: "absolute",
          right: 16,
          top: 60,
          width: 88,
          height: 32,
          borderRadius: 8,
          backgroundColor: c().fill4,
          zIndex: 30,
        }}
      >
        <Text style={{ color: c().label2, fontSize: 11 }}>测试结算</Text>
      </View>
    </View>
  );
}

mount(Harness);
