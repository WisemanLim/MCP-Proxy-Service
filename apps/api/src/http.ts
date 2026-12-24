import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { ProxyRuntime } from "./core/index.js";
import { buildMcpServer } from "./server.js";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** 외부 인터페이스에 바인드하려면 공유 비밀이 필수. */
export function assertBindAllowed(host: string, secret: string | undefined): void {
  if (!LOOPBACK.has(host) && !secret) {
    throw new Error(`MCP_HOST=${host} 로 노출하려면 MCP_SHARED_SECRET 이 필요합니다`);
  }
}

/** 요청 본문 상한 (MCP SDK 기본값과 동일한 4MB). */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const digest = (s: string) => createHash("sha256").update(s).digest();

function authorized(req: IncomingMessage, secret: string | undefined): boolean {
  if (!secret) return true;
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
  return timingSafeEqual(digest(token), digest(secret));
}

/** Streamable HTTP (stateless: 요청마다 새 transport, PRD §4.3 C4) + /health. */
export function createMcpHttpServer(runtime: ProxyRuntime, secret?: string): Server {
  return createServer(async (req, res) => {
    const fail = (status: number, error: string) => {
      if (res.headersSent) { res.end(); return; }
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error }));
    };
    try {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", tools: runtime.listTools().length }));
        return;
      }
      if (req.url === "/mcp" && (req.method === "POST" || req.method === "GET")) {
        if (!authorized(req, secret)) { fail(401, "unauthorized"); return; }
        let body: unknown;
        if (req.method === "POST") {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const c of req) {
            size += (c as Buffer).length;
            if (size > MAX_BODY_BYTES) { res.setHeader("Connection", "close"); fail(413, "body_too_large"); return; }
            chunks.push(c as Buffer);
          }
          try {
            body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
          } catch { fail(400, "invalid_json"); return; }
        }
        const server = buildMcpServer(runtime);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => {
          transport.close();
          server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }
      res.writeHead(404).end();
    } catch (e) {
      console.error(e);
      fail(500, "internal_error");
    }
  });
}
