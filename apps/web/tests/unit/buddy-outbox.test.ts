/** Buddy Chat: a message is sent once in effect, in the order written, through lost connections; refusals stop that message only. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOutbox, type OutboxItem } from "../../src/lib/buddy/outbox";

const lost = () => new Error("Network Error");
const refused = (status: number, details?: object) => Object.assign(new Error("refused"), { response: { status, data: { message: "No.", details } } });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function make(send: (item: OutboxItem) => Promise<string>) {
  const sent: string[] = [];
  const outbox = createOutbox<string>({ send, sent: (item) => sent.push(item.html), changed: () => {} });
  return { outbox, sent };
}

describe("sending", () => {
  it("retries with the same clientId, and keeps the order", async () => {
    const seen: { id: string; html: string }[] = [];
    let fail = 2;
    const { outbox, sent } = make(async (item) => {
      seen.push({ id: item.clientId, html: item.html });
      if (fail-- > 0) throw lost();
      return "ok";
    });
    outbox.add({ chatId: 1, html: "first" });
    outbox.add({ chatId: 1, html: "second" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual(["first", "second"]);
    const first = seen.filter((s) => s.html === "first");
    expect(first).toHaveLength(3);
    expect(new Set(first.map((s) => s.id)).size).toBe(1);
    expect(outbox.items()).toEqual([]);
  });

  it("waits as long as the server says", async () => {
    const send = vi.fn().mockRejectedValueOnce(refused(429, { retryAfterSeconds: 30 })).mockResolvedValue("ok");
    const { outbox } = make(send);
    outbox.add({ chatId: 1, html: "x" });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("tries at once when the connection comes back", async () => {
    const send = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValue("ok");
    const { outbox } = make(send);
    outbox.add({ chatId: 1, html: "x" });
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.items()[0].state).toBe("waiting");
    outbox.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("marks a refused message as failed, goes on with the next, and can retry or discard it", async () => {
    const send = vi.fn().mockRejectedValueOnce(refused(403)).mockResolvedValue("ok");
    const { outbox, sent } = make(send);
    const first = outbox.add({ chatId: 1, html: "no" });
    outbox.add({ chatId: 1, html: "yes" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["yes"]);
    expect(outbox.items()).toMatchObject([{ state: "failed", problem: "No." }]);
    outbox.retry(first.clientId);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["yes", "no"]);
  });

  it("drops a message that reached the server by another road", async () => {
    const { outbox } = make(() => Promise.reject(lost()));
    const item = outbox.add({ chatId: 1, html: "x" });
    await vi.advanceTimersByTimeAsync(0);
    outbox.arrived([item.clientId]);
    expect(outbox.items()).toEqual([]);
  });

  it("forgets everything when cleared, answers on the way included", async () => {
    let answer: (v: string) => void = () => {};
    const { outbox, sent } = make(() => new Promise((resolve) => (answer = resolve)));
    outbox.add({ chatId: 1, html: "x" });
    outbox.clear();
    answer("late");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toEqual([]);
    expect(outbox.items()).toEqual([]);
  });
});
