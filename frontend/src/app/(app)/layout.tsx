"use client";

/**
 * 登录后的应用分组布局。
 *
 * 所有需要登录的页面都放在 (app) 分组下：
 * 这里统一做登录校验、加载态占位与外壳渲染，页面自身不重复处理。
 */

import { AppShell } from "@/components/app-shell";
import { SessionProvider } from "@/components/session-provider";
import { Spinner } from "@/components/ui/feedback";
import { useSession } from "@/lib/use-session";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useSession();

  // 校验期间给一个安静的占位，避免未授权页面内容闪现
  if (loading || !user) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-bg">
        <Spinner size={20} />
        <span className="label-mono">正在校验登录状态</span>
      </div>
    );
  }

  return (
    <SessionProvider user={user} logout={logout}>
      <AppShell user={user} onLogout={logout}>
        {children}
      </AppShell>
    </SessionProvider>
  );
}
