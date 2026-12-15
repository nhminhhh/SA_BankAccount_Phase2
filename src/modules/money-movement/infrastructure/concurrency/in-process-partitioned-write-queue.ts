import { ServiceBusyError } from '../../domain/errors';
import { WriteQueuePort } from '../../application/ports/write-queue.port';

export interface PartitionedWriteQueueOptions {
  enabled?: boolean;
  maxDepthPerAccount?: number;
  acquireTimeoutMs?: number;
}

interface LaneState {
  tail: Promise<void>;
  depth: number;
}

export class InProcessPartitionedWriteQueue implements WriteQueuePort {
  private readonly enabled: boolean;
  private readonly maxDepthPerAccount: number;
  private readonly acquireTimeoutMs: number;
  private readonly lanes = new Map<string, LaneState>();

  constructor(options: PartitionedWriteQueueOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.maxDepthPerAccount = options.maxDepthPerAccount ?? 200;
    this.acquireTimeoutMs = options.acquireTimeoutMs ?? 15_000;
  }

  getActiveLaneCount(): number {
    return this.lanes.size;
  }

  getLaneDepth(key: string): number {
    return this.lanes.get(key)?.depth ?? 0;
  }

  async enqueue<T>(
    partitionKeys: readonly string[],
    task: () => Promise<T>,
  ): Promise<T> {
    const keys = [...new Set(partitionKeys)].sort();

    if (!this.enabled || keys.length === 0) {
      return task();
    }

    for (const key of keys) {
      if ((this.lanes.get(key)?.depth ?? 0) >= this.maxDepthPerAccount) {
        throw new ServiceBusyError('Account write queue is full; please retry');
      }
    }

    const deadline = Date.now() + this.acquireTimeoutMs;
    const releases: Array<() => void> = [];

    try {
      for (const key of keys) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          throw new ServiceBusyError('Timed out waiting in account write queue');
        }
        const release = await this.acquireLane(key, remainingMs);
        releases.push(release);
      }

      return await task();
    } finally {
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]();
      }
    }
  }

  private acquireLane(key: string, timeoutMs: number): Promise<() => void> {
    const lane: LaneState = this.lanes.get(key) ?? {
      tail: Promise.resolve(),
      depth: 0,
    };

    if (lane.depth >= this.maxDepthPerAccount) {
      return Promise.reject(
        new ServiceBusyError('Account write queue is full; please retry'),
      );
    }

    let releaseNext!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });

    const previous = lane.tail;
    lane.tail = current;
    lane.depth += 1;
    this.lanes.set(key, lane);

    let released = false;
    const release = () => {
      if (released) return;
      released = true;

      lane.depth -= 1;
      if (lane.depth === 0 && lane.tail === current) {
        this.lanes.delete(key);
      }
      releaseNext();
    };

    return new Promise<() => void>((resolve, reject) => {
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // Baton passing: wait until predecessor settles before advancing tail to next waiter
        void previous.then(release);
        reject(new ServiceBusyError('Timed out waiting in account write queue'));
      }, timeoutMs);
      timer.unref?.();

      void previous.then(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(release);
      });
    });
  }
}
