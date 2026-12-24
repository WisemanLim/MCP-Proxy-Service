import "server-only";
import { AuthError } from "./auth-server";

/**
 * 인증 실패 횟수 제한 (계정 단위, 프로세스 메모리).
 * 클라이언트 IP 는 신뢰할 수 있는 프록시 없이는 위조 가능하므로 사용하지 않는다.
 */
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;
const MAX_KEYS = 10_000;

type Entry = { count: number; resetAt: number };
// Next 의 라우트별 모듈 인스턴스에서도 공유되도록 globalThis 에 보관
const g = globalThis as unknown as { __mcpAuthFailures?: Map<string, Entry> };
const failures: Map<string, Entry> = (g.__mcpAuthFailures ??= new Map());

/** 자격증명 검증을 감싼다. 401 실패만 집계하고 성공 시 초기화, 한도 초과 시 검증 없이 429. */
export async function limitFailures<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const now = Date.now();
  let e = failures.get(key);
  if (e && e.resetAt <= now) { failures.delete(key); e = undefined; }
  if (e && e.count >= MAX_FAILURES) throw new AuthError("too_many_attempts", 429);

  // 검증 전에 선집계 — 동시 요청으로 한도를 우회하지 못하게 한다.
  if (!e) {
    if (failures.size >= MAX_KEYS) prune(now);
    e = { count: 0, resetAt: now + WINDOW_MS };
    failures.set(key, e);
  }
  e.count++;
  try {
    const result = await fn();
    failures.delete(key);
    return result;
  } catch (err) {
    // totp_required 는 정상 로그인 절차의 1단계 응답
    if (!(err instanceof AuthError) || err.status !== 401 || err.message === "totp_required") e.count--;
    throw err;
  }
}

function prune(now: number): void {
  for (const [k, v] of failures) if (v.resetAt <= now) failures.delete(k);
  // 만료분을 지워도 가득 차 있으면 가장 오래된 항목부터 제거
  for (const k of failures.keys()) { if (failures.size < MAX_KEYS) break; failures.delete(k); }
}
