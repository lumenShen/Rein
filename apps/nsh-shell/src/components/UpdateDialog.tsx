// 应用内版本更新弹窗（统一委托至 Apple iOS 27 `IosAlert` + `IosButton` + `IosBadge`）：
// - 首次发现某个新版本（canIgnore = true）：展示版本对比、更新内容、立即更新与「忽略本次更新（仅可忽略 1 次）」。
// - 已忽略过 1 次后再次提醒（canIgnore = false）：隐藏忽略与关闭按钮、禁止蒙层/ESC 绕过，引导升级。

import { Scroll, Text, View } from "nsh";

import { Icon } from "./Icon";
import {
  formatReleaseNotesLines,
  pickPlatformDownload,
  type AppReleaseInfo,
} from "../lib/appUpdate";
import { palette } from "../theme";
import { MONO_FONT } from "../ui/surfaces";
import { IosAlert, IosBadge, IosButton } from "../ui/ios27";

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
  let lastRelease: AppReleaseInfo | null = null;
  const release = (): AppReleaseInfo | null => {
    if (props.release !== null) lastRelease = props.release;
    return props.release ?? lastRelease;
  };
  const visible = () => props.open && props.release !== null;
  const mandatory = () => !props.canIgnore;
  const download = () => (release() ? pickPlatformDownload(release()!, props.platform) : null);
  const notes = () => (release() ? formatReleaseNotesLines(release()!.body) : []);
  const published = () => (release() ? formatPublishedDate(release()!.publishedAt) : null);

  return (
    <IosAlert
      open={visible()}
      title={release() ? `发现新版本 v${release()!.version}` : ""}
      message={published() ? `发布于 ${published()}` : "官方正式版本已发布"}
      maxWidth={460}
      zIndex={110}
      closeOnBackdrop={false}
      backdropTestID="update-dialog-backdrop"
      panelTestID="update-dialog"
      panelStyle={{ maxHeight: 620 }}
      actions={[]}
    >
      <If when={release() !== null && download() !== null}>
        <View class="flex-col" style={{ gap: 12 }}>
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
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
            <View style={{ flex: 1 }} />
            <IosBadge
              label={mandatory() ? "需要更新" : "有新版本"}
              variant="soft"
              size="compact"
              tone={mandatory() ? "warning" : "accent"}
            />
          </View>

          <View
            class="flex-row items-center justify-between"
            style={{
              gap: 8,
              flexWrap: "wrap",
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 9,
              paddingBottom: 9,
              borderRadius: 12,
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
              {`v${props.currentVersion}  →  v${release()!.version}`}
            </Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>
              {download()!.sizeLabel
                ? `${download()!.label} · ${download()!.sizeLabel}`
                : download()!.label}
            </Text>
          </View>

          <If when={mandatory()}>
            <View
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 9,
                paddingBottom: 9,
                borderRadius: 12,
                backgroundColor: c().warningSoft,
              }}
            >
              <Text style={{ color: c().warningText, fontSize: 12, lineHeight: 18 }}>
                {`已使用本次更新唯一的 1 次忽略机会，请更新至 v${release()!.version} 后继续使用。`}
              </Text>
            </View>
          </If>

          <View
            class="flex-col"
            style={{
              gap: 6,
              padding: 12,
              borderRadius: 14,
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

          <If when={props.actionNotice}>
            {(notice) => (
              <View
                style={{
                  paddingLeft: 10,
                  paddingRight: 10,
                  paddingTop: 7,
                  paddingBottom: 7,
                  borderRadius: 10,
                  backgroundColor: c().fill3,
                }}
              >
                <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>
                  {notice()}
                </Text>
              </View>
            )}
          </If>

          <View class="flex-col" style={{ gap: 8 }}>
            <IosButton
              testID="update-dialog-now"
              icon="download"
              label={download()!.isDirectAsset ? "立即下载更新" : "前往下载更新"}
              accessibilityLabel="立即更新"
              size="large"
              variant="borderedProminent"
              fullWidth
              onPress={() => props.onUpdateNow(download()!.url)}
              style={{ height: 44, borderRadius: 22 }}
            />

            <View class="flex-row items-center" style={{ gap: 8 }}>
              <If when={download()!.isDirectAsset}>
                <IosButton
                  testID="update-dialog-release-page"
                  label="查看发布页"
                  accessibilityLabel="查看发布页"
                  size="medium"
                  variant="bordered"
                  grow
                  onPress={() => props.onOpenReleasePage(release()!.htmlUrl)}
                />
              </If>

              <If when={props.canIgnore}>
                <IosButton
                  testID="update-dialog-ignore"
                  label={`忽略本次更新（剩 ${props.remainingIgnores} 次）`}
                  accessibilityLabel="忽略本次更新"
                  size="medium"
                  variant="bordered"
                  grow
                  onPress={() => props.onIgnoreOnce()}
                />
              </If>

              <If when={mandatory()}>
                <IosButton
                  testID="update-dialog-recheck"
                  label={props.checking ? "检查中…" : "重新检查"}
                  accessibilityLabel="重新检查更新"
                  size="medium"
                  variant="bordered"
                  disabled={props.checking}
                  grow
                  onPress={() => props.onRecheck()}
                />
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
      </If>
    </IosAlert>
  );
}
