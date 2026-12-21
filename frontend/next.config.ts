import type { NextConfig } from "next";

/**
 * Next.js 构建配置。
 *
 * 这里只保留最小可用的设置：页面与后端各自独立部署，前端通过
 * NEXT_PUBLIC_API_BASE 直连 FastAPI，不在这里做代理，避免两套转发规则。
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  // 关闭生产构建时的 X-Powered-By 头，减少无意义的信息暴露
  poweredByHeader: false,
  // 产出 standalone 目录，Docker 镜像只拷贝运行必需的文件
  output: "standalone",
};

export default nextConfig;
