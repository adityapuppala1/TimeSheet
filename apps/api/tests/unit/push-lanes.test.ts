/** The waiting lines of pushes (services/push/lanes.ts): turns, rests and the limit. What goes through them: tests/integration/push. */
import { describe, expect, it, vi } from "vitest";
import { Lane } from "../../src/services/push/lanes.js";

const soon = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
/** Work that is noted when it starts, and ends when the test says so. */
function held() {
  const started: string[] = [];
  const ends: (() => void)[] = [];
  const work = (name: string) => () => {
    started.push(name);
    return new Promise<void>((resolve) => ends.push(resolve));
  };
  const finish = async (n: number) => {
    for (const end of ends.splice(0, n)) end();
    await soon();
  };
  return { started, work, finish };
}

describe("workspaces in one line", () => {
  it("one with much to send never has all the places", () => {
    const lane = new Lane("t", { atOnce: 4, forOne: 3, mostWaiting: 100 });
    const { started, work } = held();
    for (let i = 0; i < 10; i += 1) lane.add("big", work(`big-${i}`));
    lane.add("small", work("small-0"));
    expect(started).toEqual(["big-0", "big-1", "big-2", "small-0"]);
  });
  it("take turns, whatever each has waiting", async () => {
    const lane = new Lane("t", { atOnce: 1, forOne: 1, mostWaiting: 100 });
    const { started, work, finish } = held();
    for (let i = 0; i < 5; i += 1) lane.add("big", work(`big-${i}`));
    for (let i = 0; i < 2; i += 1) lane.add("small", work(`small-${i}`));
    for (let i = 0; i < 6; i += 1) await finish(1);
    expect(started).toEqual(["big-0", "big-1", "small-0", "big-2", "small-1", "big-3", "big-4"]);
  });
});

describe("a full line", () => {
  it("takes no more, and drops from whoever has the most in it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const lane = new Lane("t", { atOnce: 1, forOne: 1, mostWaiting: 4 });
    const { started, work, finish } = held();
    // One starts, four wait, two are too many.
    for (let i = 0; i < 7; i += 1) lane.add("big", work(`big-${i}`));
    lane.add("small", work("small-0"));
    for (let i = 0; i < 9; i += 1) await finish(1);
    expect(started.sort()).toEqual(["big-0", "big-1", "big-2", "big-3", "small-0"]);
    expect(lane.empty).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("a service that does not answer", () => {
  it("is left alone after five faults in a row, then tried by one, and goes on once that one was answered", async () => {
    const lane = new Lane("t", { atOnce: 3, forOne: 3, mostWaiting: 100 }, () => 60);
    const { started, work, finish } = held();
    for (let i = 0; i < 4; i += 1) lane.heard(false);
    lane.heard(true);
    for (let i = 0; i < 4; i += 1) lane.heard(false);
    expect(lane.rests).toBe(false);
    lane.heard(false);
    expect(lane.rests).toBe(true);
    for (let i = 0; i < 6; i += 1) lane.add("a", work(`${i}`));
    expect(started).toEqual([]);
    await vi.waitFor(() => expect(started).toEqual(["0"]));
    lane.heard(false);
    await finish(1);
    expect(started).toEqual(["0"]);
    await vi.waitFor(() => expect(started).toEqual(["0", "1"]));
    lane.heard(true);
    await finish(1);
    expect(started).toEqual(["0", "1", "2", "3", "4"]);
  });
  it("goes on with the next one after work that ended in an error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const lane = new Lane("t", { atOnce: 1, forOne: 1, mostWaiting: 10 });
    let done = false;
    lane.add("a", () => Promise.reject(new Error("x")));
    lane.add("a", async () => {
      done = true;
    });
    await vi.waitFor(() => expect(lane.empty).toBe(true));
    expect(done).toBe(true);
  });
});
