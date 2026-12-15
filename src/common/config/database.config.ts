import { registerAs } from "@nestjs/config";

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : fallback;
}

export interface DatabasePoolConfig {
  /** Số connection tối đa của pool `pg` trong MỘT process app. */
  readonly max: number;
  /** Connection rảnh quá lâu sẽ được đóng để trả tài nguyên cho PostgreSQL. */
  readonly idleTimeoutMillis: number;
  /** Chờ lấy connection quá lâu → lỗi ngay (fail-fast) thay vì treo request vô hạn. */
  readonly connectionTimeoutMillis: number;
}

export const DEFAULT_DATABASE_POOL: DatabasePoolConfig = {
  max: 10,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 5_000,
};

export default registerAs("database", () => ({
  url: process.env.DATABASE_URL,
  pool: {
    max: intFromEnv("DB_POOL_MAX", DEFAULT_DATABASE_POOL.max),
    idleTimeoutMillis: intFromEnv(
      "DB_POOL_IDLE_TIMEOUT_MS",
      DEFAULT_DATABASE_POOL.idleTimeoutMillis,
    ),
    connectionTimeoutMillis: intFromEnv(
      "DB_POOL_CONNECTION_TIMEOUT_MS",
      DEFAULT_DATABASE_POOL.connectionTimeoutMillis,
    ),
  } satisfies DatabasePoolConfig,
}));
