import { describe, expect, it } from "vitest";
import { createSemaphore, mapWithConcurrency } from "./concurrency";

describe("createSemaphore", () => {
  it("caps active concurrent tasks at maxConcurrency", async () => {
    const sem = createSemaphore(2);
    let inFlight = 0;
    let peak = 0;

    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        sem.run(async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 10 + (i % 2) * 5));
          inFlight -= 1;
          return i;
        })
      )
    );

    expect(peak).toBeLessThanOrEqual(2);
    expect(sem.activeCount()).toBe(0);
    expect(sem.pendingCount()).toBe(0);
  });
});

describe("mapWithConcurrency", () => {
  it("runs all items and preserves order with bounded concurrency", async () => {
    let active = 0;
    let maxActive = 0;
    const results = await mapWithConcurrency([10, 20, 30, 40, 50], 2, async (n) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      if (n === 30) throw new Error("boom");
      return n * 2;
    });

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(results[0]).toEqual({ status: "fulfilled", value: 20 });
    expect(results[2].status).toBe("rejected");
    expect(results[4]).toEqual({ status: "fulfilled", value: 100 });
  });
});
