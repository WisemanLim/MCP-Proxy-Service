# 빌드 컨텍스트 = repo root (pnpm workspace 전체 필요). compose: dockerfile=apps/api/Dockerfile
FROM node:20-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter "@mcp-proxy/api..." build
WORKDIR /app/apps/api
# 컨테이너 밖에서 접속하려면 전체 인터페이스 바인드 필요 → TRANSPORT=http 실행 시 MCP_SHARED_SECRET 필수
ENV MCP_HOST=0.0.0.0
USER node
EXPOSE 8080
CMD ["node", "dist/main.js"]
