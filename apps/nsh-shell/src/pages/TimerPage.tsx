// NSH 绑定待 M0 验证后接入。
// 本文件只渲染宿主提供的番茄钟视图模型：不 import 任何 NSH 模块，
// 不读系统时钟、不计算剩余时间、不发任何语义命令；剩余时间与轮次由宿主按 endsAt 锚点换算后传入。

export type TimerStatus = "idle" | "running" | "paused";
export type TimerCommand = "start" | "pause" | "resume" | "skip" | "reset";

export interface TimerPageProps {
  readonly modeLabel: string;
  readonly status: TimerStatus;
  /** 剩余时间文案（mm:ss） */
  readonly remainingLabel: string;
  readonly remainingMs: number;
  readonly phaseTotalMs: number;
  /** 当前轮次（0 起）与总轮数，用于轮次指示点 */
  readonly cycleIndex: number;
  readonly cycles: number;
  readonly configLabel: string;
  readonly footnote?: string;
  readonly onCommand: (command: TimerCommand) => void;
}

const RING_RADIUS = 54;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** 番茄钟页：环形进度 + 轮次点 + 语义命令按钮。 */
export function TimerPage(props: TimerPageProps) {
  const ratio = props.phaseTotalMs > 0 ? Math.max(0, Math.min(1, props.remainingMs / props.phaseTotalMs)) : 0;
  const commands: readonly { readonly command: TimerCommand; readonly label: string; readonly primary?: boolean }[] =
    props.status === "idle"
      ? [{ command: "start", label: "开始专注", primary: true }]
      : props.status === "running"
        ? [
            { command: "pause", label: "暂停", primary: true },
            { command: "skip", label: "跳过阶段" },
          ]
        : [
            { command: "resume", label: "继续", primary: true },
            { command: "reset", label: "重置" },
          ];

  return (
    <section className="rein-page" data-page="timer" data-active="true" aria-label="番茄钟">
      <div className="rein-page-head">
        <h1>番茄钟</h1>
        <span className="rein-muted rein-small">同步时间锚点与语义命令，不同步每一帧剩余时间</span>
      </div>

      <div className="rein-card">
        <svg className="rein-ring" viewBox="0 0 120 120" role="img" aria-label={`剩余 ${props.remainingLabel}`}>
          <circle className="rein-track" cx="60" cy="60" r={RING_RADIUS} />
          <circle
            className="rein-prog"
            cx="60"
            cy="60"
            r={RING_RADIUS}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE * (1 - ratio)}
          />
          <text x="60" y="60">
            {props.remainingLabel}
          </text>
          <text className="rein-sub" x="60" y="76">
            {props.modeLabel} · 第 {props.cycleIndex + 1} 轮
          </text>
        </svg>
        <div className="rein-dots" aria-hidden="true">
          {Array.from({ length: props.cycles }, (_, index) => (
            <i key={index} data-on={index < props.cycleIndex % Math.max(1, props.cycles)} />
          ))}
        </div>
        <div className="rein-btnrow" style={{ justifyContent: "center", marginTop: "12px" }}>
          {commands.map((item) => (
            <button
              key={item.command}
              type="button"
              className="rein-btn"
              data-variant={item.primary ? "primary" : undefined}
              onClick={() => props.onCommand(item.command)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="rein-muted rein-small" style={{ margin: "10px 0 0", textAlign: "center" }}>
          {props.configLabel}
        </p>
      </div>

      {props.footnote ? <p className="rein-muted rein-small">{props.footnote}</p> : null}
    </section>
  );
}
