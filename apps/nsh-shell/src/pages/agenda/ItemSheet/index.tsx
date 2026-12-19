// 日程详情面板：点条目先「看」，再决定「改」还是「删」；新建与编辑共用同一张表单。
//
// 窄屏从底部升起（可下拉关闭、可上拉到全高），桌面从右侧滑出：同一份内容，两端共用。
// 草稿由宿主持有（`draft` 访问器），组件不存业务状态，只负责画与上抛。
//
// 结构上分成三层，改动时不要把它们混在一起：
//
// 1. **头**：来源、标题、时间、状态徽标 —— 一眼回答「这是什么」（`view.tsx`）；
// 2. **详情卡**：位置 / 重复 / 打卡 / 备注 / 附件 / 插件插槽 —— 回答「具体消息」（`cards.tsx`）。
//    插件不认识的字段不进这里，它们只能出现在 `detailFields`（来源插件自己填的插槽）
//    或「更多信息」的诊断行里；壳不猜「教室」和「签到码」长得一样；
// 3. **操作区**（`Sheet.footer`）：编辑 / 完成 / 删除，贴在看得到的面板底部（`view.tsx`）。
//
// 本文件只做编排：读 draft、决定看还是改、把 Sheet 撑起来。
// 原来是一个 1303 行的单文件，按上述三层 + 编辑表单（`edit.tsx`）拆成 5 个模块。

import { View, signal } from "nsh";
import { Sheet } from "nsh/base";
import { homeBarSlot } from "../../../lib/systemBars";
import { METRICS, palette } from "../../../theme";
import { EditBody } from "./edit";
import { ViewActions, ViewBody } from "./view";
import type { AgendaItemSheetProps } from "./shared";

export type { AgendaItemSheetProps } from "./shared";

export function AgendaItemSheet(props: AgendaItemSheetProps) {
  const c = () => palette();
  const draft = () => props.draft();
  const item = () => props.item();
  const narrow = () => props.narrow();
  const editing = () => draft() !== null && draft()!.mode !== "view";
  /** 「更多信息」按条目 id 记：换一条就自动收起。 */
  const expandedId = signal<string | null>(null);
  const more = () => expandedId() !== null && expandedId() === item()?.id;
  return (
    <Sheet
      open={draft() !== null}
      side={narrow() ? "bottom" : "right"}
      // 看的时候是半高的「瞄一眼」，改的时候直接铺满：表单要键盘和更多行。
      detents={narrow() ? (editing() ? ["large"] : ["medium", "large"]) : undefined}
      grabber={narrow()}
      footer={
        !editing() && draft() !== null ? (
          <ViewActions
            item={item}
            error={props.error}
            onEdit={props.onEdit}
            onDelete={props.onDelete}
            onToggleDone={props.onToggleDone}
            onAccept={props.onAccept}
          />
        ) : undefined
      }
      accessibilityLabel={
        draft()?.mode === "create" ? "新建日程" : draft()?.mode === "edit" ? "编辑日程" : "日程详情"
      }
      onOpenChange={(event) => {
        if (!event.open) props.onClose();
      }}
      popupStyle={{ backgroundColor: c().sheetBg, width: narrow() ? undefined : METRICS.sheetWidth }}
      backdropStyle={{ backgroundColor: c().sheetScrim }}
    >
      <If when={draft() !== null}>
        {/* 桌面右侧面板从窗口顶边开始：先让出标题栏那一行，别和窗口按钮叠在一起。 */}
        <View class="flex-col" style={{ flex: 1, minHeight: 0, paddingTop: narrow() ? 0 : 52 }}>
          <If when={!editing()}>
            <ViewBody
              item={item}
              more={more}
              onToggleMore={() => expandedId.set(more() ? null : (item()?.id ?? null))}
              onClose={props.onClose}
              onCheckIn={props.onCheckIn}
              onOpenSource={props.onOpenSource}
            />
          </If>
          <If when={editing()}>
            <EditBody
              draft={() => draft()!}
              todayKey={props.todayKey}
              error={props.error}
              onChange={props.onChange}
              onCancel={props.onCancelEdit}
              onSave={props.onSave}
            />
          </If>
        </View>
      </If>
    </Sheet>
  );
}
