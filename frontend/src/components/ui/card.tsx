/**
 * 卡片与页面标题组件。
 *
 * 卡片统一「平面 + 细线 + 24px 内边距」，页面标题统一居中排版，
 * 与首页的出版物气质保持一致。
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
  /** 是否使用默认内边距（24px）；列表型卡片可关闭后自行控制。 */
  padded?: boolean;
  /** 是否启用悬停边框反馈（可点击卡片用）。 */
  hover?: boolean;
}) {
  return (
    <div
      className={cn(
        "card",
        padded && "p-6",
        hover && "transition-colors duration-150 hover:border-line2",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** 小号等宽角标，用于卡片上方的一行说明。 */
export function Kicker({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("label-mono text-center", className)}>{children}</div>;
}

/**
 * 页面头部：kicker + 衬线标题 + 说明 + 操作区，整体居中。
 *
 * 操作区单独成行居中，避免标题和按钮抢视觉重心。
 */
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
    <header className={cn("flex flex-col items-center gap-3 pb-8 pt-10 text-center", className)}>
      {kicker ? <Kicker>{kicker}</Kicker> : null}
      <h1 className="font-serif text-[26px] font-semibold leading-tight tracking-wide text-ink md:text-[30px]">
        {title}
      </h1>
      {description ? (
        <p className="max-w-[560px] text-[13px] leading-relaxed text-ink2">{description}</p>
      ) : null}
      {actions ? <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{actions}</div> : null}
    </header>
  );
}

/** 卡片内的分区标题：左侧等宽角标 + 右侧可选操作。 */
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
        {label ? <div className="label-mono">{label}</div> : null}
        <h2 className="mt-1 font-serif text-[16px] font-semibold text-ink">{title}</h2>
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  );
}

/** 空状态：居中提示 + 可选操作。 */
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
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <div className="font-serif text-[17px] text-ink">{title}</div>
      {description ? <p className="max-w-[420px] text-[13px] leading-relaxed text-ink2">{description}</p> : null}
      {action}
    </div>
  );
}

/** 一行说明文字（页脚、提示条共用）。 */
export function Hint({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "danger" | "ok" }) {
  const toneClass =
    tone === "danger" ? "text-danger" : tone === "ok" ? "text-ok" : "text-ink3";
  return <p className={cn("text-center text-[12px] leading-relaxed", toneClass)}>{children}</p>;
}
