import {
  CircuitBreaker,
  CircuitOpenError,
  CircuitTimeoutError,
  type CircuitState,
} from '@src/common/resilience/circuit-breaker';

describe('CircuitBreaker', () => {
  let now: number;
  let transitions: Array<[CircuitState, CircuitState]>;

  function breaker(overrides: Partial<ConstructorParameters<typeof CircuitBreaker>[0]> = {}) {
    return new CircuitBreaker({
      name: 'redis',
      failureThreshold: 3,
      resetTimeoutMs: 1000,
      callTimeoutMs: 0,
      now: () => now,
      onStateChange: (to, from) => transitions.push([from, to]),
      ...overrides,
    });
  }

  const fail = () => Promise.reject(new Error('boom'));
  const succeed = () => Promise.resolve('ok');

  beforeEach(() => {
    now = 0;
    transitions = [];
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('validate options khi khởi tạo', () => {
    expect(() => breaker({ failureThreshold: 0 })).toThrow('failureThreshold');
    expect(() => breaker({ failureThreshold: 1.5 })).toThrow('failureThreshold');
    expect(() => breaker({ resetTimeoutMs: 0 })).toThrow('resetTimeoutMs');
  });

  it('CLOSED: trả kết quả và ném nguyên lỗi của operation', async () => {
    const cb = breaker();
    await expect(cb.execute(succeed)).resolves.toBe('ok');
    await expect(cb.execute(fail)).rejects.toThrow('boom');
    expect(cb.state).toBe('CLOSED');
  });

  it('mở (OPEN) sau đúng failureThreshold lỗi LIÊN TIẾP', async () => {
    const cb = breaker();
    await expect(cb.execute(fail)).rejects.toThrow('boom');
    await expect(cb.execute(fail)).rejects.toThrow('boom');
    expect(cb.state).toBe('CLOSED');
    await expect(cb.execute(fail)).rejects.toThrow('boom');
    expect(cb.state).toBe('OPEN');
    expect(transitions).toEqual([['CLOSED', 'OPEN']]);
  });

  it('một lần thành công reset bộ đếm lỗi liên tiếp', async () => {
    const cb = breaker();
    await expect(cb.execute(fail)).rejects.toThrow();
    await expect(cb.execute(fail)).rejects.toThrow();
    await cb.execute(succeed);
    await expect(cb.execute(fail)).rejects.toThrow();
    await expect(cb.execute(fail)).rejects.toThrow();
    expect(cb.state).toBe('CLOSED');
  });

  it('OPEN: fail-fast bằng CircuitOpenError, KHÔNG gọi operation', async () => {
    const cb = breaker({ failureThreshold: 1 });
    await expect(cb.execute(fail)).rejects.toThrow('boom');
    const operation = jest.fn(succeed);
    await expect(cb.execute(operation)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(operation).not.toHaveBeenCalled();
  });

  it('hết resetTimeout → HALF_OPEN; probe thành công → CLOSED', async () => {
    const cb = breaker({ failureThreshold: 1 });
    await expect(cb.execute(fail)).rejects.toThrow();
    now = 999;
    expect(cb.state).toBe('OPEN');
    now = 1000;
    expect(cb.state).toBe('HALF_OPEN');
    await expect(cb.execute(succeed)).resolves.toBe('ok');
    expect(cb.state).toBe('CLOSED');
    expect(transitions).toEqual([
      ['CLOSED', 'OPEN'],
      ['OPEN', 'HALF_OPEN'],
      ['HALF_OPEN', 'CLOSED'],
    ]);
  });

  it('HALF_OPEN: probe thất bại → OPEN lại và đếm lại resetTimeout từ đầu', async () => {
    const cb = breaker({ failureThreshold: 1 });
    await expect(cb.execute(fail)).rejects.toThrow();
    now = 1000;
    await expect(cb.execute(fail)).rejects.toThrow('boom');
    expect(cb.state).toBe('OPEN');
    now = 1999;
    expect(cb.state).toBe('OPEN');
    now = 2000;
    expect(cb.state).toBe('HALF_OPEN');
  });

  it('HALF_OPEN: chỉ MỘT probe đồng thời, các lời gọi khác fail-fast', async () => {
    const cb = breaker({ failureThreshold: 1 });
    await expect(cb.execute(fail)).rejects.toThrow();
    now = 1000;

    let release!: (value: string) => void;
    const probe = cb.execute(() => new Promise<string>((resolve) => { release = resolve; }));
    const concurrent = jest.fn(succeed);
    await expect(cb.execute(concurrent)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(concurrent).not.toHaveBeenCalled();

    release('probe-ok');
    await expect(probe).resolves.toBe('probe-ok');
    expect(cb.state).toBe('CLOSED');
    await expect(cb.execute(succeed)).resolves.toBe('ok');
  });

  it('timeout: operation treo bị tính là lỗi (CircuitTimeoutError) và góp phần mở breaker', async () => {
    jest.useFakeTimers();
    const cb = breaker({ failureThreshold: 2, callTimeoutMs: 50 });
    const hang = () => new Promise<string>(() => undefined);

    const first = cb.execute(hang);
    jest.advanceTimersByTime(50);
    await expect(first).rejects.toBeInstanceOf(CircuitTimeoutError);

    const second = cb.execute(hang);
    jest.advanceTimersByTime(50);
    await expect(second).rejects.toBeInstanceOf(CircuitTimeoutError);
    expect(cb.state).toBe('OPEN');
  });

  it('timeout không ảnh hưởng operation trả lời kịp', async () => {
    jest.useFakeTimers();
    const cb = breaker({ callTimeoutMs: 50 });
    const quick = cb.execute(
      () => new Promise<string>((resolve) => setTimeout(() => resolve('fast'), 10)),
    );
    jest.advanceTimersByTime(10);
    await expect(quick).resolves.toBe('fast');
    jest.advanceTimersByTime(100);
    expect(cb.state).toBe('CLOSED');
  });

  it('operation ném lỗi đồng bộ vẫn được tính là lỗi', async () => {
    const cb = breaker({ failureThreshold: 1, callTimeoutMs: 50 });
    await expect(
      cb.execute(() => {
        throw new Error('sync');
      }),
    ).rejects.toThrow('sync');
    expect(cb.state).toBe('OPEN');
  });
});
