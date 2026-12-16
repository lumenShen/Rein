// 启动占位：本地数据读完之前显示，而不是把「还没加载」画成一片空日程。
//
// 为什么要单独一屏而不是直接画壳：启动链在渲染完成后才开始读数据，若此刻就建整棵
// AppShell（含全部页面的 props 投影），首帧既慢又是一个空壳；先画这块占位、等本机主数据
// 就绪后再一次性渲染带数据的壳，用户第一眼看到的是「正在读取本机数据…」。

import { Text, View } from "nsh";
import { palette } from "../theme";

export interface BootSplashProps {
  readonly narrow?: boolean;
  /** 当前阶段说明（如「正在读取本机数据…」）。 */
  readonly label?: string;
}

export function BootSplash(props: BootSplashProps) {
  const c = palette();
  return (
    <View
      class="flex-1 items-center justify-center"
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 14,
        padding: 24,
        backgroundColor: c.winBg,
      }}
    >
      <View
        class="items-center justify-center"
        style={{
          width: 52,
          height: 52,
          borderRadius: 16,
          backgroundColor: c.accentSoft,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={{ color: c.accent, fontSize: 22, fontWeight: 700 }}>R</Text>
      </View>
      <Text style={{ color: c.label1, fontSize: props.narrow === true ? 17 : 19, fontWeight: 600 }}>
        Rein
      </Text>
      <Text style={{ color: c.label2, fontSize: 13, textAlign: "center" }}>
        {props.label ?? "正在读取本机数据…"}
      </Text>
    </View>
  );
}
