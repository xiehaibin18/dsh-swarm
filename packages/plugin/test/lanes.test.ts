import { describe, expect, test } from "bun:test";
import { classify_tool_lane, DEFAULT_QUEUE_TIMEOUT_MS, LaneScheduler } from "../src/lanes.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("LaneScheduler", () => {
  test("classifies BSH tools into expected lanes", () => {
    expect(classify_tool_lane("structured_output")).toBeNull();
    expect(classify_tool_lane("run_code")).toBeNull();
    expect(classify_tool_lane("read")).toBe("io-light");
    expect(classify_tool_lane("read_image")).toBe("io-light");
    expect(classify_tool_lane("web_fetch")).toBe("io-light");
    expect(classify_tool_lane("grep")).toBe("search");
    expect(classify_tool_lane("glob")).toBe("search");
    expect(classify_tool_lane("web_search")).toBe("search");
    expect(classify_tool_lane("bash")).toBe("exec-heavy");
    expect(classify_tool_lane("edit")).toBe("exec-heavy");
    expect(classify_tool_lane("apply_patch")).toBe("exec-heavy");
    expect(classify_tool_lane("unknown_custom_tool")).toBe("exec-heavy");
  });

  test("caps concurrent search tools to configured limit", async () => {
    const scheduler = new LaneScheduler({ search: 2, "exec-heavy": 1 });
    let activeSearch = 0;
    let peakSearch = 0;
    let queuedObserved = 0;

    await Promise.all(
      Array.from({ length: 8 }, async (_, idx) => {
        await scheduler.run_in_lane("search", async (lease) => {
          activeSearch += 1;
          peakSearch = Math.max(peakSearch, activeSearch);
          if (lease.queuedMs > 0) queuedObserved += 1;
          await delay(20 + (idx % 3) * 5);
          activeSearch -= 1;
        });
      }),
    );

    expect(peakSearch).toBe(2);
    expect(queuedObserved).toBeGreaterThan(0);
    expect(scheduler.stats().search).toEqual({ limit: 2, active: 0, queued: 0 });
  });

  test("serializes exec-heavy calls", async () => {
    const scheduler = new LaneScheduler({ "exec-heavy": 1 });
    let active = 0;
    let peak = 0;
    const order: number[] = [];

    await Promise.all(
      [0, 1, 2, 3].map((idx) =>
        scheduler.run_in_lane("exec-heavy", async () => {
          active += 1;
          peak = Math.max(peak, active);
          order.push(idx);
          await delay(15);
          active -= 1;
        }),
      ),
    );

    expect(peak).toBe(1);
    expect(order).toEqual([0, 1, 2, 3]);
  });

  test("evicts queued waiter immediately on abort without invoking body", async () => {
    const scheduler = new LaneScheduler({ "exec-heavy": 1 });
    const blocker = Promise.withResolvers<void>();
    const first = scheduler.run_in_lane("exec-heavy", async () => {
      await blocker.promise;
    });

    const controller = new AbortController();
    let bodyRan = false;
    const second = scheduler.run_in_lane(
      "exec-heavy",
      async () => {
        bodyRan = true;
      },
      controller.signal,
    );

    expect(scheduler.stats()["exec-heavy"]).toEqual({ limit: 1, active: 1, queued: 1 });
    controller.abort("cancelled while queued");

    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect(bodyRan).toBe(false);
    expect(scheduler.stats()["exec-heavy"]).toEqual({ limit: 1, active: 1, queued: 0 });

    blocker.resolve();
    await first;
    expect(scheduler.stats()["exec-heavy"]).toEqual({ limit: 1, active: 0, queued: 0 });
  });

  test("disables queue timeout by default and rejects queued waiter only when explicitly configured", async () => {
    expect(DEFAULT_QUEUE_TIMEOUT_MS).toBe(0);

    const scheduler = new LaneScheduler({ "exec-heavy": 1 }, 35);
    const blocker = Promise.withResolvers<void>();
    const first = scheduler.run_in_lane("exec-heavy", async () => {
      await blocker.promise;
    });

    await expect(scheduler.run_in_lane("exec-heavy", async () => {})).rejects.toThrow(/queue timeout/i);

    blocker.resolve();
    await first;
  });
});
