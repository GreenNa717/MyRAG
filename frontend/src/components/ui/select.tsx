"use client";

/**
 * 自定义下拉选择组件。
 *
 * 不使用浏览器原生 `<select>` 弹层，弹层通过 Portal 渲染并带自定义滚动条；
 * 保持原有 `<option>` 写法与 `event.target.value` 回调形态，调用方无需改动。
 */

import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/cn";

import { IconCheck, IconChevronDown } from "./icons";
import { ScrollArea } from "./scroll-area";

const FIELD_BASE =
  "w-full rounded-[10px] border border-line bg-surface text-ink outline-none transition-colors duration-150 focus:border-accent disabled:cursor-not-allowed disabled:opacity-60";

export interface SelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}

export interface SelectProps {
  value?: string;
  defaultValue?: string;
  onChange?: (event: { target: { value: string } }) => void;
  disabled?: boolean;
  /** 触发器视觉样式（高度、字号、圆角等）；宽度请放到 wrapperClassName。 */
  className?: string;
  /** 外层布局类（如 w-[120px]、shrink-0、max-w-[180px]）。 */
  wrapperClassName?: string;
  /** 弹层最小宽度（默认 240，短选项控件如分页条可调小）。 */
  menuMinWidth?: number;
  placeholder?: string;
  id?: string;
  name?: string;
  title?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  children?: ReactNode;
}

interface MenuPosition {
  left: number;
  width: number;
  maxHeight: number;
  placement: "top" | "bottom";
  top?: number;
  bottom?: number;
}

interface OptionElementProps {
  value?: unknown;
  disabled?: boolean;
  children?: ReactNode;
}

/** 把现有的 `<option>` 子树扁平化为自定义选项，兼容数组、条件渲染与 Fragment。 */
function collectOptions(children: ReactNode, output: SelectOption[]) {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === Fragment) {
      collectOptions((child.props as { children?: ReactNode }).children, output);
      return;
    }
    if (child.type === "option") {
      const props = child.props as OptionElementProps;
      const rawValue = props.value !== undefined ? props.value : props.children;
      output.push({
        value: String(rawValue ?? ""),
        label: props.children,
        disabled: Boolean(props.disabled),
      });
    }
  });
}

export function Select({
  value,
  defaultValue,
  onChange,
  disabled = false,
  className,
  wrapperClassName,
  menuMinWidth = 240,
  placeholder = "请选择",
  id,
  name,
  title,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  children,
}: SelectProps) {
  const options: SelectOption[] = [];
  collectOptions(children, options);

  const listboxId = useId();
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null);
  const [internalValue, setInternalValue] = useState(defaultValue ?? "");

  const currentValue = value !== undefined ? String(value) : internalValue;
  const selectedIndex = options.findIndex((option) => option.value === currentValue);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const displayLabel =
    selected?.label ?? (value !== undefined && value !== "" ? String(value) : placeholder);

  const hasHeightClass = Boolean(className && /(?:^|\s)h-/.test(className));
  const hasPaddingClass = Boolean(className && /(?:^|\s)p(?:x|l|r)?-/.test(className));
  const hasTextSizeClass = Boolean(className && /(?:^|\s)text-\[/.test(className));

  useEffect(() => {
    setMounted(true);
  }, []);

  const computeMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const gap = 6;
    const edge = 8;
    const width = Math.min(Math.max(rect.width, menuMinWidth), viewportWidth - edge * 2);
    const left = Math.min(Math.max(edge, rect.left), Math.max(edge, viewportWidth - width - edge));
    const spaceBelow = viewportHeight - rect.bottom - gap - edge;
    const spaceAbove = rect.top - gap - edge;
    const openBelow = spaceBelow >= 180 || spaceBelow >= spaceAbove;
    const maxHeight = Math.max(120, Math.min(320, openBelow ? spaceBelow : spaceAbove));
    if (openBelow) {
      setMenuPosition({ left, width, top: rect.bottom + gap, maxHeight, placement: "bottom" });
    } else {
      setMenuPosition({
        left,
        width,
        bottom: viewportHeight - rect.top + gap,
        maxHeight,
        placement: "top",
      });
    }
  }, [menuMinWidth]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onReflow = () => computeMenuPosition();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onReflow);
    window.addEventListener("scroll", onReflow, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onReflow);
      window.removeEventListener("scroll", onReflow, true);
    };
  }, [open, computeMenuPosition]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  function firstEnabledIndex() {
    return options.findIndex((option) => !option.disabled);
  }

  function lastEnabledIndex() {
    for (let index = options.length - 1; index >= 0; index -= 1) {
      if (!options[index].disabled) return index;
    }
    return -1;
  }

  function openMenu(initialIndex?: number) {
    if (disabled || options.length === 0) return;
    computeMenuPosition();
    const fallback = selectedIndex >= 0 ? selectedIndex : firstEnabledIndex();
    setActiveIndex(initialIndex ?? fallback);
    setOpen(true);
  }

  function selectOption(option: SelectOption) {
    if (option.disabled) return;
    if (value === undefined) setInternalValue(option.value);
    onChange?.({ target: { value: option.value } });
    setOpen(false);
    triggerRef.current?.focus();
  }

  function moveActive(direction: 1 | -1) {
    if (options.length === 0) return;
    let cursor = activeIndex;
    for (let step = 0; step < options.length; step += 1) {
      cursor = (cursor + direction + options.length) % options.length;
      if (!options[cursor].disabled) {
        setActiveIndex(cursor);
        return;
      }
    }
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        moveActive(event.key === "ArrowDown" ? 1 : -1);
      }
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else if (activeIndex >= 0 && options[activeIndex]) {
        selectOption(options[activeIndex]);
      }
    } else if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        setOpen(false);
      }
    } else if (event.key === "Tab") {
      if (open) setOpen(false);
    } else if (open && event.key === "Home") {
      event.preventDefault();
      const index = firstEnabledIndex();
      if (index >= 0) setActiveIndex(index);
    } else if (open && event.key === "End") {
      event.preventDefault();
      const index = lastEnabledIndex();
      if (index >= 0) setActiveIndex(index);
    }
  }

  return (
    <span ref={wrapperRef} className={cn("relative block", wrapperClassName ?? "w-full")}>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        name={name}
        disabled={disabled}
        title={title}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
        }
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onClick={() => {
          if (disabled) return;
          if (open) setOpen(false);
          else openMenu();
        }}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          FIELD_BASE,
          "flex cursor-pointer items-center justify-between gap-2 pr-8 text-left",
          !hasHeightClass && "h-10",
          !hasPaddingClass && "px-3",
          !hasTextSizeClass && "text-[13px]",
          className,
        )}
      >
        <span className={cn("min-w-0 flex-1 truncate", selected ? "text-ink" : "text-ink3")}>
          {displayLabel}
        </span>
        <IconChevronDown
          size={12}
          className={cn(
            "pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink3 transition-transform duration-150",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {mounted && open && menuPosition
        ? createPortal(
            <div
              ref={menuRef}
              role="listbox"
              id={listboxId}
              aria-label={ariaLabel}
              className="dropdown-panel glass-surface fixed z-[90] rounded-[11px] border border-line bg-surface p-1 shadow-xl"
              style={{
                left: menuPosition.left,
                width: menuPosition.width,
                ...(menuPosition.placement === "bottom"
                  ? { top: menuPosition.top }
                  : { bottom: menuPosition.bottom }),
              }}
            >
              <ScrollArea maxHeight={menuPosition.maxHeight} viewportClassName="p-0.5">
                <div className="flex flex-col gap-0.5">
                  {options.map((option, index) => {
                    const isSelected = option.value === currentValue;
                    const isActive = index === activeIndex;
                    const labelTitle = typeof option.label === "string" ? option.label : undefined;
                    return (
                      <button
                        key={`${option.value}-${index}`}
                        ref={(node) => {
                          optionRefs.current[index] = node;
                        }}
                        id={`${listboxId}-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={option.disabled}
                        title={labelTitle}
                        onMouseEnter={() => {
                          if (!option.disabled) setActiveIndex(index);
                        }}
                        onClick={() => selectOption(option)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] leading-snug transition-colors duration-100",
                          option.disabled
                            ? "cursor-not-allowed text-ink3/60"
                            : "cursor-pointer text-ink2 hover:bg-surface2 hover:text-ink",
                          isActive && !option.disabled && "bg-accent-soft text-ink",
                          isSelected && "font-medium",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        <span className="w-3.5 shrink-0">
                          {isSelected ? <IconCheck size={13} className="text-accent" /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </ScrollArea>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
