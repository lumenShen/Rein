// UI 用例的本机数据种子。
//
// 背景：壳不再用演示数据冒充真实数据——没有自己写过日程的人，界面就该是空的。
// 于是「有数据时界面怎么显示」这类用例必须**自己造数据**，而不是借 `DEMO_ITEMS`。
// 这里用生产代码里的 `emptyRecord` 造记录，保证种子的形状与真实写入一致
// （少一个字段就会在展开、同步或映射时炸掉，那种事故不该只在线上发生）。

import { emptyRecord, type LocalAgendaRecord } from "../src/host/local/model";

/** 本机存储键（与 `src/host/local/store.ts` 的 `LOCAL_STORE_KEY` 一致）。 */
const LOCAL_KEY = "rein.local.v1";

export interface SeedItem {
  readonly title: string;
  readonly start_at_utc: number;
  readonly end_at_utc: number;
  readonly source_plugin?: string;
  readonly status?: string;
  readonly priority?: string | null;
  readonly note?: string | null;
  readonly recurrence?: LocalAgendaRecord["recurrence"];
  readonly series_id?: string | null;
  readonly workout?: LocalAgendaRecord["workout"];
  readonly check_in?: LocalAgendaRecord["check_in"];
  readonly location?: string | null;
}

/** 今天某个时刻的毫秒（按本地日历）。 */
export function todayAt(hours: number, minutes = 0): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0).getTime();
}

/** 把若干条日程包成可传给 `open(..., { storage })` 的对象。 */
export function seedStorage(items: readonly SeedItem[]): Record<string, string> {
  const now = Date.now();
  const agenda: LocalAgendaRecord[] = items.map((item, index) => ({
    ...emptyRecord({
      // 服务器形状的 id：这些条目在测试里也可能被推到假服务器。
      item_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      start_at_utc: item.start_at_utc,
      end_at_utc: item.end_at_utc,
      now,
      opId: `op_00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    }),
    title: item.title,
    source_plugin: item.source_plugin ?? "rein.app",
    status: item.status ?? "confirmed",
    priority: item.priority ?? "normal",
    note: item.note ?? null,
    recurrence: item.recurrence ?? null,
    series_id: item.series_id ?? null,
    workout: item.workout ?? null,
    check_in: item.check_in ?? null,
    location: item.location ?? null,
    // 种进来的数据是「本机已有的」：不是待同步的脏数据，否则一开窗口就会往服务器推。
    dirty: false,
    origin: "local",
  }));
  return {
    [LOCAL_KEY]: JSON.stringify({
      version: 1,
      device_id: "dev_00000000-0000-4000-8000-000000000001",
      account_id: "local",
      seq: agenda.length,
      agenda,
      tombstones: [],
      memories: [],
      tracks: [],
      server_key: null,
      updated_at: now,
    }),
  };
}

/** 一条训练记录（`rein.fitness` 来源），标题与动作组都按真实形状给。 */
export function workoutItem(input: {
  readonly title: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly exercises?: readonly { readonly name: string; readonly weight: number; readonly reps: number }[];
}): SeedItem {
  return {
    title: input.title,
    start_at_utc: input.startAt,
    end_at_utc: input.endAt,
    source_plugin: "rein.fitness",
    status: "completed",
    workout: {
      exercises: (input.exercises ?? []).map((exercise) => ({
        name: exercise.name,
        sets: [{ weight_kg: exercise.weight, reps: exercise.reps, warmup: false }],
      })),
    },
  };
}
