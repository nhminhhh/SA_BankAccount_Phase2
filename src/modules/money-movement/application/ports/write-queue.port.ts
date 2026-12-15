export const WRITE_QUEUE = Symbol('WRITE_QUEUE');

export interface WriteQueuePort {
  enqueue<T>(partitionKeys: readonly string[], task: () => Promise<T>): Promise<T>;
}
