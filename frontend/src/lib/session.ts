/**
 * 会话存储：JWT 与用户缓存的唯一读写入口。
 *
 * 设计说明：
 *   * JWT 放 localStorage，所有请求通过 Authorization 头携带；
 *   * 同时写一个非敏感的标记 Cookie（值为 "1"），只用于根路径 `/` 判断
 *     「已登录就直接进对话页」，不参与任何鉴权，泄露也无风险；
 *   * 这里不依赖 React 与接口模块，避免循环引用。
 */

import type { User } from "./types";

/** 登录标记 Cookie 名，与 app/page.tsx 中的常量保持一致。 */
export const SESSION_COOKIE = "myrag_session";

const TOKEN_KEY = "myrag_token";
const USER_KEY = "myrag_user";
/** 标记 Cookie 有效期：7 天，与后端 JWT 默认有效期一致。 */
const SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;

/** 读取 JWT。浏览器环境缺失时返回 null。 */
export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

/** 读取上次登录时缓存的用户信息，用于首屏快速渲染，不作为鉴权依据。 */
export function getCachedUser(): User | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

/** 更新本地缓存的用户信息（例如修改显示名后即时同步）。 */
export function saveCachedUser(user: User): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(USER_KEY, JSON.stringify(user));
}

/** 写入 token 与用户缓存，并设置登录标记 Cookie。 */
export function saveSession(token: string, user: User): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(TOKEN_KEY, token);
  window.localStorage.setItem(USER_KEY, JSON.stringify(user));
  document.cookie = `${SESSION_COOKIE}=1; path=/; max-age=${SESSION_COOKIE_MAX_AGE}; samesite=lax`;
}

/** 清空本地会话（token、用户缓存、标记 Cookie）。 */
export function clearSession(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(USER_KEY);
  document.cookie = `${SESSION_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

/** 是否持有 token。只做快速判断，token 是否仍然有效由 /api/auth/me 决定。 */
export function isLoggedIn(): boolean {
  return Boolean(getToken());
}
