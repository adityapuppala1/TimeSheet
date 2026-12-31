/** The bottom bar comes back only after the tap that ended the typing is over. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchTyping } from "../../src/lib/phone-typing";

function page() {
  const target = new EventTarget();
  const doc = Object.assign(target, { activeElement: null as null | { matches: () => boolean } });
  const states: boolean[] = [];
  watchTyping(doc as unknown as Document, (typing) => states.push(typing));
  const focus = (textBox: boolean) => {
    doc.activeElement = { matches: () => textBox };
    doc.dispatchEvent(new Event("focusin"));
  };
  return { focus, fire: (type: string) => doc.dispatchEvent(new Event(type)), states };
}

describe("typing on a phone", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is seen at once", () => {
    const p = page();
    p.focus(true);
    expect(p.states).toEqual([true]);
  });

  it("does not end in the middle of a tap on a button", () => {
    const p = page();
    p.focus(true);
    p.focus(false);
    expect(p.states).toEqual([true]);
    vi.advanceTimersByTime(60);
    expect(p.states).toEqual([true, false]);
  });

  it("does not end while the button is held down", () => {
    const p = page();
    p.focus(true);
    p.fire("pointerdown");
    p.focus(false);
    vi.advanceTimersByTime(500);
    expect(p.states).toEqual([true]);
    p.fire("pointerup");
    vi.advanceTimersByTime(60);
    expect(p.states).toEqual([true, false]);
  });
});
