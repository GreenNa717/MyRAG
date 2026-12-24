"use client";

/**
 * 登录 / 注册页。
 *
 * 支持账号密码登录与自助注册普通成员账号；成功后直接进入对话页，
 * 并把「已登录」标记写入 Cookie，让根路径 `/` 下次直接放行。
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert, Spinner } from "@/components/ui/feedback";
import { Field, Input, Segmented } from "@/components/ui/form";
import { LogoMark } from "@/components/ui/logo";
import { login, register } from "@/lib/api";
import { isLoggedIn, saveSession } from "@/lib/session";

type AuthMode = "login" | "register";

const AUTH_MODES: Array<{ value: AuthMode; label: string }> = [
  { value: "login", label: "登录" },
  { value: "register", label: "注册" },
];

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRegister = mode === "register";

  // 已登录用户直接进应用，避免重复输入
  useEffect(() => {
    if (isLoggedIn()) router.replace("/chat");
  }, [router]);

  function switchMode(next: AuthMode) {
    if (next === mode || submitting) return;
    setMode(next);
    setError(null);
    setPassword("");
    setConfirmPassword("");
  }

  /** 提交登录或注册：成功后落会话并跳转对话页。 */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const name = username.trim();
    if (isRegister) {
      if (name.length < 2) {
        setError("账号至少 2 位");
        return;
      }
      if (/\s/.test(name)) {
        setError("账号不能包含空格");
        return;
      }
      if (password.length < 6) {
        setError("密码至少 6 位");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次输入的密码不一致");
        return;
      }
    }

    setError(null);
    setSubmitting(true);
    try {
      const result = isRegister
        ? await register({
            username: name,
            password,
            display_name: displayName.trim() || undefined,
          })
        : await login(name, password);
      saveSession(result.token, result.user);
      router.replace("/chat");
    } catch (err) {
      setError(err instanceof Error ? err.message : isRegister ? "注册失败，请稍后再试" : "登录失败，请稍后再试");
      setSubmitting(false);
    }
  }

  const submitDisabled =
    submitting ||
    !username.trim() ||
    !password ||
    (isRegister && (username.trim().length < 2 || !confirmPassword));

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-bg px-4 py-10">
      {/* 极淡的图纸网格只作背景氛围，不参与交互 */}
      <div className="pointer-events-none absolute inset-0 blueprint opacity-30" aria-hidden="true" />

      <Link href="/" className="relative mb-8 flex items-center gap-2.5" title="返回首页">
        <LogoMark size={36} decorative />
        <span className="flex items-baseline gap-2">
          <span className="text-[24px] font-bold tracking-tight text-ink">MyRAG</span>
          <span className="text-[12px] font-medium text-ink3">KNOWLEDGE BASE</span>
        </span>
      </Link>

      <Card className="relative w-full max-w-[420px] p-7">
        <div className="text-center">
          <div className="text-[12px] font-medium text-ink3">
            {isRegister ? "REGISTER · 创建账号" : "SIGN IN · 账号登录"}
          </div>
          <h1 className="mt-2 text-[24px] font-semibold text-ink">
            {isRegister ? "创建新账号" : "进入知识库"}
          </h1>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink2">
            {isRegister
              ? "注册后自动登录，默认普通成员权限，可检索公开资料并带引用提问。"
              : "面向个人、科研与企业的通用 RAG 知识库，登录后即可带引用追溯地提问。"}
          </p>
        </div>

        <div className="mt-5 flex justify-center">
          <Segmented value={mode} onChange={switchMode} options={AUTH_MODES} />
        </div>

        <form className="mt-5 flex flex-col gap-3.5" onSubmit={handleSubmit}>
          <Field label="账号" htmlFor="auth-username">
            <Input
              id="auth-username"
              name="username"
              autoComplete="username"
              placeholder={isRegister ? "2–64 位，不含空格" : "输入账号"}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              maxLength={64}
              required
              autoFocus
            />
          </Field>

          {isRegister ? (
            <Field label="显示名（可选）" htmlFor="auth-display-name">
              <Input
                id="auth-display-name"
                name="display_name"
                autoComplete="nickname"
                placeholder="留空则与账号相同"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                maxLength={64}
              />
            </Field>
          ) : null}

          <Field label="密码" htmlFor="auth-password">
            <Input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={isRegister ? "new-password" : "current-password"}
              placeholder={isRegister ? "至少 6 位" : "输入密码"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </Field>

          {isRegister ? (
            <Field label="确认密码" htmlFor="auth-confirm-password">
              <Input
                id="auth-confirm-password"
                name="confirm_password"
                type="password"
                autoComplete="new-password"
                placeholder="再次输入密码"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                required
              />
            </Field>
          ) : null}

          {error ? <Alert tone="danger">{error}</Alert> : null}

          <Button type="submit" size="lg" block disabled={submitDisabled}>
            {submitting ? <Spinner size={14} className="border-bg/40 border-t-bg" /> : null}
            {submitting
              ? isRegister
                ? "正在创建账号"
                : "正在验证"
              : isRegister
                ? "注册并登录"
                : "登录"}
          </Button>
        </form>

        <p className="mt-5 text-center text-[12px] text-ink3">
          {isRegister ? "已有账号？" : "还没有账号？"}
          <button
            type="button"
            onClick={() => switchMode(isRegister ? "login" : "register")}
            className="ml-1 font-medium text-accent transition-colors duration-150 hover:underline"
          >
            {isRegister ? "返回登录" : "立即注册"}
          </button>
        </p>

        {!isRegister && process.env.NODE_ENV !== "production" ? (
          <p className="mt-2 text-center text-[11.5px] leading-relaxed text-ink3">
            开发环境初始账号：admin / admin123
          </p>
        ) : null}
      </Card>

      <Link href="/" className="relative mt-6 text-[12px] font-medium text-ink3 transition-colors duration-150 hover:text-ink2">
        ← 返回首页
      </Link>
    </div>
  );
}
