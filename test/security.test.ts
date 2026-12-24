import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SQLITE_PATH = ":memory:";
  process.env.JWT_SECRET = "unit-test-secret-0123456789-0123456789";
  process.env.USAGE_TOKEN = "usage-token";
});

import { assertSafeUrl, BlockedUrlError, safeFetch } from "@mcp-proxy/converter";
import { parseManifest } from "@mcp-proxy/manifest";
import { ProxyRuntime } from "@mcp-proxy/core";
import { assertBindAllowed, createMcpHttpServer } from "../apps/api/src/http.js";
import { AuthError, signToken, type JwtClaims } from "../apps/web/lib/server/auth-server.js";
import { getDb, insertApiDoc, insertApiUsage, setApiDocStatus } from "../apps/web/lib/server/db.js";
import { resolveJwtSecret } from "../apps/web/lib/server/jwt-secret.js";
import { proxyChildEnv } from "../apps/web/lib/server/proxy-runtime.js";
import { createDoc } from "../apps/web/lib/server/apidocs.js";
import * as mcpRoute from "../apps/web/app/api/apidocs/[id]/mcp/route.js";
import { limitFailures } from "../apps/web/lib/server/rate-limit.js";
import * as loginRoute from "../apps/web/app/api/auth/login/route.js";
import * as keyRoute from "../apps/web/app/api/apidocs/[id]/mcp-key/route.js";
import * as usageRoute from "../apps/web/app/api/apidocs/[id]/usage/route.js";
import { baseManifest, petstoreSpec } from "./fixtures/petstore.js";

const servers: Server[] = [];
async function listen(s: Server): Promise<string> {
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

describe("SSRF 방어 (safeFetch)", () => {
  it.each([
    "file:///etc/passwd", "ftp://example.com/x", "not a url",
    "http://169.254.169.254/latest/meta-data", "http://2852039166/", "http://0xa9fea9fe/",
    "http://[::ffff:169.254.169.254]/", "http://[fe80::1]/", "http://[fd00:ec2::254]/",
    "http://metadata.google.internal/", "http://metadata.google.internal./", "http://100.100.100.200/",
  ])("차단: %s", async (u) => {
    await expect(assertSafeUrl(u)).rejects.toThrow(BlockedUrlError);
  });

  it.each(["http://localhost:8000/openapi.json", "http://10.0.0.5/", "http://192.168.1.10:8080/", "https://93.184.216.34/"])(
    "허용(사내/로컬 API): %s", async (u) => { await expect(assertSafeUrl(u)).resolves.toBeInstanceOf(URL); });

  it("리다이렉트로 메타데이터 주소 접근 불가, 정상 리다이렉트는 추적", async () => {
    const base = await listen(createServer((req, res) => {
      if (req.url === "/evil") res.writeHead(302, { Location: "http://169.254.169.254/" }).end();
      else if (req.url === "/ok") res.writeHead(302, { Location: "/final" }).end();
      else res.end("final");
    }));
    await expect(safeFetch(`${base}/evil`)).rejects.toThrow(BlockedUrlError);
    expect(await (await safeFetch(`${base}/ok`)).text()).toBe("final");
  });

  it("문서 등록 시 차단 URL 거부", async () => {
    const actor: JwtClaims = { sub: "u", email: "u@x.com", role: "USER", status: "active", orgId: "o" };
    await expect(createDoc(getDb(), actor, { name: "x", sourceType: "url", sourceRef: "http://169.254.169.254/" }))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe("MCP HTTP 런타임 인증", () => {
  const init = {
    jsonrpc: "2.0", id: 1, method: "tools/list",
  };
  const post = (url: string, body: string, auth?: string) => fetch(`${url}/mcp`, {
    method: "POST", body,
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(auth ? { Authorization: auth } : {}) },
  });

  it("비밀 불일치 401 / 일치 200 / 잘못된 JSON 400", async () => {
    const url = await listen(createMcpHttpServer(new ProxyRuntime(petstoreSpec, parseManifest(baseManifest)), "s3cret"));
    expect((await post(url, JSON.stringify(init))).status).toBe(401);
    expect((await post(url, JSON.stringify(init), "Bearer nope")).status).toBe(401);
    expect((await post(url, "{bad", "Bearer s3cret")).status).toBe(400);
    expect((await post(url, " ".repeat(5 * 1024 * 1024), "Bearer s3cret")).status).toBe(413);
    const ok = await post(url, JSON.stringify(init), "Bearer s3cret");
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("listPets");
  });

  it("외부 바인드는 비밀 필수", () => {
    expect(() => assertBindAllowed("0.0.0.0", undefined)).toThrow();
    expect(() => assertBindAllowed("0.0.0.0", "x")).not.toThrow();
    expect(() => assertBindAllowed("127.0.0.1", undefined)).not.toThrow();
  });
});

describe("비밀 관리", () => {
  it("자식 프로세스 env 에 플랫폼 비밀 미포함", () => {
    const env = proxyChildEnv({ PORT: "1" }, { PATH: "/bin", JWT_SECRET: "a", SMTP_PASS: "b", SUPERVISOR_PASSWORD: "c", DATABASE_URL: "d" });
    expect(env).toEqual({ PATH: "/bin", PORT: "1" });
  });

  it("production 은 JWT_SECRET 필수(예시 값 불가), dev 는 임시 키", () => {
    for (const v of [undefined, "", "change-me-in-prod", "__INJECT__"]) {
      expect(() => resolveJwtSecret({ NODE_ENV: "production", JWT_SECRET: v })).toThrow();
    }
    expect(resolveJwtSecret({ NODE_ENV: "production", JWT_SECRET: "real" })).toBe("real");
    const dev = resolveJwtSecret({ NODE_ENV: "development", JWT_SECRET: "change-me-in-prod" });
    expect(dev.length).toBeGreaterThan(32);
    expect(resolveJwtSecret({ NODE_ENV: "development" })).toBe(dev);
  });
});

describe("문서 접근 범위 (mcp · mcp-key · usage 라우트)", () => {
  let id = "";
  let owner = "", sameOrgUser = "", orgAdmin = "", otherAdmin = "", supervisor = "";
  const ctx = () => ({ params: Promise.resolve({ id }) });
  const req = (headers: Record<string, string> = {}, method = "GET", body?: unknown) =>
    new Request("http://web/x", { method, headers, body: body ? JSON.stringify(body) : undefined });
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  beforeAll(async () => {
    const tok = (sub: string, role: JwtClaims["role"], orgId: string | null) =>
      signToken({ sub, email: `${sub}@x.com`, role, status: "active", orgId });
    [owner, sameOrgUser, orgAdmin, otherAdmin, supervisor] = await Promise.all([
      tok("own", "USER", "o1"), tok("peer", "USER", "o1"), tok("adm", "ADMIN", "o1"), tok("oth", "ADMIN", "o2"), tok("sup", "SUPERVISOR", null),
    ]);
    const db = getDb();
    for (const [sub, role, org] of [["own", "USER", "o1"], ["peer", "USER", "o1"], ["adm", "ADMIN", "o1"], ["oth", "ADMIN", "o2"], ["sup", "SUPERVISOR", null]]) {
      db.prepare("INSERT INTO users (id,email,password_hash,role,status,org_id) VALUES (?,?,'x',?,'active',?)").run(sub!, `${sub}@x.com`, role!, org);
    }
    id = insertApiDoc(db, { ownerId: "own", orgId: "o1", name: "d", sourceType: "inline", specInline: "{}" }).id;
    setApiDocStatus(db, id, "approved", null, 1);
    insertApiUsage(db, { docId: id, orgId: "o1", caller: "c", tool: "ping", ok: true });
  });

  it("mcp: 키 없음·잘못된 키·로그인 외부인 거부, 유효 키는 통과(프록시 미실행 503)", async () => {
    expect((await mcpRoute.POST(req({}, "POST", {}), ctx())).status).toBe(401);
    expect((await mcpRoute.POST(req(bearer("mcpk_x"), "POST", {}), ctx())).status).toBe(401);
    expect((await mcpRoute.POST(req(bearer(otherAdmin), "POST", {}), ctx())).status).toBe(403);
    expect((await keyRoute.POST(req(bearer(otherAdmin), "POST"), ctx())).status).toBe(403);

    const issue = async () => (await (await keyRoute.POST(req(bearer(owner), "POST"), ctx())).json()).key as string;
    const first = await issue();
    expect((await mcpRoute.POST(req(bearer(first), "POST", {}), ctx())).status).toBe(503);
    const second = await issue();
    expect((await mcpRoute.POST(req(bearer(first), "POST", {}), ctx())).status).toBe(401); // 재발급 시 무효
    expect((await mcpRoute.POST(req({ "x-api-key": second }, "POST", {}), ctx())).status).toBe(503);
  });

  it("usage: 소유자·같은 조직 ADMIN·SUPERVISOR 만 조회", async () => {
    const get = async (t: string) => (await usageRoute.GET(req(bearer(t)), ctx())).status;
    expect(await get(owner)).toBe(200);
    expect(await get(orgAdmin)).toBe(200);
    expect(await get(supervisor)).toBe(200);
    expect(await get(sameOrgUser)).toBe(403);
    expect(await get(otherAdmin)).toBe(403);
  });

  it("usage 기록: 타 조직 거부, 공유 토큰은 허용", async () => {
    const body = { tool: "ping" };
    expect((await usageRoute.POST(req(bearer(otherAdmin), "POST", body), ctx())).status).toBe(403);
    expect((await usageRoute.POST(req({ "x-usage-token": "usage-token" }, "POST", body), ctx())).status).toBe(201);
  });

  it("발급된 토큰이라도 정지·강등·삭제가 즉시 반영", async () => {
    const db = getDb();
    const get = async (t: string) => (await usageRoute.GET(req(bearer(t)), ctx())).status;
    const set = (sql: string) => db.exec(`UPDATE users SET ${sql} WHERE id='adm'`);
    set("role='USER'"); expect(await get(orgAdmin)).toBe(403);
    set("role='ADMIN', status='disabled'"); expect(await get(orgAdmin)).toBe(403);
    set("status='active'"); expect(await get(orgAdmin)).toBe(200);
    db.exec("DELETE FROM users WHERE id='adm'"); expect(await get(orgAdmin)).toBe(401);
  });
});

describe("로그인 실패 제한", () => {
  const login = (email: string, password: string) =>
    loginRoute.POST(new Request("http://web/x", { method: "POST", body: JSON.stringify({ email, password }) }));

  it("10회 실패 후 429, 다른 계정에는 영향 없음", async () => {
    for (let i = 0; i < 10; i++) expect((await login("brute@x.com", "bad")).status).toBe(401);
    expect((await login("BRUTE@x.com", "bad")).status).toBe(429);
    expect((await login("other@x.com", "bad")).status).toBe(401);
  });

  it("totp_required 는 집계하지 않고 성공 시 초기화", async () => {
    const fail = (m: string) => () => { throw new AuthError(m, 401); };
    for (let i = 0; i < 20; i++) await expect(limitFailures("k", fail("totp_required"))).rejects.toMatchObject({ status: 401 });
    for (let i = 0; i < 9; i++) await expect(limitFailures("k", fail("invalid_totp"))).rejects.toMatchObject({ status: 401 });
    expect(await limitFailures("k", () => 1)).toBe(1);
    await expect(limitFailures("k", fail("invalid_totp"))).rejects.toMatchObject({ status: 401 });
  });
});
