// @vitest-environment jsdom
/** HRMS phase 5 Task 6: probation labels, the My team card and the review dialog. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrMyProbationReviewItem } from "@timesheet/shared";
import { HrProbationReviewsCard } from "../../src/components/people/HrProbationReviewsCard";
import { useAuthStore } from "../../src/store/auth";
import { probationServerMessage, ratingText, reviewDueText, reviewTitle } from "../../src/lib/hr-probation";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }, fileUrl: () => null }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const item = (over: Partial<HrMyProbationReviewItem> = {}): HrMyProbationReviewItem => ({
  subject: { id: "u-asha", name: "Asha Test", avatarUrl: null }, checkpointDays: 90, dueOn: "2027-01-12", final: true, state: "open", daysToDue: 3, endDate: "2027-01-12", ...over
});

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "mgr1", permissions: [] } as never });
  get.mockReset();
  post.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, node))));
  return qc;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const status = (core: boolean) => ({ entitled: { core: true }, enabled: { core }, documentStorageMb: 0, hasChangeRequests: false });
const serve = (items: HrMyProbationReviewItem[] | Error, core = true) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: status(core) };
    if (items instanceof Error) throw items;
    return { data: { items } };
  });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (el: Element | undefined) => {
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const radio = (label: string) => [...document.querySelectorAll<HTMLInputElement>("[role=dialog] input[type=radio]")].find((r) => r.closest("label")?.textContent === label)!;
const type = async (el: HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submitForm = async () => click(document.querySelector("[role=dialog] button[type=submit]")!);
const openDialog = async () => {
  serve([item({ checkpointDays: 60, final: false, state: "overdue", daysToDue: -2, dueOn: "2026-12-10" }), item()]);
  mount(createElement(HrProbationReviewsCard));
  await flush();
  await click(button("Write review"));
};

describe("pure helpers", () => {
  it("reviewDueText covers open, overdue, upcoming, missed and submitted in UTC and never reads the browser clock", () => {
    const run = () => [
      reviewDueText({ dueOn: "2027-01-12", state: "open", daysToDue: 3 }),
      reviewDueText({ dueOn: "2027-01-12", state: "overdue", daysToDue: -2 }),
      reviewDueText({ dueOn: "2027-01-12", state: "upcoming", daysToDue: 30 }),
      reviewDueText({ dueOn: "2027-01-12", state: "missed", daysToDue: -40 }),
      reviewDueText({ dueOn: "2027-01-12", state: "submitted", daysToDue: 0 })
    ];
    const before = run();
    expect(before).toEqual([
      { text: "Due 12 Jan 2027 (in 3 days)", tone: "warning" }, { text: "Was due 12 Jan 2027", tone: "danger" }, { text: "Due 12 Jan 2027", tone: "neutral" },
      { text: "Missed (was due 12 Jan 2027)", tone: "muted" }, { text: "Submitted", tone: "success" }
    ]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2040-06-01T00:00:00Z"));
    expect(run()).toEqual(before);
    expect(reviewTitle(30, false)).toBe("30-day review");
    expect(reviewTitle(90, true)).toBe("Final review");
    expect(ratingText(4)).toBe("4 - Above expectations");
  });
  it("probationServerMessage uses the server message for a known code and a fixed fallback otherwise", () => {
    expect(probationServerMessage({ response: { status: 409, data: { code: "HR_PROBATION_REVIEW_EXISTS", message: "Already in." } } })).toBe("Already in.");
    expect(probationServerMessage({ response: { status: 500, data: { code: "BOOM", message: "secret" } } })).toBe("Something went wrong. Try again.");
  });
  it("probationServerMessage knows the self, forbidden and reason codes, and shows a 4xx's own text for a code it doesn't know (final review N1)", () => {
    for (const code of ["PROBATION_SELF_DECISION", "PROBATION_FORBIDDEN", "HR_REASON_INVALID"]) {
      expect(probationServerMessage({ response: { status: 403, data: { code } } })).not.toBe("Something went wrong. Try again.");
    }
    expect(probationServerMessage({ response: { status: 403, data: { code: "PROBATION_SELF_DECISION" } } })).toBe("You can't confirm or extend your own probation. Ask another administrator.");
    expect(probationServerMessage({ response: { status: 409, data: { code: "SOMETHING_NEW", message: "A fixed server text." } } })).toBe("A fixed server text.");
    // No message, or not a 4xx: the fixed fallback.
    expect(probationServerMessage({ response: { status: 409, data: { code: "SOMETHING_NEW" } } })).toBe("Something went wrong. Try again.");
    expect(probationServerMessage({ response: { status: 503, data: { code: "SOMETHING_NEW", message: "upstream" } } })).toBe("Something went wrong. Try again.");
  });
});

describe("the My team card", () => {
  it("lists Asha Test's final and 60-day reviews with their badges", async () => {
    serve([item({ checkpointDays: 60, final: false, state: "overdue", daysToDue: -2, dueOn: "2026-12-10" }), item()]);
    mount(createElement(HrProbationReviewsCard));
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("60-day review");
    expect(text).toContain("Final review");
    expect(text).toContain("Overdue");
    expect(text).toContain("Open");
    expect(document.getElementById("probation-reviews")).not.toBeNull();
    expect(text).not.toContain("u-asha");
  });
  it("shows the standard error state with Try again when loading fails, and Try again reloads", async () => {
    serve(new Error("x"), true);
    mount(createElement(HrProbationReviewsCard));
    await flush();
    const card = document.getElementById("probation-reviews");
    expect(card).not.toBeNull();
    expect(card?.querySelector('[role="alert"]')?.textContent).toContain("We couldn't load the probation reviews.");
    const retry = [...document.querySelectorAll("button")].find((b) => b.textContent === "Try again");
    expect(retry).toBeTruthy();
    serve([item()], true);
    await act(async () => retry!.click());
    await flush();
    expect(document.body.textContent).toContain("Final review");
  });
  it("renders nothing with no items, or with People (HR) core off", async () => {
    for (const [items, core] of [[[], true], [[item()], false]] as const) {
      serve(items as HrMyProbationReviewItem[] | Error, core);
      mount(createElement(HrProbationReviewsCard));
      await flush();
      expect(document.getElementById("probation-reviews")).toBeNull();
      act(() => root?.unmount());
      root = undefined;
      document.body.innerHTML = "";
    }
  });
});

describe("the review dialog", () => {
  it("Write review opens the dialog: five rating labels, the three recommendations, the help line", async () => {
    await openDialog();
    const dialog = document.querySelector("[role=dialog]")!.textContent!;
    for (const l of ["Well below expectations", "Below expectations", "Meets expectations", "Above expectations", "Well above expectations", "Confirm their employment", "Extend the probation", "End their employment"]) expect(dialog).toContain(l);
    expect(dialog).toContain("HR reads this. Asha Test doesn't see it in TimeSphere; talk it through with them.");
  });
  it("Extend without 'What needs to improve' shows 'Say what needs to improve.' and sends nothing", async () => {
    await openDialog();
    await click(radio("Meets expectations"));
    await click(radio("Extend the probation"));
    await submitForm();
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("Say what needs to improve.");
    expect(post).not.toHaveBeenCalled();
  });
  it("Submit sends the review once on a double click, then closes and refreshes", async () => {
    let release!: () => void;
    post.mockImplementation(() => new Promise((r) => { release = () => r({ data: {} }); }));
    await openDialog();
    await click(radio("Above expectations"));
    await click(radio("Extend the probation"));
    await type(document.querySelectorAll<HTMLTextAreaElement>("[role=dialog] textarea")[1], "Needs more ownership.");
    const btn = document.querySelector("[role=dialog] button[type=submit]")!;
    await click(btn);
    await click(btn);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe("/hr/probation/people/u-asha/reviews");
    expect(post.mock.calls[0][1]).toEqual({ checkpointDays: 60, rating: 4, recommendation: "EXTEND", strengths: null, improvements: "Needs more ownership." });
    const getsBefore = get.mock.calls.length;
    await act(async () => { release(); });
    await flush();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(get.mock.calls.length).toBeGreaterThan(getsBefore);
  });
  it("a 409 HR_PROBATION_REVIEW_EXISTS and a 404 show the server message", async () => {
    await openDialog();
    await click(radio("Meets expectations"));
    await click(radio("Confirm their employment"));
    post.mockRejectedValueOnce({ response: { status: 409, data: { code: "HR_PROBATION_REVIEW_EXISTS", message: "That review was already sent." } } });
    await submitForm();
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("That review was already sent.");
    post.mockRejectedValueOnce({ response: { status: 404, data: { code: "HR_PERSON_NOT_FOUND", message: "Person not found." } } });
    await submitForm();
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("Person not found.");
  });
  it("a failed submit refreshes the probation queries", async () => {
    await openDialog();
    await click(radio("Meets expectations"));
    await click(radio("Confirm their employment"));
    post.mockRejectedValueOnce({ response: { status: 409, data: { code: "HR_PROBATION_REVIEW_EXISTS", message: "x" } } });
    const before = get.mock.calls.filter((c) => String(c[0]).includes("my-reviews")).length;
    await submitForm();
    expect(get.mock.calls.filter((c) => String(c[0]).includes("my-reviews")).length).toBeGreaterThan(before);
  });
});

describe("wiring", () => {
  it("Team.tsx mounts the card", () => {
    expect(src("pages/Team.tsx")).toContain("<HrProbationReviewsCard />");
    expect(src("components/people/HrProbationReviewsCard.tsx")).toContain('id="probation-reviews"');
  });
  it("no visible text contains an id", async () => {
    await openDialog();
    expect(document.body.textContent).not.toMatch(/u-asha/);
  });
});
