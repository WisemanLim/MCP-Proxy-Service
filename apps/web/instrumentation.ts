/** 서버 기동 시 1회 — production 에서 JWT_SECRET 이 없으면 요청을 받기 전에 종료. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { resolveJwtSecret } = await import("./lib/server/jwt-secret");
  try {
    resolveJwtSecret();
  } catch (e) {
    console.error(`[auth] ${(e as Error).message}`);
    process.exit(1);
  }
}
