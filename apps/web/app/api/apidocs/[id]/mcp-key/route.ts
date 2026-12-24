import { db, jsonError, requireActive } from "@/lib/server/context";
import { issueMcpKey } from "@/lib/server/mcp-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** MCP API 키 발급/재발급 — 소유자/검토자. 원문은 이 응답에서만 확인 가능. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireActive(req);
    const { id } = await params;
    return Response.json({ key: issueMcpKey(await db(), actor, id) }, { status: 201 });
  } catch (e) {
    return jsonError(e);
  }
}
