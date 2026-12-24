"use client";

/**
 * 表单控件。
 *
 * input / textarea / 自定义 select 的统一样式封装：
 * 只用 tokens 里的边框、背景、字号，保证各页面输入框完全一致。
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";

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

/** 自定义下拉选择组件（弹层 + 自定义滚动条，见 ./select）。 */
export { Select } from "./select";
export type { SelectOption, SelectProps } from "./select";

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
      <label htmlFor={htmlFor} className="text-[12.5px] font-medium text-ink2">
        {label}
      </label>
      {children}
      {hint ? <span className="text-[12px] leading-relaxed text-ink3">{hint}</span> : null}
    </div>
  );
}

/** 分段选择器：带流动滑动胶囊的互斥开关。 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
  size = "md",
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; title?: string; ariaLabel?: string }>;
  onChange: (value: T) => void;
  className?: string;
  size?: "sm" | "md";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [thumb, setThumb] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const measure = useCallback(() => {
    const container = containerRef.current;
    const index = options.findIndex((option) => option.value === value);
    const button = buttonRefs.current[index >= 0 ? index : 0];
    if (!container || !button) return;
    const containerRect = container.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    setThumb({
      left: buttonRect.left - containerRect.left - container.clientLeft,
      top: buttonRect.top - containerRect.top - container.clientTop,
      width: buttonRect.width,
      height: buttonRect.height,
    });
  }, [options, value]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative inline-flex items-center rounded-full border border-line bg-surface2 p-1",
        className,
      )}
      role="tablist"
    >
      {thumb ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 rounded-full bg-ink shadow-sm transition-[transform,width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            transform: `translate(${thumb.left}px, ${thumb.top}px)`,
            width: thumb.width,
            height: thumb.height,
          }}
        />
      ) : null}
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttonRefs.current[index] = node;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            title={option.title}
            aria-label={
              option.ariaLabel ??
              (typeof option.label === "string" ? option.label : option.title)
            }
            onClick={() => onChange(option.value)}
            className={cn(
              "relative z-10 inline-flex items-center justify-center whitespace-nowrap rounded-full font-medium transition-colors duration-150",
              size === "sm" ? "px-3 py-1 text-[12px]" : "px-3.5 py-1 text-[12.5px]",
              active ? "text-bg" : "text-ink2 hover:text-ink",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** 自定义开关：带滑动圆点与主题 token，供通用设置等场景使用。 */
export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "border-toggle bg-toggle" : "border-line bg-surface2 hover:border-line2",
      )}
    >
      <span
        className={cn(
          "pointer-events-none inline-block h-3.5 w-3.5 rounded-full shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
          checked ? "translate-x-[18px] bg-toggle-knob" : "translate-x-[2px] bg-ink3",
        )}
      />
    </button>
  );
}
