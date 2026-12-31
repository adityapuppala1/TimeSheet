/** A message goes after its time also when a finger last touched it. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster as Sonner, toast } from "sonner";
import { letGoAfterTouch } from "../../src/lib/touch-let-go";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("a touched message", () => {
  afterEach(() => void vi.useRealTimers());

  it("still goes after its time", async () => {
    vi.useFakeTimers();
    window.matchMedia ??= (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never;
    const host = document.body.appendChild(document.createElement("div"));
    const stop = letGoAfterTouch(document);
    const root = createRoot(host);
    act(() => root.render(createElement(Sonner, { duration: 1000 })));
    await act(async () => {
      toast("Sent for approval");
      await vi.advanceTimersByTimeAsync(50);
    });
    const list = () => document.querySelector("[data-sonner-toaster]");
    // What a phone does on a tap: the mouse comes over, the finger lifts, and the mouse never leaves.
    await act(async () => {
      list()!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
      list()!.dispatchEvent(Object.assign(new Event("pointerup", { bubbles: true }), { pointerType: "touch" }));
      await vi.advanceTimersByTimeAsync(200);
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    act(() => root.unmount());
    stop();
  });
});
