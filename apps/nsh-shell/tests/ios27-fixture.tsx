// Apple iOS 27 UI Kit 全组件无头交互夹具：覆盖全部基础组件家族的渲染与交互回调。

import { Scroll, Text, View, mount, signal } from "nsh";
import {
  IosActionSheet,
  IosActivityIndicator,
  IosActivityView,
  IosAlert,
  IosBadge,
  IosButton,
  IosColorPicker,
  IosEditMenu,
  IosEmptyState,
  IosHomeIndicator,
  IosInlineCalendar,
  IosListButton,
  IosListGroup,
  IosListHeader,
  IosListRow,
  IosMenu,
  IosNavigationBar,
  IosPageControl,
  IosPopover,
  IosProgressBar,
  IosScrollEdgeEffect,
  IosSearchField,
  IosSegmentedControl,
  IosSheet,
  IosSidebarHeader,
  IosSidebarItem,
  IosSlider,
  IosStepper,
  IosSwipeActionRow,
  IosTextField,
  IosTimePickerRow,
  IosToggle,
  IosToolbarButtonGroup,
} from "../src/ui/ios27";
import { ToastOverlay, type ToastMessage } from "../src/components/Toast";

function App() {
  const clicks = signal(0);
  const toggled = signal(false);
  const seg = signal("a");
  const stepVal = signal(5);
  const sliderVal = signal(50);
  const fieldVal = signal("初始");
  const searchVal = signal("");
  const pageIdx = signal(1);
  const dateVal = signal("2026-05-01");
  const timeVal = signal({ hour: 9, minute: 30 });
  const colorVal = signal("#0088ff");
  const opacityVal = signal(1);

  const alertOpen = signal(false);
  const alertInput = signal("");
  const actionSheetOpen = signal(false);
  const sheetOpen = signal(false);
  const popoverOpen = signal(false);
  const menuOpen = signal(false);
  const editMenuOpen = signal(false);
  const shareOpen = signal(false);
  const lastEvent = signal("none");
  const disclosureOpen = signal(false);
  const toastMsg = signal<ToastMessage | null>(null);

  return (
    <View style={{ flex: 1, position: "relative" }}>
      <IosScrollEdgeEffect edge="top" mode="soft" height={32} />
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 10 }}>
        <IosNavigationBar
          title="iOS 27 UI Kit"
          trailing={
            <IosToolbarButtonGroup
              size={38}
              items={[
                { id: "add", icon: "plus", label: "工具栏新建", onPress: () => lastEvent.set("tb-add") },
              ]}
            />
          }
        />

        <Text testID="status-line">
          {`BTN=${clicks()} TOG=${toggled() ? "on" : "off"} SEG=${seg()} STEP=${stepVal()} PAGE=${pageIdx()} DATE=${dateVal()} TIME=${timeVal().hour}:${timeVal().minute} COL=${colorVal()} EVT=${lastEvent()}`}
        </Text>

        {/* Buttons & Toggle & Segmented & Stepper & Slider */}
        <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
          <IosButton
            testID="btn-primary"
            label="主按钮"
            variant="borderedProminent"
            size="medium"
            onPress={() => clicks.update((n) => n + 1)}
          />
          <IosButton
            testID="btn-disabled"
            label="禁用键"
            variant="bordered"
            disabled
            onPress={() => clicks.update((n) => n + 100)}
          />
          <IosToggle
            testID="kit-toggle"
            checked={toggled()}
            showLabels
            accessibilityLabel="测试开关"
            onChange={(next) => toggled.set(next)}
          />
          <IosStepper
            testID="kit-stepper"
            value={stepVal()}
            min={4}
            max={7}
            accessibilityLabel="测试步进器"
            onChange={(next) => stepVal.set(next)}
          />
          <IosBadge label="3" tone="danger" variant="solid" />
        </View>

        <IosSegmentedControl
          size="small"
          accessibilityLabel="测试分段"
          items={[
            { id: "a", label: "分段一" },
            { id: "b", label: "分段二" },
            { id: "c", label: "分段三" },
          ]}
          activeId={seg()}
          onChange={(id) => seg.set(id)}
        />

        <IosSlider
          value={sliderVal()}
          min={0}
          max={100}
          tickCount={5}
          accessibilityLabel="测试滑块"
          onChange={(v) => sliderVal.set(v)}
        />

        {/* Fields & Progress & PageControl */}
        <IosTextField
          testID="kit-textfield"
          value={fieldVal()}
          placeholder="输入内容"
          accessibilityLabel="测试输入框"
          onChange={(v) => fieldVal.set(v)}
        />
        <IosSearchField
          testID="kit-search"
          value={searchVal()}
          placeholder="搜索组件"
          accessibilityLabel="测试搜索框"
          onChange={(v) => searchVal.set(v)}
        />
        <View class="flex-row items-center" style={{ gap: 12 }}>
          <IosActivityIndicator size="regular" label="加载中" />
          <View style={{ flex: 1 }}>
            <IosProgressBar progress={0.65} />
          </View>
        </View>
        <IosPageControl
          count={9}
          currentIndex={pageIdx()}
          showBackground
          onChange={(idx) => pageIdx.set(idx)}
        />

        {/* Overlay triggers */}
        <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
          <IosButton label="开弹窗" size="small" onPress={() => alertOpen.set(true)} />
          <IosButton label="开动作表" size="small" onPress={() => actionSheetOpen.set(true)} />
          <IosButton label="开工作表" size="small" onPress={() => sheetOpen.set(true)} />
          <IosButton label="开气泡" size="small" onPress={() => popoverOpen.set(true)} />
          <IosButton label="开菜单" size="small" onPress={() => menuOpen.set(true)} />
          <IosButton label="开编辑条" size="small" onPress={() => editMenuOpen.set(true)} />
          <IosButton label="开分享" size="small" onPress={() => shareOpen.set(true)} />
        </View>

        {/* Lists, Sidebar & EmptyState */}
        <IosListGroup narrow header={<IosListHeader title="列表分组" variant="nested" />} footer="列表说明">
          <IosSwipeActionRow
            trailingActions={[
              { id: "del", label: "删除", icon: "trash", tone: "danger", onPress: () => lastEvent.set("swipe-del") },
            ]}
          >
            <IosListRow
              title="常规列表行"
              detail="详情"
              accessory="drillIn"
              onPress={() => lastEvent.set("row-press")}
            />
          </IosSwipeActionRow>
          <IosListButton label="列表操作行" last onPress={() => lastEvent.set("list-btn")} />
        </IosListGroup>

        <View class="flex-col" style={{ gap: 2 }}>
          <IosSidebarHeader title="侧栏分组" />
          <IosSidebarItem
            label="侧栏条目"
            icon="calendar"
            selected
            onPress={() => lastEvent.set("sidebar-press")}
          />
        </View>

        <IosEmptyState
          title="空状态标题"
          subtitle="空状态描述"
          icon="spark"
          density="inline"
          actionLabel="空态按钮"
          onAction={() => lastEvent.set("empty-cta")}
        />

        {/* Date/Time & Color Picker */}
        <IosInlineCalendar value={dateVal()} onChange={(d) => dateVal.set(d)} />
        <IosTimePickerRow
          hour={timeVal().hour}
          minute={timeVal().minute}
          use12h
          onChange={(t) => timeVal.set(t)}
        />
        <IosColorPicker
          value={colorVal()}
          opacity={opacityVal()}
          onChange={(hex, op) => {
            colorVal.set(hex);
            opacityVal.set(op);
          }}
        />
      </Scroll>

      <IosHomeIndicator />

      {/* Overlays */}
      <IosAlert
        open={alertOpen()}
        title="确认操作"
        message="请输入备注"
        inputs={[{ id: "note", value: alertInput(), placeholder: "备注", onChange: (v) => alertInput.set(v) }]}
        actions={[
          { id: "cancel", label: "取消弹窗", role: "secondary", onPress: () => alertOpen.set(false) },
          {
            id: "ok",
            label: "确定弹窗",
            role: "primary",
            onPress: () => {
              lastEvent.set("alert-ok");
              alertOpen.set(false);
            },
          },
        ]}
        onDismiss={() => alertOpen.set(false)}
      />

      <IosActionSheet
        open={actionSheetOpen()}
        title="更多操作"
        actions={[
          {
            id: "dup",
            label: "复制副本",
            onPress: () => {
              lastEvent.set("as-dup");
              actionSheetOpen.set(false);
            },
          },
        ]}
        onClose={() => actionSheetOpen.set(false)}
      />

      <IosSheet
        open={sheetOpen()}
        narrow
        detent="medium"
        title="工作表标题"
        primaryAction={{
          label: "完成工作表",
          onPress: () => {
            lastEvent.set("sheet-done");
            sheetOpen.set(false);
          },
        }}
        onClose={() => sheetOpen.set(false)}
      >
        <View style={{ padding: 16 }}>
          <Text>工作表正文</Text>
        </View>
      </IosSheet>

      <IosPopover
        open={popoverOpen()}
        arrow="top-middle"
        anchorStyle={{ top: 80, left: 40 }}
        onClose={() => popoverOpen.set(false)}
      >
        <View style={{ padding: 12 }}>
          <Text>气泡内容</Text>
        </View>
      </IosPopover>

      <IosMenu
        open={menuOpen()}
        density="phone"
        anchorStyle={{ right: 16, bottom: 80 }}
        quickActions={[
          {
            id: "qa-share",
            label: "快捷分享",
            icon: "share",
            onPress: () => {
              lastEvent.set("menu-qa");
              menuOpen.set(false);
            },
          },
        ]}
        sections={[
          {
            title: "常规",
            items: [
              {
                id: "pin",
                label: "置顶项目",
                icon: "pin",
                onPress: () => {
                  lastEvent.set("menu-pin");
                  menuOpen.set(false);
                },
              },
            ],
          },
        ]}
        onClose={() => menuOpen.set(false)}
      />

      <IosEditMenu
        open={editMenuOpen()}
        anchorStyle={{ top: 120, left: 20 }}
        actions={[
          {
            id: "copy",
            label: "拷贝",
            onPress: () => {
              lastEvent.set("edit-copy");
              editMenuOpen.set(false);
            },
          },
          { id: "cut", label: "剪切", onPress: () => undefined },
          { id: "paste", label: "粘贴", onPress: () => undefined },
          { id: "sel", label: "全选", onPress: () => undefined },
          { id: "look", label: "查询", onPress: () => undefined },
        ]}
        onClose={() => editMenuOpen.set(false)}
      />

      <IosActivityView
        open={shareOpen()}
        narrow
        title="分享项目"
        subtitle="Rein v3"
        targets={[
          {
            id: "t1",
            label: "备忘录",
            icon: "note",
            onPress: () => {
              lastEvent.set("share-target");
              shareOpen.set(false);
            },
          },
        ]}
        actions={[
          {
            id: "a1",
            label: "拷贝链接",
            icon: "link",
            onPress: () => {
              lastEvent.set("share-copy");
              shareOpen.set(false);
            },
          },
        ]}
        onClose={() => shareOpen.set(false)}
      />

      <View class="flex-row items-center" style={{ gap: 8 }}>
        <IosListRow
          testID="disclosure-row"
          title="折叠分组"
          accessory={disclosureOpen() ? "disclosureExpanded" : "disclosureCollapsed"}
          onPress={() => disclosureOpen.set(!disclosureOpen())}
        />
        <IosButton
          testID="toast-show-a"
          label="Toast A"
          size="small"
          onPress={() => toastMsg.set({ id: 1, text: "第一条提示", tone: "info" })}
        />
        <IosButton
          testID="toast-show-b"
          label="Toast B"
          size="small"
          onPress={() => toastMsg.set({ id: 2, text: "第二条提示", tone: "success" })}
        />
        <IosButton
          testID="toast-clear"
          label="收起提示"
          size="small"
          onPress={() => toastMsg.set(null)}
        />
      </View>
      <ToastOverlay
        toast={toastMsg()}
        narrow={true}
        leftInset={0}
        bottomOffset={124}
        onDismiss={() => toastMsg.set(null)}
      />
    </View>
  );
}

mount(App);
