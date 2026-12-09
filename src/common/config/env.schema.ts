import { plainToInstance, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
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
  JWT_ACCESS_SECRET!: string;

  // "hạn dùng ngắn-vừa (ví dụ 60 phút — không cần refresh rotation ở Pha 1)" - BR-AUTH #5 bản rút gọn.
  @IsString()
  @IsNotEmpty()
  JWT_ACCESS_TTL = "60m";

  @Type(() => Number)
  @IsInt()
  @Min(4)
  @Max(15)
  BCRYPT_ROUNDS: number = 12;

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
