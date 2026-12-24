"use client";

/**
 * 数据展示方式切换：卡片展示 / 列展示，并按页面记忆到 localStorage。
 */

import { useEffect, useState } from "react";

import { cn } from "@/lib/cn";

import { Segmented } from "./form";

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
        { value: "card", label: "卡片展示" },
        { value: "table", label: "列展示" },
      ]}
      size="sm"
      className={className}
    />
  );
}
