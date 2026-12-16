// 应用内版本更新弹窗：
// - 首次发现某个新版本（canIgnore = true）：展示版本对比、更新内容、立即更新与「忽略本次更新（仅可忽略 1 次）」。
// - 已忽略过 1 次后再次提醒（canIgnore = false）：隐藏忽略与关闭按钮、禁止蒙层/ESC 绕过，引导升级。

import { Scroll, Text, View } from "nsh";

import { Icon } from "./Icon";
import {
  formatReleaseNotesLines,
  pickPlatformDownload,
  type AppReleaseInfo,
} from "../lib/appUpdate";
import { createPresence, holdLast } from "../lib/motionRuntime";
import { focusRing, palette } from "../theme";

const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';

export interface UpdateDialogProps {
  readonly open: boolean;
  readonly currentVersion: string;
  readonly release: AppReleaseInfo | null;
  readonly platform: string;
  readonly canIgnore: boolean;
  readonly remainingIgnores: number;
  readonly checking: boolean;
  readonly actionNotice?: string | null;
  readonly onUpdateNow: (url: string) => void;
  readonly onOpenReleasePage: (url: string) => void;
  readonly onIgnoreOnce: () => void;
  readonly onRecheck: () => void;
}

function formatPublishedDate(iso: string | null): string | null {
  if (!iso) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return match ? match[1] : null;
}

export function UpdateDialog(props: UpdateDialogProps) {
  const c = () => palette();
  const visible = () => props.open && props.release !== null;
  // 居中确认框：从 90% 弹到 1（`dialog` 层），遮罩一起淡。
  const presence = createPresence({ open: () => visible(), kind: "dialog" });
  // 关闭时父层可能把 `release` 清成 null，收回的 150 ms 里还要读版本号。
  const heldRelease = holdLast(() => props.release ?? undefined, presence.mounted);

  return (
    <If when={presence.mounted()}>
      {() => {
        const release = () => (props.release ?? heldRelease())!;
        const download = () => pickPlatformDownload(release(), props.platform);
        const notes = () => formatReleaseNotesLines(release().body);
        const published = () => formatPublishedDate(release().publishedAt);
        const mandatory = () => !props.canIgnore;

        return (
          <View
            testID="update-dialog-backdrop"
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
              zIndex: 110,
              backgroundColor: "rgba(0,0,0,0.42)",
              opacity: presence.scrimStyle().opacity,
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
            }}
          >
            <View
              role="dialog"
              testID="update-dialog"
              accessibilityLabel={`发现新版本 v${release().version}`}
              class="flex-col"
              style={{
                width: "100%",
                maxWidth: 460,
                maxHeight: 620,
                borderRadius: 20,
                padding: 20,
                gap: 14,
                backgroundColor: c().sheetBg,
                boxShadow: c().sheetShadow,
                ...presence.panelStyle(),
              }}
            >
              {/* 标题行 */}
              <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
                <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 0 }}>
                  <View
                    class="items-center justify-center"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: mandatory() ? c().warningSoft : c().accentSoft,
                      flexShrink: 0,
                    }}
                  >
                    <Icon
                      name="download"
                      size={18}
                      color={mandatory() ? c().warning : c().accent}
                    />
                  </View>
                  <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                    <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>
                      {`发现新版本 v${release().version}`}
                    </Text>
                    <Text style={{ color: c().label2, fontSize: 11 }}>
                      {published() ? `发布于 ${published()}` : "官方正式版本已发布"}
                    </Text>
                  </View>
                </View>

                <View
                  style={{
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 3,
                    paddingBottom: 3,
                    borderRadius: 999,
                    backgroundColor: mandatory() ? c().warningSoft : c().accentSoft,
                    flexShrink: 0,
                  }}
                >
                  <Text
                    style={{
                      color: mandatory() ? c().warningText : c().accentText,
                      fontSize: 11,
                      fontWeight: "600",
                    }}
                  >
                    {mandatory() ? "需要更新" : "有新版本"}
                  </Text>
                </View>
              </View>

              {/* 版本对比与适配产物信息 */}
              <View
                class="flex-row items-center justify-between"
                style={{
                  gap: 8,
                  flexWrap: "wrap",
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingTop: 9,
                  paddingBottom: 9,
                  borderRadius: 10,
                  backgroundColor: c().fill2,
                }}
              >
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 12,
                    fontFamily: MONO_FONT,
                    fontWeight: "600",
                  }}
                >
                  {`v${props.currentVersion}  →  v${release().version}`}
                </Text>
                <Text style={{ color: c().label2, fontSize: 11 }}>
                  {download().sizeLabel
                    ? `${download().label} · ${download().sizeLabel}`
                    : download().label}
                </Text>
              </View>

              {/* 已用完 1 次忽略机会时的强制提示 */}
              <If when={mandatory()}>
                <View
                  style={{
                    paddingLeft: 12,
                    paddingRight: 12,
                    paddingTop: 9,
                    paddingBottom: 9,
                    borderRadius: 10,
                    backgroundColor: c().warningSoft,
                  }}
                >
                  <Text style={{ color: c().warningText, fontSize: 12, lineHeight: 18 }}>
                    {`已使用本次更新唯一的 1 次忽略机会，请更新至 v${release().version} 后继续使用。`}
                  </Text>
                </View>
              </If>

              {/* 更新内容列表 */}
              <View
                class="flex-col"
                style={{
                  gap: 6,
                  padding: 12,
                  borderRadius: 12,
                  backgroundColor: c().fill2,
                }}
              >
                <Text style={{ color: c().label3, fontSize: 11, fontWeight: "600" }}>
                  更新说明
                </Text>
                <Scroll style={{ maxHeight: 200 }}>
                  <View class="flex-col" style={{ gap: 5 }}>
                    <Each of={notes()}>
                      {(line) => (
                        <Text style={{ color: c().label1, fontSize: 12, lineHeight: 18 }}>
                          {line()}
                        </Text>
                      )}
                    </Each>
                  </View>
                </Scroll>
              </View>

              {/* 操作回执（例如已打开下载链接 / 打开失败时的地址提示） */}
              <If when={props.actionNotice}>
                {(notice) => (
                  <View
                    style={{
                      paddingLeft: 10,
                      paddingRight: 10,
                      paddingTop: 7,
                      paddingBottom: 7,
                      borderRadius: 8,
                      backgroundColor: c().fill3,
                    }}
                  >
                    <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>
                      {notice()}
                    </Text>
                  </View>
                )}
              </If>

              {/* 操作区 */}
              <View class="flex-col" style={{ gap: 8 }}>
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  testID="update-dialog-now"
                  accessibilityLabel="立即更新"
                  onPress={() => props.onUpdateNow(download().url)}
                  class="flex-row items-center justify-center"
                  style={{
                    height: 42,
                    borderRadius: 11,
                    gap: 6,
                    backgroundColor: c().accent,
                  }}
                  hoverStyle={{ opacity: 0.92 }}
                >
                  <Icon name="download" size={16} color={c().accentContrast} />
                  <Text style={{ color: c().accentContrast, fontSize: 14, fontWeight: "600" }}>
                    {download().isDirectAsset ? "立即下载更新" : "前往下载更新"}
                  </Text>
                </View>

                <View class="flex-row items-center" style={{ gap: 8 }}>
                  <If when={download().isDirectAsset}>
                    <View hitSlop={4} focusVisibleStyle={focusRing()}
                      role="button"
                      testID="update-dialog-release-page"
                      accessibilityLabel="查看发布页"
                      onPress={() => props.onOpenReleasePage(release().htmlUrl)}
                      class="items-center justify-center"
                      style={{
                        flex: 1,
                        height: 36,
                        borderRadius: 10,
                        backgroundColor: c().fill3,
                      }}
                      hoverStyle={{ backgroundColor: c().fill4 }}
                    >
                      <Text style={{ color: c().label1, fontSize: 12, fontWeight: "500" }}>
                        查看发布页
                      </Text>
                    </View>
                  </If>

                  <If when={props.canIgnore}>
                    <View hitSlop={4} focusVisibleStyle={focusRing()}
                      role="button"
                      testID="update-dialog-ignore"
                      accessibilityLabel="忽略本次更新"
                      onPress={() => props.onIgnoreOnce()}
                      class="items-center justify-center"
                      style={{
                        flex: 1,
                        height: 36,
                        borderRadius: 10,
                        backgroundColor: c().fill3,
                      }}
                      hoverStyle={{ backgroundColor: c().fill4 }}
                    >
                      <Text style={{ color: c().label2, fontSize: 12, fontWeight: "500" }}>
                        {`忽略本次更新（剩 ${props.remainingIgnores} 次）`}
                      </Text>
                    </View>
                  </If>

                  <If when={mandatory()}>
                    <View hitSlop={4} focusVisibleStyle={focusRing()}
                      role="button"
                      testID="update-dialog-recheck"
                      accessibilityLabel="重新检查更新"
                      onPress={props.checking ? undefined : () => props.onRecheck()}
                      class="items-center justify-center"
                      style={{
                        flex: 1,
                        height: 36,
                        borderRadius: 10,
                        backgroundColor: c().fill3,
                        opacity: props.checking ? 0.55 : 1,
                      }}
                      hoverStyle={{ backgroundColor: c().fill4 }}
                    >
                      <Text style={{ color: c().label2, fontSize: 12, fontWeight: "500" }}>
                        {props.checking ? "检查中…" : "重新检查"}
                      </Text>
                    </View>
                  </If>
                </View>

                <Text
                  style={{
                    color: c().label3,
                    fontSize: 10,
                    textAlign: "center",
                    lineHeight: 15,
                  }}
                >
                  {mandatory()
                    ? "每个新版本最多允许忽略 1 次；下载安装完成后重启应用即可。"
                    : "每个新版本最多允许忽略 1 次，下次启动时将再次提醒升级。"}
                </Text>
              </View>
            </View>
          </View>
        );
      }}
    </If>
  );
}
