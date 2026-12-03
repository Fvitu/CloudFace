export interface Semaphore {
  acquire: () => Promise<() => void>;
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  activeCount: () => number;
  pendingCount: () => number;
}

/**
 * Bounded async semaphore to cap concurrent memory-heavy operations
 * (blob uploads, downloads, and upstream HF fan-out) on low-RAM hosts.
 */
export function createSemaphore(maxConcurrency: number): Semaphore {
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new Error("maxConcurrency debe ser un entero positivo.");
  }

  let active = 0;
  const waiters: Array<() => void> = [];

  const release = () => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) {
      active += 1;
      next();
    }
  };

  const acquire = async (): Promise<() => void> => {
    if (active < maxConcurrency) {
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        release();
      };
    }

    await new Promise<void>((resolve) => {
      waiters.push(resolve);
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
    };
  };

  const run = async <T>(fn: () => Promise<T>): Promise<T> => {
    const done = await acquire();
    try {
      return await fn();
    } finally {
      done();
    }
  };

  return {
    acquire,
    run,
    activeCount: () => active,
    pendingCount: () => waiters.length,
  };
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      try {
        const value = await fn(items[idx], idx);
        results[idx] = { status: "fulfilled", value };
      } catch (reason) {
        results[idx] = { status: "rejected", reason };
      }
    }
  });

  await Promise.all(workers);
  return results;
}

export const uploadSemaphore = createSemaphore(2);
export const downloadSemaphore = createSemaphore(4);
