"use client";

/**
 * 主题切换。
 *
 * 只做两件事：切换 <html data-theme> 与写入 localStorage。
 * 与首页共用 myrag_theme 这个键，两端主题选择保持一致。
 */

import { useCallback, useEffect, useState } from "react";

import { IconMoon, IconSun } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";

type Theme = "paper" | "night";

const THEME_KEY = "myrag_theme";

/** 读取当前主题；首屏由 layout 内联脚本先行恢复，这里只做兜底。 */
function readTheme(): Theme {
  if (typeof document === "undefined") return "paper";
  return document.documentElement.getAttribute("data-theme") === "night" ? "night" : "paper";
}

/** 应用以图标按钮形式提供主题切换。 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const [theme, setTheme] = useState<Theme>("paper");

  useEffect(() => {
    setTheme(readTheme());
  }, []);

  const toggle = useCallback(() => {
    const next: Theme = readTheme() === "night" ? "paper" : "night";
    document.documentElement.setAttribute("data-theme", next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // 隐私模式下写不进去也不影响使用
    }
    setTheme(next);
  }, []);

  return (
    <Button
      variant="ghost"
      size={compact ? "sm" : "md"}
      onClick={toggle}
      aria-label={theme === "night" ? "切换到宣纸主题" : "切换到夜幕主题"}
      title={theme === "night" ? "宣纸主题" : "夜幕主题"}
      className="px-2"
    >
      {theme === "night" ? <IconSun size={16} /> : <IconMoon size={16} />}
      {compact ? null : <span className="font-mono text-[11px]">{theme === "night" ? "宣纸" : "夜幕"}</span>}
    </Button>
  );
}
