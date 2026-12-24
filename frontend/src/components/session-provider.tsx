"use client";

/**
 * 当前登录用户上下文。
 *
 * (app) 布局校验一次登录态后把用户放进 Context，
 * 页面通过 useCurrentUser() 读取角色与展示名，避免每页重复请求 /api/auth/me。
 */

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { saveCachedUser } from "@/lib/session";
import type { User } from "@/lib/types";

interface SessionContextValue {
  user: User;
  logout: () => void;
  updateUser: (user: User) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({
  user,
  logout,
  children,
}: {
  user: User;
  logout: () => void;
  children: ReactNode;
}) {
  const [current, setCurrent] = useState(user);

  useEffect(() => setCurrent(user), [user]);

  function updateUser(next: User) {
    setCurrent(next);
    saveCachedUser(next);
  }

  return (
    <SessionContext.Provider value={{ user: current, logout, updateUser }}>
      {children}
    </SessionContext.Provider>
  );
}

/** 读取当前用户；必须在 (app) 分组内使用。 */
export function useCurrentUser(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) {
    throw new Error("useCurrentUser 只能在 (app) 布局内使用");
  }
  return value;
}
