"use client";

/**
 * 应用外壳：侧边栏 + 移动端顶栏 + 内容区。
 *
 * 桌面端固定 240px 侧栏，移动端退化为顶部品牌条 + 横向导航。
 * 导航项与权限在这里统一配置，新增页面只需往 NAV_ITEMS 里加一项。
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  IconArchive,
  IconChat,
  IconCompare,
  IconCompass,
  IconDashboard,
  IconLogout,
  IconReview,
  IconServer,
  IconUsers,
} from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import type { User } from "@/lib/types";

/** 一条导航配置。adminOnly 的项对普通成员隐藏。 */
interface NavItem {
  href: string;
  label: string;
  en: string;
  icon: (props: { size?: number }) => ReactNode;
  adminOnly?: boolean;
}

/** 全站导航表。顺序即侧栏顺序：先日常使用，再管理与维护。 */
const NAV_ITEMS: NavItem[] = [
  { href: "/chat", label: "对话", en: "CHAT", icon: IconChat },
  { href: "/archive", label: "知识库", en: "LIBRARY", icon: IconArchive },
  { href: "/sources", label: "数据源", en: "SOURCES", icon: IconServer },
  { href: "/compare", label: "对比分析", en: "COMPARE", icon: IconCompare },
  { href: "/strategy", label: "专题规划", en: "PLANNING", icon: IconCompass },
  { href: "/dashboard", label: "仪表盘", en: "DASHBOARD", icon: IconDashboard },
  { href: "/review", label: "入库审核", en: "REVIEW", icon: IconReview, adminOnly: true },
  { href: "/members", label: "成员管理", en: "MEMBERS", icon: IconUsers, adminOnly: true },
];

/** 根据当前路径判断导航项是否激活。 */
function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** 品牌标识：首页同款衬线字 + 等宽版本角标。 */
function Brand() {
  return (
    <Link href="/" className="group flex items-baseline gap-2" title="回到首页">
      <span className="font-serif text-[21px] font-semibold tracking-wide text-ink">MyRAG</span>
      <span className="label-mono transition-colors duration-150 group-hover:text-ink2">KNOWLEDGE BASE</span>
    </Link>
  );
}

/** 单条导航链接。 */
function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      className={cn(
        "group flex items-center gap-3 rounded-[10px] px-3 py-2 transition-colors duration-150",
        active ? "bg-surface2 text-ink" : "text-ink2 hover:bg-surface2 hover:text-ink",
      )}
    >
      <span className={cn("h-4 w-[2px] rounded-full", active ? "bg-accent" : "bg-transparent")} />
      <Icon size={17} />
      <span className="flex-1 text-[13.5px]">{item.label}</span>
      <span className="font-mono text-[9.5px] tracking-wider text-ink3">{item.en}</span>
    </Link>
  );
}

export function AppShell({
  user,
  onLogout,
  children,
}: {
  user: User;
  onLogout: () => void;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const items = NAV_ITEMS.filter((item) => !item.adminOnly || user.role === "admin");

  return (
    <div className="flex h-dvh overflow-hidden bg-bg">
      {/* 桌面端侧栏 */}
      <aside className="hidden w-[240px] shrink-0 flex-col border-r border-line bg-surface/60 px-4 py-5 lg:flex">
        <div className="px-2">
          <Brand />
          <div className="mt-2 text-[11.5px] text-ink3">通用 RAG 知识库</div>
        </div>

        <nav className="mt-8 flex flex-col gap-1">
          {items.map((item) => (
            <NavLink key={item.href} item={item} active={isActive(pathname, item.href)} />
          ))}
        </nav>

        <div className="mt-auto flex flex-col gap-3 border-t border-line pt-4">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="min-w-0">
              <div className="truncate text-[13px] text-ink">{user.display_name}</div>
              <div className="truncate font-mono text-[10.5px] text-ink3">@{user.username}</div>
            </div>
            <Badge tone={user.role === "admin" ? "violet" : "neutral"}>
              {user.role === "admin" ? "管理员" : "成员"}
            </Badge>
          </div>
          <div className="flex items-center justify-between">
            <ThemeToggle />
            <Button variant="ghost" size="sm" onClick={onLogout} title="退出登录" className="px-2">
              <IconLogout size={16} />
              <span className="font-mono text-[11px]">退出</span>
            </Button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* 移动端顶栏 + 横向导航 */}
        <header className="shrink-0 border-b border-line bg-surface/80 px-4 py-3 backdrop-blur lg:hidden">
          <div className="flex items-center justify-between gap-3">
            <Brand />
            <div className="flex items-center gap-1">
              <ThemeToggle compact />
              <Button variant="ghost" size="sm" onClick={onLogout} className="px-2" aria-label="退出登录">
                <IconLogout size={16} />
              </Button>
            </div>
          </div>
          <nav className="mt-2 flex items-center gap-1 overflow-x-auto">
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "whitespace-nowrap rounded-full px-3 py-1 text-[12.5px] transition-colors duration-150",
                  isActive(pathname, item.href)
                    ? "bg-ink text-bg"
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
