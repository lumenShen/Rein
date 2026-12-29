// 演示标签的占位页（统一委托至 Apple iOS 27 `IosEmptyState`）。

import { IosEmptyState } from "../ui/ios27";

export interface DemoPlaceholderProps {
  readonly label: string;
  readonly narrow?: boolean;
}

export function DemoPlaceholderPage(props: DemoPlaceholderProps) {
  return (
    <IosEmptyState
      icon="grid"
      variant="symbolInCircle"
      density="page"
      title={`演示标签「${props.label}」：插件标签占位，用来验证 Tab Bar 容量与收纳。`}
      style={{ paddingTop: 48, paddingBottom: 48 }}
    />
  );
}
