// @vitest-environment jsdom
/** Buddy Chat's live connection: split chunks, each way it ends, silence, and one connection for several tabs. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuddyLiveEvent } from "@timesheet/shared";
import { createSseParser, runStream, type LiveState, type StreamDeps } from "../../src/lib/buddy/stream";
import { shareStream } from "../../src/lib/buddy/share";

const encoder = new TextEncoder();
const data = (event: object) => `data: ${JSON.stringify(event)}\n\n`;
const ready = data({ kind: "ready", streamId: "s1", presence: true });
const bye = (reason: string) => data({ kind: "bye", reason });
function answer(chunks: string[], end = true) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        if (end) controller.close();
      }
    })
  );
}

/** Each call of `open` takes the next answer; after the last, the connection just stays open. */
function harness(answers: (() => Response)[], patch: Partial<StreamDeps> = {}) {
  const states: LiveState[] = [];
  const events: BuddyLiveEvent[] = [];
  const opened: { again: boolean; at: number }[] = [];
  const stop = new AbortController();
  const deps: StreamDeps = {
    open: async (again) => {
      opened.push({ again, at: Date.now() });
      return (answers.shift() ?? (() => answer([ready], false)))();
    },
    renew: vi.fn(async () => undefined),
    stillAllowed: vi.fn(async () => true),
    event: (e) => events.push(e),
    state: (s) => states.push(s),
    used: vi.fn(() => new Promise<void>(() => {})),
    random: () => 0,
    ...patch
  };
  const run = runStream(deps, stop.signal);
  return { deps, states, events, opened, stop, run };
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("reading events", () => {
  it("puts split chunks together and ignores heartbeats", () => {
    const got: BuddyLiveEvent[] = [];
    const read = createSseParser((e) => got.push(e));
    const all = `: hb\n\n${data({ kind: "message", chatId: 4, seq: 9 })}${data({ kind: "chat", chatId: 4 })}`;
    for (const char of all) read(char);
    expect(got).toEqual([{ kind: "message", chatId: 4, seq: 9 }, { kind: "chat", chatId: 4 }]);
  });
});

describe("when the connection ends", () => {
  it("TOKEN: signs in again and opens at once, as a reconnect", async () => {
    const h = harness([() => answer([ready, bye("TOKEN")])]);
    await tick();
    expect(h.deps.renew).toHaveBeenCalledTimes(1);
    expect(h.opened.map((o) => o.again)).toEqual([false, true]);
    h.stop.abort();
  });

  it("REFUSED: asks whether Buddy Chat is still allowed, and stops when not", async () => {
    const h = harness([() => answer([ready, bye("REFUSED")])], { stillAllowed: async () => false });
    await tick(60_000);
    expect(h.states.at(-1)).toBe("off");
    expect(h.opened).toHaveLength(1);
  });

  it("REPLACED: waits until this window is used again", async () => {
    let use: () => void = () => {};
    const h = harness([() => answer([ready, bye("REPLACED")])], { used: () => new Promise<void>((resolve) => (use = resolve)) });
    await tick(120_000);
    expect(h.states.at(-1)).toBe("paused");
    expect(h.opened).toHaveLength(1);
    use();
    await tick();
    expect(h.opened).toHaveLength(2);
    h.stop.abort();
  });

  it("SERVER: comes back after a few seconds", async () => {
    const h = harness([() => answer([ready, bye("SERVER")])]);
    await tick(1500);
    expect(h.opened).toHaveLength(1);
    await tick(1000);
    expect(h.opened).toHaveLength(2);
    h.stop.abort();
  });

  it("503 with Retry-After: says reconnecting and waits that long", async () => {
    const h = harness([() => new Response("{}", { status: 503, headers: { "Retry-After": "60" } })]);
    await tick(59_000);
    expect(h.opened).toHaveLength(1);
    expect(h.states.at(-1)).toBe("reconnecting");
    await tick(3000);
    expect(h.opened).toHaveLength(2);
    h.stop.abort();
  });

  it("a lost line: longer waits each time", async () => {
    const h = harness([() => answer([]), () => answer([]), () => answer([])]);
    await tick(20_000);
    const gaps = h.opened.slice(1).map((o, i) => o.at - h.opened[i].at);
    expect(gaps.slice(0, 3)).toEqual([1000, 2000, 5000]);
    h.stop.abort();
  });

  it("401 is renewed once, not in a circle", async () => {
    const h = harness(Array.from({ length: 5 }, () => () => new Response("", { status: 401 })));
    await tick(500);
    expect(h.opened).toHaveLength(2);
    h.stop.abort();
  });

  it("two missed heartbeats count as dead", async () => {
    const h = harness([() => answer([ready], false)]);
    await tick(49_000);
    expect(h.states.at(-1)).toBe("live");
    await tick(3000);
    expect(h.opened.length).toBeGreaterThan(1);
    h.stop.abort();
  });
});

/** Web Locks and BroadcastChannel as one browser would give them to several tabs. */
function browser() {
  let tail: Promise<unknown> = Promise.resolve();
  const channels = new Set<{ onmessage: ((e: { data: unknown }) => void) | null }>();
  return {
    locks: {
      request: (_name: string, _options: unknown, callback: () => Promise<void>) => {
        tail = tail.then(callback).catch(() => undefined);
        return tail;
      }
    },
    channel: () => {
      const one = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        postMessage: (value: unknown) => {
          for (const other of channels) if (other !== one) queueMicrotask(() => other.onmessage?.({ data: value }));
        },
        close: () => void channels.delete(one)
      };
      channels.add(one);
      return one;
    }
  };
}

describe("one connection for the tabs", () => {
  const tab = (b: ReturnType<typeof browser>, id: string) => {
    const got: BuddyLiveEvent[] = [];
    const views: unknown[] = [];
    let emit: { event: (e: BuddyLiveEvent) => void; state: (s: LiveState) => void } | null = null;
    const shared = shareStream({
      key: "buddy:u1",
      tabId: id,
      locks: b.locks,
      channel: b.channel,
      run: (signal, e) => {
        emit = e;
        return new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      },
      event: (e) => got.push(e),
      state: () => {},
      sendView: (_id, view) => views.push(view)
    });
    return { shared, got, views, emit: () => emit };
  };

  it("passes events to the others, sends what all of them show, and hands over when the holder closes", async () => {
    const b = browser();
    const one = tab(b, "a");
    await tick();
    const two = tab(b, "b");
    await tick();
    expect(one.shared.holds()).toBe(true);
    expect(two.shared.holds()).toBe(false);

    one.emit()!.event({ kind: "ready", streamId: "s1", presence: true });
    two.shared.setView({ chatIds: [7], userIds: [] });
    one.shared.setView({ chatIds: [3], userIds: ["u9"] });
    await tick();
    expect(two.got.map((e) => e.kind)).toContain("ready");
    expect(one.views.at(-1)).toEqual({ chatIds: [3, 7], userIds: ["u9"] });

    one.shared.stop();
    await tick();
    expect(two.shared.holds()).toBe(true);
    two.shared.stop();
  });

  const quiet = () => vi.advanceTimersByTimeAsync(0);

  it("tells a tab that joins later that the connection is ready and who is online, and nobody else a second time", async () => {
    const b = browser();
    const one = tab(b, "a");
    await quiet();
    one.emit()!.event({ kind: "ready", streamId: "s1", presence: true });
    one.emit()!.event({ kind: "online", userIds: ["u2"] } as unknown as BuddyLiveEvent);
    const two = tab(b, "b");
    await quiet();
    expect(two.got.map((e) => e.kind)).toEqual(["ready", "online"]);
    const three = tab(b, "c");
    await quiet();
    expect(three.got.map((e) => e.kind)).toEqual(["ready", "online"]);
    expect(two.got).toHaveLength(2);
    for (const t of [one, two, three]) t.shared.stop();
  });

  it("forgets what a closing tab showed, and hears of it again when the page comes back from the cache", async () => {
    const b = browser();
    const one = tab(b, "a");
    await quiet();
    one.emit()!.event({ kind: "ready", streamId: "s1", presence: true });
    const two = tab(b, "b");
    two.shared.setView({ chatIds: [7], userIds: [] });
    await quiet();
    expect(one.views.at(-1)).toMatchObject({ chatIds: [7] });
    window.dispatchEvent(new Event("pagehide"));
    await quiet();
    expect(one.views.at(-1)).toMatchObject({ chatIds: [] });
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await quiet();
    expect(one.views.at(-1)).toMatchObject({ chatIds: [7] });
    for (const t of [one, two]) t.shared.stop();
  });

  it("forgets a tab that has said nothing for a while", async () => {
    const b = browser();
    const one = tab(b, "a");
    await vi.advanceTimersByTimeAsync(0);
    one.emit()!.event({ kind: "ready", streamId: "s1", presence: true });
    // A tab that died: it says what it shows once and is not heard of again.
    b.channel().postMessage({ t: "view", tab: "dead", view: { chatIds: [9], userIds: [] } });
    const alive = tab(b, "b");
    alive.shared.setView({ chatIds: [7], userIds: [] });
    await vi.advanceTimersByTimeAsync(10);
    expect(one.views.at(-1)).toMatchObject({ chatIds: [9, 7] });
    await vi.advanceTimersByTimeAsync(200_000);
    expect(one.views.at(-1)).toMatchObject({ chatIds: [7] });
    for (const t of [one, alive]) t.shared.stop();
  });

  it("without Web Locks each tab has its own", () => {
    const runs = vi.fn(async () => {});
    shareStream({ key: "k", tabId: "a", run: runs, event: () => {}, state: () => {}, sendView: () => {} }).stop();
    shareStream({ key: "k", tabId: "b", run: runs, event: () => {}, state: () => {}, sendView: () => {} }).stop();
    expect(runs).toHaveBeenCalledTimes(2);
  });
});
