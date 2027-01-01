import { Text, View, mount, signal } from "nsh";
import { ElasticScrollView } from "../src/components/ElasticScrollView.tsx";

function stageLabel(stage: string): string {
  if (stage === "pulling") return "PULLING";
  if (stage === "armed") return "ARMED";
  if (stage === "committed") return "COMMITTED";
  return "IDLE";
}

function ElasticPullFixture() {
  const overscroll = signal(0);
  const scrollY = signal(0);
  const peakUp = signal(0);
  const stage = signal("IDLE");
  const starts = signal(0);
  const commits = signal(0);
  const detail = signal("-");

  return (
    <View style={{ width: "100%", height: "100%", backgroundColor: "#fff" }}>
      <View class="flex-row" style={{ gap: 10, padding: 4 }}>
        <Text testID="ep-offset">{`OFFSET ${overscroll().toFixed(1)}`}</Text>
        <Text testID="ep-scroll-y">{`SCROLLY ${Math.round(scrollY())}`}</Text>
        <Text testID="ep-peak">{`PEAK ${peakUp().toFixed(1)}`}</Text>
      </View>
      <View class="flex-row" style={{ gap: 10, padding: 4 }}>
        <Text testID="ep-stage">{`STAGE ${stage()}`}</Text>
        <Text testID="ep-starts">{`STARTS ${starts()}`}</Text>
        <Text testID="ep-commits">{`COMMITS ${commits()}`}</Text>
      </View>
      <Text testID="ep-detail" style={{ padding: 4 }}>{`DETAIL ${detail()}`}</Text>
      <View style={{ flex: 1, minHeight: 0 }}>
        <ElasticScrollView
          testID="ep-scroll"
          style={{ flex: 1 }}
          contentStyle={{ padding: 8, gap: 8 }}
          onTopPullStart={() => starts.update((n) => n + 1)}
          onPullStageChange={(s) => stage.set(stageLabel(s))}
          onPullTopCommitDetail={(d) => {
            commits.update((n) => n + 1);
            detail.set(`${d.offset_px.toFixed(1)} ${d.velocity_px_ms.toFixed(3)}`);
          }}
          onOverscrollChange={(y) => {
            overscroll.set(y);
            if (y > peakUp()) peakUp.set(y);
          }}
          onScroll={(event) => scrollY.set(event.offset.y)}
        >
          <View testID="ep-top-card" style={{ height: 200, backgroundColor: "#cfe3ff" }} />
          <View testID="ep-filler" style={{ height: 1600, backgroundColor: "#e5e5e5" }} />
        </ElasticScrollView>
      </View>
    </View>
  );
}

mount(ElasticPullFixture);
