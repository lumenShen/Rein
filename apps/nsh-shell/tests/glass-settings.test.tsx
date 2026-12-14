// 设置页「画面档位 / 分辨率除数」的投影验收。
//
// 这两条不是宿主事实，而是客户端偏好；它们从 `DemoState` 投影成两个 `choice` 分区，
// 由 `App.tsx` 的 `onChoice` 按 **item id** 分派（不按标题——标题是文案）。
// 所以这里钉三件事：
// - 两个分区真的被投影出来，并且放在「外观」这一组（`choice` → appearance）；
// - 选中态跟着 state 走；
// - 每个 item 的 id 都能被 `lib/glass` 的映射解析回同一档位 / 除数，否则分派会错位。

import { expect, test } from "nsh/test";

import * as demo from "../src/demo";
import { divisorFromChoiceId, qualityFromChoiceId } from "../src/lib/glass";
import type { SettingsSectionView } from "../src/pages/SettingsPage";

type ChoiceSection = Extract<SettingsSectionView, { kind: "choice" }>;

function host(): demo.SettingsHostFacts {
  return {
    accountId: null,
    connected: false,
    devices: [],
    devicesError: false,
    sync: null,
    syncError: false,
  };
}

function choiceSections(quality: "low" | "medium" | "high", divisor: 1 | 2 | 4): ChoiceSection[] {
  const state = {
    ...demo.initialDemoState(),
    glassQuality: quality,
    glassDivisor: divisor,
  };
  return demo
    .demoSettingsProps(state, host())
    .sections.filter((section): section is ChoiceSection => section.kind === "choice");
}

function byTitle(sections: readonly ChoiceSection[], title: string): ChoiceSection {
  const hit = sections.find((section) => section.title === title);
  expect(hit).toBeDefined();
  return hit as ChoiceSection;
}

test("设置投影里有「画面档位」与「分辨率除数」两个 choice 分区", () => {
  const sections = choiceSections("high", 2);
  expect(byTitle(sections, "画面档位").items.length).toBe(3);
  expect(byTitle(sections, "分辨率除数").items.length).toBe(3);
});

test("画面档位的选中态跟着 state 走", () => {
  for (const quality of ["low", "medium", "high"] as const) {
    const section = byTitle(choiceSections(quality, 2), "画面档位");
    const pressed = section.items.filter((item) => item.pressed === true);
    expect(pressed.length).toBe(1);
    expect(qualityFromChoiceId(pressed[0].id)).toBe(quality);
  }
});

test("分辨率除数的选中态跟着 state 走，id 能解析回同一个除数", () => {
  for (const divisor of [1, 2, 4] as const) {
    const section = byTitle(choiceSections("high", divisor), "分辨率除数");
    const pressed = section.items.filter((item) => item.pressed === true);
    expect(pressed.length).toBe(1);
    expect(divisorFromChoiceId(pressed[0].id)).toBe(divisor);
  }
});

test("每个 item 的 id 都能解析：分派不会落到「无匹配」", () => {
  const sections = choiceSections("low", 4);
  for (const item of byTitle(sections, "画面档位").items) {
    expect(qualityFromChoiceId(item.id)).not.toBeNull();
  }
  for (const item of byTitle(sections, "分辨率除数").items) {
    expect(divisorFromChoiceId(item.id)).not.toBeNull();
  }
});

test("两段脚注都说清「低档不画滤镜」与「当前材质」", () => {
  const sections = choiceSections("low", 4);
  expect(byTitle(sections, "分辨率除数").footnote ?? "").toContain("除数不生效");
  expect(byTitle(sections, "画面档位").footnote ?? "").toContain("当前：");
});
