import type { CircuitBreaker, CircuitState } from "@src/common/resilience/circuit-breaker";
import { ServiceUnavailableError } from "./health.errors";

export interface DatabasePing {
  /** Chạy `SELECT 1` trên PostgreSQL. */
  ping(): Promise<void>;
}

export interface CachePing {
  ping(): Promise<unknown>;
}

export interface HealthServiceOptions {
  readonly databaseTimeoutMs: number;
  readonly cacheTimeoutMs: number;
}

export interface LivenessReport {
  status: "ok";
  uptimeSeconds: number;
}

export interface ReadinessReport {
  /** "degraded" = vẫn phục vụ được (DB ổn) nhưng cache đang lỗi → đọc thẳng DB. */
  status: "ok" | "degraded";
  checks: {
    database: { status: "up"; latencyMs: number };
    cache: {
      status: "up" | "down" | "disabled";
      circuit?: CircuitState;
      latencyMs?: number;
    };
  };
}

const DEFAULT_OPTIONS: HealthServiceOptions = {
  databaseTimeoutMs: 2_000,
  cacheTimeoutMs: 500,
};

function withTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    timer.unref?.();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Health Endpoint Monitoring pattern.
 *
 * - liveness  : process còn sống & event loop còn chạy. KHÔNG chạm DB/Redis — nếu DB chết mà
 *               liveness fail thì orchestrator sẽ restart hàng loạt app vô ích.
 * - readiness : có nên nhận traffic không. Bắt buộc PostgreSQL trả lời `SELECT 1`.
 *               Redis là phụ thuộc TUỲ CHỌN (có fallback về DB) nên chỉ báo "degraded",
 *               không làm readiness thất bại. Khi app đang shutdown → 503 để LB rút traffic trước.
 */
export class HealthService {
  private shuttingDown = false;
  private readonly startedAt: number;
  private readonly options: HealthServiceOptions;

  constructor(
    private readonly database: DatabasePing,
    private readonly cache: CachePing | null,
    private readonly cacheBreaker: Pick<CircuitBreaker, "state"> | null,
    options: Partial<HealthServiceOptions> = {},
    private readonly now: () => number = Date.now,
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.startedAt = now();
  }

  markShuttingDown(): void {
    this.shuttingDown = true;
  }

  live(): LivenessReport {
    return {
      status: "ok",
      uptimeSeconds: Math.floor((this.now() - this.startedAt) / 1000),
    };
  }

  async ready(): Promise<ReadinessReport> {
    if (this.shuttingDown) {
      throw new ServiceUnavailableError([
        { field: "app", reason: "shutting_down" },
      ]);
    }

    const [database, cache] = await Promise.all([
      this.checkDatabase(),
      this.checkCache(),
    ]);

    if (database === null) {
      throw new ServiceUnavailableError([
        { field: "database", reason: "unreachable" },
      ]);
    }

    return {
      status: cache.status === "down" ? "degraded" : "ok",
      checks: { database, cache },
    };
  }

  private async checkDatabase(): Promise<ReadinessReport["checks"]["database"] | null> {
    const start = this.now();
    try {
      await withTimeout(this.database.ping(), this.options.databaseTimeoutMs, "database ping");
      return { status: "up", latencyMs: this.now() - start };
    } catch {
      return null;
    }
  }

  private async checkCache(): Promise<ReadinessReport["checks"]["cache"]> {
    if (this.cache === null) return { status: "disabled" };
    const circuit = this.cacheBreaker?.state;
    const start = this.now();
    try {
      await withTimeout(this.cache.ping(), this.options.cacheTimeoutMs, "cache ping");
      return {
        status: "up",
        latencyMs: this.now() - start,
        ...(circuit === undefined ? {} : { circuit }),
      };
    } catch {
      return { status: "down", ...(circuit === undefined ? {} : { circuit }) };
    }
  }
}
