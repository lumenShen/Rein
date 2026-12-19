// 服务器连接卡：模式切换（个人 / 本机）、地址探测与规范化、登录、断开、预设与诊断。
//
// 从 `SettingsPage.tsx`（2140 行）拆出时保留完整职责（约 720 行）。
// 内部按「模式切换 / 个人服务器表单 / 本机模式 / 诊断」几块组织，下一层沿这些块切。

import { Text, View, signal } from "nsh";
import type { ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { ServerProbeResult } from "../../host/http";
import {
  DEFAULT_LOCAL_ACCOUNT_ID,
  DEFAULT_LOCAL_DEVICE_ID,
  SERVER_PRESETS,
  generateAccountId,
  generateDeviceId,
  normalizeServerUrl,
  serverHostLabel,
  validateProfileDraft,
  type ServerAuthMode,
  type ServerProfile,
  type ServerProfileDraft,
} from "../../host/serverProfiles";
import { focusRing, inputThemeColors, METRICS, palette } from "../../theme";
import { cardStyle, MONO_FONT } from "../../ui/surfaces";
import type { SettingsServerPanelProps } from "./types";
import { CardHead, NoticeBanner, buttonStyle, formatUptime, inputStyle } from "./shared";
import type { Signal } from "nsh";

/**
 * 「添加 / 编辑个人服务器」表单的状态与动作。
 *
 * 从 `server.tsx`（752 行）的顶部状态区整块搬出。已核实这 12 个 signal 与
 * 5 个动作在「已保存服务器列表」「探测详情卡」里的出现次数都是 0，
 * 所以整体下沉，父组件不需要透传编辑态。
 *
 * 必须在组件体内调用：NSH 的 signal 不能跨组件复用。
 */
export interface ServerFormDeps {
  readonly server: SettingsServerPanelProps;
}

export interface ServerFormState {
  readonly formOpen: Signal<boolean>;
  readonly editingId: Signal<string | null>;
  readonly draftName: Signal<string>;
  readonly draftUrl: Signal<string>;
  readonly draftAuthMode: Signal<ServerAuthMode>;
  readonly draftAccountId: Signal<string>;
  readonly draftDeviceId: Signal<string>;
  readonly draftTicket: Signal<string>;
  readonly draftNote: Signal<string>;
  readonly formError: Signal<string | null>;
  readonly formProbe: Signal<ServerProbeResult | null>;
  readonly formProbing: Signal<boolean>;
  readonly saving: Signal<boolean>;
  readonly armedDeleteId: Signal<string | null>;
  readonly openAddForm: () => void;
  readonly openEditForm: (profile: ServerProfile) => void;
  readonly applyPreset: (preset: (typeof SERVER_PRESETS)[number]) => void;
  readonly probeDraftUrl: () => void;
  readonly submitForm: () => Promise<void>;
}

export function createServerForm(deps: ServerFormDeps): ServerFormState {
  const formOpen = signal(false);
  const editingId = signal<string | null>(null);
  const draftName = signal("");
  const draftUrl = signal("");
  const draftAuthMode = signal<ServerAuthMode>("insecure-dev");
  const draftAccountId = signal(DEFAULT_LOCAL_ACCOUNT_ID);
  const draftDeviceId = signal(DEFAULT_LOCAL_DEVICE_ID);
  const draftTicket = signal("");
  const draftNote = signal("");
  const formError = signal<string | null>(null);
  const formProbe = signal<ServerProbeResult | null>(null);
  const formProbing = signal(false);
  const saving = signal(false);
  const armedDeleteId = signal<string | null>(null);

  const c = () => palette();

  const openAddForm = () => {
    editingId.set(null);
    draftName.set("");
    draftUrl.set("");
    draftAuthMode.set("insecure-dev");
    draftAccountId.set(generateAccountId());
    draftDeviceId.set(generateDeviceId());
    draftTicket.set("");
    draftNote.set("");
    formError.set(null);
    formProbe.set(null);
    formOpen.set(true);
  };

  const openEditForm = (profile: ServerProfile) => {
    editingId.set(profile.id);
    draftName.set(profile.name);
    draftUrl.set(profile.baseUrl);
    draftAuthMode.set(profile.authMode);
    draftAccountId.set(profile.accountId || DEFAULT_LOCAL_ACCOUNT_ID);
    draftDeviceId.set(profile.deviceId || DEFAULT_LOCAL_DEVICE_ID);
    draftTicket.set(profile.ticket || "");
    draftNote.set(profile.note ?? "");
    formError.set(null);
    formProbe.set(null);
    formOpen.set(true);
  };

  const applyPreset = (preset: (typeof SERVER_PRESETS)[number]) => {
    draftName.set(preset.name);
    draftUrl.set(preset.baseUrl);
    draftAuthMode.set(preset.authMode);
    draftNote.set(preset.note);
    if (preset.authMode === "insecure-dev" && !draftAccountId().trim()) {
      draftAccountId.set(generateAccountId());
    }
    if (!draftDeviceId().trim()) {
      draftDeviceId.set(generateDeviceId());
    }
    formError.set(null);
  };

  const probeDraftUrl = async () => {
    const normalized = normalizeServerUrl(draftUrl());
    if (!normalized.ok) {
      formError.set(normalized.error);
      return;
    }
    draftUrl.set(normalized.url);
    formError.set(null);
    formProbing.set(true);
    try {
      const result = await deps.server.onProbeUrl(normalized.url);
      formProbe.set(result);
      // 自动根据服务端 `/v1/protocol` 自述的 auth_mode 切换认证方式
      if (result.ok && result.protocol?.auth_mode === "ticket") {
        draftAuthMode.set("ticket");
      } else if (result.ok && result.protocol?.auth_mode === "insecure-dev") {
        draftAuthMode.set("insecure-dev");
      }
    } finally {
      formProbing.set(false);
    }
  };

  const submitForm = async () => {
    const existing = editingId()
      ? deps.server.profiles.find((p) => p.id === editingId())
      : undefined;
    const draft: ServerProfileDraft = {
      id: editingId() ?? undefined,
      name: draftName(),
      baseUrl: draftUrl(),
      authMode: draftAuthMode(),
      accountId: draftAccountId(),
      deviceId: draftDeviceId(),
      ticket: draftTicket(),
      note: draftNote(),
    };
    const checked = validateProfileDraft(draft, existing);
    if (!checked.ok) {
      formError.set(checked.error);
      return;
    }
    formError.set(null);
    saving.set(true);
    try {
      const ok = await deps.server.onSaveProfile({
        ...draft,
        id: checked.profile.id,
        baseUrl: checked.profile.baseUrl,
      });
      if (ok) {
        formOpen.set(false);
      }
    } finally {
      saving.set(false);
    }
  };

  return {
    formOpen,
    editingId,
    draftName,
    draftUrl,
    draftAuthMode,
    draftAccountId,
    draftDeviceId,
    draftTicket,
    draftNote,
    formError,
    formProbe,
    formProbing,
    saving,
    armedDeleteId,
    openAddForm,
    openEditForm,
    applyPreset,
    probeDraftUrl,
    submitForm,
  };
}
