// 仅测试用心率状态入口：把「搜索中 / 没找到 / 连接中 / 连接失败 / 未连接」五种
// 状态各摆一张抽屉，用来钉住两件事：
//
// 1. 没连上时**不出现占位符与空状态**（没有「—」、没有空曲线、没有全 0 的区间表）；
// 2. 每种状态各自说清楚，按钮在搜索/连接时带转圈，失败后是「重新连接」。

import { View, mount } from "nsh";

import { HeartRateCard, HeartRateSheet } from "../src/pages/session/HeartRateView";

function Harness() {
  return (
    <View class="flex-col" style={{ gap: 12, padding: 12 }}>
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
      <HeartRateCard
        narrow={false}
        open
        samples={[]}
        liveBpm={null}
        state="scanning"
        deviceName={null}
        maxHrBpm={190}
        summary={null}
      />

      <HeartRateSheet
        narrow={false}
        open
        insetRight={0}
        samples={[]}
        liveBpm={null}
        state="idle"
        deviceName={null}
        maxHrBpm={190}
        summary={null}
        onClose={() => undefined}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
      />
      <HeartRateSheet
        narrow={false}
        open
        insetRight={0}
        samples={[]}
        liveBpm={null}
        state="scanning"
        deviceName={null}
        maxHrBpm={190}
        summary={null}
        onClose={() => undefined}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
      />
      <HeartRateSheet
        narrow={false}
        open
        insetRight={0}
        samples={[]}
        liveBpm={null}
        state="not-found"
        deviceName={null}
        maxHrBpm={190}
        summary={null}
        onClose={() => undefined}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
      />
      <HeartRateSheet
        narrow={false}
        open
        insetRight={0}
        samples={[]}
        liveBpm={null}
        state="connecting"
        deviceName="Polar H10"
        maxHrBpm={190}
        summary={null}
        onClose={() => undefined}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
      />
      <HeartRateSheet
        narrow={false}
        open
        insetRight={0}
        samples={[]}
        liveBpm={null}
        state="error"
        deviceName={null}
        message="蓝牙未开启"
        maxHrBpm={190}
        summary={null}
        onClose={() => undefined}
        onConnect={() => undefined}
        onDisconnect={() => undefined}
      />
    </View>
  );
}

mount(Harness);
