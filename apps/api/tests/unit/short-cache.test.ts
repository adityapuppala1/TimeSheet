/** utils/short-cache.ts: what is kept for a few seconds, for how long, and what never is. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEPT_MS, MOST, ShortCache, UNSURE_MS } from "../../src/utils/short-cache.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** An answer that comes when it is told to. */
function later<T>() {
  let answer!: (value: T) => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  return { promise, answer, fail };
}

describe("what is kept", () => {
  it("is read once for everybody who asks within five seconds, and again after them", async () => {
    const cache = new ShortCache<number>();
    const read = vi.fn(async () => read.mock.calls.length);
    expect(await Promise.all([cache.get("a", read), cache.get("a", read)])).toEqual([1, 1]);
    vi.advanceTimersByTime(KEPT_MS - 1);
    expect(await cache.get("a", read)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await cache.get("a", read)).toBe(2);
  });
  it("is as old as the beginning of its read, however long that took", async () => {
    const cache = new ShortCache<string>();
    const slow = later<string>();
    const first = cache.get("a", () => slow.promise);
    vi.advanceTimersByTime(KEPT_MS);
    slow.answer("old");
    expect(await first).toBe("old");
    expect(await cache.get("a", async () => "new")).toBe("new");
  });
  it("is only for its own key", async () => {
    const cache = new ShortCache<string>();
    expect(await cache.get("one:role", async () => "one")).toBe("one");
    expect(await cache.get("two:role", async () => "two")).toBe("two");
    expect(await cache.get("one:role", async () => "never read")).toBe("one");
  });
  it("is never more than a fixed number, and the oldest goes", async () => {
    const cache = new ShortCache<number>();
    for (let i = 0; i <= MOST + 20; i++) await cache.get(`k${i}`, async () => i);
    expect(cache.size).toBe(MOST);
    expect(await cache.get("k0", async () => -1)).toBe(-1);
    expect(await cache.get(`k${MOST + 20}`, async () => -1)).toBe(MOST + 20);
  });
});

describe("a change on this server", () => {
  it("counts at once, and nothing is kept until its transaction must be over", async () => {
    const cache = new ShortCache<string>();
    await cache.get("a", async () => "open");
    cache.clear();
    // The write is not committed yet, so the database still gives the old answer.
    expect(await cache.get("a", async () => "open")).toBe("open");
    expect(await cache.get("a", async () => "locked")).toBe("locked");
    vi.advanceTimersByTime(UNSURE_MS);
    await cache.get("a", async () => "locked");
    expect(await cache.get("a", async () => "never read")).toBe("locked");
  });
  it("counts for those who were already waiting for somebody else's read", async () => {
    const cache = new ShortCache<string>();
    const slow = later<string>();
    const first = cache.get("a", () => slow.promise);
    const second = cache.get("a", async () => "locked");
    cache.clear();
    slow.answer("open");
    expect(await second).toBe("locked");
    await first;
  });
});

describe("forget: one answer was changed, and the change is committed", () => {
  it("only that one is read again, and it is kept again at once", async () => {
    const cache = new ShortCache<string>();
    await cache.get("a", async () => "old");
    await cache.get("b", async () => "other");
    cache.forget("a");
    expect(await cache.get("a", async () => "new")).toBe("new");
    expect(await cache.get("a", async () => "never read")).toBe("new");
    expect(await cache.get("b", async () => "never read")).toBe("other");
  });
  it("a read that began before can't put the old answer back, whether somebody asked meanwhile or not", async () => {
    for (const askedMeanwhile of [true, false]) {
      const cache = new ShortCache<string>();
      const slow = later<string>();
      const first = cache.get("a", () => slow.promise);
      cache.forget("a");
      if (askedMeanwhile) expect(await cache.get("a", async () => "new")).toBe("new");
      slow.answer("old");
      await first;
      expect(await cache.get("a", async () => "new")).toBe("new");
    }
  });
  it("counts for those who were already waiting for the old read, and an old read that fails takes nothing away", async () => {
    const cache = new ShortCache<string>();
    const slow = later<string>();
    const first = cache.get("a", () => slow.promise);
    const second = cache.get("a", async () => "new");
    cache.forget("a");
    expect(await cache.get("a", async () => "newer")).toBe("newer");
    slow.fail(new Error("away"));
    await expect(first).rejects.toThrow("away");
    expect(await second).toBe("new");
    expect(await cache.get("a", async () => "never read")).toBe("newer");
  });
});

it("a cache can keep its answers for longer", async () => {
  const cache = new ShortCache<string>(30_000);
  await cache.get("a", async () => "first");
  vi.advanceTimersByTime(29_999);
  expect(await cache.get("a", async () => "second")).toBe("first");
  vi.advanceTimersByTime(1);
  expect(await cache.get("a", async () => "second")).toBe("second");
});

describe("a read that fails", () => {
  it("is told to the one who asked, and the next one asks again", async () => {
    const cache = new ShortCache<string>();
    await expect(cache.get("a", () => Promise.reject(new Error("away")))).rejects.toThrow("away");
    expect(cache.size).toBe(0);
    expect(await cache.get("a", async () => "back")).toBe("back");
  });
  it("is not shared: whoever waited for it asks for themselves", async () => {
    const cache = new ShortCache<string>();
    const slow = later<string>();
    const first = cache.get("a", () => slow.promise);
    const second = cache.get("a", async () => "own answer");
    slow.fail(new Error("refused for the first one"));
    await expect(first).rejects.toThrow("refused");
    expect(await second).toBe("own answer");
  });
});
