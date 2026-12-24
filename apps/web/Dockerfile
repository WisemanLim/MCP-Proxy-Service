# 빌드 컨텍스트 = repo root (pnpm workspace 전체 필요). compose: dockerfile=apps/web/Dockerfile
# node:sqlite 사용 → Node 22.13+ 필요
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && \
    pnpm --filter @mcp-proxy/manifest build && \
    pnpm --filter @mcp-proxy/converter build && \
    pnpm --filter @mcp-proxy/api build && \
    pnpm --filter @mcp-proxy/web build
WORKDIR /app/apps/web
# 비루트 실행 — 쓰기는 DB·프록시 런타임(var)과 Next 캐시만
RUN mkdir -p var && chown -R node:node var .next
USER node
ENV NODE_ENV=production
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
