"use client";

/**
 * 按钮组件。
 *
 * 全站唯一的按钮实现，尺寸、配色、圆角都从这里出，
 * 页面里不允许再写裸 <button> 样式，保证视觉一致。
 */

import { forwardRef, type ButtonHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/** 按钮视觉变体。 */
export type ButtonVariant = "primary" | "outline" | "ghost" | "danger" | "subtle";

/** 按钮尺寸。 */
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** 占满父容器宽度。 */
  block?: boolean;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary:
    "bg-ink text-bg shadow-sm hover:-translate-y-px hover:shadow-md hover:opacity-95",
  outline:
    "border border-line bg-surface text-ink hover:-translate-y-px hover:border-line2 hover:bg-surface2 hover:shadow-sm",
  ghost: "text-ink2 hover:bg-surface2 hover:text-ink",
  danger: "border border-danger/40 text-danger hover:bg-danger-soft hover:shadow-sm",
  subtle: "bg-surface2 text-ink2 hover:bg-surface3 hover:text-ink",
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[12.5px] rounded-[8px]",
  md: "h-10 px-4 text-[13.5px] rounded-[10px]",
  lg: "h-11 px-5 text-sm rounded-[10px]",
};

/** 主按钮组件。文字始终居中，带悬停微抬升与按压反馈。 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", block = false, className, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap font-medium",
        "transition-all duration-150 active:scale-[0.98]",
        "disabled:pointer-events-none disabled:opacity-40 disabled:shadow-none",
        VARIANT_CLASS[variant],
        SIZE_CLASS[size],
        block && "w-full",
        className,
      )}
      {...rest}
    />
  );
});
