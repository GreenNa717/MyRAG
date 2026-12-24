"use client";

/**
 * 全站统一分页组件。
 *
 * 左侧显示总条数与当前范围，中间页码（带省略号）与快速跳页，右侧紧邻「每页显示」选择器。
 * 每页条数偏好可按 storageKey 记忆到 localStorage；切换时自动回到第 1 页由父组件处理。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { cn } from "@/lib/cn";

import { IconChevronDown } from "./icons";

export const TABLE_PAGE_SIZES = [10, 20, 50, 100] as const;
export const CARD_PAGE_SIZES = [12, 24, 48, 96] as const;
export const PAGE_SIZE_MIN = 1;
export const PAGE_SIZE_MAX = 500;

function clampPageSize(value: number): number {
  if (!Number.isFinite(value)) return PAGE_SIZE_MIN;
  return Math.max(PAGE_SIZE_MIN, Math.min(PAGE_SIZE_MAX, Math.trunc(value)));
}

/**
 * 把每页条数向上补齐为网格列数的整数倍，
 * 让卡片视图在还有下一页时每一行都排满，不会末行缺卡。
 */
export function alignPageSize(size: number, columns: number): number {
  const cols = Math.max(1, Math.trunc(columns) || 1);
  const base = clampPageSize(size);
  if (cols <= 1) return base;
  const maxAligned = Math.max(cols, Math.floor(PAGE_SIZE_MAX / cols) * cols);
  return Math.min(Math.ceil(base / cols) * cols, maxAligned);
}

/** 读取/写入按页面记忆的每页条数偏好，允许任意 1–500 的自定义条数。 */
export function usePersistentPageSize(
  storageKey: string,
  _options: readonly number[] | undefined,
  fallback: number,
): [number, (size: number) => void] {
  const [pageSize, setPageSize] = useState(() => clampPageSize(fallback));

  useEffect(() => {
    try {
      const raw = localStorage.getItem(`myrag_page_size_${storageKey}`);
      const parsed = Number(raw);
      if (raw && Number.isInteger(parsed) && parsed >= PAGE_SIZE_MIN && parsed <= PAGE_SIZE_MAX) {
        setPageSize(parsed);
      }
    } catch {
      // 忽略隐私模式等存储异常
    }
  }, [storageKey]);

  const update = useCallback(
    (size: number) => {
      const next = clampPageSize(size);
      setPageSize(next);
      try {
        localStorage.setItem(`myrag_page_size_${storageKey}`, String(next));
      } catch {
        // 忽略存储异常
      }
    },
    [storageKey],
  );

  return [pageSize, update];
}

/** 每页条数自定义输入框：右侧带上下微调按钮，卡片视图按列数步进并补齐整行。 */
function PageSizeInput({
  pageSize,
  stepSize = 1,
  onChange,
}: {
  pageSize: number;
  stepSize?: number;
  onChange: (size: number) => void;
}) {
  const [text, setText] = useState(String(pageSize));
  const step = Math.max(1, stepSize);

  useEffect(() => setText(String(pageSize)), [pageSize]);

  function commit(value: number) {
    const next = alignPageSize(value, step);
    setText(String(next));
    onChange(next);
  }

  function commitText() {
    const parsed = Number.parseInt(text, 10);
    if (Number.isFinite(parsed)) commit(parsed);
    else setText(String(pageSize));
  }

  function stepBy(delta: number) {
    const parsed = Number.parseInt(text, 10);
    commit((Number.isFinite(parsed) ? parsed : pageSize) + delta * step);
  }

  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap text-ink3">
      <span>每页</span>
      <div className="relative flex h-7 w-[68px] items-center rounded-[7px] border border-line bg-surface transition-colors focus-within:border-accent">
        <input
          value={text}
          inputMode="numeric"
          aria-label="每页显示条数"
          title={
            step > 1
              ? `自定义每页条数（${PAGE_SIZE_MIN}–${PAGE_SIZE_MAX}），卡片视图会自动补齐为当前列数的整行`
              : `自定义每页条数（${PAGE_SIZE_MIN}–${PAGE_SIZE_MAX}）`
          }
          onChange={(event) => setText(event.target.value.replace(/[^\d]/g, "").slice(0, 3))}
          onBlur={commitText}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              commitText();
              event.currentTarget.blur();
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              stepBy(1);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              stepBy(-1);
            }
          }}
          className="tnum h-full w-full rounded-[7px] bg-transparent pl-2 pr-6 text-[12px] text-ink outline-none"
        />
        <span className="absolute right-1 top-1/2 flex -translate-y-1/2 flex-col overflow-hidden rounded-[4px] border border-line bg-surface">
          <button
            type="button"
            aria-label="每页条数增加"
            onClick={() => stepBy(1)}
            className="flex h-[10px] w-4 items-center justify-center text-ink3 transition-colors hover:bg-surface2 hover:text-ink"
          >
            <IconChevronDown size={9} className="rotate-180" />
          </button>
          <button
            type="button"
            aria-label="每页条数减少"
            onClick={() => stepBy(-1)}
            className="flex h-[10px] w-4 items-center justify-center border-t border-line text-ink3 transition-colors hover:bg-surface2 hover:text-ink"
          >
            <IconChevronDown size={9} />
          </button>
        </span>
      </div>
      <span>条</span>
    </div>
  );
}

function pageItems(current: number, totalPages: number): Array<number | "ellipsis"> {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const items: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) items.push("ellipsis");
  for (let page = start; page <= end; page += 1) items.push(page);
  if (end < totalPages - 1) items.push("ellipsis");
  items.push(totalPages);
  return items;
}

export function Pagination({
  total,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeStep = 1,
  pageSizeOptions = TABLE_PAGE_SIZES,
  storageKey,
  className,
  compact = false,
}: {
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeStep?: number;
  pageSizeOptions?: readonly number[];
  storageKey?: string;
  className?: string;
  compact?: boolean;
}) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const from = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const to = Math.min(total, safePage * pageSize);
  const [jump, setJump] = useState(String(safePage));
  const items = useMemo(() => pageItems(safePage, totalPages), [safePage, totalPages]);
  void pageSizeOptions;

  useEffect(() => setJump(String(safePage)), [safePage]);

  function commitJump() {
    const next = Number(jump);
    if (Number.isFinite(next) && next >= 1 && next <= totalPages) onPageChange(Math.trunc(next));
    else setJump(String(safePage));
  }

  function changeSize(size: number) {
    const next = clampPageSize(size);
    if (storageKey) {
      try {
        localStorage.setItem(`myrag_page_size_${storageKey}`, String(next));
      } catch {
        // 忽略存储异常
      }
    }
    onPageSizeChange?.(next);
    onPageChange(1);
  }

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2.5 text-[12.5px] text-ink2",
        className,
      )}
    >
      <div className="tnum whitespace-nowrap text-ink3">
        共 {total} 条{total > 0 ? ` · 显示第 ${from}–${to} 条` : ""}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {totalPages > 1 ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => onPageChange(safePage - 1)}
              className="h-7 rounded-[7px] border border-line bg-surface px-2 text-ink2 transition-all duration-150 hover:border-line2 hover:bg-surface2 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
            >
              上一页
            </button>
            {!compact
              ? items.map((item, index) =>
                  item === "ellipsis" ? (
                    <span key={`e-${index}`} className="px-1 text-ink3">
                      …
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      aria-current={item === safePage ? "page" : undefined}
                      onClick={() => onPageChange(item)}
                      className={cn(
                        "tnum h-7 min-w-7 rounded-[7px] px-1.5 transition-all duration-150 active:scale-[0.97]",
                        item === safePage
                          ? "bg-ink font-semibold text-bg shadow-sm"
                          : "border border-line bg-surface text-ink2 hover:border-line2 hover:bg-surface2",
                      )}
                    >
                      {item}
                    </button>
                  ),
                )
              : (
                <span className="tnum px-1.5 text-[12px] text-ink3">
                  {safePage} / {totalPages}
                </span>
              )}
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => onPageChange(safePage + 1)}
              className="h-7 rounded-[7px] border border-line bg-surface px-2 text-ink2 transition-all duration-150 hover:border-line2 hover:bg-surface2 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
            >
              下一页
            </button>
            {!compact && totalPages > 7 ? (
              <label className="ml-1 flex items-center gap-1 text-ink3">
                跳至
                <input
                  value={jump}
                  onChange={(event) => setJump(event.target.value.replace(/[^\d]/g, ""))}
                  onBlur={commitJump}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitJump();
                  }}
                  inputMode="numeric"
                  aria-label="跳转页码"
                  className="tnum h-7 w-11 rounded-[7px] border border-line bg-surface px-1.5 text-center text-ink outline-none transition-colors focus:border-accent"
                />
                页
              </label>
            ) : null}
          </div>
        ) : null}

        {onPageSizeChange ? (
          <PageSizeInput pageSize={pageSize} stepSize={pageSizeStep} onChange={changeSize} />
        ) : null}
      </div>
    </div>
  );
}
