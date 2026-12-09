/**
 * The super-admin cancel / revoke confirm step. Pins: the reason rule (5–500, trimmed), the confirm
 * button disabled until the reason is valid, the trimmed reason handed to onConfirm, and the lines
 * the person's own history shows.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { reasonProblem, RevokeReasonDialog } from "../../src/components/attendance/RevokeReasonDialog";
import { cancelledByLine } from "../../src/components/attendance/LeaveScreens";
import { revokedText } from "../../src/components/attendance/MyAttendanceView";

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function render(node: ReactElement) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

/** React tracks the value through its own setter; set it the way a keystroke would. */
function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const confirmButton = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Revoke attendance") as HTMLButtonElement;

describe("reasonProblem", () => {
  it("needs 5 to 500 characters after trimming", () => {
    expect(reasonProblem("")).toMatch(/At least 5/);
    expect(reasonProblem("  abcd  ")).toMatch(/At least 5/);
    expect(reasonProblem("abcde")).toBeNull();
    expect(reasonProblem("x".repeat(500))).toBeNull();
    expect(reasonProblem("x".repeat(501))).toMatch(/At most 500/);
  });
});

describe("RevokeReasonDialog", () => {
  it("keeps confirm disabled until the reason is valid, then sends it trimmed", () => {
    const onConfirm = vi.fn();
    render(
      createElement(RevokeReasonDialog, {
        open: true,
        title: "Revoke Ana's attendance?",
        description: "Fri 20 Nov.",
        confirmLabel: "Revoke attendance",
        pending: false,
        onConfirm,
        onClose: () => undefined
      })
    );
    const dialog = document.querySelector('[data-testid="revoke-reason-dialog"]')!;
    expect(dialog.textContent).toContain("Revoke Ana's attendance?");
    expect(dialog.textContent).toContain("Reason (required)");
    const box = dialog.querySelector("textarea")!;
    expect(box.maxLength).toBe(500);
    expect(confirmButton().disabled).toBe(true);

    type(box, "  abc ");
    expect(confirmButton().disabled).toBe(true);
    expect(dialog.textContent).toContain("At least 5 characters.");

    type(box, "  Badge was shared  ");
    expect(confirmButton().disabled).toBe(false);
    act(() => confirmButton().click());
    expect(onConfirm).toHaveBeenCalledWith("Badge was shared");
  });

  it("stays disabled while the request is in flight", () => {
    render(
      createElement(RevokeReasonDialog, { open: true, title: "t", description: "d", confirmLabel: "Revoke attendance", pending: true, onConfirm: vi.fn(), onClose: () => undefined })
    );
    type(document.querySelector("textarea")!, "A valid reason");
    expect(confirmButton().disabled).toBe(true);
  });
});

describe("history lines", () => {
  it("names who cancelled the leave and when, falling back to 'an administrator'", () => {
    expect(cancelledByLine({ cancelledByName: "Mira", cancelledAt: "2026-12-03T10:00:00Z" })).toBe("Cancelled by Mira on 3 Dec");
    expect(cancelledByLine({ cancelledByName: null, cancelledAt: null })).toBe("Cancelled by an administrator");
  });
  it("says who revoked a day's attendance, when and why", () => {
    expect(revokedText({ at: "2026-11-20T10:00:00Z", byName: "Mira", reason: "Badge was shared" })).toBe("By Mira on 20 Nov: Badge was shared");
  });
});
