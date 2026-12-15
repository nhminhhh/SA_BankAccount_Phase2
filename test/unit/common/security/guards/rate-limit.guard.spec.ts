import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  RateLimitExceededError,
  RateLimitGuard,
} from '@src/common/security/guards/rate-limit.guard';

describe('RateLimitGuard', () => {
  function createContext(ip = '127.0.0.1'): ExecutionContext {
    const headers: Record<string, string> = {};
    return {
      getHandler: () => function handler() {},
      getClass: () => class TestController {},
      switchToHttp: () => ({
        getRequest: () => ({ ip, headers: {} }),
        getResponse: () => ({
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
        }),
      }),
    } as unknown as ExecutionContext;
  }

  it('cho phép request trong hạn mức và ném RateLimitExceededError (429) khi vượt ngưỡng', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue({ max: 2, windowMs: 60_000 }),
    } as unknown as Reflector;

    const guard = new RateLimitGuard(reflector, {
      port: 3000,
      globalPrefix: 'api/v1',
      bcryptRounds: 12,
      nodeEnv: 'production',
      corsOrigins: '',
      swaggerEnabled: false,
      serviceRole: 'all',
      rateLimitWindowMs: 60_000,
      rateLimitMax: 120,
      authRateLimitMax: 20,
    });

    const ctx = createContext('10.0.0.1');
    expect(guard.canActivate(ctx)).toBe(true);
    expect(guard.canActivate(ctx)).toBe(true);
    expect(() => guard.canActivate(ctx)).toThrow(RateLimitExceededError);
  });

  it('bỏ qua rate limit khi NODE_ENV === test', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue({ max: 1, windowMs: 60_000 }),
    } as unknown as Reflector;

    const guard = new RateLimitGuard(reflector, {
      port: 3000,
      globalPrefix: 'api/v1',
      bcryptRounds: 12,
      nodeEnv: 'test',
      corsOrigins: '',
      swaggerEnabled: false,
      serviceRole: 'all',
      rateLimitWindowMs: 60_000,
      rateLimitMax: 1,
      authRateLimitMax: 1,
    });

    const ctx = createContext('10.0.0.2');
    expect(guard.canActivate(ctx)).toBe(true);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('không bị bypass khi attacker giả mạo X-Forwarded-For', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue({ max: 1, windowMs: 60_000 }),
    } as unknown as Reflector;

    const guard = new RateLimitGuard(reflector, {
      port: 3000,
      globalPrefix: 'api/v1',
      bcryptRounds: 12,
      nodeEnv: 'production',
      corsOrigins: '',
      swaggerEnabled: false,
      serviceRole: 'all',
      rateLimitWindowMs: 60_000,
      rateLimitMax: 120,
      authRateLimitMax: 20,
    });

    class SpoofController {}
    function spoofHandler() {}

    const makeCtx = (spoofedXff: string) =>
      ({
        getHandler: () => spoofHandler,
        getClass: () => SpoofController,
        switchToHttp: () => ({
          getRequest: () => ({
            ip: '203.0.113.5',
            headers: { 'x-forwarded-for': spoofedXff },
          }),
          getResponse: () => ({ setHeader: jest.fn() }),
        }),
      }) as unknown as ExecutionContext;

    expect(guard.canActivate(makeCtx('1.1.1.1'))).toBe(true);
    expect(() => guard.canActivate(makeCtx('2.2.2.2'))).toThrow(
      RateLimitExceededError,
    );
  });
});
