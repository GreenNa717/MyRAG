"use client";

/**
 * 数据展示方式切换：卡片展示（四方块）/ 列展示（三横杠）纯图标，
 * 悬停提示与无障碍标签保留文字说明，并按页面记忆到 localStorage。
 */

import { useCallback, useEffect, useLayoutEffect, useState } from "react";

import { Segmented } from "./form";
import { IconGrid, IconList } from "./icons";

export type DataView = "card" | "table";

export function usePersistentView(
  storageKey: string,
  fallback: DataView = "card",
): [DataView, (view: DataView) => void] {
  const [view, setView] = useState<DataView>(fallback);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(`myrag_view_${storageKey}`);
      if (stored === "card" || stored === "table") setView(stored);
    } catch {
      // 忽略隐私模式等存储异常
    }
  }, [storageKey]);

  function update(next: DataView) {
    setView(next);
    try {
      window.localStorage.setItem(`myrag_view_${storageKey}`, next);
    } catch {
      // 忽略存储异常
    }
  }

  return [view, update];
}

/**
 * 测量卡片网格当前实际列数（随响应式断点变化），
 * 返回绑定到网格容器的 ref 与列数，用于把每页条数补齐成整行。
 */
export function useGridColumns<T extends HTMLElement>() {
  const [node, setNode] = useState<T | null>(null);
  const [columns, setColumns] = useState(1);
  const ref = useCallback((element: T | null) => setNode(element), []);

  useLayoutEffect(() => {
    const grid = node;
    if (!grid) return;
    function measure(target: T) {
      const template = window.getComputedStyle(target).gridTemplateColumns;
      const count = template && template !== "none" ? template.split(/\s+/).filter(Boolean).length : 1;
      setColumns((prev) => (prev === count ? prev : Math.max(1, count)));
    }
    measure(grid);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(grid));
    observer.observe(grid);
    return () => observer.disconnect();
  }, [node]);

  return { ref, columns };
}

export function ViewToggle({
  value,
  onChange,
  className,
}: {
  value: DataView;
  onChange: (view: DataView) => void;
  className?: string;
}) {
  return (
    <Segmented<DataView>
      value={value}
      onChange={onChange}
      options={[
        {
          value: "card",
          label: <IconGrid size={15} />,
          title: "卡片展示",
          ariaLabel: "卡片展示",
        },
        {
          value: "table",
          label: <IconList size={15} />,
          title: "列展示",
          ariaLabel: "列展示",
        },
      ]}
      size="sm"
      className={className}
    />
  );
}
