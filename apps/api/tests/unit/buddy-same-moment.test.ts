/** services/buddy/shared-read.ts, sameMoment and gathered: one read for the questions of one moment, and nothing kept after it. */
import { describe, expect, it, vi } from "vitest";
import { gathered, sameMoment } from "../../src/services/buddy/shared-read.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("the same question in one moment", () => {
  it("is one read, that begins after the last one asked", async () => {
    const order: string[] = [];
    const read = vi.fn(async () => order.push("read"));
    const answers = [sameMoment("org-1 a", read)];
    order.push("second asks");
    answers.push(sameMoment("org-1 a", read));
    await Promise.all(answers);
    expect(read).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["second asks", "read"]);
  });
  it("is read again by whoever asks while that read is on its way: they may have come after a change", async () => {
    let state = "member";
    const read = vi.fn(async () => {
      const seen = state;
      await tick();
      return seen;
    });
    const first = sameMoment("org-1 a", read);
    await Promise.resolve();
    await new Promise((resolve) => process.nextTick(resolve));
    state = "taken out";
    expect(await sameMoment("org-1 a", read)).toBe("taken out");
    expect(await first).toBe("member");
  });
  it("is not the same question in another workspace", async () => {
    const answers = await Promise.all(["org-1", "org-2"].map((org) => sameMoment(`${org} a`, async () => org)));
    expect(answers).toEqual(["org-1", "org-2"]);
  });
  it("that fails is asked again the next time", async () => {
    await expect(sameMoment("org-1 a", () => Promise.reject(new Error("away")))).rejects.toThrow("away");
    expect(await sameMoment("org-1 a", async () => "back")).toBe("back");
  });
});

describe("questions of one kind from many people", () => {
  const setUp = (most = 3) => {
    const readAll = vi.fn(async (questions: readonly string[]) => questions.map((q) => `answer to ${q}`));
    return { readAll, ask: gathered(most, readAll) };
  };
  it("are one query, and each gets the answer to their own", async () => {
    const { readAll, ask } = setUp();
    expect(await Promise.all([ask("org-1", "ana"), ask("org-1", "ben"), ask("org-1", "ana")])).toEqual(["answer to ana", "answer to ben", "answer to ana"]);
    expect(readAll.mock.calls).toEqual([[["ana", "ben", "ana"]]]);
  });
  it("never go together with those of another workspace", async () => {
    const { readAll, ask } = setUp();
    await Promise.all([ask("org-1", "ana"), ask("org-2", "zed"), ask("org-1", "ben")]);
    expect(readAll.mock.calls).toEqual([[["ana", "ben"]], [["zed"]]]);
  });
  it("are at most so many in one query", async () => {
    const { readAll, ask } = setUp();
    expect(await Promise.all(["a", "b", "c", "d"].map((q) => ask("org-1", q)))).toEqual(["a", "b", "c", "d"].map((q) => `answer to ${q}`));
    expect(readAll.mock.calls.map(([q]) => q.length)).toEqual([3, 1]);
  });
  it("are at most so much in one query, when they are not equally large, and a larger one goes alone", async () => {
    const readAll = vi.fn(async (questions: readonly number[]) => questions);
    const ask = gathered(5, readAll, { of: (n: number) => n, most: 10 });
    const sizes = [4, 6, 1, 25, 3, 1, 1, 1, 1, 1];
    expect(await Promise.all(sizes.map((n) => ask("org-1", n)))).toEqual(sizes);
    expect(readAll.mock.calls.map(([q]) => q)).toEqual([[4, 6], [1], [25], [3, 1, 1, 1, 1], [1]]);
  });
  it("are not kept: the next one asks again, also after a failure", async () => {
    const { readAll, ask } = setUp();
    readAll.mockRejectedValueOnce(new Error("away"));
    const both = await Promise.allSettled([ask("org-1", "ana"), ask("org-1", "ben")]);
    expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(await ask("org-1", "ana")).toBe("answer to ana");
    await ask("org-1", "ana");
    expect(readAll).toHaveBeenCalledTimes(3);
  });
});
