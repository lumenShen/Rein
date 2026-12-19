// 课表浮层的共用小件。
//
// 目前只有表单输入框的统一外观。`TimetableSwitch` 与 `DetailRow` 各自只被一个
// Sheet 使用（login / detail），所以留在原文件里，没有搬到这里。

import { inputThemeColors, palette } from "../../../theme";

/**
 * 表单输入框的统一外观：40 / 34 高、8 圆角、0.5px 发丝描边、13 号字。
 *
 * 登录表单与手动新增表单共用同一套度量。从 `TimetableSheets.tsx` 拆出来时
 * 集中到这里，避免两边各写一份再各自漂移。
 */
export function fieldInputStyle(narrow: boolean) {
  const c = palette();
  return {
    height: narrow ? 40 : 34,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: 8,
    backgroundColor: c.panelBg,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
    ...inputThemeColors("solid", narrow),
    fontSize: 13,
  } as const;
}
