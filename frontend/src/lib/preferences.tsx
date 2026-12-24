"use client";

/**
 * 工作台通用偏好（外观、阅读、对话、布局）。
 *
 * 保存在当前浏览器的 localStorage 中，实时同步到 <html> 的 data-* 属性和 CSS 变量，
 * 并通过首屏引导脚本在样式生效前恢复，避免主题/强调色闪动。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export const PREFS_STORAGE_KEY = "myrag_workspace_prefs_v1";
export const THEME_STORAGE_KEY = "myrag_theme";
const LEGACY_SIDEBAR_KEY = "myrag_sidebar_collapsed";
const LEGACY_HISTORY_KEY = "myrag_chat_history_collapsed";

export type ThemeMode = "paper" | "night";
export type AccentName = "blue" | "teal" | "violet" | "amber";
export type PageWidth = "standard" | "wide" | "full";
export type ChatWidth = "narrow" | "standard" | "wide" | "full";
export type ChatFont = "small" | "standard" | "large";
export type SendShortcut = "enter" | "ctrl-enter";
export type AnswerModePref = "grounded" | "strict_quote";

export interface Preferences {
  accent: AccentName;
  pageWidth: PageWidth;
  chatWidth: ChatWidth;
  chatFont: ChatFont;
  reduceMotion: boolean;
  sidebarCollapsed: boolean;
  historyCollapsed: boolean;
  answerMode: AnswerModePref;
  defaultProfileId: string;
  defaultSourceId: string;
  defaultProjectId: string;
  sendShortcut: SendShortcut;
  showMessageMeta: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  accent: "blue",
  pageWidth: "wide",
  chatWidth: "standard",
  chatFont: "standard",
  reduceMotion: false,
  sidebarCollapsed: false,
  historyCollapsed: false,
  answerMode: "grounded",
  defaultProfileId: "",
  defaultSourceId: "",
  defaultProjectId: "",
  sendShortcut: "enter",
  showMessageMeta: true,
};

export const ACCENT_OPTIONS: Array<{ value: AccentName; label: string; hint: string }> = [
  { value: "blue", label: "蓝图蓝", hint: "默认，冷静清晰" },
  { value: "teal", label: "松石青", hint: "沉稳耐读" },
  { value: "violet", label: "紫藤", hint: "柔和专注" },
  { value: "amber", label: "琥珀", hint: "温暖醒目" },
];

export const PAGE_WIDTH_OPTIONS: Array<{ value: PageWidth; label: string }> = [
  { value: "standard", label: "标准" },
  { value: "wide", label: "宽屏" },
  { value: "full", label: "铺满" },
];

export const CHAT_WIDTH_OPTIONS: Array<{ value: ChatWidth; label: string }> = [
  { value: "narrow", label: "窄栏" },
  { value: "standard", label: "标准" },
  { value: "wide", label: "宽栏" },
  { value: "full", label: "铺满" },
];

export const CHAT_FONT_OPTIONS: Array<{ value: ChatFont; label: string }> = [
  { value: "small", label: "小号" },
  { value: "standard", label: "标准" },
  { value: "large", label: "大号" },
];

export const ANSWER_MODE_OPTIONS: Array<{ value: AnswerModePref; label: string }> = [
  { value: "grounded", label: "归纳引用" },
  { value: "strict_quote", label: "严格逐字" },
];

export const SEND_SHORTCUT_OPTIONS: Array<{ value: SendShortcut; label: string }> = [
  { value: "enter", label: "Enter 发送" },
  { value: "ctrl-enter", label: "Ctrl + Enter 发送" },
];

interface PreferencesContextValue {
  prefs: Preferences;
  /** 本地偏好是否已从 localStorage 恢复完成。 */
  hydrated: boolean;
  updatePreferences: (patch: Partial<Preferences>) => void;
  resetPreferences: () => void;
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

function pickOne<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** 校验并补全本地偏好，旧版本或异常 JSON 自动回落默认值。 */
export function normalizePreferences(raw: unknown): Preferences {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    accent: pickOne(source.accent, ["blue", "teal", "violet", "amber"], DEFAULT_PREFERENCES.accent),
    pageWidth: pickOne(source.pageWidth, ["standard", "wide", "full"], DEFAULT_PREFERENCES.pageWidth),
    chatWidth: pickOne(source.chatWidth, ["narrow", "standard", "wide", "full"], DEFAULT_PREFERENCES.chatWidth),
    chatFont: pickOne(source.chatFont, ["small", "standard", "large"], DEFAULT_PREFERENCES.chatFont),
    reduceMotion: Boolean(source.reduceMotion),
    sidebarCollapsed: Boolean(source.sidebarCollapsed),
    historyCollapsed: Boolean(source.historyCollapsed),
    answerMode: pickOne(source.answerMode, ["grounded", "strict_quote"], DEFAULT_PREFERENCES.answerMode),
    defaultProfileId: typeof source.defaultProfileId === "string" ? source.defaultProfileId : "",
    defaultSourceId: typeof source.defaultSourceId === "string" ? source.defaultSourceId : "",
    defaultProjectId: typeof source.defaultProjectId === "string" ? source.defaultProjectId : "",
    sendShortcut: pickOne(source.sendShortcut, ["enter", "ctrl-enter"], DEFAULT_PREFERENCES.sendShortcut),
    showMessageMeta: source.showMessageMeta === undefined ? true : Boolean(source.showMessageMeta),
  };
}

function applyVisualPreferences(prefs: Preferences) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-accent", prefs.accent);
  root.setAttribute("data-page-width", prefs.pageWidth);
  root.setAttribute("data-chat-width", prefs.chatWidth);
  root.setAttribute("data-chat-font", prefs.chatFont);
  if (prefs.reduceMotion) root.setAttribute("data-reduce-motion", "1");
  else root.removeAttribute("data-reduce-motion");
}

function readThemeFromDom(): ThemeMode {
  if (typeof document === "undefined") return "paper";
  return document.documentElement.getAttribute("data-theme") === "night" ? "night" : "paper";
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [theme, setThemeState] = useState<ThemeMode>("paper");
  const [hydrated, setHydrated] = useState(false);

  // 首次挂载：恢复偏好与主题（旧版侧栏/历史栏键自动迁移）
  useEffect(() => {
    let loaded: Preferences | null = null;
    try {
      const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) {
        loaded = normalizePreferences(JSON.parse(raw));
      } else {
        loaded = normalizePreferences({
          ...DEFAULT_PREFERENCES,
          sidebarCollapsed: window.localStorage.getItem(LEGACY_SIDEBAR_KEY) === "1",
          historyCollapsed: window.localStorage.getItem(LEGACY_HISTORY_KEY) === "1",
        });
      }
    } catch {
      loaded = null;
    }
    const next = loaded ?? DEFAULT_PREFERENCES;
    setPrefs(next);
    applyVisualPreferences(next);
    setThemeState(readThemeFromDom());
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (hydrated) applyVisualPreferences(prefs);
  }, [hydrated, prefs]);

  // 跨标签页同步偏好与主题
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key === PREFS_STORAGE_KEY && event.newValue) {
        try {
          setPrefs(normalizePreferences(JSON.parse(event.newValue)));
        } catch {
          // 忽略异常 JSON
        }
      }
      if (event.key === THEME_STORAGE_KEY) {
        setThemeState(readThemeFromDom());
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const updatePreferences = useCallback((patch: Partial<Preferences>) => {
    setPrefs((current) => {
      const next = normalizePreferences({ ...current, ...patch });
      try {
        window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
        window.localStorage.setItem(LEGACY_SIDEBAR_KEY, next.sidebarCollapsed ? "1" : "0");
        window.localStorage.setItem(LEGACY_HISTORY_KEY, next.historyCollapsed ? "1" : "0");
      } catch {
        // 隐私模式下写入失败不影响当前会话使用
      }
      return next;
    });
  }, []);

  const resetPreferences = useCallback(() => {
    const next = { ...DEFAULT_PREFERENCES };
    setPrefs(next);
    try {
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
      window.localStorage.removeItem(LEGACY_SIDEBAR_KEY);
      window.localStorage.removeItem(LEGACY_HISTORY_KEY);
    } catch {
      // 忽略存储异常
    }
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    document.documentElement.setAttribute("data-theme", next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // 忽略存储异常
    }
    setThemeState(next);
  }, []);

  const value = useMemo<PreferencesContextValue>(
    () => ({ prefs, hydrated, updatePreferences, resetPreferences, theme, setTheme }),
    [prefs, hydrated, updatePreferences, resetPreferences, theme, setTheme],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesContextValue {
  const context = useContext(PreferencesContext);
  if (!context) throw new Error("usePreferences 必须在 PreferencesProvider 内使用");
  return context;
}
