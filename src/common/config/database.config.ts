import { registerAs } from "@nestjs/config";

export default registerAs("database", () => ({
  url: process.env.DATABASE_URL,
  lockTimeoutMs: Number(process.env.DB_LOCK_TIMEOUT_MS ?? 5000),
  retryMaxAttempts: Number(process.env.DB_RETRY_MAX_ATTEMPTS ?? 3),
  retryBaseDelayMs: Number(process.env.DB_RETRY_BASE_DELAY_MS ?? 50),
  retryMaxDelayMs: Number(process.env.DB_RETRY_MAX_DELAY_MS ?? 500),
  writeQueueEnabled: (process.env.WRITE_QUEUE_ENABLED ?? "true") !== "false",
  writeQueueMaxDepth: Number(process.env.WRITE_QUEUE_MAX_DEPTH ?? 200),
  writeQueueTimeoutMs: Number(process.env.WRITE_QUEUE_TIMEOUT_MS ?? 15000),
}));
