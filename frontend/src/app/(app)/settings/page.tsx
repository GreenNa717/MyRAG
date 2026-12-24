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
  ACCENT_OPTIONS,
  ANSWER_MODE_OPTIONS,
  CHAT_FONT_OPTIONS,
  CHAT_WIDTH_OPTIONS,
  PAGE_WIDTH_OPTIONS,
  SEND_SHORTCUT_OPTIONS,
  usePreferences,
  type ThemeMode,
} from "@/lib/preferences";
import type { ChatProfileInfo, DataSource, ProjectCard } from "@/lib/types";

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: "paper", label: "宣纸" },
  { value: "night", label: "夜幕" },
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

  function showNotice(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice((current) => (current === message ? "" : current)), 2400);
  }

  function handleReset() {
    resetPreferences();
    setTheme("paper");
    showNotice("已恢复默认设置");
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
                <div className="text-[13px] font-medium text-ink">强调色</div>
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {ACCENT_OPTIONS.map((option) => {
                    const active = prefs.accent === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        data-accent={option.value}
                        title={option.hint}
                        aria-pressed={active}
                        onClick={() => updatePreferences({ accent: option.value })}
                        className={`flex items-center gap-2 rounded-[10px] border px-3 py-2 text-left transition-colors duration-150 ${
                          active ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-line2 hover:bg-surface2/50"
                        }`}
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
                          {active ? <IconCheck size={12} /> : null}
                        </span>
                        <span className="text-[12.5px] font-medium text-ink">{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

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
                  {theme === "night" ? "夜幕" : "宣纸"} ·{" "}
                  {ACCENT_OPTIONS.find((item) => item.value === prefs.accent)?.label}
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
