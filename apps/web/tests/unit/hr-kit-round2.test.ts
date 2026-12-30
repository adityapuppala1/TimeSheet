// @vitest-environment jsdom
/** The round 2 HRMS kit pieces: HrStepper, HrBorderBeam, HrSheet. Behaviour, not pixels. */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stepState } from "../../src/lib/hr-ui-kit";
import { HrBorderBeam, HrSheet, HrStepper } from "../../src/components/people/ui";

let root: Root | undefined;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReturnType<typeof createElement>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

describe("stepState", () => {
  it("marks earlier steps done, the active one current, later ones upcoming", () => {
    expect([0, 1, 2].map((i) => stepState(i, 1))).toEqual(["done", "current", "upcoming"]);
    expect([0, 1].map((i) => stepState(i, 2))).toEqual(["done", "done"]);
    expect([0, 1].map((i) => stepState(i, -1))).toEqual(["upcoming", "upcoming"]);
  });
});

describe("HrStepper", () => {
  it("is an ordered list with exactly one aria-current step and a text state for each", () => {
    mount(createElement(HrStepper, { label: "Progress", current: 1, steps: [{ id: "a", label: "Offer" }, { id: "b", label: "Docs", hint: "2 left" }, { id: "c", label: "Day 1" }] }));
    const items = [...document.querySelectorAll("ol > li")];
    expect(items).toHaveLength(3);
    expect(document.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
    expect(items[1].getAttribute("aria-current")).toBe("step");
    expect(items[0].textContent).toContain("(done)");
    expect(items[1].textContent).toContain("(current step)");
    expect(items[2].textContent).toContain("(not yet)");
    expect(items[1].textContent).toContain("2 left");
  });
  it("marks no step current when all are done", () => {
    mount(createElement(HrStepper, { current: 2, steps: [{ id: "a", label: "One" }, { id: "b", label: "Two" }] }));
    expect(document.querySelectorAll('[aria-current="step"]')).toHaveLength(0);
  });
});

describe("HrBorderBeam", () => {
  it("is decorative: hidden from assistive tech", () => {
    mount(createElement("div", null, createElement(HrBorderBeam)));
    const beam = document.querySelector("[data-hr-beam]");
    expect(beam?.getAttribute("aria-hidden")).toBe("true");
  });
});

function Harness({ description }: Readonly<{ description?: string }>) {
  const [open, setOpen] = useState(false);
  return createElement(
    "div",
    null,
    createElement("button", { type: "button", onClick: () => setOpen(true) }, "Open sheet"),
    createElement(HrSheet, { open, onOpenChange: setOpen, title: "Joiner checklist", description, footer: createElement("button", { type: "button" }, "Done") }, createElement("p", null, "Body text"))
  );
}

describe("HrSheet", () => {
  it("opens as a named dialog, closes on Escape and returns focus to the opener", async () => {
    mount(createElement(Harness, { description: "Tasks for the joiner" }));
    const opener = document.querySelector("button") as HTMLButtonElement;
    opener.focus();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => opener.click());
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(dialog.textContent).toContain("Body text");
    expect(dialog.textContent).toContain("Done");
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    // The dialog gives the focus back in a timer of its own.
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });
  it("closes from its Close button, and declares no description when none is given", async () => {
    mount(createElement(Harness));
    await act(async () => (document.querySelector("button") as HTMLButtonElement).click());
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.hasAttribute("aria-describedby")).toBe(false);
    const close = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Close") as HTMLButtonElement;
    await act(async () => close.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
