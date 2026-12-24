import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AuthError, type JwtClaims } from "./auth-server";
import { getVisibleDoc } from "./apidocs";
import { requireActive } from "./context";
import { findApiDocById, setApiDocMcpKeyHash, type ApiDocRow } from "./db";

/** 문서별 MCP API 키 — 원문은 발급 응답에서만 노출, DB 에는 SHA-256 만 저장. */

const KEY_PREFIX = "mcpk_";
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

/** 키 발급(재발급 시 이전 키 즉시 무효) — 소유자/검토자. */
export function issueMcpKey(db: DatabaseSync, actor: JwtClaims, docId: string): string {
  getVisibleDoc(db, actor, docId);
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  setApiDocMcpKeyHash(db, docId, hash(key));
  return key;
}

/**
 * MCP 호출 인가. `Authorization: Bearer <키>` 또는 `x-api-key: <키>`.
 * 플랫폼 로그인 토큰(소유자/검토자)도 허용. 통과 시 승인된 문서 반환.
 */
export async function authorizeMcpCall(db: DatabaseSync, docId: string, req: Request): Promise<ApiDocRow> {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const key = req.headers.get("x-api-key") ?? bearer;
  if (!key) throw new AuthError("mcp_key_required", 401);

  let doc = findApiDocById(db, docId);
  if (key.startsWith(KEY_PREFIX)) {
    const expected = doc?.mcp_key_hash;
    if (!expected || !timingSafeEqual(Buffer.from(hash(key)), Buffer.from(expected))) {
      throw new AuthError("invalid_mcp_key", 401);
    }
  } else {
    doc = getVisibleDoc(db, await requireActive(req), docId);
  }
  if (!doc || doc.status !== "approved") throw new AuthError("not_found", 404);
  return doc;
}
