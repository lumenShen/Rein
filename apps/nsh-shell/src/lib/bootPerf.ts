// 启动耗时埋点（零依赖：可被 `node --test` 直接 import，不依赖 NSH 运行时）。
//
// 目的：启动链上每一段（模块求值、首帧、本机数据、服务器秒回、后台任务）都能在真机
// `adb logcat` 里看到一行 `[boot] +<elapsed>ms (+<gap>ms) <name> <detail>`，从而判断
// 「空白 / 卡住数十秒」到底花在哪一段，而不是靠猜。开销只有一次 Date.now() 与一行日志。

export interface BootPerfEntry {
  /** 埋点名字（短、稳定，便于 grep）。 */
  readonly name: string;
  /** 相对启动起点的毫秒数。 */
  readonly elapsedMs: number;
  /** 距上一个埋点的间隔毫秒数。 */
  readonly gapMs: number;
  /** 可选附加说明（条数、大小、耗时等），不要放用户数据。 */
  readonly detail?: string;
}

export interface BootPerfOptions {
  /** 时钟：默认优先 performance.now()，否则 Date.now()。 */
  readonly now?: () => number;
  /** 日志出口：默认 console.log；传 `undefined` 时不打印只记录。 */
  readonly log?: ((line: string) => void) | undefined;
  /** 相邻埋点间隔超过此值（毫秒）时在日志里标 `STALL`，默认 80ms。 */
  readonly stallMs?: number;
}

export interface BootPerf {
  /** 记录一个埋点；返回相对启动起点的毫秒数。 */
  mark(name: string, detail?: string): number;
  /** 已记录的埋点快照。 */
  entries(): readonly BootPerfEntry[];
  /** 相邻埋点中超过阈值的「长间隔」。 */
  stalls(): readonly BootPerfEntry[];
  /** 一行汇总：各阶段耗时 + 长间隔列表。 */
  summary(): string;
}

function defaultNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf !== undefined && typeof perf.now === "function") {
    return perf.now();
  }
  return Date.now();
}

function formatMs(value: number): string {
  return `${Math.round(value * 10) / 10}ms`;
}

export function createBootPerf(options: BootPerfOptions = {}): BootPerf {
  const now = options.now ?? defaultNow;
  const log = options.log === undefined ? (line: string) => console.log(line) : options.log;
  const stallMs = options.stallMs ?? 80;
  const start = now();
  let previous = start;
  const list: BootPerfEntry[] = [];

  const mark = (name: string, detail?: string): number => {
    const at = now();
    const elapsedMs = Math.max(0, at - start);
    const gapMs = Math.max(0, at - previous);
    previous = at;
    const entry: BootPerfEntry =
      detail === undefined
        ? { name, elapsedMs, gapMs }
        : { name, elapsedMs, gapMs, detail };
    list.push(entry);
    if (log !== undefined) {
      const stall = gapMs >= stallMs && list.length > 1 ? " STALL" : "";
      const tail = detail === undefined ? "" : ` ${detail}`;
      log(`[boot] +${formatMs(elapsedMs)} (+${formatMs(gapMs)}${stall}) ${name}${tail}`);
    }
    return elapsedMs;
  };

  const stalls = (): readonly BootPerfEntry[] =>
    list.filter((entry, index) => index > 0 && entry.gapMs >= stallMs);

  const summary = (): string => {
    const marks = list.map((entry) => `${entry.name}=${formatMs(entry.elapsedMs)}`).join(" ");
    const stalled = stalls()
      .map((entry) => `${entry.name}(+${formatMs(entry.gapMs)})`)
      .join(",");
    return `[boot] summary ${marks}${stalled.length > 0 ? ` stalls=${stalled}` : ""}`;
  };

  return {
    mark,
    entries: () => list.slice(),
    stalls,
    summary,
  };
}

/** 进程内单例：整个应用共用一条启动时间线。 */
export const bootPerf: BootPerf = createBootPerf();
