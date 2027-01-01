import { Text, View, mount, signal } from "nsh";
import { RubberBandList, type RubberBandListHandle } from "../src/components/RubberBandList.tsx";

const ROWS = Array.from({ length: 30 }, (_, i) => ({ id: `row-${i}`, label: `ROW ${i}` }));

function stageLabel(stage: string): string {
  if (stage === "pulling") return "PULLING";
  if (stage === "armed") return "ARMED";
  if (stage === "committed") return "COMMITTED";
  return "IDLE";
}

function RubberBandListFixture() {
  const overscroll = signal(0);
  const scrollY = signal(0);
  const peakDown = signal(0);
  const peakUp = signal(0);
  const stage = signal("IDLE");
  const commits = signal(0);
  const detail = signal("-");
  let listHandle: RubberBandListHandle | null = null;

  return (
    <View style={{ width: "100%", height: "100%", backgroundColor: "#fff" }}>
      <View class="flex-row" style={{ gap: 10, padding: 4 }}>
        <Text testID="rbl-offset">{`OFFSET ${overscroll().toFixed(1)}`}</Text>
        <Text testID="rbl-scroll-y">{`SCROLLY ${Math.round(scrollY())}`}</Text>
        <View
          testID="rbl-jump"
          role="button"
          accessibilityLabel="跳到第26行"
          onPress={() => listHandle?.scrollToIndex({ index: 26, animated: false })}
          style={{ paddingLeft: 6, paddingRight: 6 }}
        >
          <Text>JUMP</Text>
        </View>
      </View>
      <View class="flex-row" style={{ gap: 10, padding: 4 }}>
        <Text testID="rbl-peaks">{`PEAKS ${peakDown().toFixed(1)} ${peakUp().toFixed(1)}`}</Text>
        <Text testID="rbl-stage">{`STAGE ${stage()}`}</Text>
        <Text testID="rbl-commits">{`COMMITS ${commits()}`}</Text>
      </View>
      <Text testID="rbl-detail" style={{ padding: 4 }}>{`DETAIL ${detail()}`}</Text>
      <RubberBandList
        testID="rb-list"
        each={ROWS}
        keyExtractor={(row) => row.id}
        style={{ flex: 1, minHeight: 0, width: "100%" }}
        contentStyle={{ padding: 8, gap: 6 }}
        scrollRef={(handle) => {
          listHandle = handle;
        }}
        onOverscrollChange={(y) => {
          overscroll.set(y);
          if (y < peakDown()) peakDown.set(y);
          if (y > peakUp()) peakUp.set(y);
        }}
        onScroll={(event) => scrollY.set(event.offset.y)}
        onPullBottomStageChange={(s) => stage.set(stageLabel(s))}
        onPullBottomCommit={(d) => {
          commits.update((n) => n + 1);
          detail.set(`${d.offset_px.toFixed(1)} ${d.velocity_px_ms.toFixed(3)}`);
        }}
      >
        {(row) => (
          <View testID={`rbl-${row().id}`} style={{ height: 100, backgroundColor: "#e9e9e9", justifyContent: "center", paddingLeft: 12 }}>
            <Text>{row().label}</Text>
          </View>
        )}
      </RubberBandList>
    </View>
  );
}

mount(RubberBandListFixture);
