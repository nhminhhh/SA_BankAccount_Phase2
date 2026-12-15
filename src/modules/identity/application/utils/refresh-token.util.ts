import { createHash } from "crypto";

export function hashRefreshToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function resolveRefreshTokenExpiry(
  rawToken: string,
  fallbackMs = 7 * 24 * 60 * 60 * 1000,
): Date {
  const parts = rawToken.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(
        Buffer.from(parts[1], "base64url").toString("utf8"),
      ) as { exp?: number };
      if (typeof payload.exp === "number" && Number.isFinite(payload.exp)) {
        return new Date(payload.exp * 1000);
      }
    } catch {
      // Malformed token payload falls back to default TTL
    }
  }
  return new Date(Date.now() + fallbackMs);
}
