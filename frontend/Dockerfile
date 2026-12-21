# 前端镜像：Next.js standalone 产物
#
# 三段式构建（依赖 / 编译 / 运行），最终镜像只带 node_modules 里被真正引用到的部分。
# NEXT_PUBLIC_API_BASE 是构建期变量：浏览器直连后端，必须写成局域网可访问的地址。

FROM node:22-alpine AS deps
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY frontend/ ./

# 默认空串表示与前端同源（由反向代理把 /api 转发到后端）
ARG NEXT_PUBLIC_API_BASE=""
ENV NEXT_PUBLIC_API_BASE=$NEXT_PUBLIC_API_BASE
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# standalone 产物自带精简 node_modules 与 server.js
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

EXPOSE 3000
CMD ["node", "server.js"]
