import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { Request, Response } from "express";
import appConfig from "@src/common/config/app.config";
import { AppError } from "@src/common/domain/errors";
import {
  RATE_LIMIT_KEY,
  RateLimitOptions,
} from "@src/common/security/decorators/rate-limit.decorator";

export class RateLimitExceededError extends AppError {
  readonly errorCode = "RATE_LIMIT_EXCEEDED";
  readonly httpStatus = 429;

  constructor(retryAfterSeconds: number) {
    super(`Too many requests. Retry after ${retryAfterSeconds}s.`);
  }
}

interface BucketEntry {
  timestamps: number[];
  windowMs: number;
}

const MAX_BUCKETS = 10_000;

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, BucketEntry>();
  private cleanupCounter = 0;

  constructor(
    private readonly reflector: Reflector,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.config.nodeEnv === "test") {
      return true;
    }

    const override = this.reflector.getAllAndOverride<RateLimitOptions | undefined>(
      RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (override?.skip) {
      return true;
    }

    const max =
      override?.scope === "auth"
        ? this.config.authRateLimitMax !== 20 || override.max === undefined
          ? this.config.authRateLimitMax
          : override.max
        : override?.max !== undefined
          ? this.config.rateLimitMax > 120
            ? this.config.rateLimitMax
            : override.max
          : this.config.rateLimitMax;
    const windowMs = override?.windowMs ?? this.config.rateLimitWindowMs;

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    // Use req.ip (derived via Express trust proxy) instead of raw X-Forwarded-For
    // to prevent attackers from spoofing X-Forwarded-For to bypass rate limits.
    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
    const routeKey = `${context.getClass().name}:${context.getHandler().name}`;
    const bucketKey = `${clientIp}:${routeKey}`;

    const now = Date.now();
    const windowStart = now - windowMs;

    let entry = this.buckets.get(bucketKey);
    if (!entry) {
      if (this.buckets.size >= MAX_BUCKETS) {
        this.pruneExpired(now);
        if (this.buckets.size >= MAX_BUCKETS) {
          const oldestKey = this.buckets.keys().next().value;
          if (oldestKey !== undefined) {
            this.buckets.delete(oldestKey);
          }
        }
      }
      entry = { timestamps: [], windowMs };
      this.buckets.set(bucketKey, entry);
    } else {
      entry.windowMs = windowMs;
    }

    entry.timestamps = entry.timestamps.filter((ts) => ts > windowStart);

    if (entry.timestamps.length >= max) {
      const oldest = entry.timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000),
      );
      res?.setHeader?.("Retry-After", String(retryAfterSeconds));
      res?.setHeader?.("X-RateLimit-Limit", String(max));
      res?.setHeader?.("X-RateLimit-Remaining", "0");
      throw new RateLimitExceededError(retryAfterSeconds);
    }

    entry.timestamps.push(now);
    res?.setHeader?.("X-RateLimit-Limit", String(max));
    res?.setHeader?.(
      "X-RateLimit-Remaining",
      String(Math.max(0, max - entry.timestamps.length)),
    );

    this.cleanupCounter += 1;
    if (this.cleanupCounter >= 1000) {
      this.cleanupCounter = 0;
      this.pruneExpired(now);
    }

    return true;
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.buckets.entries()) {
      const cutoff = now - entry.windowMs;
      entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);
      if (entry.timestamps.length === 0) {
        this.buckets.delete(key);
      }
    }
  }
}
