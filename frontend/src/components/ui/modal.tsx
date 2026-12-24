"use client";

/**
 * 通用弹窗。
 *
 * 用于引用原文预览、历史对话、退回理由等场景。
 * 只做最小必要行为：Esc 关闭、点遮罩关闭、打开时锁定页面滚动，并带淡入微缩放动效。
 */

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/cn";

import { IconClose } from "./icons";
import { ScrollArea } from "./scroll-area";

export function Modal({
  open,
  onClose,
  title,
  kicker,
  description,
  children,
  footer,
  width = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  kicker?: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: "md" | "lg";
}) {
  const [mounted, setMounted] = useState(false);

  // 等待浏览器环境就绪后再启用 Portal，避免服务端渲染报错
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!mounted || !open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      {/* 遮罩：点击关闭，淡入过渡 */}
      <div className="modal-backdrop absolute inset-0 bg-[var(--overlay)]" onClick={onClose} aria-hidden="true" />

      <div
        className={cn(
          "modal-panel glass-surface relative flex max-h-[86vh] w-full flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-xl",
          width === "lg" ? "max-w-[920px]" : "max-w-[600px]",
        )}
      >
        <header className="relative shrink-0 border-b border-line px-6 py-3.5">
          {kicker ? <div className="text-[12px] font-medium text-ink3">{kicker}</div> : null}
          <h2 className="mt-0.5 break-all pr-8 text-[16px] font-semibold text-ink">{title}</h2>
          {description ? (
            <p className="mt-1 max-w-[520px] break-all text-[12.5px] leading-relaxed text-ink3">{description}</p>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="absolute right-3 top-3 rounded-[8px] p-1.5 text-ink3 transition-colors duration-150 hover:bg-surface2 hover:text-ink"
          >
            <IconClose size={16} />
          </button>
        </header>

        <ScrollArea className="min-h-0 flex-1" viewportClassName="px-6 py-4">
          {children}
        </ScrollArea>

        {footer ? (
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-6 py-3.5">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
