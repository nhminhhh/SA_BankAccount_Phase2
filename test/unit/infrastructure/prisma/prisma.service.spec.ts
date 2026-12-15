import type { ConfigService } from '@nestjs/config';
import type { LoggerService } from '@src/common/observability/logger.service';
import {
  PrismaService,
  resolveDatabasePoolConfig,
} from '@src/infrastructure/prisma/prisma.service';
import { DEFAULT_DATABASE_POOL } from '@src/common/config/database.config';

const URL = 'postgresql://u:p@127.0.0.1:1/never_connect';

describe('resolveDatabasePoolConfig', () => {
  it('đọc database.pool từ ConfigService', () => {
    const config = {
      getOrThrow: () => URL,
      get: (key: string) => (key === 'database.pool' ? { max: 3, idleTimeoutMillis: 1000, connectionTimeoutMillis: 200 } : undefined),
    };
    expect(resolveDatabasePoolConfig(config)).toEqual({ max: 3, idleTimeoutMillis: 1000, connectionTimeoutMillis: 200 });
  });

  it('thiếu field → bù mặc định', () => {
    const config = { getOrThrow: () => URL, get: () => ({ max: 4 }) };
    expect(resolveDatabasePoolConfig(config)).toEqual({ ...DEFAULT_DATABASE_POOL, max: 4 });
  });

  it('ConfigService giả chỉ có getOrThrow (integration test cũ) → mặc định, không crash', () => {
    expect(resolveDatabasePoolConfig({ getOrThrow: () => URL } as never)).toEqual(DEFAULT_DATABASE_POOL);
  });
});

describe('PrismaService pool', () => {
  it('tạo pool pg với giới hạn cấu hình và expose số liệu cho /metrics (không cần DB)', async () => {
    const config = {
      getOrThrow: () => URL,
      get: () => ({ max: 7, idleTimeoutMillis: 2000, connectionTimeoutMillis: 300 }),
    } as unknown as ConfigService;
    const logger = { log: jest.fn(), error: jest.fn() } as unknown as LoggerService;

    const service = new PrismaService(config, logger);
    try {
      const pool = (service as unknown as { pool: { options: Record<string, unknown> } }).pool;
      expect(pool.options).toMatchObject({ max: 7, idleTimeoutMillis: 2000, connectionTimeoutMillis: 300 });
      expect(service.getPoolStats()).toEqual({ total: 0, idle: 0, waiting: 0, max: 7 });
    } finally {
      await service.onModuleDestroy();
    }
  });
});
