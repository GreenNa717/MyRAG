"use client";

/**
 * 主题切换。
 *
 * 通过通用偏好上下文统一切换 <html data-theme> 与 localStorage，
 * 与通用设置页、首屏主题脚本保持同步。
 */

import { IconMoon, IconSun } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { usePreferences } from "@/lib/preferences";

/** 应用以图标按钮形式提供主题切换。 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = usePreferences();

  return (
    <Button
      variant="ghost"
      size={compact ? "sm" : "md"}
      onClick={() => setTheme(theme === "night" ? "paper" : "night")}
      aria-label={theme === "night" ? "切换到浅色主题" : "切换到深色主题"}
      title={theme === "night" ? "浅色主题" : "深色主题"}
      className="px-2"
    >
      {theme === "night" ? <IconSun size={16} /> : <IconMoon size={16} />}
      {compact ? null : <span className="font-mono text-[11px]">{theme === "night" ? "浅色" : "深色"}</span>}
    </Button>
  );
}
