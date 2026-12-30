/** The pure rules of the learning screens: order, groups, the package frame, saving answers and lesson text. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answersLeft, clockText, courseGroup, createAnswerSaver, minutesText, moveLesson, moveSection, scormNote, scormSandbox, sendAfterLeaving, takeBack, textBlocks } from "../../src/lib/hr-learning";

const order = [{ id: "s1", lessons: ["a", "b"] }, { id: "s2", lessons: ["c"] }];

describe("ordering a course", () => {
  it("moves a lesson inside its section and across the edge, and nowhere past the ends", () => {
    expect(moveLesson(order, "b", -1)).toEqual([{ id: "s1", lessons: ["b", "a"] }, order[1]]);
    expect(moveLesson(order, "b", 1)).toEqual([{ id: "s1", lessons: ["a"] }, { id: "s2", lessons: ["b", "c"] }]);
    expect(moveLesson(order, "c", -1)).toEqual([{ id: "s1", lessons: ["a", "b", "c"] }, { id: "s2", lessons: [] }]);
    expect(moveLesson(order, "a", -1)).toBeNull();
    expect(moveLesson(order, "c", 1)).toBeNull();
    expect(moveSection(order, "s2", -1)).toEqual([order[1], order[0]]);
    expect(moveSection(order, "s2", 1)).toBeNull();
  });
});

describe("words and groups", () => {
  it("tells done, in progress and to do apart", () => {
    expect(courseGroup({ completedOn: "2026-01-01", share: { done: 0, of: 2 } })).toBe("done");
    expect(courseGroup({ completedOn: null, share: { done: 1, of: 2 } })).toBe("progress");
    expect(courseGroup({ completedOn: null, share: { done: 0, of: 2 } })).toBe("due");
    expect([minutesText(45), minutesText(120), minutesText(95)]).toEqual(["45 min", "2 h", "1 h 35 min"]);
    expect([clockText(65_000), clockText(-5)]).toEqual(["1:05", "0:00"]);
  });

  it("reads the few marks of a lesson text and never HTML", () => {
    expect(textBlocks("# Safety\nRead this.\nAll of it.\n\n- one\n- two\n1. first\n<b>x</b>")).toEqual([
      { kind: "heading", text: "Safety" },
      { kind: "text", text: "Read this.\nAll of it." },
      { kind: "bullets", items: ["one", "two"] },
      { kind: "numbers", items: ["first"] },
      { kind: "text", text: "<b>x</b>" }
    ]);
  });
});

describe("messages of a package", () => {
  const frame = {} as Window;
  const url = "https://packages.example.test/p/abc/";
  const note = (patch: Partial<{ origin: string; source: unknown; data: unknown }>) =>
    scormNote({ origin: "https://packages.example.test", source: frame, data: { type: "timesphere-learning", done: true }, ...patch } as never, url, frame);

  it("is believed only from our frame at the server's address", () => {
    expect(note({})).toEqual({ done: true });
    expect(note({ data: { type: "timesphere-learning", failed: true } })).toEqual({ failed: true });
    expect(note({ origin: "https://packages.example.test.evil.test" })).toBeNull();
    expect(note({ origin: "http://packages.example.test" })).toBeNull();
    expect(note({ source: {} })).toBeNull();
    expect(note({ data: { type: "other", done: true } })).toBeNull();
    expect(scormNote({ origin: "https://packages.example.test", source: null, data: { type: "timesphere-learning" } } as never, url, null)).toBeNull();
  });
  it("gives a package no rights of the app, whatever address the server names", () => {
    const app = "https://app.example.test";
    expect(scormSandbox("https://packages.example.net/x", app)).toContain("allow-same-origin");
    expect(scormSandbox(`${app}/api/x`, app)).not.toContain("allow-same-origin");
    expect(scormSandbox("/api/x", app)).not.toContain("allow-same-origin");
    expect(scormSandbox("https://packages.example.net/x", app)).not.toMatch(/top-navigation|popups/);
  });
});

describe("saving answers", () => {
  const one = [{ questionId: "q1", optionIds: ["a"] }];
  const two = [{ questionId: "q1", optionIds: ["b"] }];

  it("sends one at a time, and the newer choice after the older one", async () => {
    let release!: () => void;
    const send = vi.fn().mockImplementationOnce(() => new Promise<void>((r) => (release = r))).mockResolvedValue(undefined);
    const states: string[] = [];
    const saver = createAnswerSaver(send, { state: (s) => states.push(s), answered: () => {} });
    const first = saver.change(one);
    saver.change(two);
    saver.flush();
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(send.mock.calls.map((c) => c[0])).toEqual([one, two]);
    expect(saver.unsaved()).toBe(false);
    expect(states.at(-1)).toBe("saved");
  });

  it("keeps an answer over a lost connection, and sends it once when it is back", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const states: string[] = [];
    const saver = createAnswerSaver(send, { state: (s) => states.push(s), answered: () => {} });
    await saver.change(one);
    expect(states.at(-1)).toBe("waiting");
    expect(saver.unsaved()).toBe(true);
    await saver.flush();
    await saver.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toBe("saved");
  });

  it("does not keep trying after a no", async () => {
    const send = vi.fn().mockRejectedValue({ response: { status: 409 } });
    const states: string[] = [];
    await createAnswerSaver(send, { state: (s) => states.push(s), answered: () => {} }).change(one);
    expect(states.at(-1)).toBe("refused");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("a quiz that was left before its answers arrived", () => {
  const chosen = [{ questionId: "q1", optionIds: ["a"] }];
  const quiet = { state: () => {}, answered: () => {} };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("sends them until they arrive, and then no more", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
    const saver = createAnswerSaver(send, quiet);
    await saver.change(chosen);
    sendAfterLeaving("left-1", saver, chosen);
    await vi.advanceTimersByTimeAsync(0);
    expect(answersLeft("left-1")).toEqual(chosen);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith(chosen);
    expect(answersLeft("left-1")).toBeNull();
  });

  it("stops at a no", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("offline")).mockRejectedValue({ response: { status: 409, data: {} } });
    const saver = createAnswerSaver(send, quiet);
    await saver.change(chosen);
    sendAfterLeaving("left-2", saver, chosen);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(answersLeft("left-2")).toBeNull();
  });

  it("is handed back to whoever returns to it, and no longer sent from behind", async () => {
    const send = vi.fn().mockRejectedValue(new Error("offline"));
    const saver = createAnswerSaver(send, quiet);
    await saver.change(chosen);
    sendAfterLeaving("left-3", saver, chosen);
    await vi.advanceTimersByTimeAsync(0);
    expect(takeBack("left-3")).toBe(saver);
    const before = send.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(before);
    expect(takeBack("left-3")).toBeNull();
    expect(saver.unsaved()).toBe(true);
  });
});
