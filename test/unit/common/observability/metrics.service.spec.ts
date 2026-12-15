import { MetricsService } from '@src/common/observability/metrics.service';
import { MetricsController } from '@src/common/observability/metrics.controller';

describe('MetricsService', () => {
  it('mỗi instance có registry riêng (không đụng nhau khi tạo nhiều lần)', () => {
    expect(() => {
      new MetricsService();
      new MetricsService();
    }).not.toThrow();
  });

  it('render Prometheus text gồm default process metrics và metric của app', async () => {
    const metrics = new MetricsService();
    metrics.observeHttpRequest('GET', '/api/v1/accounts', 200, 0.012);
    metrics.recordCache('accounts', 'read', 'hit');
    metrics.recordCircuitTransition('redis', 'OPEN');

    const text = await metrics.render();
    expect(metrics.contentType).toContain('text/plain');
    expect(text).toContain('process_cpu_user_seconds_total');
    expect(text).toContain('http_requests_total{method="GET",route="/api/v1/accounts",status_code="200"} 1');
    expect(text).toContain('cache_operations_total{cache="accounts",operation="read",result="hit"} 1');
    expect(text).toContain('circuit_breaker_state{breaker="redis"} 2');
    expect(text).toContain('circuit_breaker_transitions_total{breaker="redis",to="OPEN"} 1');
  });

  it('circuit state: CLOSED=0, HALF_OPEN=1, OPEN=2', async () => {
    const metrics = new MetricsService();
    metrics.setCircuitState('redis', 'HALF_OPEN');
    expect(await metrics.render()).toContain('circuit_breaker_state{breaker="redis"} 1');
    metrics.setCircuitState('redis', 'CLOSED');
    expect(await metrics.render()).toContain('circuit_breaker_state{breaker="redis"} 0');
  });

  it('gauge pool DB đọc lazily từ provider tại thời điểm scrape', async () => {
    const metrics = new MetricsService();
    let waiting = 0;
    metrics.setDbPoolStatsProvider(() => ({ total: 7, idle: 2, waiting, max: 10 }));
    waiting = 3;
    const text = await metrics.render();
    expect(text).toContain('db_pool_connections_total 7');
    expect(text).toContain('db_pool_connections_idle 2');
    expect(text).toContain('db_pool_requests_waiting 3');
    expect(text).toContain('db_pool_connections_max 10');
  });

  it('chưa có provider → gauge pool không làm scrape lỗi', async () => {
    await expect(new MetricsService().render()).resolves.toContain('db_pool_connections_total');
  });
});

describe('MetricsController', () => {
  it('trả text Prometheus nguyên bản (không bọc envelope JSON), không cache', async () => {
    const metrics = new MetricsService();
    const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), send: jest.fn() };
    await new MetricsController(metrics).scrape(res as never);

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', metrics.contentType);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send.mock.calls[0][0]).toContain('# HELP');
  });
});
