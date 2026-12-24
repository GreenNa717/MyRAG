/**
 * 卡片与页面标题组件。
 *
 * 统一为宽屏工作台风格：卡片「平面 + 细线 + 紧凑内边距」，页面头部左对齐紧凑排布。
 */

import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/** 标准卡片容器。 */
export function Card({
  children,
  className,
  padded = true,
  hover = false,
}: {
  children: ReactNode;
  className?: string;
  /** 是否使用默认内边距（20px）；列表型卡片可关闭后自行控制。 */
  padded?: boolean;
  /** 是否启用悬停边框反馈（可点击卡片用）。 */
  hover?: boolean;
}) {
  return (
    <div
      className={cn(
        "card",
        padded && "p-5",
        hover && "transition-all duration-150 hover:border-line2 hover:shadow-sm",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** 小号角标，用于卡片上方的一行说明。 */
export function Kicker({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("text-[12px] font-medium text-ink3", className)}>{children}</div>;
}

/** 页面头部：左对齐紧凑工作台顶栏，标题说明与操作区同行排布。 */
export function PageHeader({
  kicker,
  title,
  description,
  actions,
  className,
}: {
  kicker?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex flex-wrap items-start justify-between gap-3 pb-4 pt-5",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        {kicker ? <div className="mb-0.5 text-[12px] font-medium text-ink3">{kicker}</div> : null}
        <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">
          {title}
        </h1>
        {description ? (
          <p className="mt-1 max-w-[780px] text-[13px] leading-snug text-ink2">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">{actions}</div>
      ) : null}
    </header>
  );
}

/** 卡片内的分区标题：左侧标签与标题 + 右侧可选操作。 */
export function CardTitle({
  label,
  title,
  right,
  align = "left",
}: {
  label?: string;
  title: string;
  right?: ReactNode;
  align?: "left" | "center";
}) {
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-3",
        align === "center" && "flex-col items-center gap-1 text-center",
      )}
    >
      <div className={cn(align === "center" && "text-center")}>
        {label ? <div className="text-[12px] font-medium text-ink3">{label}</div> : null}
        <h2 className="mt-0.5 text-[15px] font-semibold leading-snug text-ink">{title}</h2>
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  );
}

/** 空状态：紧凑提示 + 可选操作。 */
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2.5 px-6 py-10 text-center">
      <div className="text-[15px] font-semibold text-ink">{title}</div>
      {description ? (
        <p className="max-w-[460px] text-[13px] leading-relaxed text-ink2">{description}</p>
      ) : null}
      {action}
    </div>
  );
}

/** 一行说明文字（页脚、提示条共用）。 */
export function Hint({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: "muted" | "danger" | "ok";
}) {
  const toneClass =
    tone === "danger" ? "text-danger" : tone === "ok" ? "text-ok" : "text-ink3";
  return <p className={cn("text-left text-[12.5px] leading-relaxed", toneClass)}>{children}</p>;
}
