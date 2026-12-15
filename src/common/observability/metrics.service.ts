import { Injectable } from "@nestjs/common";
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";
import type { CircuitState } from "@src/common/resilience/circuit-breaker";

export type CacheResult = "hit" | "miss" | "ok" | "error" | "bypass";
export type CacheOperation = "read" | "write" | "invalidate";

export interface DbPoolStats {
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
  readonly max: number;
}

const CIRCUIT_STATE_VALUE: Record<CircuitState, number> = {
  CLOSED: 0,
  HALF_OPEN: 1,
  OPEN: 2,
};

/**
 * MetricsService — nguồn DUY NHẤT của Prometheus metrics trong app (expose tại GET /metrics).
 *
 * Mỗi instance có Registry riêng (không dùng global registry của prom-client) để:
 * - unit test tạo nhiều instance không bị lỗi "metric already registered";
 * - chỉ những metric khai báo ở đây mới được expose.
 *
 * Nhãn `route` luôn là route TEMPLATE (VD: /api/v1/accounts/:accountId) chứ không phải URL thật,
 * tránh bùng nổ cardinality theo accountId.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  readonly httpRequestDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request duration in seconds, labelled by route template.",
    labelNames: ["method", "route", "status_code"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });

  readonly httpRequestsTotal = new Counter({
    name: "http_requests_total",
    help: "Total HTTP requests, labelled by route template.",
    labelNames: ["method", "route", "status_code"] as const,
    registers: [this.registry],
  });

  readonly cacheOperations = new Counter({
    name: "cache_operations_total",
    help: "Cache operations by cache name, operation (read/write/invalidate) and result (hit/miss/ok/error/bypass).",
    labelNames: ["cache", "operation", "result"] as const,
    registers: [this.registry],
  });

  readonly circuitBreakerState = new Gauge({
    name: "circuit_breaker_state",
    help: "Circuit breaker state: 0=CLOSED, 1=HALF_OPEN, 2=OPEN.",
    labelNames: ["breaker"] as const,
    registers: [this.registry],
  });

  readonly circuitBreakerTransitions = new Counter({
    name: "circuit_breaker_transitions_total",
    help: "Circuit breaker state transitions.",
    labelNames: ["breaker", "to"] as const,
    registers: [this.registry],
  });

  private dbPoolStatsProvider?: () => DbPoolStats;

  constructor() {
    collectDefaultMetrics({ register: this.registry });

    // Gauge đọc lazily lúc scrape để luôn phản ánh trạng thái pool hiện tại.
    const pool = (key: keyof DbPoolStats) => {
      const provider = () => this.dbPoolStatsProvider;
      return function (this: Gauge) {
        const read = provider();
        if (read) this.set(read()[key]);
      };
    };
    new Gauge({
      name: "db_pool_connections_total",
      help: "Connections currently open in the PostgreSQL pool.",
      registers: [this.registry],
      collect: pool("total"),
    });
    new Gauge({
      name: "db_pool_connections_idle",
      help: "Idle connections in the PostgreSQL pool.",
      registers: [this.registry],
      collect: pool("idle"),
    });
    new Gauge({
      name: "db_pool_requests_waiting",
      help: "Queries waiting for a free PostgreSQL pool connection.",
      registers: [this.registry],
      collect: pool("waiting"),
    });
    new Gauge({
      name: "db_pool_connections_max",
      help: "Configured maximum size of the PostgreSQL pool.",
      registers: [this.registry],
      collect: pool("max"),
    });
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }

  observeHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationSeconds: number,
  ): void {
    const labels = { method, route, status_code: String(statusCode) };
    this.httpRequestDuration.observe(labels, durationSeconds);
    this.httpRequestsTotal.inc(labels);
  }

  recordCache(cache: string, operation: CacheOperation, result: CacheResult): void {
    this.cacheOperations.inc({ cache, operation, result });
  }

  setCircuitState(breaker: string, state: CircuitState): void {
    this.circuitBreakerState.set({ breaker }, CIRCUIT_STATE_VALUE[state]);
  }

  recordCircuitTransition(breaker: string, to: CircuitState): void {
    this.circuitBreakerTransitions.inc({ breaker, to });
    this.setCircuitState(breaker, to);
  }

  setDbPoolStatsProvider(provider: () => DbPoolStats): void {
    this.dbPoolStatsProvider = provider;
  }
}
