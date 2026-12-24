import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * 사용자가 등록한 URL(스펙 링크·baseUrl)을 서버가 호출할 때의 SSRF 방어.
 * http(s)만 허용하고 링크로컬·클라우드 메타데이터 주소를 차단한다. 리다이렉트도 매 hop 재검증.
 *
 * 사설 대역·localhost 는 의도적으로 허용 — 사내/로컬 REST API 변환이 이 제품의 기본 용도
 * (api-samples·cli/examples 가 http://localhost:8000 사용).
 */

const blocked = new BlockList();
blocked.addSubnet("169.254.0.0", 16, "ipv4"); // 링크로컬 + AWS/GCP/Azure 메타데이터
blocked.addAddress("100.100.100.200", "ipv4"); // Alibaba Cloud 메타데이터
blocked.addAddress("168.63.129.16", "ipv4"); // Azure 플랫폼 서비스
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addAddress("fd00:ec2::254", "ipv6"); // AWS IMDS IPv6
blocked.addSubnet("64:ff9b::a9fe:0", 112, "ipv6"); // NAT64 로 감싼 169.254/16

const BLOCKED_HOSTS = new Set(["metadata.google.internal", "metadata.goog"]);
const MAX_REDIRECTS = 5;

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedUrlError";
  }
}

export async function assertSafeUrl(input: string | URL): Promise<URL> {
  let url: URL;
  try { url = new URL(input); } catch { throw new BlockedUrlError("url_invalid"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedUrlError(`url_scheme_not_allowed: ${url.protocol}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (BLOCKED_HOSTS.has(host)) throw new BlockedUrlError(`url_host_blocked: ${host}`);

  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    // 이름 해석 실패는 통과 — 이어지는 fetch 가 같은 이유로 실패한다.
    try { addresses = (await lookup(host, { all: true })).map((a) => a.address); } catch { addresses = []; }
  }
  for (const a of addresses) {
    if (blocked.check(a, isIP(a) === 6 ? "ipv6" : "ipv4")) {
      throw new BlockedUrlError(`url_host_blocked: ${host}`);
    }
  }
  return url;
}

/** fetch 대체 — 최초 URL 과 모든 리다이렉트 대상에 assertSafeUrl 적용. */
export async function safeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  let url = await assertSafeUrl(input instanceof Request ? input.url : input);
  let opts: RequestInit = { ...init };

  for (let hop = 0; ; hop++) {
    const res = await fetch(url.toString(), { ...opts, redirect: "manual" });
    const location = res.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
    if (hop >= MAX_REDIRECTS) throw new Error("too_many_redirects");
    await res.body?.cancel();

    const next = await assertSafeUrl(new URL(location, url));
    const method = (opts.method ?? "GET").toUpperCase();
    const headers = new Headers(opts.headers);
    if ((res.status === 303 && method !== "HEAD") || ((res.status === 301 || res.status === 302) && method === "POST")) {
      opts = { ...opts, method: "GET", body: undefined };
      headers.delete("content-type");
    }
    if (next.origin !== url.origin) {
      headers.delete("authorization");
      headers.delete("cookie");
    }
    opts = { ...opts, headers };
    url = next;
  }
}
