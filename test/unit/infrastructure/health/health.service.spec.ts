import { HealthService } from '@src/infrastructure/health/health.service';
import { HealthController } from '@src/infrastructure/health/health.controller';
import { ServiceUnavailableError } from '@src/infrastructure/health/health.errors';

describe('HealthService', () => {
  const db = (impl: () => Promise<void> = async () => undefined) => ({ ping: jest.fn(impl) });

  afterEach(() => jest.useRealTimers());

  it('liveness KHÔNG chạm DB/Redis', () => {
    let now = 1_000;
    const database = db();
    const cache = { ping: jest.fn() };
    const health = new HealthService(database, cache, null, {}, () => now);
    now = 6_500;
    expect(health.live()).toEqual({ status: 'ok', uptimeSeconds: 5 });
    expect(database.ping).not.toHaveBeenCalled();
    expect(cache.ping).not.toHaveBeenCalled();
  });

  it('readiness: DB lên, cache tắt → ok', async () => {
    const health = new HealthService(db(), null, null);
    await expect(health.ready()).resolves.toEqual({
      status: 'ok',
      checks: { database: { status: 'up', latencyMs: expect.any(Number) }, cache: { status: 'disabled' } },
    });
  });

  it('readiness: DB + Redis lên → ok, kèm trạng thái circuit', async () => {
    const health = new HealthService(db(), { ping: async () => 'PONG' }, { state: 'CLOSED' });
    await expect(health.ready()).resolves.toMatchObject({
      status: 'ok',
      checks: { cache: { status: 'up', circuit: 'CLOSED' } },
    });
  });

  it('readiness: Redis chết → degraded nhưng VẪN 200 (Redis có fallback về DB)', async () => {
    const health = new HealthService(db(), { ping: () => Promise.reject(new Error('down')) }, { state: 'OPEN' });
    await expect(health.ready()).resolves.toMatchObject({
      status: 'degraded',
      checks: { database: { status: 'up' }, cache: { status: 'down', circuit: 'OPEN' } },
    });
  });

  it('readiness: DB lỗi → 503 SERVICE_UNAVAILABLE (không lộ chi tiết lỗi DB)', async () => {
    const health = new HealthService(db(() => Promise.reject(new Error('password authentication failed'))), null, null);
    const error = await health.ready().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(error).toMatchObject({
      httpStatus: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      details: [{ field: 'database', reason: 'unreachable' }],
    });
    expect(JSON.stringify(error)).not.toContain('password');
  });

  it('readiness: DB treo quá timeout → 503 thay vì treo probe', async () => {
    jest.useFakeTimers();
    const health = new HealthService(db(() => new Promise(() => undefined)), null, null, { databaseTimeoutMs: 100 });
    const pending = health.ready();
    jest.advanceTimersByTime(100);
    await expect(pending).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('readiness: Redis treo quá timeout → degraded', async () => {
    jest.useFakeTimers();
    const health = new HealthService(db(), { ping: () => new Promise(() => undefined) }, null, { cacheTimeoutMs: 50 });
    const pending = health.ready();
    jest.advanceTimersByTime(50);
    await expect(pending).resolves.toMatchObject({ status: 'degraded', checks: { cache: { status: 'down' } } });
  });

  it('đang shutdown → readiness 503 ngay (LB rút traffic), liveness vẫn ok', async () => {
    const database = db();
    const health = new HealthService(database, null, null);
    health.markShuttingDown();
    await expect(health.ready()).rejects.toMatchObject({
      httpStatus: 503,
      details: [{ field: 'app', reason: 'shutting_down' }],
    });
    expect(database.ping).not.toHaveBeenCalled();
    expect(health.live().status).toBe('ok');
  });
});

describe('HealthController', () => {
  it('ủy quyền cho HealthService', async () => {
    const service = { live: jest.fn(() => ({ status: 'ok' })), ready: jest.fn(async () => ({ status: 'ok' })) };
    const controller = new HealthController(service as never);
    expect(controller.live()).toEqual({ status: 'ok' });
    await expect(controller.ready()).resolves.toEqual({ status: 'ok' });
  });
});
