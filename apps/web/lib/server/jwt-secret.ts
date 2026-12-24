import { randomBytes } from "node:crypto";

/** 저장소에 공개된 예시 값 — 비밀로 인정하지 않는다. */
const PLACEHOLDER = /change-me|__inject__/i;

// Next dev 의 라우트별 모듈 인스턴스·HMR 에서도 같은 임시 키를 쓰도록 globalThis 에 보관
const g = globalThis as unknown as { __mcpDevJwtSecret?: string };

/**
 * JWT 서명 키. 미설정·예시 값이면 production 은 예외,
 * 그 외(next dev·test)는 프로세스 수명의 임의 키 — 재시작 시 로그인 만료.
 */
export function resolveJwtSecret(env: Record<string, string | undefined> = process.env): string {
  const value = env.JWT_SECRET?.trim();
  if (value && !PLACEHOLDER.test(value)) return value;
  if (env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET 이 없거나 예시 값입니다 — `openssl rand -base64 32` 로 생성해 설정하세요");
  }
  if (!g.__mcpDevJwtSecret) {
    g.__mcpDevJwtSecret = randomBytes(48).toString("base64url");
    console.warn("[auth] JWT_SECRET 미설정 — 임시 키 사용 (재시작 시 로그인 만료)");
  }
  return g.__mcpDevJwtSecret;
}
