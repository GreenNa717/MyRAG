import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import LandingPage from "@/components/landing/LandingPage";
import "./landing.css";

/**
 * 首页入口：
 *   1. 已带登录标记 → 直接进入对话页；
 *   2. 未登录 → 渲染 Next.js 组件化的首页（动效由 LandingPage 内的 Hook 接管）。
 */
export const dynamic = "force-dynamic";

const SESSION_COOKIE = "myrag_session";

/**
 * 首帧前兜底主题：用户没有保存过主题时，首页默认使用深色主题；
 * 有保存记录时沿用 localStorage，避免首页与应用主题不一致。
 */
const THEME_FALLBACK_SCRIPT = `(function(){try{var t=localStorage.getItem("myrag_theme");var r=document.documentElement;if(t!=="paper"&&t!=="night"){r.setAttribute("data-theme","night");}}catch(e){}})();`;

/** 禁用 JavaScript 时直接显示所有内容，避免首屏文字一直隐藏 */
const NOSCRIPT_CSS = `.landing-page.js [data-draw],.landing-page.js .progress{opacity:1!important;pointer-events:auto!important}.landing-page.js .cursor-layer,.landing-page.js .box-layer,.landing-page.js .drafting{display:none!important}`;

export default async function HomePage() {
  const cookieStore = await cookies();
  if (cookieStore.get(SESSION_COOKIE)?.value === "1") {
    redirect("/chat");
  }

  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME_FALLBACK_SCRIPT }} />
      <noscript>
        <style>{NOSCRIPT_CSS}</style>
      </noscript>
      <LandingPage />
    </>
  );
}
