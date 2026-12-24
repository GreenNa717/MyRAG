"use client";

/**
 * 用户个性化偏好（主题调色盘、阅读、对话默认值、布局）。
 *
 * - 每个登录用户独立保存：本地按 userId 缓存保证首屏速度，同时同步到账号后端（user_preferences 表）；
 * - 主题 / 调色盘变化时立即把派生令牌写入 <html> 的 CSS 变量，切换实时生效；
 * - 引导脚本读取最近一次视觉缓存，避免刷新时主题闪动。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { fetchUserPreferences, saveUserPreferences } from "@/lib/api";
import {
  buildThemeTokens,
  PALETTE_DEFINITIONS,
  PALETTE_OPTIONS,
  resolvePaletteColors,
  type PaletteId,
  type ThemeMode,
} from "@/lib/theme-palettes";

export {
  CUSTOM_ACCENT_DEFAULT,
  CUSTOM_BG_DEFAULT,
  CUSTOM_SURFACE_DEFAULT,
  PALETTE_DEFINITIONS,
  PALETTE_OPTIONS,
  resolvePaletteColors,
} from "@/lib/theme-palettes";
export type { PaletteId, ThemeMode } from "@/lib/theme-palettes";

export const PREFS_STORAGE_KEY = "myrag_workspace_prefs_v1";
export const THEME_STORAGE_KEY = "myrag_theme";
export const VISUAL_CACHE_KEY = "myrag_visual_cache";
const USER_PREFS_PREFIX = "myrag_user_prefs_";
const LEGACY_SIDEBAR_KEY = "myrag_sidebar_collapsed";
const LEGACY_HISTORY_KEY = "myrag_chat_history_collapsed";

export type PageWidth = "standard" | "wide" | "full";
export type ChatWidth = "narrow" | "standard" | "wide" | "full";
export type ChatFont = "small" | "standard" | "large";
export type SendShortcut = "enter" | "ctrl-enter";
export type AnswerModePref = "grounded" | "strict_quote";

export interface Preferences {
  theme: ThemeMode;
  palette: PaletteId;
  customAccent: string;
  /** 空字符串表示跟随当前主题的默认背景 / 卡片色。 */
  customBg: string;
  customSurface: string;
  /** 卡片 / 面板透明度（百分比，100 为不透明）。 */
  cardOpacity: number;
  /** 毛玻璃质感开关。 */
  glass: boolean;
  /** 毛玻璃模糊半径（px）。 */
  glassBlur: number;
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
  /** 本地修改时间戳，用于账号云端与本机缓存冲突时保留较新的设置。 */
  updatedAt: number;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "paper",
  palette: "blueprint",
  customAccent: "#2563eb",
  customBg: "",
  customSurface: "",
  cardOpacity: 100,
  glass: false,
  glassBlur: 16,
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
  updatedAt: 0,
};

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

const PALETTE_IDS: PaletteId[] = [
  "blueprint",
  "teal",
  "violet",
  "amber",
  "rose",
  "moss",
  "graphite",
  "custom",
];

const LEGACY_ACCENT_MAP: Record<string, PaletteId> = {
  blue: "blueprint",
  teal: "teal",
  violet: "violet",
  amber: "amber",
};

interface PreferencesContextValue {
  prefs: Preferences;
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

function validHexOr(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim())
    ? value.trim().toLowerCase()
    : fallback;
}

function validHexOrEmpty(value: unknown): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim())
    ? value.trim().toLowerCase()
    : "";
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

/** 校验并补全偏好；兼容旧版本的 accent 字段与缺失主题的缓存。 */
export function normalizePreferences(raw: unknown, fallbackTheme: ThemeMode = "paper"): Preferences {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const legacyPalette =
    typeof source.accent === "string" ? LEGACY_ACCENT_MAP[source.accent] : undefined;
  const palette = pickOne(source.palette, PALETTE_IDS, legacyPalette ?? DEFAULT_PREFERENCES.palette);
  return {
    theme: pickOne(source.theme, ["paper", "night"], fallbackTheme),
    palette,
    customAccent: validHexOr(source.customAccent, DEFAULT_PREFERENCES.customAccent),
    customBg: validHexOrEmpty(source.customBg),
    customSurface: validHexOrEmpty(source.customSurface),
    cardOpacity: clampNumber(source.cardOpacity, 40, 100, DEFAULT_PREFERENCES.cardOpacity),
    glass: Boolean(source.glass),
    glassBlur: clampNumber(source.glassBlur, 4, 40, DEFAULT_PREFERENCES.glassBlur),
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
    updatedAt:
      typeof source.updatedAt === "number" && Number.isFinite(source.updatedAt) && source.updatedAt > 0
        ? source.updatedAt
        : 0,
  };
}

function readLegacyTheme(): ThemeMode {
  if (typeof document === "undefined") return "paper";
  if (document.documentElement.getAttribute("data-theme") === "night") return "night";
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "night" ? "night" : "paper";
  } catch {
    return "paper";
  }
}

/** 同步把主题、调色盘令牌与布局偏好写入根元素，并记录最近一次视觉缓存供首屏脚本恢复。 */
function applyVisualPreferences(prefs: Preferences) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-theme", prefs.theme);
  root.setAttribute("data-palette", prefs.palette);
  if (prefs.glass) root.setAttribute("data-glass", "1");
  else root.removeAttribute("data-glass");
  root.removeAttribute("data-accent");
  root.setAttribute("data-page-width", prefs.pageWidth);
  root.setAttribute("data-chat-width", prefs.chatWidth);
  root.setAttribute("data-chat-font", prefs.chatFont);
  if (prefs.reduceMotion) root.setAttribute("data-reduce-motion", "1");
  else root.removeAttribute("data-reduce-motion");

  const colors = resolvePaletteColors(prefs.palette, prefs.theme, {
    accent: prefs.customAccent,
    bg: prefs.customBg,
    surface: prefs.customSurface,
  });
  const tokens = buildThemeTokens(colors, prefs.theme, {
    cardOpacity: prefs.cardOpacity,
    glass: prefs.glass,
    blur: prefs.glassBlur,
  });
  for (const [name, value] of Object.entries(tokens)) {
    root.style.setProperty(name, value);
  }
  try {
    window.localStorage.setItem(
      VISUAL_CACHE_KEY,
      JSON.stringify({
        theme: prefs.theme,
        tokens,
        glass: prefs.glass,
        cardOpacity: prefs.cardOpacity,
        glassBlur: prefs.glassBlur,
        pageWidth: prefs.pageWidth,
        chatWidth: prefs.chatWidth,
        chatFont: prefs.chatFont,
        reduceMotion: prefs.reduceMotion,
      }),
    );
    window.localStorage.setItem(THEME_STORAGE_KEY, prefs.theme);
  } catch {
    // 隐私模式下写入失败不影响当前会话
  }
}

function toPayload(prefs: Preferences): Record<string, unknown> {
  return { ...prefs };
}

export function PreferencesProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const storageKey = `${USER_PREFS_PREFIX}${userId}`;
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [hydrated, setHydrated] = useState(false);
  const prefsRef = useRef<Preferences>(DEFAULT_PREFERENCES);
  const saveTimerRef = useRef<number | null>(null);
  const localDirtyRef = useRef(false);

  const persistLocal = useCallback(
    (next: Preferences, key: string) => {
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // 忽略存储异常
      }
      applyVisualPreferences(next);
    },
    [],
  );

  const scheduleServerSave = useCallback((next: Preferences) => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void saveUserPreferences(toPayload(next)).catch(() => undefined);
    }, 350);
  }, []);

  // 用户切换或首次进入：优先恢复该用户本地缓存（旧版全局偏好自动迁移一次），再拉取账号云端偏好
  useEffect(() => {
    let cancelled = false;
    localDirtyRef.current = false;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    let initial: Preferences;
    try {
      const own = window.localStorage.getItem(storageKey);
      if (own) {
        initial = normalizePreferences(JSON.parse(own));
      } else {
        const legacyRaw = window.localStorage.getItem(PREFS_STORAGE_KEY);
        if (legacyRaw) {
          initial = normalizePreferences(JSON.parse(legacyRaw), readLegacyTheme());
          window.localStorage.removeItem(PREFS_STORAGE_KEY);
        } else {
          const legacyCollapsed = {
            sidebarCollapsed: window.localStorage.getItem(LEGACY_SIDEBAR_KEY) === "1",
            historyCollapsed: window.localStorage.getItem(LEGACY_HISTORY_KEY) === "1",
          };
          if (legacyCollapsed.sidebarCollapsed || legacyCollapsed.historyCollapsed) {
            initial = normalizePreferences(legacyCollapsed, readLegacyTheme());
            window.localStorage.removeItem(LEGACY_SIDEBAR_KEY);
            window.localStorage.removeItem(LEGACY_HISTORY_KEY);
          } else {
            initial = { ...DEFAULT_PREFERENCES };
          }
        }
      }
    } catch {
      initial = { ...DEFAULT_PREFERENCES };
    }

    prefsRef.current = initial;
    setPrefs(initial);
    persistLocal(initial, storageKey);
    setHydrated(true);

    // 从账号后端读取该用户自己的偏好；云端为空时把本地偏好首次写入账号
    fetchUserPreferences()
      .then((serverRaw) => {
        if (cancelled) return;
        if (serverRaw && Object.keys(serverRaw).length > 0) {
          const serverPrefs = normalizePreferences(serverRaw, prefsRef.current.theme);
          // 账号云端更新或本机尚未同步的修改较新时，以时间戳较新的一方为准
          if (localDirtyRef.current && prefsRef.current.updatedAt >= serverPrefs.updatedAt) {
            scheduleServerSave(prefsRef.current);
            return;
          }
          if (prefsRef.current.updatedAt > serverPrefs.updatedAt) {
            void saveUserPreferences(toPayload(prefsRef.current)).catch(() => undefined);
            return;
          }
          prefsRef.current = serverPrefs;
          setPrefs(serverPrefs);
          persistLocal(serverPrefs, storageKey);
          localDirtyRef.current = false;
        } else {
          void saveUserPreferences(toPayload(prefsRef.current)).catch(() => undefined);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [storageKey, persistLocal, scheduleServerSave, userId]);

  // 同浏览器其他标签页更新同一用户偏好时同步
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== storageKey || !event.newValue) return;
      try {
        const next = normalizePreferences(JSON.parse(event.newValue), prefsRef.current.theme);
        prefsRef.current = next;
        setPrefs(next);
        applyVisualPreferences(next);
      } catch {
        // 忽略异常 JSON
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [storageKey]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const updatePreferences = useCallback(
    (patch: Partial<Preferences>) => {
      const next = normalizePreferences(
        { ...prefsRef.current, ...patch, updatedAt: Date.now() },
        prefsRef.current.theme,
      );
      prefsRef.current = next;
      localDirtyRef.current = true;
      setPrefs(next);
      persistLocal(next, storageKey);
      scheduleServerSave(next);
    },
    [persistLocal, scheduleServerSave, storageKey],
  );

  const resetPreferences = useCallback(() => {
    updatePreferences({ ...DEFAULT_PREFERENCES });
  }, [updatePreferences]);

  const setTheme = useCallback(
    (next: ThemeMode) => {
      updatePreferences({ theme: next });
    },
    [updatePreferences],
  );

  const value = useMemo<PreferencesContextValue>(
    () => ({ prefs, hydrated, updatePreferences, resetPreferences, theme: prefs.theme, setTheme }),
    [prefs, hydrated, updatePreferences, resetPreferences, setTheme],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesContextValue {
  const context = useContext(PreferencesContext);
  if (!context) throw new Error("usePreferences 必须在 PreferencesProvider 内使用");
  return context;
}
