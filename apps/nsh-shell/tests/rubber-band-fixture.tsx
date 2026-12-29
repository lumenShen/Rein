import { Text, View, mount, signal } from "nsh";
import { RubberBandScrollView } from "../src/components/RubberBandScrollView.tsx";

function RubberBandFixture() {
  const overscroll = signal(0);
  const scrollY = signal(0);

  return (
    <View style={{ width: "100%", height: "100%", backgroundColor: "#f5f5f5" }}>
      <Text testID="rb-offset" style={{ padding: 4 }}>{`OFFSET ${overscroll().toFixed(1)}`}</Text>
      <Text testID="rb-scroll-y" style={{ padding: 4 }}>{`SCROLLY ${Math.round(scrollY())}`}</Text>
      <View style={{ flex: 1, minHeight: 0 }}>
        <RubberBandScrollView
          testID="rb-scroll"
          style={{ flex: 1 }}
          contentStyle={{ padding: 16, gap: 16 }}
          onOverscrollChange={(y) => overscroll.set(y)}
          onScroll={(event) => scrollY.set(event.offset.y)}
        >
          <View testID="rb-top-card" style={{ height: 180, backgroundColor: "#4a90e2" }} />
          <View style={{ height: 1400, backgroundColor: "#d8d8d8" }} />
        </RubberBandScrollView>
      </View>
    </View>
  );
}

mount(RubberBandFixture);
