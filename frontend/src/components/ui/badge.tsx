/**
 * 状态徽章组件。
 *
 * 全站的状态色只在这里定义，颜色全部取自 tokens，
 * 业务页面只需要传入语义 tone，不关心具体色值。
 */

import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/** 徽章语义色。 */
export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "danger" | "info" | "violet";

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "border-line bg-surface2 text-ink2",
  accent: "border-accent/30 bg-accent-soft text-accent",
  ok: "border-ok/30 bg-ok-soft text-ok",
  warn: "border-warn/30 bg-warn-soft text-warn",
  danger: "border-danger/30 bg-danger-soft text-danger",
  info: "border-info/30 bg-info-soft text-info",
  violet: "border-violet/30 bg-violet-soft text-violet",
};

/** 小圆角状态标签，默认等宽字体 + 居中。 */
export function Badge({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center justify-center gap-1 rounded-full border px-2.5 py-[1px] font-mono text-[10.5px] tracking-wide",
        TONE_CLASS[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** 索引状态 → 语义色。 */
export function indexTone(status: string): BadgeTone {
  switch (status) {
    case "READY":
      return "ok";
    case "FAILED":
      return "danger";
    case "SKIPPED":
      return "neutral";
    case "PENDING":
      return "warn";
    default:
      return "info";
  }
}

/** 项目状态 → 语义色。 */
export function projectTone(status: string): BadgeTone {
  switch (status) {
    case "archived":
      return "neutral";
    case "draft":
      return "info";
    default:
      return "warn";
  }
}

/** 审核单状态 → 语义色。 */
export function reviewTone(status: string): BadgeTone {
  switch (status) {
    case "approved":
      return "ok";
    case "rejected":
      return "danger";
    default:
      return "warn";
  }
}

/** 文档类型 → 语义色，让列表一眼区分源码与报告。 */
export function docTypeTone(docType: string): BadgeTone {
  switch (docType) {
    case "code":
      return "violet";
    case "report":
      return "info";
    case "rule":
      return "warn";
    case "ppt":
      return "accent";
    default:
      return "neutral";
  }
}
