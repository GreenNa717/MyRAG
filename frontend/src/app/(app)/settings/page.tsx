"use client";

/**
 * 通用设置。
 *
 * 精简的个性化偏好面板：外观、对话默认值、布局三类设置，修改即时生效并保存在本地。
 */

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Segmented, Select, Switch } from "@/components/ui/form";
import { IconCheck, IconRefresh } from "@/components/ui/icons";
import { listChatProfiles, listProjects, listSources } from "@/lib/api";
import { sourceDisplayName } from "@/lib/format";
import {
  ANSWER_MODE_OPTIONS,
  CHAT_FONT_OPTIONS,
  CHAT_WIDTH_OPTIONS,
  CUSTOM_ACCENT_DEFAULT,
  PAGE_WIDTH_OPTIONS,
  PALETTE_OPTIONS,
  resolvePaletteColors,
  SEND_SHORTCUT_OPTIONS,
  usePreferences,
  type ThemeMode,
} from "@/lib/preferences";
import type { ChatProfileInfo, DataSource, ProjectCard } from "@/lib/types";

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: "paper", label: "浅色" },
  { value: "night", label: "深色" },
];

const CHAT_WIDTH_PERCENT: Record<string, number> = {
  narrow: 46,
  standard: 64,
  wide: 82,
  full: 100,
};

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
      <div className="text-[13px] font-medium text-ink">{title}</div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);

  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] text-ink2">{label}</span>
      <span className="flex items-center gap-2">
        <span
          className="relative h-7 w-7 shrink-0 overflow-hidden rounded-full border border-line"
          style={{ backgroundColor: value }}
        >
          <input
            type="color"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            aria-label={`${label}取色`}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </span>
        <input
          value={text}
          maxLength={7}
          spellCheck={false}
          aria-label={`${label}色值`}
          onChange={(event) => {
            const raw = event.target.value.trim();
            setText(raw);
            const candidate = raw.startsWith("#") ? raw : `#${raw}`;
            if (/^#[0-9a-fA-F]{6}$/.test(candidate)) onChange(candidate.toLowerCase());
          }}
          onBlur={() => setText(value)}
          className="h-8 min-w-0 flex-1 rounded-[8px] border border-line bg-surface px-2 font-mono text-[12px] text-ink outline-none focus:border-accent"
        />
      </span>
    </label>
  );
}

export default function SettingsPage() {
  const { prefs, hydrated, updatePreferences, resetPreferences, theme, setTheme } = usePreferences();
  const [profiles, setProfiles] = useState<ChatProfileInfo[]>([]);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    listChatProfiles().then(setProfiles).catch(() => setProfiles([]));
    listSources().then(setSources).catch(() => setSources([]));
    listProjects({ limit: 500 }).then(setProjects).catch(() => setProjects([]));
  }, []);

  const enabledProfiles = useMemo(() => profiles.filter((item) => item.enabled), [profiles]);
  const resolvedColors = resolvePaletteColors(prefs.palette, theme, {
    accent: prefs.customAccent,
    bg: prefs.customBg,
    surface: prefs.customSurface,
  });

  function showNotice(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice((current) => (current === message ? "" : current)), 2400);
  }

  function handleReset() {
    resetPreferences();
    setTheme("paper");
    showNotice("已恢复默认设置");
  }

  /** 常态调色盘：修改任一颜色即切换到自定义调色盘，其余颜色保持当前观感。 */
  function applyCustomColor(patch: { accent?: string; bg?: string; surface?: string }) {
    const wasCustom = prefs.palette === "custom";
    const base = resolvePaletteColors(prefs.palette, theme, {
      accent: prefs.customAccent,
      bg: prefs.customBg,
      surface: prefs.customSurface,
    });
    updatePreferences({
      palette: "custom",
      customAccent: patch.accent ?? (wasCustom ? prefs.customAccent : base.accent),
      customBg: patch.bg ?? (wasCustom ? prefs.customBg : base.bg),
      customSurface: patch.surface ?? (wasCustom ? prefs.customSurface : base.surface),
    });
  }

  return (
    <div className="page-wrap pb-12">
      <PageHeader
        title="通用设置"
        description="自定义界面、阅读与对话默认值，修改自动保存。"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleReset}>
              <IconRefresh size={15} />
              恢复默认
            </Button>
            <Link
              href="/profile"
              className="inline-flex h-8 items-center rounded-[9px] border border-line bg-surface px-3 text-[12.5px] font-medium text-ink2 transition-all duration-150 hover:border-line2 hover:text-ink"
            >
              个人中心
            </Link>
          </>
        }
      />

      {notice ? (
        <div className="mb-4">
          <Alert tone="ok" className="text-left">{notice}</Alert>
        </div>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <h2 className="text-[15px] font-semibold text-ink">外观</h2>
            <div className="mt-3">
              <Row title="主题">
                <Segmented value={theme} onChange={setTheme} options={THEME_OPTIONS} />
              </Row>

              <div className="border-t border-line py-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[13px] font-medium text-ink">主题调色盘</div>
                  <span className="text-[11.5px] text-ink3">点击立即生效</span>
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {PALETTE_OPTIONS.map((option) => {
                    const active = prefs.palette === option.id;
                    const swatch = resolvePaletteColors(option.id, theme, {
                      accent: prefs.customAccent,
                      bg: prefs.customBg,
                      surface: prefs.customSurface,
                    });
                    return (
                      <button
                        key={option.id}
                        type="button"
                        title={option.hint}
                        aria-pressed={active}
                        onClick={() => updatePreferences({ palette: option.id })}
                        className={`rounded-[10px] border p-2.5 text-left transition-colors duration-150 ${
                          active ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-line2 hover:bg-surface2/50"
                        }`}
                      >
                        <span className="flex items-center gap-1">
                          {[swatch.bg, swatch.surface, swatch.accent, swatch.ink].map((color, index) => (
                            <span
                              key={index}
                              className="h-4 w-4 rounded-full border border-line"
                              style={{ backgroundColor: color }}
                            />
                          ))}
                        </span>
                        <span className="mt-2 flex items-center justify-between gap-1">
                          <span className="text-[12.5px] font-medium text-ink">{option.label}</span>
                          {active ? <IconCheck size={12} className="shrink-0 text-accent" /> : null}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-ink3">{option.hint}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-2.5 rounded-[10px] border border-line bg-surface2/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] text-ink2">
                      自定义颜色
                      <span className="ml-1.5 text-[11px] text-ink3">修改任一颜色即应用</span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updatePreferences({
                          palette: "custom",
                          customAccent: CUSTOM_ACCENT_DEFAULT,
                          customBg: "",
                          customSurface: "",
                        })
                      }
                      className="text-[11.5px] text-accent hover:underline"
                    >
                      重置自定义颜色
                    </button>
                  </div>
                  <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
                    <ColorField
                      label="主色"
                      value={resolvedColors.accent}
                      onChange={(hex) => applyCustomColor({ accent: hex })}
                    />
                    <ColorField
                      label="背景色"
                      value={resolvedColors.bg}
                      onChange={(hex) => applyCustomColor({ bg: hex })}
                    />
                    <ColorField
                      label="卡片色"
                      value={resolvedColors.surface}
                      onChange={(hex) => applyCustomColor({ surface: hex })}
                    />
                  </div>
                </div>
              </div>

              <Row title="卡片透明度">
                <input
                  type="range"
                  min={40}
                  max={100}
                  step={1}
                  value={prefs.cardOpacity}
                  aria-label="卡片透明度"
                  onChange={(event) => updatePreferences({ cardOpacity: Number(event.target.value) })}
                  className="h-1.5 w-[148px] cursor-pointer accent-[var(--accent)]"
                />
                <span className="tnum w-10 text-right text-[12px] text-ink2">{prefs.cardOpacity}%</span>
              </Row>

              <Row title="毛玻璃">
                <span className="text-[12px] text-ink3">{prefs.glass ? "已开启" : "已关闭"}</span>
                <Switch
                  checked={prefs.glass}
                  onChange={(checked) =>
                    updatePreferences(
                      checked
                        ? { glass: true, cardOpacity: prefs.cardOpacity > 86 ? 72 : prefs.cardOpacity }
                        : { glass: false },
                    )
                  }
                  label="毛玻璃"
                />
              </Row>

              {prefs.glass ? (
                <Row title="模糊强度">
                  <input
                    type="range"
                    min={4}
                    max={40}
                    step={1}
                    value={prefs.glassBlur}
                    aria-label="毛玻璃模糊强度"
                    onChange={(event) => updatePreferences({ glassBlur: Number(event.target.value) })}
                    className="h-1.5 w-[148px] cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="tnum w-10 text-right text-[12px] text-ink2">{prefs.glassBlur}px</span>
                </Row>
              ) : null}

              <Row title="内容宽度">
                <Segmented
                  value={prefs.pageWidth}
                  onChange={(value) => updatePreferences({ pageWidth: value })}
                  options={PAGE_WIDTH_OPTIONS}
                />
              </Row>

              <Row title="精简动效">
                <Switch
                  checked={prefs.reduceMotion}
                  onChange={(checked) => updatePreferences({ reduceMotion: checked })}
                  label="精简动效"
                />
              </Row>
            </div>
          </Card>

          <Card>
            <h2 className="text-[15px] font-semibold text-ink">对话与阅读</h2>
            <div className="mt-3">
              <Row title="默认问答风格">
                <Segmented
                  value={prefs.answerMode}
                  onChange={(value) => updatePreferences({ answerMode: value })}
                  options={ANSWER_MODE_OPTIONS}
                />
              </Row>

              <Row title="默认对话模型">
                <Select
                  value={prefs.defaultProfileId}
                  onChange={(event) => updatePreferences({ defaultProfileId: event.target.value })}
                  aria-label="默认对话模型"
                  wrapperClassName="w-[220px] max-w-full"
                  className="h-9 text-[12.5px]"
                >
                  <option value="">服务端默认</option>
                  {enabledProfiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name} · {profile.model}
                    </option>
                  ))}
                </Select>
              </Row>

              <Row title="默认数据源">
                <Select
                  value={prefs.defaultSourceId}
                  onChange={(event) => updatePreferences({ defaultSourceId: event.target.value })}
                  aria-label="默认数据源"
                  wrapperClassName="w-[220px] max-w-full"
                  className="h-9 text-[12.5px]"
                >
                  <option value="">不限定</option>
                  {sources.map((source) => (
                    <option key={source.id} value={source.id}>
                      {sourceDisplayName(source.name, source.kind)}
                    </option>
                  ))}
                </Select>
              </Row>

              <Row title="默认集合">
                <Select
                  value={prefs.defaultProjectId}
                  onChange={(event) => updatePreferences({ defaultProjectId: event.target.value })}
                  aria-label="默认集合"
                  wrapperClassName="w-[220px] max-w-full"
                  className="h-9 text-[12.5px]"
                >
                  <option value="">不限定</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </Select>
              </Row>

              <Row title="回答宽度">
                <Segmented
                  value={prefs.chatWidth}
                  onChange={(value) => updatePreferences({ chatWidth: value })}
                  options={CHAT_WIDTH_OPTIONS}
                />
              </Row>

              <Row title="回答字号">
                <Segmented
                  value={prefs.chatFont}
                  onChange={(value) => updatePreferences({ chatFont: value })}
                  options={CHAT_FONT_OPTIONS}
                />
              </Row>

              <Row title="发送方式">
                <Segmented
                  value={prefs.sendShortcut}
                  onChange={(value) => updatePreferences({ sendShortcut: value })}
                  options={SEND_SHORTCUT_OPTIONS}
                  size="sm"
                />
              </Row>

              <Row title="显示回答元信息">
                <Switch
                  checked={prefs.showMessageMeta}
                  onChange={(checked) => updatePreferences({ showMessageMeta: checked })}
                  label="显示回答元信息"
                />
              </Row>
            </div>
          </Card>

          <Card>
            <h2 className="text-[15px] font-semibold text-ink">布局</h2>
            <div className="mt-3">
              <Row title="收起一级侧栏">
                <Switch
                  checked={prefs.sidebarCollapsed}
                  onChange={(checked) => updatePreferences({ sidebarCollapsed: checked })}
                  label="收起一级侧栏"
                />
              </Row>

              <Row title="收起对话历史栏">
                <Switch
                  checked={prefs.historyCollapsed}
                  onChange={(checked) => updatePreferences({ historyCollapsed: checked })}
                  label="收起对话历史栏"
                />
              </Row>
            </div>
          </Card>
        </div>

        <aside className="flex min-w-0 flex-col gap-3 xl:sticky xl:top-4">
          <Card>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-ink">效果预览</h2>
              <Badge tone="neutral">{hydrated ? "已保存" : "读取中"}</Badge>
            </div>

            <div className="mt-3.5 rounded-[11px] border border-line bg-bg p-3">
              <div className="rounded-[10px] border border-line bg-surface px-3 py-2.5">
                <div className="md-body">
                  <p>
                    回答正文与引用角标的实时预览
                    <span className="citation-chip">1</span>
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <Button size="sm">强调色按钮</Button>
                <span className="text-[11.5px] text-ink3">
                  {theme === "night" ? "深色" : "浅色"} ·{" "}
                  {PALETTE_OPTIONS.find((item) => item.id === prefs.palette)?.label}
                </span>
              </div>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface2">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-200"
                  style={{ width: `${CHAT_WIDTH_PERCENT[prefs.chatWidth] ?? 64}%` }}
                />
              </div>
            </div>
          </Card>

          <p className="px-1 text-[12px] leading-relaxed text-ink3">
            设置保存在当前浏览器；账号资料请前往
            <Link href="/profile" className="mx-1 font-medium text-accent hover:underline">
              个人中心
            </Link>
            修改。
          </p>
        </aside>
      </div>
    </div>
  );
}
