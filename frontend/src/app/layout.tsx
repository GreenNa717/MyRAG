import type { Metadata, Viewport } from "next";
import "./globals.css";

/** 站点级元信息：标题、描述与视口。 */
export const metadata: Metadata = {
  title: "MyRAG · 通用知识库",
  description: "面向个人、科研与企业的通用 RAG 知识库：多源接入、混合检索、引用溯源。",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f1f4f8" },
    { media: "(prefers-color-scheme: dark)", color: "#091321" },
  ],
};

/**
 * 首屏主题恢复脚本。
 *
 * 在样式表生效前读一次本地偏好，直接写到 <html data-theme>，
 * 避免夜间主题用户看到一帧闪白。
 */
const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem("myrag_theme");if(t==="paper"||t==="night"){document.documentElement.setAttribute("data-theme",t)}}catch(e){}})();`;

/**
 * 根布局。
 *
 * 只负责挂载全局样式、主题初始化脚本与 HTML 骨架，
 * 应用外壳（侧边栏等）由 (app) 分组的布局单独提供。
 */
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" data-theme="paper" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
