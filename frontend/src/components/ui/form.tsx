"use client";

/**
 * 表单控件。
 *
 * 原生 input / textarea / select 的统一样式封装：
 * 只用 tokens 里的边框、背景、字号，保证各页面输入框完全一致。
 */

import { forwardRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

const FIELD_BASE =
  "w-full rounded-[10px] border border-line bg-surface px-3 text-[13.5px] text-ink placeholder:text-ink3 transition-colors duration-150 hover:border-line2 focus:border-accent focus:outline-none disabled:opacity-50";

/** 单行输入框。 */
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    return <input ref={ref} className={cn(FIELD_BASE, "h-10", className)} {...rest} />;
  },
);

/** 多行输入框。 */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={cn(FIELD_BASE, "py-2 leading-relaxed", className)} {...rest} />;
  },
);

/** 原生下拉框，外观与输入框保持一致。 */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...rest }, ref) {
    return (
      <select
        ref={ref}
        className={cn(
          FIELD_BASE,
          "h-10 cursor-pointer appearance-none bg-[length:12px] bg-[right_12px_center] bg-no-repeat pr-8",
          className,
        )}
        style={{
          // 用内联 SVG 画一个极简下拉箭头，避免额外图标依赖
          backgroundImage:
            "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'><path d='M2 4l4 4 4-4' fill='none' stroke='%238a8a82' stroke-width='1.2' stroke-linecap='round' stroke-linejoin='round'/></svg>\")",
        }}
        {...rest}
      >
        {children}
      </select>
    );
  },
);

/** 表单字段包装：标签 + 控件 + 辅助说明。 */
export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="label-mono">
        {label}
      </label>
      {children}
      {hint ? <span className="text-[11.5px] leading-relaxed text-ink3">{hint}</span> : null}
    </div>
  );
}

/** 分段选择器：少量互斥选项时替代下拉框。 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-line bg-surface2 p-1",
        className,
      )}
      role="tablist"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "rounded-full px-3 py-1 font-mono text-[11px] transition-colors duration-150",
              active ? "bg-ink text-bg" : "text-ink2 hover:text-ink",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
