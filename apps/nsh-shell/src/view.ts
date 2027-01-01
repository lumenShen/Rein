// NSH 绑定待 M0 验证后接入。
// 本文件只声明壳的视图模型类型：不 import 任何 NSH 模块，不含业务规则或数据访问。
// 壳只按这些结构渲染并把交互回调上抛；数据投影与权限判断由宿主负责。

import type { IconName } from "./icons";
import type { ShellNavItem } from "./nav";

export type ShellPlatform = "macos" | "windows" | "linux";
export type ShellTheme = "light" | "dark";
export type ShellPageId =
  | "home"
  | "agenda"
  | "fitness"
  | "fitness-all"
  | "fitness-stats"
  | "nutrition"
  | "ai"
  /** 二级页：全部历史聊天合成页（与主页构成上下楼两层）。 */
  | "ai-history"
  | "ai-settings"
  /** 三级页：AI 控制中心里的模型服务商详情。 */
  | "ai-provider"
  | "timer"
  | "timetable"
  | "timetable-settings"
  | "plugins"
  | "settings";
export type ShellPane = "list" | "content";

export interface RailGroupView {
  readonly title: string;
  readonly items: readonly ShellNavItem[];
}

export interface RailAccountView {
  readonly avatarLabel: string;
  readonly nameLabel: string;
  readonly subLabel: string;
  readonly connected?: boolean;
  readonly serverLabel?: string;
}

export interface SyncView {
  /**
   * `local` = 本机模式：数据在本机可用，只是还没和服务器对上。
   * 它既不是「在线」（没有服务器）也不是「离线」（功能没坏），所以单独一档——
   * 用 offline 的警示色会让用户以为出错了。
   */
  readonly state: "online" | "syncing" | "offline" | "local";
  readonly label: string;
}

/* ── 工具栏 ── */

export type ToolbarButtonVariant = "plain" | "primary" | "back";

export interface ToolbarButtonView {
  readonly id: string;
  /** 覆盖默认 `tb-<id>` 测试标识（兼容旧页面里的稳定 id）。 */
  readonly testID?: string;
  readonly label?: string;
  readonly icon?: IconName;
  readonly variant?: ToolbarButtonVariant;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly ariaLabel?: string;
}

export interface ToolbarSegmentItemView {
  readonly id: string;
  readonly label: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly title?: string;
}

export interface ToolbarSegmentedView {
  readonly ariaLabel: string;
  readonly items: readonly ToolbarSegmentItemView[];
}

export interface ToolbarSearchView {
  readonly placeholder: string;
  readonly value: string;
  /** 手机端展开成整行搜索条时带关闭键 */
  readonly open?: boolean;
}

export interface ToolbarView {
  readonly lead: readonly ToolbarButtonView[];
  readonly title: string;
  /** 左侧分段控件（插件筛选） */
  readonly leadSegments?: ToolbarSegmentedView;
  /** 右侧分段控件（日程时间尺度） */
  readonly toolSegments?: ToolbarSegmentedView;
  readonly search?: ToolbarSearchView;
  readonly tools: readonly ToolbarButtonView[];
  /** 同步状态胶囊，窄容器隐藏 */
  readonly sync?: SyncView;
  /** 额外信息胶囊（如番茄钟的锚点说明），窄容器隐藏 */
  readonly pills?: readonly { readonly label: string }[];
}

/* ── 左二栏列表 ── */

export interface ListRowView {
  readonly id: string;
  readonly kind: "item" | "preset" | "plugin" | "setting";
  readonly title: string;
  readonly sub?: string;
  readonly meta?: string;
  /** 预设行把时间/备注放在标题之后；日程行放在标题之前 */
  readonly metaLast?: boolean;
  readonly icon?: IconName;
  readonly swatchSource?: string;
  readonly dotOn?: boolean;
  readonly badges?: readonly { readonly label: string; readonly tone?: "danger" | "accent" | "warn" }[];
  readonly selected?: boolean;
  readonly disabled?: boolean;
}

export interface ListSectionView {
  readonly title?: string;
  readonly rows: readonly ListRowView[];
}

export interface ListView {
  readonly title: string;
  readonly count?: string;
  readonly searchPlaceholder?: string;
  readonly sections: readonly ListSectionView[];
  readonly emptyHint?: string;
}

/* ── Tab Bar 与收纳面板 ── */

export interface TabBarView {
  readonly items: readonly ShellNavItem[];
  readonly activeId: string;
  /**
   * 手机端右侧常驻圆键（主页占位）。
   *
   * 以前这个位置是「按页面显隐」的搜索键：切到 AI / 运动 / 课表它就消失，
   * 主胶囊于是变宽，底栏每切一次页面就往两边抖一下。现在它常驻，
   * 底栏的几何与页面无关；搜索挪到了日程页顶栏左侧。
   */
  readonly homeLabel: string;
  readonly homeActive?: boolean;
}

export interface MorePanelView {
  /** 收纳面板是否展开；面板内容由 Tab Bar 的溢出项推导，不重复携带 */
  readonly open: boolean;
}

/* ── 常驻 AI 输入 ── */

/**
 * 输入条上的当前模型摘要。
 *
 * 只放「一眼要看到」的四件事：名字、是否配置、上下文大小、有没有配置被忽略。
 * 完整的服务商清单在模型选择 Sheet 与控制中心里——输入条不承载配置详情。
 */
export interface AiDockModelView {
  readonly configured: boolean;
  /** 展示名；未配置时为空，输入条的芯片自己写「配置模型」。 */
  readonly label: string;
  readonly providerName: string;
  /** 形如 "1M" / "128K"；服务商没声明时为空。 */
  readonly contextLabel: string;
  readonly supportsTools: boolean;
  /** 被忽略的配置条目数量。>0 时芯片带提醒点。 */
  readonly warningCount: number;
  /** 用户点名要但没找到的模型（服务端已退回默认模型）。 */
  readonly requestedMissing: string | null;
  /** 读取模型配置失败的原因；有值时芯片显示错误态，不假装「还没配」。 */
  readonly error?: string | null;
}

export type AiComposerAttachmentKind = "image" | "video" | "file";

export interface AiComposerAttachmentView {
  readonly id: string;
  readonly kind: AiComposerAttachmentKind;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  /** 图片预览地址（data URL / asset URL）；没有时显示文件图标。 */
  readonly previewUrl?: string | null;
  /** 附件解析状态：pending 期间禁发送/禁加号/不响应提及点击。 */
  readonly status?: "pending" | "ready";
  /** 文本类附件正文（发送时注入 prompt）。 */
  readonly text?: string;
  readonly sourcePath?: string | null;
}

/** 输入框粘贴 / 拖入的文件最小形状（NSH 的 File 与 RichEditor 粘贴结果都归一到这里）。 */
export interface PastedFileLike {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly file?: File | null;
  readonly data?: Uint8Array;
  readonly uris?: readonly string[];
  readonly status?: "read" | "tooLarge";
}

export interface AiDockView {
  /** AI 插件四态全满足才为 true；为 false 时整条输入区隐藏 */
  readonly enabled: boolean;
  readonly placeholder: string;
  readonly value: string;
  readonly streaming: boolean;
  /** 服务商信息还没拿到时为 undefined（不渲染模型芯片，避免先闪一下「未配置」）。 */
  readonly model?: AiDockModelView;
  /** 待发送的附件（图片 / 视频 / 文件）。 */
  readonly attachments?: readonly AiComposerAttachmentView[];
  /** 模型选择 Sheet 是否正在展开（展开期间输入条保持两行形态）。 */
  readonly modelMenuOpen?: boolean;
  /** 模型选择器完整数据源与受控状态（提供时在输入条内嵌三级模型选择器）。 */
  readonly providers?: readonly import("./lib/modelSelectorModel.ts").ProviderConfigLike[];
  readonly selection?: import("./lib/chatDomain.ts").ChatModelSelection;
  readonly onSelectionChange?: (selection: import("./lib/chatDomain.ts").ChatModelSelection) => void;
  readonly onManageConfigs?: () => void;
  /** 模型选择器里长按模型卡打开配置抽屉后的保存 / 移除回调（持久化到服务商配置）。 */
  readonly onSaveModelConfig?: (
    providerId: string,
    previousId: string,
    nextId: string,
    setting: import("./lib/modelConfig.ts").ModelSetting,
  ) => Promise<boolean>;
  readonly onRemoveModelConfig?: (providerId: string, modelId: string) => Promise<boolean>;
  /** 点击输入条「+」时若有 pending 附件等拒绝原因的提示回调。 */
  readonly onNotify?: (message: string) => void;
  /** 递增时触发输入框聚焦（发送失败回填草稿后恢复焦点）。 */
  readonly focusRequestToken?: number;
  /** 原生相机桥可用时才显示「拍摄」入口。 */
  readonly cameraAvailable?: boolean;
}

/* ── 历史记录搜索 ── */

export interface HistHitView {
  readonly id: string;
  /** `system` 与 `assistant` 同侧渲染，但角色标签不同（不把系统提示说成"你"）。 */
  readonly role: "user" | "assistant" | "system";
  readonly roleLabel: string;
  readonly whenLabel: string;
  readonly text: string;
  readonly highlight?: string;
}

export interface HistPanelView {
  readonly open: boolean;
  readonly query: string;
  readonly meta: string;
  readonly hits: readonly HistHitView[];
  readonly emptyHint?: string;
}

/* ── 详情浮层 ── */

export interface InspectorView {
  readonly open: boolean;
  readonly title: string;
  readonly sub?: string;
}
