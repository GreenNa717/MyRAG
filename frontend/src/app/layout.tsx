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
const THEME_BOOT_SCRIPT = `(function(){try{var d=document.documentElement;var raw=localStorage.getItem("myrag_visual_cache");if(raw){var c=JSON.parse(raw);if(c&&typeof c==="object"){if(c.tokens&&typeof c.tokens==="object"){for(var k in c.tokens){if(Object.prototype.hasOwnProperty.call(c.tokens,k)){d.style.setProperty(k,c.tokens[k])}}}if(c.theme==="paper"||c.theme==="night"){d.setAttribute("data-theme",c.theme)}if(["standard","wide","full"].indexOf(c.pageWidth)>=0){d.setAttribute("data-page-width",c.pageWidth)}if(["narrow","standard","wide","full"].indexOf(c.chatWidth)>=0){d.setAttribute("data-chat-width",c.chatWidth)}if(["small","standard","large"].indexOf(c.chatFont)>=0){d.setAttribute("data-chat-font",c.chatFont)}if(c.reduceMotion){d.setAttribute("data-reduce-motion","1")}if(c.glass){d.setAttribute("data-glass","1")}}}var t=localStorage.getItem("myrag_theme");if(!d.getAttribute("data-theme")&&(t==="paper"||t==="night")){d.setAttribute("data-theme",t)}}catch(e){}})();`;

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
