"use client";

/**
 * 登录后的应用分组布局。
 *
 * 所有需要登录的页面都放在 (app) 分组下：
 * 这里统一做登录校验、加载态占位与外壳渲染，页面自身不重复处理。
 */

import { AppShell } from "@/components/app-shell";
import { SessionProvider } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/feedback";
import { PreferencesProvider } from "@/lib/preferences";
import { useSession } from "@/lib/use-session";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, unavailable, retry, logout } = useSession();

  if (unavailable) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-bg px-5 text-center">
        <p role="alert" className="text-sm text-ink2">暂时无法连接服务，请检查网络后重试。</p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={logout}>退出登录</Button>
          <Button onClick={retry}>重新连接</Button>
        </div>
      </div>
    );
  }

  // 校验期间给一个安静的占位，避免未授权页面内容闪现
  if (loading || !user) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-bg">
        <Spinner size={20} />
        <span className="text-[12.5px] text-ink3">正在校验登录状态</span>
      </div>
    );
  }

  return (
    <SessionProvider user={user} logout={logout}>
      <PreferencesProvider key={user.id} userId={user.id}>
        <AppShell onLogout={logout}>{children}</AppShell>
      </PreferencesProvider>
    </SessionProvider>
  );
}
