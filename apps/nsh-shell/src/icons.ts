// NSH 绑定待 M0 验证后接入。
// 本文件只包含图标路径数据：不 import 任何 NSH 模块，不含业务规则或数据访问。
// 路径取自 apps/nsh-shell/prototype/shell.html 的原型实现，viewBox 统一为 24×24。

export const ICONS = {
  calendar: "M4 5h16v14H4zM4 9h16M8 3v4M16 3v4",
  chat: "M4 5h16v11H9l-5 4z",
  timer: "M12 7v5l3 2M9 2h6M12 21a8 8 0 100-16 8 8 0 000 16z",
  plugin: "M10 3h4v3h3a2 2 0 012 2v3h-3v4h-3v-4h-2v4H8v-4H5V8a2 2 0 012-2h3z",
  gear: "M12 8a4 4 0 100 8 4 4 0 000-8zM4 12h2M18 12h2M12 4v2M12 18v2",
  sidebar: "M4 5h16v14H4zM9 5v14",
  chevL: "M15 5l-7 7 7 7",
  chevR: "M9 5l7 7-7 7",
  plus: "M12 5v14M5 12h14",
  search: "M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4",
  history: "M12 8v4.5l3 1.8M3 12a9 9 0 1 0 2.6-6.4M3 4v5h5",
  send: "M12 19V6M6 12l6-6 6 6",
  spark: "M12 3.5l1.7 4.9 4.8 1.6-4.8 1.6L12 16.5l-1.7-4.9L5.5 10l4.8-1.6z",
  play: "M8 5v14l11-7z",
  pause: "M9 5v14M15 5v14",
  skip: "M6 5v14l8-7zM18 5v14",
  reset: "M4 12a8 8 0 108-8M4 4v5h5",
  x: "M6 6l12 12M18 6L6 18",
  stop: "M7 7h10v10H7z",
  user: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 20c1.5-4 5-5 8-5s6.5 1 8 5",
  sync: "M4 12a8 8 0 0114-5M20 12a8 8 0 01-14 5M18 3v4h-4M6 21v-4h4",
  lock: "M7 11V8a5 5 0 0110 0v3M5 11h14v9H5z",
  palette: "M12 3a9 9 0 100 18c1.5 0 2-1 2-2 0-1.5-1-2-1-3 0-1 1-2 2.5-2H17a4 4 0 004-4c0-4-4-7-9-7z",
  more: "M5.5 12h.01M12 12h.01M18.5 12h.01",
  grid: "M4 5h16v14H4zM4 10h16M4 15h16M10 5v14",
  bowl: "M4 11h16a8 8 0 01-16 0zM9 4c0 1.6 1 2.2 1 3.6M14 4c0 1.6 1 2.2 1 3.6",
  // 哑铃：两侧配重片 + 中间横杠。
  dumbbell: "M3 9v6M6 7v10M18 7v10M21 9v6M6 12h12",
  // 心率卡的心形（描边）。
  heart: "M12 20s-7-4.6-7-9.6A4.2 4.2 0 0112 7.6a4.2 4.2 0 017 2.8C19 15.4 12 20 12 20z",
  // 完成一组的对勾。
  check: "M5 12.5l4.5 4.5L19 7.5",
  // 拖动排序的抓手：六个点。
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  // 收起（向下）。
  chevD: "M6 9l6 6 6-6",
} as const;

export type IconName = keyof typeof ICONS;
