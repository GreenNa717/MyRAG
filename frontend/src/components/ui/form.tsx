"use client";

/**
 * 表单控件。
 *
 * 原生 input / textarea / select 的统一样式封装：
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
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

import { cn } from "@/lib/cn";

import { IconChevronDown } from "./icons";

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

/** 原生下拉框，外观与输入框保持一致。宽度/布局类可放到 wrapperClassName。 */
type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  /** 外层布局容器类（如 w-[120px]、shrink-0、max-w-[180px]）。 */
  wrapperClassName?: string;
};

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  function Select({ className, wrapperClassName, children, ...rest }, ref) {
    return (
      <span className={cn("relative block", wrapperClassName ?? "w-full")}>
        <select
          ref={ref}
          className={cn(
            FIELD_BASE,
            "h-10 w-full cursor-pointer appearance-none bg-none pr-8 [&::-ms-expand]:hidden",
            className,
          )}
          {...rest}
        >
          {children}
        </select>
        <IconChevronDown
          size={12}
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink3"
          aria-hidden="true"
        />
      </span>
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
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  className?: string;
  size?: "sm" | "md";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);

  const measure = useCallback(() => {
    const index = options.findIndex((option) => option.value === value);
    const button = buttonRefs.current[index >= 0 ? index : 0];
    if (!button) return;
    setThumb({ left: button.offsetLeft, width: button.offsetWidth });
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
          className="pointer-events-none absolute bottom-1 top-1 rounded-full bg-ink shadow-sm transition-[transform,width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ transform: `translateX(${thumb.left}px)`, width: thumb.width }}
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
            onClick={() => onChange(option.value)}
            className={cn(
              "relative z-10 whitespace-nowrap rounded-full font-medium transition-colors duration-150",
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
