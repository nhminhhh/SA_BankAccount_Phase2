import { SetMetadata } from "@nestjs/common";

export const RATE_LIMIT_KEY = "rate_limit_options";

export interface RateLimitOptions {
  max?: number;
  windowMs?: number;
  scope?: "auth" | "default";
  skip?: boolean;
}

export const RateLimit = (options: RateLimitOptions) =>
  SetMetadata(RATE_LIMIT_KEY, options);

export const SkipRateLimit = () =>
  SetMetadata(RATE_LIMIT_KEY, { max: 0, skip: true } satisfies RateLimitOptions);
