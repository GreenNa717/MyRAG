"use client";

/**
 * 反馈组件：加载态、等待动画、提示条。
 *
 * 全部居中排版，颜色只取语义 token。
 */

import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/** 环形加载指示。 */
export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cn("inline-block animate-spin rounded-full border-2 border-line2 border-t-accent", className)}
      style={{ width: size, height: size }}
      role="status"
      aria-label="加载中"
    />
  );
}

/** 区块级加载占位。 */
export function LoadingBlock({ label = "正在读取…" }: { label?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <Spinner size={18} />
      <span className="text-[12px] font-medium text-ink3">{label}</span>
    </div>
  );
}

/** 流式回答的三点等待指示。 */
export function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1 text-ink3">
      <span className="typing-dot" />
      <span className="typing-dot" />
      <span className="typing-dot" />
    </span>
  );
}

/** 行内提示条：错误、成功、普通说明共用。 */
export function Alert({
  tone = "info",
  children,
  className,
}: {
  tone?: "info" | "danger" | "ok" | "warn";
  children: ReactNode;
  className?: string;
}) {
  const toneClass = {
    info: "border-line bg-surface2 text-ink2",
    danger: "border-danger/35 bg-danger-soft text-danger",
    ok: "border-ok/35 bg-ok-soft text-ok",
    warn: "border-warn/35 bg-warn-soft text-warn",
  }[tone];

  return (
    <div
      className={cn(
        "rounded-[10px] border px-4 py-2.5 text-center text-[12.5px] leading-relaxed",
        toneClass,
        className,
      )}
      role={tone === "danger" ? "alert" : "status"}
    >
      {children}
    </div>
  );
}
