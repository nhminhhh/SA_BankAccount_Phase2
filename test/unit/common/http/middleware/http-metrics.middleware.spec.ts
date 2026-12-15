import { EventEmitter } from 'node:events';
import type { NextFunction, Request, Response } from 'express';
import {
  createHttpMetricsMiddleware,
  resolveRouteLabel,
} from '@src/common/http/middleware/http-metrics.middleware';
import { MetricsService } from '@src/common/observability/metrics.service';

function fakeRequest(overrides: Record<string, unknown> = {}): Request {
  return { method: 'GET', originalUrl: '/api/v1/accounts', baseUrl: '', ...overrides } as unknown as Request;
}

function fakeResponse(statusCode = 200): Response & EventEmitter {
  return Object.assign(new EventEmitter(), { statusCode }) as unknown as Response & EventEmitter;
}

describe('http metrics middleware', () => {
  let metrics: MetricsService;

  beforeEach(() => {
    metrics = new MetricsService();
  });

  async function countFor(labels: Record<string, string>): Promise<number> {
    const metric = await metrics.httpRequestsTotal.get();
    return metric.values
      .filter((v) => Object.entries(labels).every(([k, val]) => v.labels[k as keyof typeof v.labels] === val))
      .reduce((sum, v) => sum + v.value, 0);
  }

  it('ghi nhận khi response finish, nhãn route là TEMPLATE (không phải URL thật)', async () => {
    const middleware = createHttpMetricsMiddleware(metrics);
    const req = fakeRequest({ originalUrl: '/api/v1/accounts/550e8400?x=1', route: { path: '/api/v1/accounts/:accountId' } });
    const res = fakeResponse(200);
    const next = jest.fn() as NextFunction;

    middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(await countFor({ route: '/api/v1/accounts/:accountId' })).toBe(0);

    res.emit('finish');
    expect(await countFor({ method: 'GET', route: '/api/v1/accounts/:accountId', status_code: '200' })).toBe(1);
    const output = await metrics.render();
    expect(output).toContain('http_request_duration_seconds_bucket');
    expect(output).not.toContain('550e8400');
  });

  it('request lỗi cũng được đếm theo status code thật', async () => {
    const middleware = createHttpMetricsMiddleware(metrics);
    const res = fakeResponse(409);
    middleware(fakeRequest({ method: 'POST', route: { path: '/api/v1/transfers' } }), res, jest.fn());
    res.emit('finish');
    expect(await countFor({ method: 'POST', status_code: '409' })).toBe(1);
  });

  it('URL không khớp route (404 quét bừa) gom về nhãn "unmatched"', () => {
    expect(resolveRouteLabel(fakeRequest({ originalUrl: '/random/123' }))).toBe('unmatched');
    expect(resolveRouteLabel(fakeRequest({ baseUrl: '/api', route: { path: '/x' } }))).toBe('/api/x');
    expect(resolveRouteLabel(fakeRequest({ route: { path: 42 } }))).toBe('unmatched');
  });

  it.each(['/metrics', '/health/live', '/health/ready?probe=1'])('bỏ qua route hạ tầng %s', async (url) => {
    const middleware = createHttpMetricsMiddleware(metrics);
    const res = fakeResponse(200);
    const next = jest.fn();
    middleware(fakeRequest({ originalUrl: url }), res, next);
    res.emit('finish');
    expect(next).toHaveBeenCalled();
    expect(await countFor({})).toBe(0);
  });
});
