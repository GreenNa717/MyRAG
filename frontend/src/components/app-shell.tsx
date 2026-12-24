"use client";

/**
 * 应用外壳：1 级可折叠导航侧栏 + 移动端顶栏 + 内容区。
 *
 * 桌面端支持展开（220px）与精简图标 Rail（64px）切换并记忆偏好；
 * 激活项使用流动式滑动背景与左侧指示条，不再是瞬切。
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LogoMark } from "@/components/ui/logo";
import {
  IconArchive,
  IconChat,
  IconCompare,
  IconCompass,
  IconCpu,
  IconDashboard,
  IconLogout,
  IconPanelLeft,
  IconReview,
  IconServer,
  IconSettings,
  IconUser,
  IconUsers,
} from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { usePreferences } from "@/lib/preferences";

interface NavItem {
  href: string;
  label: string;
  icon: (props: { size?: number }) => ReactNode;
  adminOnly?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

/** 全站导航分组：核心工作区 / 数据与模型 / 运维管理。 */
const NAV_GROUPS: NavGroup[] = [
  {
    label: "核心工作区",
    items: [
      { href: "/chat", label: "对话", icon: IconChat },
      { href: "/archive", label: "知识库", icon: IconArchive },
      { href: "/compare", label: "对比分析", icon: IconCompare },
      { href: "/strategy", label: "专题规划", icon: IconCompass },
    ],
  },
  {
    label: "数据与模型",
    items: [
      { href: "/sources", label: "数据源", icon: IconServer },
      { href: "/models", label: "模型设置", icon: IconCpu },
    ],
  },
  {
    label: "运维管理",
    items: [
      { href: "/dashboard", label: "仪表盘", icon: IconDashboard },
      { href: "/review", label: "入库审核", icon: IconReview, adminOnly: true },
      { href: "/members", label: "成员管理", icon: IconUsers, adminOnly: true },
    ],
  },
  {
    label: "个人与设置",
    items: [
      { href: "/settings", label: "通用设置", icon: IconSettings },
      { href: "/profile", label: "个人中心", icon: IconUser },
    ],
  },
];

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Brand({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return (
      <Link
        href="/"
        title="回到首页"
        aria-label="MyRAG 首页"
        className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-line bg-surface2/60 transition-colors duration-150 hover:border-line2 hover:bg-surface2"
      >
        <LogoMark size={28} decorative />
      </Link>
    );
  }
  return (
    <Link href="/" className="group flex min-w-0 items-center gap-2.5" title="回到首页">
      <LogoMark size={32} decorative />
      <span className="flex min-w-0 flex-col">
        <span className="text-[19px] font-bold leading-tight tracking-tight text-ink">MyRAG</span>
        <span className="text-[11.5px] text-ink3">通用 RAG 知识库</span>
      </span>
    </Link>
  );
}

function CollapsedTooltip({ label }: { label: string }) {
  return (
    <span className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-[8px] border border-line bg-surface px-2.5 py-1 text-[12px] font-medium text-ink opacity-0 shadow-md transition-opacity duration-150 group-hover:opacity-100">
      {label}
    </span>
  );
}

export function AppShell({
  onLogout,
  children,
}: {
  onLogout: () => void;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const { user } = useCurrentUser();
  const { prefs, updatePreferences } = usePreferences();
  const collapsed = prefs.sidebarCollapsed;
  const [indicator, setIndicator] = useState<{ top: number; height: number } | null>(null);
  const asideRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const linkRefs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const rafRef = useRef<number>(0);

  const groups = useMemo(
    () =>
      NAV_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) => !item.adminOnly || user.role === "admin"),
      })).filter((group) => group.items.length > 0),
    [user.role],
  );

  function toggleCollapsed() {
    updatePreferences({ sidebarCollapsed: !collapsed });
  }

  const measure = useCallback(() => {
    let activeHref = "";
    for (const group of groups) {
      for (const item of group.items) {
        if (isActive(pathname, item.href)) {
          activeHref = item.href;
          break;
        }
      }
      if (activeHref) break;
    }
    const nav = navRef.current;
    const link = activeHref ? linkRefs.current[activeHref] : null;
    if (!nav || !link) {
      setIndicator((current) => (current === null ? current : null));
      return;
    }
    // link 的 offsetParent 即 relative 的 nav，直接使用布局坐标，避免滚动/变换干扰。
    const next = { top: link.offsetTop, height: link.offsetHeight };
    setIndicator((current) =>
      current && current.top === next.top && current.height === next.height ? current : next,
    );
  }, [pathname, groups]);

  const scheduleMeasure = useCallback(() => {
    window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(measure);
  }, [measure]);

  useLayoutEffect(() => {
    measure();
    scheduleMeasure();
  }, [measure, scheduleMeasure, collapsed, user.role]);

  useEffect(() => {
    window.addEventListener("resize", scheduleMeasure);
    const nav = navRef.current;
    const aside = asideRef.current;
    const observer =
      nav && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => scheduleMeasure())
        : null;
    if (observer && nav) observer.observe(nav);
    aside?.addEventListener("transitionend", scheduleMeasure);
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => scheduleMeasure()).catch(() => undefined);
    }
    return () => {
      window.removeEventListener("resize", scheduleMeasure);
      observer?.disconnect();
      aside?.removeEventListener("transitionend", scheduleMeasure);
      window.cancelAnimationFrame(rafRef.current);
    };
  }, [scheduleMeasure]);

  const navContent = (
    <div ref={navRef} className="relative mt-4 flex flex-1 flex-col overflow-y-auto overflow-x-visible">
      {indicator ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-0 right-0 top-0 z-0 rounded-[9px] border border-line bg-surface2 shadow-sm transition-[transform,height] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ transform: `translateY(${indicator.top}px)`, height: indicator.height }}
        >
          <span className="absolute bottom-1.5 left-0 top-1.5 w-[2.5px] rounded-full bg-accent" />
        </div>
      ) : null}
      {groups.map((group, groupIndex) => (
        <div key={group.label} className={cn("flex flex-col gap-0.5", groupIndex > 0 && "mt-3")}>
          {!collapsed ? (
            <div className="px-2 pb-1 pt-1 text-[11px] font-medium tracking-wide text-ink3">{group.label}</div>
          ) : groupIndex > 0 ? (
            <div className="mx-auto mb-2 h-px w-7 bg-line" />
          ) : null}
          {group.items.map((item) => {
            const Icon = item.icon;
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                ref={(node) => {
                  linkRefs.current[item.href] = node;
                }}
                title={collapsed ? item.label : undefined}
                className={cn(
                  "group relative z-10 flex h-9 shrink-0 items-center rounded-[9px] transition-colors duration-150",
                  collapsed ? "justify-center px-0" : "gap-2.5 px-2.5",
                  active ? "font-semibold text-ink" : "text-ink2 hover:text-ink",
                )}
              >
                <Icon size={17} />
                {!collapsed ? <span className="flex-1 truncate text-[13px]">{item.label}</span> : null}
                {collapsed ? <CollapsedTooltip label={item.label} /> : null}
              </Link>
            );
          })}
        </div>
      ))}
    </div>
  );

  return (
    <div className="app-backdrop flex h-dvh overflow-hidden">
      {/* 桌面端 1 级可折叠侧栏 */}
      <aside
        ref={asideRef}
        className={cn(
          "glass-surface fluid-width relative hidden shrink-0 flex-col border-r border-line bg-surface lg:flex",
          collapsed ? "w-[64px] px-2 py-3.5" : "w-[220px] px-3 py-3.5",
        )}
      >
        <div className={cn("flex items-center gap-2", collapsed ? "flex-col justify-center gap-1.5" : "justify-between px-1")}>
          <Brand compact={collapsed} />
          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? "展开导航栏" : "收起导航栏"}
            aria-label={collapsed ? "展开导航栏" : "收起导航栏"}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-ink3 transition-all duration-150 hover:bg-surface2 hover:text-ink active:scale-[0.96]"
          >
            <IconPanelLeft size={17} />
          </button>
        </div>

        {navContent}

        <div className="mt-auto flex flex-col gap-2 overflow-hidden border-t border-line pt-3">
          <Link
            href="/profile"
            title="个人中心"
            aria-label={`${user.display_name} · 个人中心`}
            className={cn(
              "group relative flex items-center overflow-hidden rounded-[9px] border border-transparent py-1.5 text-left transition-all duration-150 hover:border-line hover:bg-surface2",
              collapsed ? "justify-center px-0" : "gap-2.5 px-2",
            )}
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold leading-none text-accent">
              {user.display_name.trim().slice(0, 1) || "M"}
            </span>
            {!collapsed ? (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{user.display_name}</span>
                  <span className="meta-mono block truncate">@{user.username}</span>
                </span>
                <Badge tone={user.role === "admin" ? "violet" : "neutral"}>
                  {user.role === "admin" ? "管理员" : "成员"}
                </Badge>
              </>
            ) : null}
          </Link>
          <div className={cn("flex items-center gap-1", collapsed ? "flex-col" : "justify-between")}>
            <ThemeToggle compact={collapsed} />
            <Button
              variant="ghost"
              size="sm"
              onClick={onLogout}
              title="退出登录"
              aria-label="退出登录"
              className="px-2"
            >
              <IconLogout size={16} />
              {!collapsed ? <span className="text-[12px]">退出登录</span> : null}
            </Button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* 移动端顶栏 + 横向导航 */}
        <header className="shrink-0 border-b border-line bg-surface/85 px-4 py-2.5 backdrop-blur lg:hidden">
          <div className="flex items-center justify-between gap-3">
            <Brand />
            <div className="flex items-center gap-1">
              <ThemeToggle compact />
              <Link
                href="/profile"
                aria-label="个人中心"
                title="个人中心"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold text-accent"
              >
                {user.display_name.trim().slice(0, 1) || "M"}
              </Link>
              <Button
                variant="ghost"
                size="sm"
                onClick={onLogout}
                className="px-2"
                title="退出登录"
                aria-label="退出登录"
              >
                <IconLogout size={16} />
                <span className="text-[12px]">退出登录</span>
              </Button>
            </div>
          </div>
          <nav className="mt-2 flex items-center gap-1 overflow-x-auto">
            {groups.flatMap((group) => group.items).map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "whitespace-nowrap rounded-full px-3 py-1 text-[12.5px] transition-colors duration-150",
                  isActive(pathname, item.href)
                    ? "bg-ink font-medium text-bg"
                    : "text-ink2 hover:bg-surface2 hover:text-ink",
                )}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
