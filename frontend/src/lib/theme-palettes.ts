/**
 * 主题调色盘定义与颜色派生。
 *
 * 每个调色盘包含浅色 / 深色两套基础色：背景、卡片、文字、主色。
 * 其余语义令牌（surface-2/3、ink-2/3、line、accent-soft、开关色等）在运行时自动派生，
 * 既保证可读性，也支持用户用调色盘自选主色 / 背景 / 卡片色。
 */

export type ThemeMode = "paper" | "night";
export type PaletteId =
  | "blueprint"
  | "teal"
  | "violet"
  | "amber"
  | "rose"
  | "moss"
  | "graphite"
  | "custom";

export interface PaletteModeColors {
  accent: string;
  bg: string;
  surface: string;
  ink: string;
}

export interface PaletteDefinition {
  id: Exclude<PaletteId, "custom">;
  label: string;
  hint: string;
  light: PaletteModeColors;
  dark: PaletteModeColors;
}

export const PALETTE_DEFINITIONS: PaletteDefinition[] = [
  {
    id: "blueprint",
    label: "蓝图",
    hint: "冷调霜白 · 经典蓝",
    light: { accent: "#2563eb", bg: "#f1f4f8", surface: "#ffffff", ink: "#122033" },
    dark: { accent: "#5aa9ff", bg: "#091321", surface: "#101d31", ink: "#eff5fc" },
  },
  {
    id: "teal",
    label: "松石",
    hint: "沉稳青绿 · 耐读",
    light: { accent: "#0f766e", bg: "#eef5f4", surface: "#ffffff", ink: "#102a2a" },
    dark: { accent: "#5eead4", bg: "#071716", surface: "#0d2524", ink: "#e6f5f3" },
  },
  {
    id: "violet",
    label: "紫藤",
    hint: "柔和紫调 · 专注",
    light: { accent: "#6d4fd1", bg: "#f3f1fa", surface: "#ffffff", ink: "#1c1730" },
    dark: { accent: "#a78bfa", bg: "#120f20", surface: "#1b1630", ink: "#f1edff" },
  },
  {
    id: "amber",
    label: "琥珀",
    hint: "暖纸色 · 醒目",
    light: { accent: "#b45309", bg: "#f8f3ec", surface: "#fffdf9", ink: "#2b2114" },
    dark: { accent: "#f5c26b", bg: "#1a140b", surface: "#261d11", ink: "#fbf1df" },
  },
  {
    id: "rose",
    label: "玫瑰",
    hint: "柔和粉调 · 温润",
    light: { accent: "#be4b78", bg: "#f9f1f4", surface: "#fffafc", ink: "#2c1620" },
    dark: { accent: "#f9a8d4", bg: "#1b0f16", surface: "#281720", ink: "#fcebf3" },
  },
  {
    id: "moss",
    label: "苔绿",
    hint: "自然绿调 · 护眼",
    light: { accent: "#4d7c3a", bg: "#f1f5ee", surface: "#fbfdf9", ink: "#182417" },
    dark: { accent: "#8fd18a", bg: "#0c150b", surface: "#142113", ink: "#eaf5e6" },
  },
  {
    id: "graphite",
    label: "石墨",
    hint: "中性灰调 · 克制",
    light: { accent: "#475569", bg: "#f2f3f5", surface: "#ffffff", ink: "#1b1d22" },
    dark: { accent: "#94a3b8", bg: "#0e1014", surface: "#171a20", ink: "#eef1f5" },
  },
];

export const PALETTE_OPTIONS: Array<{ id: PaletteId; label: string; hint: string }> = [
  ...PALETTE_DEFINITIONS.map(({ id, label, hint }) => ({ id, label, hint })),
  { id: "custom", label: "自定义", hint: "用调色盘自选颜色" },
];

export const CUSTOM_ACCENT_DEFAULT = "#2563eb";
export const CUSTOM_BG_DEFAULT = "#f1f4f8";
export const CUSTOM_SURFACE_DEFAULT = "#ffffff";

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

export function normalizeHex(value: unknown, fallback: string): string {
  return isHexColor(value) ? value.trim().toLowerCase() : fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

function toHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** 按权重混合两个颜色：t 越大越接近 a。 */
function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar * t + br * (1 - t), ag * t + bg * (1 - t), ab * t + bb * (1 - t));
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastInk(hex: string): string {
  return relativeLuminance(hex) > 0.48 ? "#08131f" : "#ffffff";
}

function rgbToHsl(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map((value) => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  if (s === 0) return rgbToHex(l * 255, l * 255, l * 255);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hueToRgb = (t: number) => {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  return rgbToHex(hueToRgb(h + 1 / 3) * 255, hueToRgb(h) * 255, hueToRgb(h - 1 / 3) * 255);
}

/** 开关轨道使用低饱和同色相，避免高饱和强调色大面积刺眼。 */
function mutedToggleColor(accent: string, mode: ThemeMode): string {
  const [h, s] = rgbToHsl(accent);
  return hslToHex(h, Math.min(s, 0.32), mode === "paper" ? 0.47 : 0.38);
}

/** 解析当前主题下的调色盘四色（自定义调色盘未指定的颜色跟随当前模式的蓝图默认）。 */
export function resolvePaletteColors(
  palette: PaletteId,
  theme: ThemeMode,
  custom: { accent?: string; bg?: string; surface?: string } = {},
): PaletteModeColors {
  const blueprint = PALETTE_DEFINITIONS[0];
  const base = theme === "night" ? blueprint.dark : blueprint.light;
  if (palette === "custom") {
    const bg = isHexColor(custom.bg) ? custom.bg : base.bg;
    const surface = isHexColor(custom.surface) ? custom.surface : base.surface;
    const accent = isHexColor(custom.accent) ? custom.accent : base.accent;
    const lightCanvas = (relativeLuminance(bg) + relativeLuminance(surface)) / 2 > 0.5;
    return { accent, bg, surface, ink: lightCanvas ? "#122033" : "#eff5fc" };
  }
  const definition = PALETTE_DEFINITIONS.find((item) => item.id === palette) ?? blueprint;
  return theme === "night" ? definition.dark : definition.light;
}

export interface SurfaceStyleOptions {
  /** 卡片 / 面板不透明度（0–100），100 为完全不透明。 */
  cardOpacity?: number;
  /** 是否开启毛玻璃质感。 */
  glass?: boolean;
  /** 毛玻璃模糊半径（px）。 */
  blur?: number;
}

/** 由四色基础色派生整站语义令牌，实时写入 <html> 的 CSS 变量。 */
export function buildThemeTokens(
  colors: PaletteModeColors,
  mode: ThemeMode,
  appearance: SurfaceStyleOptions = {},
): Record<string, string> {
  const { accent, bg, surface, ink } = colors;
  const surface2 = mode === "paper" ? mix(surface, accent, 0.94) : mix(surface, bg, 0.55);
  const surface3 = mode === "paper" ? mix(surface, accent, 0.88) : mix(surface, accent, 0.9);
  const ink2 = mix(ink, bg, 0.78);
  const ink3 = mix(ink, bg, 0.56);
  const accentSoft = rgba(accent, mode === "paper" ? 0.1 : 0.15);

  const opacity = Math.max(0, Math.min(100, appearance.cardOpacity ?? 100));
  const alpha = opacity / 100;
  const glass = Boolean(appearance.glass);
  const blur = Math.max(0, Math.min(48, appearance.blur ?? 16));
  const surfaceToken = opacity >= 100 ? surface : rgba(surface, alpha);
  const surfaceBlur = glass && blur > 0 ? `blur(${blur}px) saturate(1.4)` : "none";
  const surfaceShadow = glass
    ? `inset 0 1px 0 ${rgba("#ffffff", mode === "paper" ? 0.5 : 0.09)}, 0 14px 36px -22px ${rgba(mode === "paper" ? "#0e213c" : "#000000", mode === "paper" ? 0.28 : 0.55)}`
    : "none";

  return {
    "--bg": bg,
    "--surface": surfaceToken,
    "--surface-2": surface2,
    "--surface-3": surface3,
    "--surface-blur": surfaceBlur,
    "--surface-shadow": surfaceShadow,
    "--ambient-1": rgba(accent, mode === "paper" ? 0.18 : 0.22),
    "--ambient-2": rgba(mix(accent, ink, 0.45), mode === "paper" ? 0.12 : 0.18),
    "--ambient-3": rgba(accent, mode === "paper" ? 0.1 : 0.12),
    "--ink": ink,
    "--ink-2": ink2,
    "--ink-3": ink3,
    "--line": rgba(ink, mode === "paper" ? 0.15 : 0.16),
    "--line-strong": rgba(ink, mode === "paper" ? 0.34 : 0.36),
    "--accent": accent,
    "--accent-soft": accentSoft,
    "--accent-ink": contrastInk(accent),
    "--blue-soft": accentSoft,
    "--toggle-on": mutedToggleColor(accent, mode),
    "--toggle-knob": mode === "paper" ? "#ffffff" : "#e9f1fa",
    "--glass": rgba(bg, mode === "paper" ? 0.92 : 0.9),
    "--overlay": mode === "paper" ? "rgba(9, 19, 33, 0.45)" : "rgba(2, 8, 18, 0.62)",
    "--window": surface2,
    "--hatch": rgba(ink, mode === "paper" ? 0.05 : 0.055),
    "--mark-bg": mode === "paper" ? "rgba(245, 194, 107, 0.32)" : "rgba(245, 194, 107, 0.22)",
  };
}
