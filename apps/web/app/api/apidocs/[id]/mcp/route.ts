import { AuthError } from "@/lib/server/auth-server";
import { db } from "@/lib/server/context";
import { authorizeMcpCall } from "@/lib/server/mcp-auth";
import { proxySecret, proxyStatus } from "@/lib/server/proxy-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 호출자 자격증명·hop-by-hop 헤더 — 내부 런타임으로 넘기지 않는다. */
const DROP_REQUEST = ["host", "connection", "content-length", "authorization", "x-api-key", "cookie"];
/** fetch 가 이미 디코드한 본문과 맞지 않는 응답 헤더. */
const DROP_RESPONSE = ["content-encoding", "content-length", "transfer-encoding", "connection"];

/**
 * 내부 MCP 프로세스(127.0.0.1:{port}/mcp)로의 인증 HTTP 프록시.
 * 문서별 MCP 키(또는 소유자/검토자 로그인 토큰) 검증 후, 프로세스별 공유 비밀로 런타임에 접속.
 */
async function forward(req: Request, docId: string): Promise<Response> {
  const doc = await authorizeMcpCall(await db(), docId, req);
  const st = proxyStatus(docId, doc.proxy_port);
  const secret = proxySecret(docId);
  if (!st.running || !st.port || !secret) {
    return Response.json({ error: "proxy_not_running" }, { status: 503 });
  }

  const headers = new Headers(req.headers);
  for (const h of DROP_REQUEST) headers.delete(h);
  headers.set("authorization", `Bearer ${secret}`);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const upstream = await fetch(`http://127.0.0.1:${st.port}/mcp`, {
    method: req.method,
    headers,
    body: hasBody ? req.body : undefined,
    duplex: "half",
  } as RequestInit);

  const outHeaders = new Headers(upstream.headers);
  for (const h of DROP_RESPONSE) outHeaders.delete(h);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
}

const handler = async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  try {
    return await forward(req, id);
  } catch (e) {
    if (e instanceof AuthError) {
      return Response.json({ error: e.message }, {
        status: e.status,
        headers: e.status === 401 ? { "WWW-Authenticate": "Bearer" } : undefined,
      });
    }
    const msg = e instanceof Error ? e.message : "internal_error";
    return Response.json({ error: msg }, { status: 502 });
  }
};

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
