/**
 * CircuitBreaker — bảo vệ app khỏi một phụ thuộc đang lỗi (Redis, dịch vụ ngoài).
 *
 * Trạng thái:
 * - CLOSED    : gọi bình thường; đếm số lỗi LIÊN TIẾP. Đủ `failureThreshold` → OPEN.
 * - OPEN      : fail-fast ngay (không gọi phụ thuộc) trong `resetTimeoutMs`,
 *               để caller fallback (VD: đọc DB) thay vì chờ timeout từng request.
 * - HALF_OPEN : hết `resetTimeoutMs`, cho đúng MỘT lời gọi thử đi qua.
 *               Thành công → CLOSED; thất bại → OPEN lại từ đầu.
 *
 * Mỗi lời gọi còn bị giới hạn bởi `callTimeoutMs`: phụ thuộc "treo" cũng được tính là lỗi,
 * không để request của người dùng bị kéo dài theo.
 *
 * Tự viết (~100 dòng) thay vì thêm thư viện để dễ kiểm thử bằng fake timers và
 * không mang thêm dependency vào lõi hệ thống ngân hàng.
 */

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions {
  /** Tên phụ thuộc, dùng cho log/metrics. */
  readonly name: string;
  /** Số lỗi liên tiếp để chuyển CLOSED → OPEN. */
  readonly failureThreshold: number;
  /** Thời gian giữ OPEN trước khi thử lại (HALF_OPEN). */
  readonly resetTimeoutMs: number;
  /** Timeout cho mỗi lời gọi; <= 0 nghĩa là không áp timeout. */
  readonly callTimeoutMs: number;
  /** Nguồn thời gian, inject được để test. */
  readonly now?: () => number;
  /** Callback khi đổi trạng thái (log, metrics). */
  readonly onStateChange?: (state: CircuitState, previous: CircuitState) => void;
}

/** Lỗi khi breaker đang OPEN (hoặc HALF_OPEN đang có lời gọi thử) — caller nên fallback. */
export class CircuitOpenError extends Error {
  constructor(name: string) {
    super(`Circuit breaker "${name}" is open`);
    this.name = "CircuitOpenError";
  }
}

/** Lỗi khi một lời gọi vượt quá `callTimeoutMs`. */
export class CircuitTimeoutError extends Error {
  constructor(name: string, timeoutMs: number) {
    super(`Call through circuit breaker "${name}" timed out after ${timeoutMs}ms`);
    this.name = "CircuitTimeoutError";
  }
}

export class CircuitBreaker {
  private currentState: CircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt = 0;
  private probeInFlight = false;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    if (!Number.isInteger(options.failureThreshold) || options.failureThreshold < 1) {
      throw new Error("failureThreshold must be a positive integer");
    }
    if (!(options.resetTimeoutMs > 0)) {
      throw new Error("resetTimeoutMs must be positive");
    }
    this.now = options.now ?? Date.now;
  }

  get name(): string {
    return this.options.name;
  }

  /** Trạng thái hiện tại; OPEN hết hạn được báo là HALF_OPEN. */
  get state(): CircuitState {
    if (
      this.currentState === "OPEN" &&
      this.now() - this.openedAt >= this.options.resetTimeoutMs
    ) {
      return "HALF_OPEN";
    }
    return this.currentState;
  }

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    const state = this.state;

    if (state === "OPEN") {
      throw new CircuitOpenError(this.options.name);
    }

    let isProbe = false;
    if (state === "HALF_OPEN") {
      // Chỉ một lời gọi thử tại một thời điểm; các lời gọi khác vẫn fail-fast.
      if (this.probeInFlight) {
        throw new CircuitOpenError(this.options.name);
      }
      this.transition("HALF_OPEN");
      this.probeInFlight = true;
      isProbe = true;
    }

    try {
      const result = await this.withTimeout(operation);
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    } finally {
      if (isProbe) this.probeInFlight = false;
    }
  }

  private onSuccess(): void {
    this.consecutiveFailures = 0;
    if (this.currentState !== "CLOSED") {
      this.transition("CLOSED");
    }
  }

  private onFailure(): void {
    if (this.currentState === "HALF_OPEN") {
      this.open();
      return;
    }
    this.consecutiveFailures += 1;
    if (
      this.currentState === "CLOSED" &&
      this.consecutiveFailures >= this.options.failureThreshold
    ) {
      this.open();
    }
  }

  private open(): void {
    this.openedAt = this.now();
    this.consecutiveFailures = 0;
    this.transition("OPEN");
  }

  private transition(next: CircuitState): void {
    const previous = this.currentState;
    if (previous === next) return;
    this.currentState = next;
    this.options.onStateChange?.(next, previous);
  }

  private withTimeout<T>(operation: () => Promise<T>): Promise<T> {
    const timeoutMs = this.options.callTimeoutMs;
    if (!(timeoutMs > 0)) return operation();

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new CircuitTimeoutError(this.options.name, timeoutMs)),
        timeoutMs,
      );
      // Không giữ event loop sống chỉ vì timer này (graceful shutdown).
      timer.unref?.();
      operation().then(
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
}
