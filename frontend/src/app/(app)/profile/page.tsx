"use client";

/**
 * 个人中心。
 *
 * 集中展示账号身份、角色权限与当前工作台偏好，并支持修改显示名、登录密码与退出登录。
 */

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/form";
import { IconChat, IconLogout, IconSettings, IconShield, IconUsers } from "@/components/ui/icons";
import { ApiError, updateMe } from "@/lib/api";
import {
  ANSWER_MODE_OPTIONS,
  CHAT_FONT_OPTIONS,
  CHAT_WIDTH_OPTIONS,
  PAGE_WIDTH_OPTIONS,
  PALETTE_OPTIONS,
  usePreferences,
} from "@/lib/preferences";

function labelOf<T extends string>(options: Array<{ value: T; label: string }>, value: T): string {
  return options.find((item) => item.value === value)?.label ?? value;
}

export default function ProfilePage() {
  const { user, updateUser, logout } = useCurrentUser();
  const { prefs, theme, setTheme } = usePreferences();

  const [displayName, setDisplayName] = useState(user.display_name);
  const [nameSaving, setNameSaving] = useState(false);
  const [nameError, setNameError] = useState("");
  const [nameNotice, setNameNotice] = useState("");

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdError, setPwdError] = useState("");
  const [pwdNotice, setPwdNotice] = useState("");

  const paletteLabel = PALETTE_OPTIONS.find((item) => item.id === prefs.palette)?.label ?? prefs.palette;

  async function saveDisplayName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNameError("");
    setNameNotice("");
    const next = displayName.trim();
    if (!next) {
      setNameError("显示名不能为空");
      return;
    }
    if (next === user.display_name) {
      setNameNotice("显示名没有变化");
      return;
    }
    setNameSaving(true);
    try {
      const updated = await updateMe({ display_name: next });
      updateUser(updated);
      setDisplayName(updated.display_name);
      setNameNotice("显示名已更新，侧栏与消息处即时生效");
    } catch (err) {
      setNameError(err instanceof ApiError ? err.message : "保存失败，请稍后重试");
    } finally {
      setNameSaving(false);
    }
  }

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPwdError("");
    setPwdNotice("");
    if (!oldPassword) {
      setPwdError("请填写当前密码");
      return;
    }
    if (newPassword.length < 6) {
      setPwdError("新密码至少 6 位");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError("两次输入的新密码不一致");
      return;
    }
    setPwdSaving(true);
    try {
      await updateMe({ old_password: oldPassword, new_password: newPassword });
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwdNotice("登录密码已更新，下次登录请使用新密码");
    } catch (err) {
      setPwdError(err instanceof ApiError ? err.message : "修改密码失败，请稍后重试");
    } finally {
      setPwdSaving(false);
    }
  }

  return (
    <div className="page-wrap pb-12">
      <PageHeader
        kicker="ACCOUNT"
        title="个人中心"
        description="查看账号身份与权限，维护显示名和密码，并快速进入常用工作区。"
        actions={
          <>
            <Link
              href="/settings"
              className="inline-flex h-8 items-center gap-1.5 rounded-[9px] border border-line bg-surface px-3 text-[12.5px] font-medium text-ink2 transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:text-ink hover:shadow-sm"
            >
              <IconSettings size={15} />
              通用设置
            </Link>
            <Button variant="outline" size="sm" onClick={logout} title="退出当前账号" className="text-danger hover:bg-danger-soft">
              <IconLogout size={15} />
              退出登录
            </Button>
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        {/* 左栏：身份与偏好摘要 */}
        <div className="flex flex-col gap-4">
          <Card>
            <div className="flex items-start gap-3.5">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[16px] bg-accent-soft text-[22px] font-semibold text-accent">
                {user.display_name.trim().slice(0, 1) || "M"}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[18px] font-semibold text-ink">{user.display_name}</div>
                <div className="meta-mono mt-0.5 truncate">@{user.username}</div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Badge tone={user.role === "admin" ? "violet" : "neutral"}>
                    {user.role === "admin" ? "管理员" : "普通成员"}
                  </Badge>
                  <Badge tone={user.status === "active" ? "ok" : "neutral"}>
                    {user.status === "active" ? "账号可用" : "已停用"}
                  </Badge>
                </div>
              </div>
            </div>

            <div className="mt-4 space-y-2 border-t border-line pt-3.5 text-[12.5px] text-ink2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink3">登录账号</span>
                <span className="meta-mono truncate">{user.username}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink3">当前角色</span>
                <span>{user.role === "admin" ? "管理员" : "普通成员"}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink3">账号状态</span>
                <span>{user.status === "active" ? "正常可用" : "已停用"}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink3">当前主题</span>
                <button
                  type="button"
                  onClick={() => setTheme(theme === "night" ? "paper" : "night")}
                  className="rounded-[6px] border border-line px-2 py-0.5 text-[12px] text-ink2 transition-colors hover:border-line2 hover:text-ink"
                  title="点击切换宣纸 / 夜幕主题"
                >
                  {theme === "night" ? "夜幕" : "宣纸"} · 点击切换
                </button>
              </div>
            </div>
          </Card>

          <Card>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[12px] font-medium text-ink3">偏好摘要</div>
                <h2 className="mt-0.5 text-[15px] font-semibold text-ink">当前工作台配置</h2>
              </div>
              <Link href="/settings" className="text-[12px] font-medium text-accent hover:underline">
                去调整 →
              </Link>
            </div>
            <div className="mt-3.5 space-y-2 text-[12.5px]">
              {[
                ["主题调色盘", paletteLabel],
                ["页面内容宽度", labelOf(PAGE_WIDTH_OPTIONS, prefs.pageWidth)],
                ["回答正文宽度", labelOf(CHAT_WIDTH_OPTIONS, prefs.chatWidth)],
                ["回答正文字号", labelOf(CHAT_FONT_OPTIONS, prefs.chatFont)],
                ["默认问答风格", labelOf(ANSWER_MODE_OPTIONS, prefs.answerMode)],
                ["发送方式", prefs.sendShortcut === "enter" ? "Enter 发送" : "Ctrl + Enter 发送"],
                ["侧边栏", prefs.sidebarCollapsed ? "默认收起为图标栏" : "默认展开"],
                ["对话历史栏", prefs.historyCollapsed ? "默认收起" : "默认展开"],
                ["界面动效", prefs.reduceMotion ? "精简" : "完整"],
              ].map(([label, value]) => (
                <div key={label} className="flex items-center justify-between gap-3">
                  <span className="text-ink3">{label}</span>
                  <span className="truncate text-right text-ink2">{value}</span>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <div className="text-[12px] font-medium text-ink3">快捷入口</div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Link
                href="/chat"
                className="flex items-center gap-2 rounded-[9px] border border-line px-2.5 py-2 text-[12.5px] text-ink2 transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:text-ink"
              >
                <IconChat size={15} />
                进入对话
              </Link>
              <Link
                href="/settings"
                className="flex items-center gap-2 rounded-[9px] border border-line px-2.5 py-2 text-[12.5px] text-ink2 transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:text-ink"
              >
                <IconSettings size={15} />
                通用设置
              </Link>
              {user.role === "admin" ? (
                <>
                  <Link
                    href="/members"
                    className="flex items-center gap-2 rounded-[9px] border border-line px-2.5 py-2 text-[12.5px] text-ink2 transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:text-ink"
                  >
                    <IconUsers size={15} />
                    成员管理
                  </Link>
                  <Link
                    href="/models"
                    className="flex items-center gap-2 rounded-[9px] border border-line px-2.5 py-2 text-[12.5px] text-ink2 transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:text-ink"
                  >
                    <IconShield size={15} />
                    模型设置
                  </Link>
                </>
              ) : null}
            </div>
          </Card>
        </div>

        {/* 右栏：账号资料与安全 */}
        <div className="flex flex-col gap-4">
          <Card>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[12px] font-medium text-ink3">基本资料</div>
                <h2 className="mt-0.5 text-[15px] font-semibold text-ink">显示名与账号信息</h2>
              </div>
              <Badge tone="neutral">@{user.username}</Badge>
            </div>
            <form className="mt-4 grid gap-3.5 md:grid-cols-2" onSubmit={saveDisplayName}>
              <Field label="显示名" hint="显示在侧栏、成员列表与个人中心，可使用中文或昵称">
                <Input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={64}
                  placeholder="输入显示名"
                />
              </Field>
              <Field label="登录账号" hint="账号用于登录，暂不支持自行修改">
                <Input value={user.username} disabled />
              </Field>
              <div className="flex flex-wrap items-center gap-2 md:col-span-2">
                <Button type="submit" size="sm" disabled={nameSaving}>
                  {nameSaving ? "保存中…" : "保存显示名"}
                </Button>
                <span className="text-[12px] text-ink3">修改成功后当前页面与侧栏立即同步。</span>
              </div>
            </form>
            {nameError ? <div className="mt-3"><Alert tone="danger" className="text-left">{nameError}</Alert></div> : null}
            {nameNotice ? <div className="mt-3"><Alert tone="ok" className="text-left">{nameNotice}</Alert></div> : null}
          </Card>

          <Card>
            <div>
              <div className="text-[12px] font-medium text-ink3">账号安全</div>
              <h2 className="mt-0.5 text-[15px] font-semibold text-ink">修改登录密码</h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink2">
                修改密码需要先验证当前密码；新密码至少 6 位，修改后当前设备无需重新登录。
              </p>
            </div>
            <form className="mt-4 grid gap-3.5 md:grid-cols-3" onSubmit={savePassword}>
              <Field label="当前密码">
                <Input
                  type="password"
                  value={oldPassword}
                  onChange={(event) => setOldPassword(event.target.value)}
                  placeholder="输入当前密码"
                  autoComplete="current-password"
                />
              </Field>
              <Field label="新密码">
                <Input
                  type="password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder="至少 6 位"
                  autoComplete="new-password"
                />
              </Field>
              <Field label="确认新密码">
                <Input
                  type="password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="再次输入新密码"
                  autoComplete="new-password"
                />
              </Field>
              <div className="flex flex-wrap items-center gap-2 md:col-span-3">
                <Button type="submit" size="sm" disabled={pwdSaving}>
                  {pwdSaving ? "更新中…" : "更新密码"}
                </Button>
                <span className="text-[12px] text-ink3">如非本人操作，请及时修改密码并退出其他设备。</span>
              </div>
            </form>
            {pwdError ? <div className="mt-3"><Alert tone="danger" className="text-left">{pwdError}</Alert></div> : null}
            {pwdNotice ? <div className="mt-3"><Alert tone="ok" className="text-left">{pwdNotice}</Alert></div> : null}
          </Card>

          <Card>
            <div className="text-[12px] font-medium text-ink3">权限说明</div>
            <h2 className="mt-0.5 text-[15px] font-semibold text-ink">
              {user.role === "admin" ? "管理员可使用的功能" : "普通成员可使用的功能"}
            </h2>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {[
                "发起带引用的知识库问答，管理自己的对话历史",
                "浏览公开知识库、对比分析集合与生成专题规划",
                "在个人中心修改显示名与登录密码，自定义界面偏好",
                ...(user.role === "admin"
                  ? ["维护数据源、模型档案、入库审核与成员账号"]
                  : ["可访问公开范围的数据源与知识库集合"]),
              ].map((item) => (
                <div
                  key={item}
                  className="flex items-start gap-2 rounded-[9px] border border-line bg-surface2/40 px-3 py-2 text-[12.5px] leading-relaxed text-ink2"
                >
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
