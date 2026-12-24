import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadRuntimeFromEnv } from "./config.js";
import { assertBindAllowed, createMcpHttpServer } from "./http.js";
import { buildMcpServer } from "./server.js";

/**
 * 무변경 Proxy MCP 런타임 진입점 (PRD §4.3, §7). 코드 고정 — manifest로만 동작.
 * TRANSPORT=stdio → 로컬 호스트 / TRANSPORT=http → Streamable HTTP + /health
 */
const TRANSPORT = process.env.TRANSPORT ?? "stdio";
const PORT = Number(process.env.PORT ?? 8080);
// 기본은 루프백 전용. 외부 노출 시 MCP_SHARED_SECRET 필수 (클라이언트는 Authorization: Bearer 로 전달).
const HOST = process.env.MCP_HOST || "127.0.0.1";
const SECRET = process.env.MCP_SHARED_SECRET || undefined;

async function main() {
  const runtime = await loadRuntimeFromEnv();

  if (TRANSPORT === "stdio") {
    const server = buildMcpServer(runtime);
    await server.connect(new StdioServerTransport());
    return;
  }

  assertBindAllowed(HOST, SECRET);
  const httpServer = createMcpHttpServer(runtime, SECRET);
  httpServer.listen(PORT, HOST, () => {
    console.log(`[mcp-proxy] http transport on ${HOST}:${PORT} (/mcp, /health)`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
