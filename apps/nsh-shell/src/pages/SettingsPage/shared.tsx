// 设置页共用纯逻辑辅助：运行时长格式化。
// 按钮、输入框、通知横幅与卡片头/脚注已统一迁移至 `src/ui/controls.tsx`（Apple 设计原语）。

export function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时 ${min % 60} 分`;
  const days = Math.floor(hr / 24);
  return `${days} 天 ${hr % 24} 小时`;
}
