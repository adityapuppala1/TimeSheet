/** Task 9: HrApprovalCard behaviour. Revealed values live in component state only; button gating follows permissions + server flags. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HR_CHANGE_FLAG_LABELS, type HrChangeRequestView } from "@timesheet/shared";
import { MemoryRouter } from "react-router";
import { HrApprovalCard } from "../../src/components/people/HrApprovalCard";

const post = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { post: (...a: unknown[]) => post(...a), get: vi.fn() }, fileUrl: () => null }));

const SECRET_BEFORE = "SECRET-BEFORE-111";
const SECRET_AFTER = "SECRET-AFTER-222";

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const request = (over: Partial<HrChangeRequestView> = {}): HrChangeRequestView => ({
  id: "r1",
  kind: "FIELD_CHANGE",
  status: "PENDING",
  field: "bankAccount",
  fieldLabel: "Bank account",
  subject: { id: "u1", name: "Ana Subject", avatarUrl: null },
  maker: { id: "u2", name: "Mo Maker", avatarUrl: null },
  checker: null,
  reason: "Moved bank",
  decisionNote: null,
  beforeMasked: "****1111",
  afterMasked: "****2222",
  payloadHash: "h".repeat(64),
  viaFallback: false,
  flag: null,
  createdAt: "2026-12-01T10:00:00Z",
  decidedAt: null,
  expiresAt: "2026-12-30T10:00:00Z",
  canDecide: true,
  blockedReason: null,
  canCancel: true,
  canReveal: true,
  ...over
} as HrChangeRequestView);

type Handlers = Partial<Pick<Parameters<typeof HrApprovalCard>[0], "onApprove" | "onReject" | "onCancel">>;

function mount(req: HrChangeRequestView, held: string[], handlers: Handlers = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const qc = new QueryClient();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const node = (r: HrChangeRequestView, h: string[]): ReactElement =>
    createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement("ul", null, createElement(HrApprovalCard, { request: r, held: h, busy: false, onApprove: async () => undefined, onReject: async () => undefined, onCancel: async () => undefined, onRevealError: () => undefined, ...handlers }))));
  act(() => root!.render(node(req, held)));
  return { qc, rerender: (r: HrChangeRequestView) => act(() => root!.render(node(r, held))) };
}

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (label: string) => {
  await act(async () => {
    button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

describe("HrApprovalCard reveal", () => {
  it("shows values, then Hide removes them from the DOM and no cache ever holds them", async () => {
    post.mockReset().mockResolvedValue({ data: { before: SECRET_BEFORE, after: SECRET_AFTER } });
    const { qc } = mount(request(), ["hr:sensitive:view"]);
    await click("Show values");
    expect(document.body.textContent).toContain(SECRET_AFTER);
    const dump = () => JSON.stringify([qc.getMutationCache().getAll().map((m) => m.state), qc.getQueryCache().getAll().map((q) => q.state)]);
    expect(dump()).not.toContain("SECRET");
    await click("Hide values");
    expect(document.body.textContent).not.toContain("SECRET");
    expect(dump()).not.toContain("SECRET");
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
  });

  it("forgets revealed values when the payload hash changes", async () => {
    post.mockReset().mockResolvedValue({ data: { before: SECRET_BEFORE, after: SECRET_AFTER } });
    const { rerender } = mount(request(), ["hr:sensitive:view"]);
    await click("Show values");
    expect(document.body.textContent).toContain(SECRET_AFTER);
    rerender(request({ payloadHash: "z".repeat(64) }));
    expect(document.body.textContent).not.toContain("SECRET");
  });

  it("drops a reveal response that lands after the payload hash changed", async () => {
    let resolve!: (v: unknown) => void;
    post.mockReset().mockReturnValue(new Promise((r) => (resolve = r)));
    const { rerender } = mount(request(), ["hr:sensitive:view"]);
    await click("Show values");
    rerender(request({ payloadHash: "z".repeat(64) }));
    await act(async () => resolve({ data: { before: SECRET_BEFORE, after: SECRET_AFTER } }));
    // The card is still mounted, so only the request counter keeps the stale values off screen.
    expect(document.body.textContent).not.toContain("SECRET");
  });
});

describe("HrApprovalCard gating", () => {
  it("shows Approve/Reject only with hr:approve and canDecide", () => {
    mount(request(), ["hr:approve"]);
    expect(button("Approve")).toBeTruthy();
    expect(button("Reject")).toBeTruthy();
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    mount(request(), []);
    expect(button("Approve")).toBeUndefined();
    expect(button("Reject")).toBeUndefined();
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    mount(request({ canDecide: false, blockedReason: "You made this request." }), ["hr:approve"]);
    expect(button("Approve")).toBeUndefined();
    expect(button("Reject")).toBeUndefined();
  });

  it("shows Show values only with hr:sensitive:view and canReveal", () => {
    mount(request(), ["hr:sensitive:view"]);
    expect(button("Show values")).toBeTruthy();
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    mount(request(), []);
    expect(button("Show values")).toBeUndefined();
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    mount(request({ canReveal: false }), ["hr:sensitive:view"]);
    expect(button("Show values")).toBeUndefined();
  });

  it("shows Cancel request only with canCancel while pending", () => {
    mount(request({ canCancel: true }), []);
    expect(button("Cancel request")).toBeTruthy();
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    mount(request({ canCancel: false }), []);
    expect(button("Cancel request")).toBeUndefined();
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    mount(request({ canCancel: true, status: "APPROVED" }), []);
    expect(button("Cancel request")).toBeUndefined();
  });
});

/** React tracks the value through its own setter; set it the way a keystroke would. */
function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The dialog's confirm button shares its label with the card's button that opened it; it is the later one. */
const confirmButton = (label: string) => [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === label).at(-1)!;
const confirmWith = async (label: string) => {
  await act(async () => {
    confirmButton(label).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

describe("HrApprovalCard cancel", () => {
  it("sends the trimmed reason, and no reason when the box is left blank", async () => {
    const onCancel = vi.fn(async (_reason?: string) => undefined);
    mount(request({ canCancel: true }), [], { onCancel });
    await click("Cancel request");
    type(document.querySelector("textarea")!, "  Asked for the wrong field  ");
    await confirmWith("Cancel request");
    expect(onCancel).toHaveBeenLastCalledWith("Asked for the wrong field");

    await click("Cancel request");
    type(document.querySelector("textarea")!, "   ");
    await confirmWith("Cancel request");
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onCancel).toHaveBeenLastCalledWith(undefined);
  });
});

describe("the request flag", () => {
  it("shows HR_CHANGE_FLAG_LABELS[flag] when set and nothing when null", () => {
    mount(request({ flag: "SHARED_BANK_ACCOUNT" }), []);
    expect(document.body.textContent).toContain(HR_CHANGE_FLAG_LABELS.SHARED_BANK_ACCOUNT);
    expect(document.body.textContent).not.toContain("SHARED_BANK_ACCOUNT");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    mount(request({ flag: null }), []);
    expect(document.body.textContent).not.toContain("already on another person");
  });

  it("links the subject's name to their person page", () => {
    mount(request(), []);
    expect(document.querySelector("a[href='/app/people/u1']")?.textContent).toBe("Ana Subject");
  });
});
