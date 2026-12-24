import { cn } from "@/lib/cn";

/**
 * MyRAG 标志。
 *
 * 使用两张透明遮罩分别给书本/圆规主体与中心圆点上色，
 * 自动跟随当前主题的文字色与强调色，深浅主题和自定义调色盘下都清晰可见。
 */
export function LogoMark({
  size = 32,
  className,
  label = "MyRAG 标志",
  decorative = false,
}: {
  size?: number;
  className?: string;
  label?: string;
  decorative?: boolean;
}) {
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? "true" : undefined}
      className={cn("brand-logo", className)}
      style={{ width: size, height: size }}
    >
      <span className="brand-logo-stroke" />
      <span className="brand-logo-dot" />
    </span>
  );
}
