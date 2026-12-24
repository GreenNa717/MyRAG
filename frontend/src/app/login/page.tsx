"use client";

/**
 * 登录页。
 *
 * 注册入口关闭，账号由管理员创建；登录成功后直接进入对话页，
 * 并把「已登录」标记写入 Cookie，让根路径 `/` 下次直接放行。
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert, Spinner } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/form";
import { login } from "@/lib/api";
import { isLoggedIn, saveSession } from "@/lib/session";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 已登录用户直接进应用，避免重复输入
  useEffect(() => {
    if (isLoggedIn()) router.replace("/chat");
  }, [router]);

  /** 提交登录：成功后落会话并跳转对话页。 */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setError(null);
    setSubmitting(true);
    try {
      const result = await login(username.trim(), password);
      saveSession(result.token, result.user);
      router.replace("/chat");
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请稍后再试");
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-bg px-4 py-10">
      {/* 极淡的图纸网格只作背景氛围，不参与交互 */}
      <div className="pointer-events-none absolute inset-0 blueprint opacity-30" aria-hidden="true" />

      <Link href="/" className="relative mb-10 flex items-baseline gap-2" title="返回首页">
        <span className="text-[24px] font-bold tracking-tight text-ink">MyRAG</span>
        <span className="text-[12px] font-medium text-ink3">KNOWLEDGE BASE</span>
      </Link>

      <Card className="relative w-full max-w-[404px] p-8">
        <div className="text-center">
          <div className="text-[12px] font-medium text-ink3">SIGN IN · 内部账号</div>
          <h1 className="mt-2 text-[24px] font-semibold text-ink">进入知识库</h1>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink2">
            面向个人、科研与企业的通用 RAG 知识库。
            <br />
            登录后即可检索资料，并带引用溯源地向知识库提问。
          </p>
        </div>

        <form className="mt-7 flex flex-col gap-4" onSubmit={handleSubmit}>
          <Field label="账号" htmlFor="login-username">
            <Input
              id="login-username"
              name="username"
              autoComplete="username"
              placeholder="输入账号"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              required
              autoFocus
            />
          </Field>

          <Field label="密码" htmlFor="login-password">
            <Input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder="输入密码"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </Field>

          {error ? <Alert tone="danger">{error}</Alert> : null}

          <Button type="submit" size="lg" block disabled={submitting || !username || !password}>
            {submitting ? <Spinner size={14} className="border-bg/40 border-t-bg" /> : null}
            {submitting ? "正在验证" : "进入知识库"}
          </Button>
        </form>

        <p className="mt-5 text-center text-[11.5px] leading-relaxed text-ink3">
          注册入口未开放，账号由管理员创建
          {process.env.NODE_ENV !== "production" ? (
            <>
              <br />
              开发环境初始账号：admin / admin123
            </>
          ) : null}
        </p>
      </Card>

      <Link href="/" className="relative mt-6 text-[12px] font-medium text-ink3 transition-colors duration-150 hover:text-ink2">
        ← 返回首页
      </Link>
    </div>
  );
}
