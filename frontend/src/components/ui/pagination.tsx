"use client";

/**
 * 全站统一分页组件。
 *
 * 左侧显示总条数与当前范围，中间页码（带省略号）与快速跳页，右侧紧邻「每页显示」选择器。
 * 每页条数偏好可按 storageKey 记忆到 localStorage；切换时自动回到第 1 页由父组件处理。
 */

import { useEffect, useMemo, useState } from "react";

import { cn } from "@/lib/cn";

import { Select } from "./select";

export const TABLE_PAGE_SIZES = [10, 20, 50, 100] as const;
export const CARD_PAGE_SIZES = [12, 24, 48, 96] as const;

/** 读取/写入按页面记忆的每页条数偏好。 */
export function usePersistentPageSize(
  storageKey: string,
  options: readonly number[],
  fallback: number,
): [number, (size: number) => void] {
  const [pageSize, setPageSize] = useState(fallback);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(`myrag_page_size_${storageKey}`);
      const parsed = Number(raw);
      if (raw && options.includes(parsed)) setPageSize(parsed);
    } catch {
      // 忽略隐私模式等存储异常
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  function update(size: number) {
    setPageSize(size);
    try {
      localStorage.setItem(`myrag_page_size_${storageKey}`, String(size));
    } catch {
      // 忽略存储异常
    }
  }

  return [pageSize, update];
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

  useEffect(() => setJump(String(safePage)), [safePage]);

  function commitJump() {
    const next = Number(jump);
    if (Number.isFinite(next) && next >= 1 && next <= totalPages) onPageChange(Math.trunc(next));
    else setJump(String(safePage));
  }

  function changeSize(size: number) {
    if (storageKey) {
      try {
        localStorage.setItem(`myrag_page_size_${storageKey}`, String(size));
      } catch {
        // 忽略存储异常
      }
    }
    onPageSizeChange?.(size);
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
          <div className="flex items-center gap-1.5 whitespace-nowrap text-ink3">
            <span>每页显示</span>
            <Select
              value={String(pageSize)}
              onChange={(event) => changeSize(Number(event.target.value))}
              aria-label="每页显示条数"
              wrapperClassName="w-[92px] shrink-0"
              menuMinWidth={120}
              className="h-7 rounded-[7px] pl-2 pr-7 text-[12px] text-ink2"
            >
              {pageSizeOptions.map((size) => (
                <option key={size} value={size}>
                  {size} 条
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>
    </div>
  );
}
