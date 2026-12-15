import { ServiceBusyError } from '@src/modules/money-movement/domain/errors';
import { InProcessPartitionedWriteQueue } from '@src/modules/money-movement/infrastructure/concurrency/in-process-partitioned-write-queue';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('InProcessPartitionedWriteQueue', () => {
  it('tuần tự hóa các task cùng account theo đúng thứ tự FIFO (maxInFlight = 1)', async () => {
    const queue = new InProcessPartitionedWriteQueue();
    const order: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const gate1 = deferred();
    const t1 = queue.enqueue(['acc-1'], async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push('start-1');
      await gate1.promise;
      order.push('end-1');
      inFlight -= 1;
      return 1;
    });

    const t2 = queue.enqueue(['acc-1'], async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push('start-2');
      order.push('end-2');
      inFlight -= 1;
      return 2;
    });

    const t3 = queue.enqueue(['acc-1'], async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push('start-3');
      order.push('end-3');
      inFlight -= 1;
      return 3;
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(order).toEqual(['start-1']);
    expect(queue.getLaneDepth('acc-1')).toBe(3);

    gate1.resolve();
    await expect(Promise.all([t1, t2, t3])).resolves.toEqual([1, 2, 3]);
    expect(maxInFlight).toBe(1);
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
    expect(queue.getActiveLaneCount()).toBe(0);
  });

  it('cho phép các tài khoản khác nhau chạy song song (maxInFlight = 2)', async () => {
    const queue = new InProcessPartitionedWriteQueue();
    const gateA = deferred();
    const gateB = deferred();
    let inFlight = 0;
    let maxInFlight = 0;

    const taskA = queue.enqueue(['acc-A'], async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gateA.promise;
      inFlight -= 1;
    });

    const taskB = queue.enqueue(['acc-B'], async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gateB.promise;
      inFlight -= 1;
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(inFlight).toBe(2);

    gateA.resolve();
    gateB.resolve();
    await Promise.all([taskA, taskB]);
    expect(maxInFlight).toBe(2);
    expect(queue.getActiveLaneCount()).toBe(0);
  });

  it('tránh deadlock cho cặp khóa ngược chiều [A, B] và [B, A], đồng thời khử trùng lặp [A, A]', async () => {
    const queue = new InProcessPartitionedWriteQueue();
    const results = await Promise.all([
      queue.enqueue(['B', 'A'], async () => 'ab'),
      queue.enqueue(['A', 'B'], async () => 'ba'),
      queue.enqueue(['A', 'A'], async () => 'aa'),
    ]);

    expect(results).toEqual(['ab', 'ba', 'aa']);
    expect(queue.getActiveLaneCount()).toBe(0);
  });

  it('từ chối với 503 ServiceBusyError khi hàng đợi đạt ngưỡng maxDepthPerAccount', async () => {
    const queue = new InProcessPartitionedWriteQueue({ maxDepthPerAccount: 2 });
    const gate = deferred();

    const t1 = queue.enqueue(['acc-hot'], async () => gate.promise);
    const t2 = queue.enqueue(['acc-hot'], async () => 'ok');

    await expect(
      queue.enqueue(['acc-hot'], async () => 'overflow'),
    ).rejects.toMatchObject({
      errorCode: 'SERVICE_UNAVAILABLE',
      httpStatus: 503,
    });
    await expect(
      queue.enqueue(['acc-hot'], async () => 'overflow'),
    ).rejects.toThrow(ServiceBusyError);

    gate.resolve();
    await Promise.all([t1, t2]);
    expect(queue.getActiveLaneCount()).toBe(0);
  });

  it('khi task #2 timeout, task #3 vẫn không được chạy trước khi task #1 kết thúc (baton passing)', async () => {
    const queue = new InProcessPartitionedWriteQueue({ acquireTimeoutMs: 25 });
    const gate1 = deferred();
    const events: string[] = [];

    const t1 = queue.enqueue(['acc-1'], async () => {
      events.push('t1-start');
      await gate1.promise;
      events.push('t1-end');
      return 't1';
    });

    const t2 = queue.enqueue(['acc-1'], async () => {
      events.push('t2-should-never-run');
      return 't2';
    });

    // Wait for t2 to time out while t1 is still running
    await expect(t2).rejects.toThrow(ServiceBusyError);
    expect(events).toEqual(['t1-start']);

    // Now enqueue t3 with a longer queue timeout by updating test with dedicated queue or resolving t1 promptly
    const t3 = queue.enqueue(['acc-1'], async () => {
      events.push('t3-start');
      return 't3';
    });

    // While t1 has NOT resolved, t3 MUST NOT have started!
    await new Promise((r) => setTimeout(r, 5));
    expect(events).toEqual(['t1-start']);

    gate1.resolve();
    await expect(t1).resolves.toBe('t1');
    await expect(t3).resolves.toBe('t3');
    expect(events).toEqual(['t1-start', 't1-end', 't3-start']);
    expect(queue.getActiveLaneCount()).toBe(0);
  });

  it('nhả lane đã giữ trước đó nếu acquire lane thứ hai thất bại/timeout', async () => {
    const queue = new InProcessPartitionedWriteQueue({ acquireTimeoutMs: 30 });
    const gateB = deferred();

    const holdB = queue.enqueue(['B'], async () => gateB.promise);
    const transferAB = queue.enqueue(['B', 'A'], async () => 'never');

    await expect(transferAB).rejects.toThrow(ServiceBusyError);

    // Lane A must have been released even though B timed out
    await expect(queue.enqueue(['A'], async () => 'a-free')).resolves.toBe('a-free');

    gateB.resolve();
    await holdB;
    expect(queue.getActiveLaneCount()).toBe(0);
  });

  it('bỏ qua hàng đợi khi enabled = false và dọn lane ngay cả khi task ném lỗi', async () => {
    const disabledQueue = new InProcessPartitionedWriteQueue({ enabled: false });
    let inFlight = 0;
    let maxInFlight = 0;
    const gate = deferred();

    const p1 = disabledQueue.enqueue(['acc-1'], async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gate.promise;
      inFlight -= 1;
    });
    const p2 = disabledQueue.enqueue(['acc-1'], async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      inFlight -= 1;
    });
    gate.resolve();
    await Promise.all([p1, p2]);
    expect(maxInFlight).toBe(2);

    const enabledQueue = new InProcessPartitionedWriteQueue();
    await expect(
      enabledQueue.enqueue(['acc-err'], async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(enabledQueue.getActiveLaneCount()).toBe(0);
  });
});
