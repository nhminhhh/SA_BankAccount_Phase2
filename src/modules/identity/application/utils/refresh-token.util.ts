import { createHash } from "crypto";
import * as jwt from "jsonwebtoken";

export function hashRefreshToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function resolveRefreshTokenExpiry(
  rawToken: string,
  fallbackMs = 7 * 24 * 60 * 60 * 1000,
): Date {
  const decoded = jwt.decode(rawToken) as { exp?: number } | null;
  if (decoded?.exp && Number.isFinite(decoded.exp)) {
    return new Date(decoded.exp * 1000);
  }
  return new Date(Date.now() + fallbackMs);
}
