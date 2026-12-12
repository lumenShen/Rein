// 仅测试用的设置页入口：用「设备列表读取失败 + 同步状态未知」的宿主事实渲染真实的
// `SettingsPage`，用来验证设置页在失败态下的界面（错误文案、重试入口、禁用按钮）。
//
// 放在 tests/ 里而不是 src/ 里：它只是测试脚手架，不属于壳的运行时。
import { Text, View, mount, signal } from "nsh";

import * as demo from "../src/demo";
import { SettingsPage } from "../src/pages/SettingsPage";

const HOST: demo.SettingsHostFacts = {
  accountId: "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813",
  connected: true,
  devices: null,
  devicesError: true,
  sync: null,
  syncError: true,
};

function Harness() {
  const retries = signal(0);
  return (
    <View class="flex-col">
      <Text testID="retry-count">{`retries=${retries()}`}</Text>
      <SettingsPage
        {...demo.demoSettingsProps(demo.initialDemoState(), HOST)}
        onAction={(id) => {
          if (id === "settings-retry") {
            retries.update((value) => value + 1);
          }
        }}
      />
    </View>
  );
}

mount(Harness);
