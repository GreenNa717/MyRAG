import { readFile } from "node:fs/promises";
import path from "node:path";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

/**
 * 根路径 `/` 的请求处理。
 *
 * 行为只有两种：
 *   1. 浏览器已带登录标记 → 直接进对话页（用户登录后默认落在 /chat）；
 *   2. 未登录 → 返回 public/landing.html 这份零依赖首页。
 *
 * 首页保持单文件形态（可被产品同学直接双击预览），因此这里按需读盘，
 * 不做编译期内联，改首页文案后刷新即可看到效果。
 */
export const dynamic = "force-dynamic";

/** 登录标记 Cookie 名，与 src/lib/session.ts 保持一致。 */
const SESSION_COOKIE = "myrag_session";

export async function GET(): Promise<Response> {
  const cookieStore = await cookies();
  if (cookieStore.get(SESSION_COOKIE)?.value === "1") {
    redirect("/chat");
  }

  try {
    const html = await readFile(
      path.join(process.cwd(), "public", "landing.html"),
      "utf8",
    );
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  } catch {
    // 首页文件缺失时给出可操作的提示，而不是白屏
    return new Response(
      "<!doctype html><meta charset='utf-8'><title>析源</title><body style=\"font-family:system-ui;padding:48px\">首页文件缺失：public/landing.html。<br/><a href=\"/login\">直接去登录</a></body>",
      { headers: { "content-type": "text/html; charset=utf-8" }, status: 500 },
    );
  }
}
