import { validateEnv, NodeEnv } from '@src/common/config/env.schema';

describe('validateEnv', () => {
  const validConfig = {
    NODE_ENV: 'development',
    PORT: '3000',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_ACCESS_SECRET: 'super-secret-key-at-least-32-chars-long',
    JWT_ACCESS_TTL: '60m',
    BCRYPT_ROUNDS: '12',
  };

  it('pass với config hợp lệ', () => {
    expect(() => validateEnv(validConfig)).not.toThrow();
  });

  it('throw khi JWT_ACCESS_SECRET ngắn hơn 32 ký tự', () => {
    const config = { ...validConfig, JWT_ACCESS_SECRET: 'short-secret' };
    expect(() => validateEnv(config)).toThrow('Invalid environment variables');
  });

  describe('NODE_ENV', () => {
    it('chấp nhận "development"', () => {
      const config = { ...validConfig, NODE_ENV: 'development' };
      const result = validateEnv(config);
      expect(result.NODE_ENV).toBe(NodeEnv.DEVELOPMENT);
    });

    it('chấp nhận "test"', () => {
      const config = { ...validConfig, NODE_ENV: 'test' };
      const result = validateEnv(config);
      expect(result.NODE_ENV).toBe(NodeEnv.TEST);
    });

    it('chấp nhận "production"', () => {
      const config = { ...validConfig, NODE_ENV: 'production' };
      const result = validateEnv(config);
      expect(result.NODE_ENV).toBe(NodeEnv.PRODUCTION);
    });

    it('throw khi NODE_ENV không hợp lệ', () => {
      const config = { ...validConfig, NODE_ENV: 'staging' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });
  });

  describe('PORT', () => {
    it('convert string sang number', () => {
      const config = { ...validConfig, PORT: '8080' };
      const result = validateEnv(config);
      expect(result.PORT).toBe(8080);
      expect(typeof result.PORT).toBe('number');
    });

    it('throw khi PORT < 1', () => {
      const config = { ...validConfig, PORT: '0' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });

    it('throw khi PORT > 65535', () => {
      const config = { ...validConfig, PORT: '70000' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });

    it('throw khi PORT không phải số', () => {
      const config = { ...validConfig, PORT: 'abc' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });
  });

  describe('DATABASE_URL', () => {
    it('throw khi DATABASE_URL rỗng', () => {
      const config = { ...validConfig, DATABASE_URL: '' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });

    it('throw khi thiếu DATABASE_URL', () => {
      const config = { ...validConfig };
      delete (config as any).DATABASE_URL;
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });
  });

  describe('JWT_ACCESS_SECRET', () => {
    it('throw khi JWT_ACCESS_SECRET rỗng', () => {
      const config = { ...validConfig, JWT_ACCESS_SECRET: '' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });

    it('throw khi thiếu JWT_ACCESS_SECRET', () => {
      const config = { ...validConfig };
      delete (config as any).JWT_ACCESS_SECRET;
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });
  });

  describe('JWT_ACCESS_TTL', () => {
    it('có giá trị mặc định "60m"', () => {
      const config = { ...validConfig };
      delete (config as any).JWT_ACCESS_TTL;
      const result = validateEnv(config);
      expect(result.JWT_ACCESS_TTL).toBe('60m');
    });

    it('chấp nhận custom TTL', () => {
      const config = { ...validConfig, JWT_ACCESS_TTL: '30m' };
      const result = validateEnv(config);
      expect(result.JWT_ACCESS_TTL).toBe('30m');
    });
  });

  describe('BCRYPT_ROUNDS', () => {
    it('có giá trị mặc định 12', () => {
      const config = { ...validConfig };
      delete (config as any).BCRYPT_ROUNDS;
      const result = validateEnv(config);
      expect(result.BCRYPT_ROUNDS).toBe(12);
    });

    it('chấp nhận BCRYPT_ROUNDS từ 4-15', () => {
      expect(() => validateEnv({ ...validConfig, BCRYPT_ROUNDS: '4' })).not.toThrow();
      expect(() => validateEnv({ ...validConfig, BCRYPT_ROUNDS: '15' })).not.toThrow();
    });

    it('throw khi BCRYPT_ROUNDS < 4', () => {
      const config = { ...validConfig, BCRYPT_ROUNDS: '3' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });

    it('throw khi BCRYPT_ROUNDS > 15', () => {
      const config = { ...validConfig, BCRYPT_ROUNDS: '16' };
      expect(() => validateEnv(config)).toThrow('Invalid environment variables');
    });
  });

  describe('Money Movement Concurrency & DB Retry Config', () => {
    it('dùng giá trị mặc định cho các biến DB lock_timeout, retry và write queue', () => {
      const result = validateEnv({ ...validConfig });
      expect(result.DB_LOCK_TIMEOUT_MS).toBe(5000);
      expect(result.DB_RETRY_MAX_ATTEMPTS).toBe(3);
      expect(result.DB_RETRY_BASE_DELAY_MS).toBe(50);
      expect(result.DB_RETRY_MAX_DELAY_MS).toBe(500);
      expect(result.WRITE_QUEUE_ENABLED).toBe('true');
      expect(result.WRITE_QUEUE_MAX_DEPTH).toBe(200);
      expect(result.WRITE_QUEUE_TIMEOUT_MS).toBe(15000);
    });

    it('giữ nguyên WRITE_QUEUE_ENABLED="false" thay vì ép kiểu truthy và từ chối "yes"', () => {
      const disabled = validateEnv({ ...validConfig, WRITE_QUEUE_ENABLED: 'false' });
      expect(disabled.WRITE_QUEUE_ENABLED).toBe('false');

      expect(() =>
        validateEnv({ ...validConfig, WRITE_QUEUE_ENABLED: 'yes' }),
      ).toThrow('Invalid environment variables');
    });

    it.each([
      { DB_LOCK_TIMEOUT_MS: '-1' },
      { DB_LOCK_TIMEOUT_MS: '60001' },
      { DB_RETRY_MAX_ATTEMPTS: '0' },
      { DB_RETRY_MAX_ATTEMPTS: '11' },
    ])('throw khi %p vượt ngưỡng hợp lệ', (override) => {
      expect(() => validateEnv({ ...validConfig, ...override })).toThrow(
        'Invalid environment variables',
      );
    });
  });
});
