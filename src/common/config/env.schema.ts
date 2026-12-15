import { plainToInstance, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  validateSync,
} from "class-validator";

/**
 * env.schema.ts - validate TOÀN BỘ biến môi trường bắt buộc lúc app khởi động
 * (dùng với ConfigModule.forRoot({ validate: validateEnv }) trong app.module.ts).
 *
 * Nguyên tắc: app phải fail-fast lúc `docker compose up` nếu thiếu/sai biến môi
 * trường, KHÔNG được start "ngầm" với secret rỗng hoặc giá trị placeholder.
 */

export enum NodeEnv {
  DEVELOPMENT = "development",
  TEST = "test",
  PRODUCTION = "production",
}

class EnvironmentVariables {
  @IsIn([NodeEnv.DEVELOPMENT, NodeEnv.TEST, NodeEnv.PRODUCTION])
  NODE_ENV: NodeEnv = NodeEnv.DEVELOPMENT;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsString()
  @IsNotEmpty()
  DATABASE_URL!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(32)
  JWT_ACCESS_SECRET!: string;

  @IsString()
  @IsNotEmpty()
  JWT_ACCESS_TTL = "60m";

  @IsOptional()
  @IsString()
  @MinLength(32)
  JWT_REFRESH_SECRET?: string;

  @IsString()
  @IsNotEmpty()
  JWT_REFRESH_TTL = "7d";

  @Type(() => Number)
  @IsInt()
  @Min(4)
  @Max(15)
  BCRYPT_ROUNDS: number = 12;

  @IsOptional()
  @IsString()
  CORS_ORIGINS?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  SWAGGER_ENABLED?: string;

  @IsIn(["all", "auth", "core"])
  SERVICE_ROLE: "all" | "auth" | "core" = "all";

  @Type(() => Number)
  @IsInt()
  @Min(1000)
  RATE_LIMIT_WINDOW_MS: number = 60_000;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  RATE_LIMIT_MAX: number = 120;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  AUTH_RATE_LIMIT_MAX: number = 20;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60000)
  DB_LOCK_TIMEOUT_MS: number = 5000;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  DB_RETRY_MAX_ATTEMPTS: number = 3;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  DB_RETRY_BASE_DELAY_MS: number = 50;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30000)
  DB_RETRY_MAX_DELAY_MS: number = 500;

  @IsIn(["true", "false"])
  WRITE_QUEUE_ENABLED: "true" | "false" = "true";

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  WRITE_QUEUE_MAX_DEPTH: number = 200;

  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(120000)
  WRITE_QUEUE_TIMEOUT_MS: number = 15000;
}

export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });

  if (errors.length > 0) {
    const message = errors
      .map(
        (e) =>
          `  - ${e.property}: ${Object.values(e.constraints ?? {}).join(", ")}`,
      )
      .join("\n");
    throw new Error(`Invalid environment variables:\n${message}`);
  }

  return validated;
}
