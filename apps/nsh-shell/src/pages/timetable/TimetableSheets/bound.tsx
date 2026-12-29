// 分支 A：已绑定教务账号视图。
//
// 账号卡、自动投影开关、立即同步、切换账号、退出登录（两步确认）。
// 所有开关、胶囊徽标与动作按钮均统一委托至 Apple Design 原语。

import { Text, View } from "nsh";
import type { SchoolSystemInfo, TimetableAccount, TimetableSyncSummary } from "../../../lib/timetable";
import { palette } from "../../../theme";
import { AppleButton, AppleSwitchRow, IosBadge } from "../../../ui/controls";
import { TIMETABLE_MONO_FONT, formatSyncTime } from "../palette";

export interface BoundAccountViewProps {
  readonly narrow: () => boolean;
  readonly account: () => TimetableAccount;
  readonly spec: () => SchoolSystemInfo | undefined;
  readonly summary: () => TimetableSyncSummary | null;
  readonly syncing: () => boolean;
  readonly autoProjectToAgenda: () => boolean;
  readonly confirmLogout: () => boolean;
  readonly clearDataOnLogout: () => boolean;
  readonly onToggleAutoProject: (next: boolean) => void;
  readonly onSyncExisting: () => void;
  readonly onSwitchAccount: () => void;
  readonly onLogout: (clearData: boolean) => void;
  readonly onConfirmLogout: (next: boolean) => void;
  readonly onClearDataOnLogout: (next: boolean) => void;
}

export function BoundAccountView(props: BoundAccountViewProps) {
  const c = () => palette();
  const acc = () => props.account();
  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <View
        class="flex-col"
        style={{
          gap: 8,
          padding: 14,
          borderRadius: 12,
          backgroundColor: c().panelBg,
          boxShadow: `0 0 0 0.5px ${c().separator}`,
        }}
      >
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>
            {props.spec()?.shortName ?? acc().systemKind}
          </Text>
          <IosBadge label="已连接" tone="success" variant="soft" size="micro" />
        </View>

        <Text style={{ color: c().label2, fontSize: 12.5 }}>
          {[acc().studentName, acc().studentCode ?? acc().username].filter(Boolean).join(" · ")}
        </Text>

        {acc().department || acc().major || acc().adminclass ? (
          <Text style={{ color: c().label2, fontSize: 12 }}>
            {[acc().department, acc().major, acc().adminclass].filter(Boolean).join(" · ")}
          </Text>
        ) : null}

        <Text
          style={{
            color: c().label3,
            fontSize: 11,
            fontFamily: TIMETABLE_MONO_FONT,
          }}
        >
          {`${acc().baseUrl} · ${formatSyncTime(acc().lastSyncedAt)}`}
        </Text>

        {props.summary() ? (
          <View
            class="flex-row items-center"
            style={{
              gap: 10,
              paddingTop: 8,
              marginTop: 2,
              borderTopWidth: 0.5,
              borderTopColor: c().separator,
              flexWrap: "wrap",
            }}
          >
            <Text style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
              {`${props.summary()!.courseCount} 门课程`}
            </Text>
            <Text style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
              {`${props.summary()!.examCount} 场考试`}
            </Text>
            <Text style={{ color: c().label2, fontSize: 11.5 }}>
              {`已投影 ${props.summary()!.agendaProjectedCount} 条日程`}
            </Text>
          </View>
        ) : null}
      </View>

      {/* 自动投影开关 */}
      <View
        style={{
          padding: 12,
          borderRadius: 10,
          backgroundColor: c().panelBg,
          boxShadow: `0 0 0 0.5px ${c().separator}`,
        }}
      >
        <AppleSwitchRow
          label="同步后自动写入日程"
          hint="课程按教学周展开，考试标为高优先级提醒"
          checked={props.autoProjectToAgenda()}
          narrow={props.narrow()}
          onChange={props.onToggleAutoProject}
        />
      </View>

      <View class="flex-col" style={{ gap: 8 }}>
        <AppleButton
          testID="timetable-resync-btn"
          label={props.syncing() ? "正在同步…" : "立即同步课程与考试"}
          icon="sync"
          accessibilityLabel="立即同步课程与考试"
          narrow={props.narrow()}
          tone="primary"
          size="large"
          fullWidth
          disabled={props.syncing()}
          onPress={props.syncing() ? undefined : props.onSyncExisting}
          style={{ height: 38, borderRadius: 10 }}
        />

        <AppleButton
          label="切换账号 / 重新登录"
          accessibilityLabel="重新登录或切换教务账号"
          narrow={props.narrow()}
          fullWidth
          onPress={() => props.onSwitchAccount()}
          style={{ height: 36, borderRadius: 10 }}
        />

        {/* 退出登录（两步确认） */}
        <View
          class="flex-col"
          style={{
            gap: 8,
            padding: 10,
            borderRadius: 10,
            backgroundColor: c().fill2,
            marginTop: 4,
          }}
        >
          <AppleSwitchRow
            label="退出时同时清除已同步的课程与考试"
            checked={props.clearDataOnLogout()}
            narrow={props.narrow()}
            onChange={(checked) => props.onClearDataOnLogout(checked)}
          />
          <AppleButton
            label={props.confirmLogout() ? "再次点击确认退出" : "退出教务账号"}
            accessibilityLabel={props.confirmLogout() ? "确认退出教务账号" : "退出教务账号"}
            narrow={props.narrow()}
            tone={props.confirmLogout() ? "dangerSolid" : "danger"}
            fullWidth
            onPress={() => {
              if (props.confirmLogout()) {
                props.onConfirmLogout(false);
                props.onLogout(props.clearDataOnLogout());
              } else {
                props.onConfirmLogout(true);
              }
            }}
          />
        </View>
      </View>
    </View>
  );
}
