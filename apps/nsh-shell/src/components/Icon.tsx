// NSH 绑定待 M0 验证后接入。
// 本文件只渲染图标：不 import 任何 NSH 模块，不含业务规则或数据访问。
// 路径数据见 ../icons，viewBox 统一 24×24，描边 1.7。

export interface IconProps {
  readonly path: string;
  readonly className?: string;
}

export function Icon(props: IconProps) {
  return (
    <svg
      className={props.className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={props.path} />
    </svg>
  );
}
