"use client";

/**
 * 通用设置。
 *
 * 提供外观、阅读、对话默认值与布局导航四类偏好，修改即时生效并保存到本地；
 * 配合个人中心完成账号资料与界面偏好的分离管理。
 */

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Segmented, Select, Switch } from "@/components/ui/form";
import { IconCheck, IconRefresh, IconSettings } from "@/components/ui/icons";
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

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2.5 border-t border-line py-3.5 first:border-t-0 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-ink">{title}</div>
        {description ? <div className="mt-0.5 text-[12px] leading-relaxed text-ink3">{description}</div> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function SectionCard({
  kicker,
  title,
  description,
  children,
}: {
  kicker: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <div className="mb-3.5 border-b border-line pb-3">
        <div className="text-[12px] font-medium text-ink3">{kicker}</div>
        <h2 className="mt-0.5 text-[15px] font-semibold text-ink">{title}</h2>
        {description ? <p className="mt-1 text-[12px] leading-relaxed text-ink2">{description}</p> : null}
      </div>
      {children}
    </Card>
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
  const selectedProfile = enabledProfiles.find((item) => item.id === prefs.defaultProfileId);
  const selectedSource = sources.find((item) => item.id === prefs.defaultSourceId);
  const selectedProject = projects.find((item) => item.id === prefs.defaultProjectId);
  const accentLabel = ACCENT_OPTIONS.find((item) => item.value === prefs.accent)?.label ?? prefs.accent;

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
        kicker="PREFERENCES"
        title="通用设置"
        description="按自己的阅读与工作习惯定制外观、对话默认值、检索范围与导航布局，修改后即时生效并保存在当前浏览器。"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleReset}>
              <IconRefresh size={15} />
              恢复默认
            </Button>
            <Link
              href="/profile"
              className="inline-flex h-8 items-center gap-1.5 rounded-[9px] border border-line bg-surface px-3 text-[12.5px] font-medium text-ink2 transition-all duration-150 hover:border-line2 hover:text-ink"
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

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <SectionCard
            kicker="外观与主题"
            title="界面观感"
            description="保留宣纸 / 夜幕双主题，并可叠加强调色、内容宽度与动效偏好。"
          >
            <SettingRow title="主题模式" description="宣纸适合明亮环境，夜幕适合长时间专注阅读；侧栏按钮也会同步。">
              <Segmented value={theme} onChange={setTheme} options={THEME_OPTIONS} />
            </SettingRow>

            <div className="border-t border-line py-3.5">
              <div className="text-[13px] font-medium text-ink">强调色</div>
              <div className="mt-0.5 text-[12px] leading-relaxed text-ink3">
                影响按钮、链接、选中态与引用角标；所有颜色均通过主题 token 生效。
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {ACCENT_OPTIONS.map((option) => {
                  const active = prefs.accent === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-accent={option.value}
                      aria-pressed={active}
                      onClick={() => updatePreferences({ accent: option.value })}
                      className={`flex items-center gap-2.5 rounded-[10px] border px-3 py-2.5 text-left transition-all duration-150 hover:-translate-y-px ${
                        active
                          ? "border-accent bg-accent-soft shadow-sm"
                          : "border-line bg-surface hover:border-line2 hover:bg-surface2/50"
                      }`}
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
                        {active ? <IconCheck size={13} /> : null}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[12.5px] font-medium text-ink">{option.label}</span>
                        <span className="block truncate text-[11px] text-ink3">{option.hint}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <SettingRow title="页面内容宽度" description="控制知识库、仪表盘、审核台等标准页面的最大内容宽度。">
              <Segmented
                value={prefs.pageWidth}
                onChange={(value) => updatePreferences({ pageWidth: value })}
                options={PAGE_WIDTH_OPTIONS}
              />
            </SettingRow>

            <SettingRow title="精简界面动效" description="关闭滑动、弹窗和悬停过渡，适合低性能设备或偏好静止界面的场景。">
              <Switch
                checked={prefs.reduceMotion}
                onChange={(checked) => updatePreferences({ reduceMotion: checked })}
                label="精简界面动效"
              />
            </SettingRow>
          </SectionCard>

          <SectionCard
            kicker="对话与阅读"
            title="回答体验与默认检索"
            description="这些设置会在新打开的对话中作为默认值；单次对话仍可在顶部临时切换。"
          >
            <SettingRow title="默认问答风格" description="归纳引用会总结要点并附引用；严格逐字只摘录原文连续片段。">
              <Segmented
                value={prefs.answerMode}
                onChange={(value) => updatePreferences({ answerMode: value })}
                options={ANSWER_MODE_OPTIONS}
              />
            </SettingRow>

            <SettingRow title="默认对话模型" description="新对话自动选中的模型；未指定时跟随服务端默认配置。">
              <Select
                value={prefs.defaultProfileId}
                onChange={(event) => updatePreferences({ defaultProfileId: event.target.value })}
                aria-label="默认对话模型"
                wrapperClassName="w-[230px] max-w-full"
                className="h-9 text-[12.5px]"
              >
                <option value="">跟随服务端默认</option>
                {enabledProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name} · {profile.model}
                    {profile.is_default ? "（默认）" : ""}
                  </option>
                ))}
              </Select>
            </SettingRow>

            <SettingRow title="默认数据源" description="新对话默认限定的数据源范围，也可留空检索全部可用数据源。">
              <Select
                value={prefs.defaultSourceId}
                onChange={(event) => updatePreferences({ defaultSourceId: event.target.value })}
                aria-label="默认数据源"
                wrapperClassName="w-[230px] max-w-full"
                className="h-9 text-[12.5px]"
              >
                <option value="">不限定数据源</option>
                {sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {sourceDisplayName(source.name, source.kind)}
                  </option>
                ))}
              </Select>
            </SettingRow>

            <SettingRow title="默认集合" description="新对话默认锁定的知识库集合；从集合详情页提问时仍以 URL 指定集合优先。">
              <Select
                value={prefs.defaultProjectId}
                onChange={(event) => updatePreferences({ defaultProjectId: event.target.value })}
                aria-label="默认集合"
                wrapperClassName="w-[230px] max-w-full"
                className="h-9 text-[12.5px]"
              >
                <option value="">不限定集合</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </Select>
            </SettingRow>

            <SettingRow title="回答正文宽度" description="控制对话消息流与输入框的最大宽度，长回答可切换宽栏或铺满屏幕。">
              <Segmented
                value={prefs.chatWidth}
                onChange={(value) => updatePreferences({ chatWidth: value })}
                options={CHAT_WIDTH_OPTIONS}
              />
            </SettingRow>

            <SettingRow title="回答正文字号" description="调整助手 Markdown 正文与用户气泡的字号，代码块保持等宽字体。">
              <Segmented
                value={prefs.chatFont}
                onChange={(value) => updatePreferences({ chatFont: value })}
                options={CHAT_FONT_OPTIONS}
              />
            </SettingRow>

            <SettingRow title="发送方式" description="选择 Enter 直接发送，或使用 Ctrl / Cmd + Enter 发送以避免长问题误触。">
              <Segmented
                value={prefs.sendShortcut}
                onChange={(value) => updatePreferences({ sendShortcut: value })}
                options={SEND_SHORTCUT_OPTIONS}
                size="sm"
              />
            </SettingRow>

            <SettingRow title="显示回答元信息" description="在回答上方显示问答风格与模型名称，底部显示引用数量与耗时。">
              <Switch
                checked={prefs.showMessageMeta}
                onChange={(checked) => updatePreferences({ showMessageMeta: checked })}
                label="显示回答元信息"
              />
            </SettingRow>
          </SectionCard>

          <SectionCard
            kicker="布局与导航"
            title="工作台默认布局"
            description="修改后当前页面立即生效；之后可在侧栏或对话页随时临时切换，仍会记住最新状态。"
          >
            <SettingRow title="收起一级侧栏" description="以 64px 图标栏展示主导航，为宽屏工作区留出更多阅读空间。">
              <Switch
                checked={prefs.sidebarCollapsed}
                onChange={(checked) => updatePreferences({ sidebarCollapsed: checked })}
                label="收起一级侧栏"
              />
            </SettingRow>

            <SettingRow title="收起对话历史栏" description="对话页左侧的 2 级会话列表默认收起，专注阅读长回答；可随时点击顶部按钮展开。">
              <Switch
                checked={prefs.historyCollapsed}
                onChange={(checked) => updatePreferences({ historyCollapsed: checked })}
                label="收起对话历史栏"
              />
            </SettingRow>
          </SectionCard>
        </div>

        {/* 右侧实时预览 */}
        <aside className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-4">
          <Card>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[12px] font-medium text-ink3">LIVE PREVIEW</div>
                <h2 className="mt-0.5 text-[15px] font-semibold text-ink">实时预览</h2>
              </div>
              <Badge tone="neutral">{hydrated ? "已自动保存" : "读取中"}</Badge>
            </div>

            <div className="mt-4 rounded-[12px] border border-line bg-bg p-3">
              <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink3">
                <span className="font-medium text-ink2">MyRAG 回答预览</span>
                <span className="meta-mono">{theme === "night" ? "夜幕" : "宣纸"} · {accentLabel}</span>
              </div>
              <div className="mt-3 rounded-[10px] border border-line bg-surface px-3.5 py-3">
                <div className="md-body">
                  <p>
                    这是回答正文的实时预览：当前字号会同步到所有 Markdown 回答与用户消息
                    <span className="citation-chip">1</span>
                    ，引用角标跟随强调色变化。
                  </p>
                  <p className="mt-1.5 text-ink2">
                    可以在下方看到按钮、边框和强调色在当前主题下的实际观感。
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <Button size="sm">强调色按钮</Button>
                <span className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent-soft px-2 py-[2px] text-[11px] font-medium text-accent">
                  <IconSettings size={12} />
                  设置生效中
                </span>
              </div>
              <div className="mt-3.5">
                <div className="flex items-center justify-between text-[11px] text-ink3">
                  <span>回答列宽度预览</span>
                  <span className="tnum">{CHAT_WIDTH_PERCENT[prefs.chatWidth] ?? 64}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface2">
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-200"
                    style={{ width: `${CHAT_WIDTH_PERCENT[prefs.chatWidth] ?? 64}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="mt-3.5 space-y-1.5 text-[12px] leading-relaxed text-ink2">
              <div>· 发送方式：{prefs.sendShortcut === "enter" ? "Enter 发送，Shift + Enter 换行" : "Ctrl + Enter 发送，Enter 换行"}</div>
              <div>· 默认风格：{prefs.answerMode === "grounded" ? "归纳引用" : "严格逐字"}</div>
              <div>
                · 默认模型：{selectedProfile ? `${selectedProfile.name} · ${selectedProfile.model}` : "跟随服务端默认"}
              </div>
              <div>· 默认数据源：{selectedSource ? sourceDisplayName(selectedSource.name, selectedSource.kind) : "不限定"}</div>
              <div>· 默认集合：{selectedProject ? selectedProject.name : "不限定"}</div>
              <div>· 侧栏：{prefs.sidebarCollapsed ? "图标栏" : "展开"} · 历史栏：{prefs.historyCollapsed ? "收起" : "展开"} · 动效：{prefs.reduceMotion ? "精简" : "完整"}</div>
            </div>
          </Card>

          <Card>
            <div className="text-[12px] font-medium text-ink3">存储说明</div>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink2">
              通用设置保存在当前浏览器中，下次打开自动恢复；侧栏与对话历史栏的临时切换也会同步回这里。
            </p>
            <p className="mt-2 text-[12.5px] leading-relaxed text-ink2">
              显示名、登录密码与账号安全请前往
              <Link href="/profile" className="mx-1 font-medium text-accent hover:underline">
                个人中心
              </Link>
              管理。
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
