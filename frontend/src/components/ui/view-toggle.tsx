"use client";

/**
 * 数据展示方式切换：卡片展示（四方块）/ 列展示（三横杠）纯图标，
 * 悬停提示与无障碍标签保留文字说明，并按页面记忆到 localStorage。
 */

import { useEffect, useState } from "react";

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
