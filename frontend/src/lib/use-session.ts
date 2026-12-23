"use client";

/**
 * 登录态 Hook。
 *
 * 页面进入时做一次 /api/auth/me 校验，兼顾安全与体验：
 *   * 本地没有 token → 直接跳登录页；
 *   * token 过期或账号毕业 → 清空会话并跳登录页；
 *   * 校验通过才渲染页面内容，避免受保护页面闪一下再跳走。
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { ApiError, fetchMe } from "@/lib/api";
import { clearSession, getToken } from "@/lib/session";
import type { User } from "@/lib/types";

interface UseSessionOptions {
  /** 校验失败时跳转的地址；传 null 表示不跳转（例如登录页自身会用）。 */
  redirectTo?: string | null;
}

interface SessionState {
  user: User | null;
  loading: boolean;
  unavailable: boolean;
  retry: () => void;
  logout: () => void;
}

export function useSession(options: UseSessionOptions = {}): SessionState {
  const { redirectTo = "/login" } = options;
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;

    async function bootstrap() {
      const token = getToken();
      if (!token) {
        if (!alive) return;
        setLoading(false);
        if (redirectTo) router.replace(redirectTo);
        return;
      }

      try {
        const me = await fetchMe();
        if (!alive) return;
        if (getToken() !== token) {
          setAttempt((current) => current + 1);
          return;
        }
        setUser(me);
      } catch (err) {
        // 快速换页会中止旧请求。网络故障不能删除有效登录状态，也不能放行受保护内容。
        if (!alive) return;
        if (getToken() && getToken() !== token) {
          setAttempt((current) => current + 1);
          return;
        }
        if (!(err instanceof ApiError) || ![401, 403].includes(err.status)) {
          setUnavailable(true);
          return;
        }
        clearSession();
        if (redirectTo) router.replace(redirectTo);
      } finally {
        if (alive) setLoading(false);
      }
    }

    void bootstrap();
    return () => {
      alive = false;
    };
  }, [router, redirectTo, attempt]);

  function retry() {
    setUnavailable(false);
    setLoading(true);
    setAttempt((current) => current + 1);
  }

  /** 退出登录：清空本地状态并回到登录页。 */
  const logout = useCallback(() => {
    clearSession();
    router.replace("/login");
  }, [router]);

  return { user, loading, unavailable, retry, logout };
}
