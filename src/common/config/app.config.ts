import { registerAs } from "@nestjs/config";

/**
 * Dùng qua ConfigService: configService.get<number>('app.port')
 * (namespace 'app' tự động lấy từ tên tham số đầu tiên của registerAs).
 */
export default registerAs("app", () => ({
  port: parseInt(process.env.PORT ?? "3000", 10),
  globalPrefix: "api/v1",
  bcryptRounds: parseInt(process.env.BCRYPT_ROUNDS ?? "12", 10),
  nodeEnv: process.env.NODE_ENV ?? "development",
  corsOrigins: process.env.CORS_ORIGINS ?? "",
  swaggerEnabled:
    process.env.SWAGGER_ENABLED !== undefined
      ? process.env.SWAGGER_ENABLED === "true"
      : (process.env.NODE_ENV ?? "development") !== "production",
  serviceRole: (process.env.SERVICE_ROLE ?? "all") as "all" | "auth" | "core",
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? "60000", 10),
  rateLimitMax: parseInt(process.env.RATE_LIMIT_MAX ?? "120", 10),
  authRateLimitMax: parseInt(process.env.AUTH_RATE_LIMIT_MAX ?? "20", 10),
}));
