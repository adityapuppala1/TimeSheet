// @vitest-environment jsdom
/** HRMS programme phase 4 screens: the scorecard, the offer page, arranging and the candidate's link. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HrInterviewSheet } from "../../src/components/hiring/HrInterviewSheets";
import { HiringOfferPage } from "../../src/pages/HiringOffer";
import { HiringOfferFormPage } from "../../src/pages/HiringOfferForm";
import { HiringOffersPage } from "../../src/pages/HiringOffers";
import { InterviewKitPage } from "../../src/pages/InterviewKit";
import { OfferLinkPage } from "../../src/pages/OfferLink";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), defaults: { baseURL: "/api" } },
  brandingApi: { get: async () => ({ displayName: brand.name }) },
  fileUrl: () => null
}));
/** undefined: not asked. */
const hiring = vi.hoisted(() => ({ access: undefined as { offers: boolean } | undefined }));
vi.mock("../../src/lib/use-hiring", () => ({ useHiringAccess: () => ({ data: hiring.access, isLoading: false }) }));
/** null: a workspace without a display name. */
const brand = vi.hoisted(() => ({ name: "Acme" as string | null }));
const link = { get: vi.fn(), letterPdf: vi.fn(), accept: vi.fn(), decline: vi.fn() };
vi.mock("../../src/services/offer-link-api", () => ({ offerLinkApi: { get: (t: string) => link.get(t), letterPdf: (t: string) => link.letterPdf(t), accept: (...a: unknown[]) => link.accept(...a), decline: (...a: unknown[]) => link.decline(...a) } }));
vi.mock("../../src/services/careers-api", () => ({ careersApi: { branding: async () => ({ displayName: "Acme" }), page: async () => ({ accent: null }) } }));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // react-router builds a Request per navigation; jsdom's AbortSignal is not one Node accepts.
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of [get, post, put, ...Object.values(link)]) mock.mockReset();
  sessionStorage.clear();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "RECRUITER", permissions: ["hr:hiring", "hr:config"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

let router: ReturnType<typeof createMemoryRouter>;
function mount(node: ReactElement, route: string, at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const setValue = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  await flush();
};
const field = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText));
  expect(label, labelText).toBeTruthy();
  return document.getElementById(label!.getAttribute("for")!) as HTMLInputElement;
};
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw new Error(`unexpected ${url}`);
  });

const person = { id: "p1", name: "Dev Test" };
const interview = { id: "i1", seen: 1, applicationId: "a1", candidateName: "Asha Sample", job: { id: "j1", code: "JOB-0001", title: "Backend engineer" }, round: { id: "skills", name: "Skills" }, skills: ["SQL"], state: "HELD", startsAt: "2026-12-20T09:30:00.000Z", endsAt: "2026-12-20T10:30:00.000Z", timeZone: "Asia/Kolkata", mode: "VIDEO", link: "", place: "", note: "", interviewers: [{ person, feedback: "SUBMITTED", submittedAt: "2026-12-20T12:00:00.000Z" }], feedbackDueAt: "2026-12-21T10:30:00.000Z", noShow: null, candidateTold: true, can: { edit: false, cancel: false, noShow: false, remind: false, giveFeedback: true } };
const mine = { skills: [], strengths: "", concerns: "", recommendation: null, notes: "", submittedAt: null, reopenedReason: null };
const pack = { interview, guidance: "Ask about joins.", candidate: { name: "Asha Sample", headline: null, experienceYears: 4 }, resume: null, mine, others: null, can: { save: true, submit: true, suggestQuestions: false, tidyNotes: false } };

describe("scorecard", () => {
  const open = async () => {
    serve({ "/interviews/i1/pack": pack });
    mount(createElement(InterviewKitPage), "/app/my-interviews/:id", "/app/my-interviews/i1");
    await flush();
  };

  it("hides others' feedback, names who gave it, and never prefills or totals a rating", async () => {
    await open();
    expect(text()).toContain("Dev Test submitted feedback. You can read it after you submit yours.");
    expect(document.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
    expect(text()).not.toMatch(/average|total|score of/i);
    expect(button("View résumé")).toBeUndefined();
  });

  it("does not send until every skill is rated with evidence, then submits without the rough notes", async () => {
    await open();
    await click("Submit feedback");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Rate this skill, or mark it as not covered.");
    expect(text()).toContain("Choose your recommendation.");
    await click("4 of 5, Above what the job needs");
    await setValue(field("Evidence"), "Explained the slow join clearly");
    await setValue(field("Your rough notes"), "rough words");
    await click("Yes");
    await click("Submit feedback");
    expect(text()).toContain("your rough notes are deleted");
    post.mockResolvedValue({ data: {} });
    await act(async () => { [...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent === "Submit feedback")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/hiring/interviews/i1/scorecard/submit", { skills: [{ skill: "SQL", notCovered: false, rating: 4, evidence: "Explained the slow join clearly" }], strengths: "", concerns: "", recommendation: "YES" });
  });
});

describe("arranging", () => {
  it("says who clashes and arranges anyway only when asked again", async () => {
    const rounds = [{ round: { id: "skills", name: "Skills" }, minutes: 60, mode: "PHONE" as const, interview: null }];
    mount(createElement(HrInterviewSheet, { applicationId: "a1", candidateName: "Asha Sample", rounds, interview: { ...interview, mode: "PHONE", can: interview.can } as never, onClose: () => undefined }), "/", "/");
    await flush();
    put.mockRejectedValueOnce({ response: { status: 409, data: { code: "HR_INTERVIEW_CLASH", message: "Dev Test already has an interview then." } } });
    await click("Save changes");
    expect(text()).toContain("Dev Test already has an interview then.");
    put.mockRejectedValueOnce({ response: { status: 409, data: { code: "HR_INTERVIEW_CHANGED", message: "Someone changed this interview." } } });
    await click("Arrange anyway");
    expect(put.mock.calls[1][1]).toMatchObject({ seen: 1, allowClash: true, interviewerIds: ["p1"] });
    expect(text()).toContain("Someone changed this interview.");
  });
});

const can = { edit: false, submit: false, withdrawApproval: false, send: false, resend: false, extend: false, revise: false, withdraw: false, recordAnswer: false, seePay: false };
const offerView = (over: Record<string, unknown> = {}) => ({ id: "o1", code: "OFR-0001", applicationId: "a1", candidateName: "Asha Sample", job: interview.job, designation: "Developer", status: "SENT", version: 1, companyName: "Acme Test Ltd", joiningDate: "2027-01-11", expiresOn: "2026-12-30", expiresSoon: false, sentAt: "2026-12-20T00:00:00.000Z", answeredAt: null, preparedBy: person, seen: 3, department: { id: "d1", name: "Engineering" }, position: null, letterName: "Asha Sample", grade: null, site: null, manager: person, employmentType: "FULL_TIME", contractEndsOn: null, approval: null, approvalNeeded: true, openedAt: null, recordedBy: null, decline: null, joiner: null, onboardingOn: true, versions: [], history: [], can, ...over });

describe("offer page", () => {
  const open = async (view: unknown) => {
    serve({ "/offers/o1": view });
    mount(createElement(HiringOfferPage), "/app/hiring/offers/:id", "/app/hiring/offers/o1");
    await flush();
  };

  it("asks for no pay or letter and shows no action without the flags", async () => {
    await open(offerView());
    expect(text()).toContain("You cannot see the pay or the letter of this offer.");
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/hr/hiring/offers/o1"]);
    for (const label of ["Extend expiry", "Withdraw", "Send offer", "Send again", "Revise", "Submit"]) expect(button(label), label).toBeUndefined();
  });

  it("offers to load the latest after a conflict", async () => {
    await open(offerView({ status: "APPROVED", can: { ...can, send: true } }));
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_OFFER_CHANGED", message: "Someone changed this offer." } } });
    await click("Send offer");
    await act(async () => { [...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent === "Send offer")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/hiring/offers/o1/send", { seen: 3 });
    expect(button("Load the latest")).toBeTruthy();
  });
});

describe("offer page, by status", () => {
  const open = async (view: unknown, routes: Record<string, unknown> = {}) => {
    serve({ "/offers/o1": view, ...routes });
    mount(createElement(HiringOfferPage), "/app/hiring/offers/:id", "/app/hiring/offers/o1");
    await flush();
  };
  const letter = { version: 1, body: null, parts: [{ kind: "TEXT", text: "Dear Asha", filled: false }], pay: { currency: "INR", lines: [] }, missing: [] };
  const seeing = { "/offers/o1/letter": letter, "/offers/o1/pay": { pay: letter.pay, total: 0, budget: null, checks: [] } };

  it("writes pay with the currency sign on the screen; only the letter writes its code", async () => {
    const pay = { currency: "INR", lines: [{ label: "Basic", amount: 2400000, basic: true }] };
    await open(offerView({ can: { ...can, seePay: true } }), { "/offers/o1/letter": letter, "/offers/o1/pay": { pay, total: 2400000, budget: null, checks: [] } });
    expect(text()).toContain("₹24,00,000");
    expect(text()).not.toContain("INR 24,00,000");
  });

  it("offers no PDF of a draft, and one once it is past that", async () => {
    await open(offerView({ status: "DRAFT", can: { ...can, seePay: true } }), seeing);
    expect(text()).toContain("Dear Asha");
    expect(button("Download PDF")).toBeUndefined();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await open(offerView({ status: "APPROVED", can: { ...can, seePay: true } }), seeing);
    expect(button("Download PDF")).toBeTruthy();
  });

  it("promises no email when an unsent offer is extended, and takes only a day after the present last day", async () => {
    await open(offerView({ status: "APPROVED", expiresOn: "2026-12-30", can: { ...can, extend: true } }));
    await click("Extend expiry");
    expect(text()).toContain("so nothing is emailed");
    expect(text()).not.toContain("A new link is emailed");
    const input = field("Last day to accept");
    expect(input.getAttribute("min")).toBe("2026-12-31");
    await setValue(input, "2026-12-30");
    await click("Extend");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("or later.");
  });

  it("does not speak of approval where none is needed", async () => {
    await open(offerView({ status: "DRAFT", approvalNeeded: false, can: { ...can, submit: true } }));
    await click("Submit");
    expect(text()).toContain("Mark as ready to send?");
    expect(text()).not.toContain("Send for approval?");
  });

  it("says that a decline note is hidden, and says nothing of it where it can be read", async () => {
    await open(offerView({ status: "DECLINED", decline: { reason: "PAY", note: null } }));
    expect(text()).toContain("Declined: The pay");
    expect(text()).toContain("Their note is hidden, because you cannot see pay.");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await open(offerView({ status: "DECLINED", decline: { reason: "PAY", note: "Too low." } }));
    expect(text()).toContain("Declined: The pay. Too low.");
    expect(text()).not.toContain("is hidden");
  });

  it("shows the withdrawal note on a withdrawn offer", async () => {
    await open(offerView({ status: "WITHDRAWN", withdrawNote: "The role was cancelled." }));
    expect(text()).toContain("Note for the hiring team: The role was cancelled.");
  });
});

describe("offers list", () => {
  it("says whether an offer that is out has been opened", async () => {
    const row = offerView({ openedAt: new Date().toISOString() });
    serve({ "/hr/hiring/offers": { items: [row, { ...row, id: "o2", openedAt: null }], total: 2, page: 1 } });
    mount(createElement(HiringOffersPage), "/app/hiring/offers", "/app/hiring/offers");
    await flush();
    expect(text()).toContain("Opened today.");
    expect(text()).toContain("Not opened yet.");
  });

  it("is not a screen for somebody who may see no offer", async () => {
    hiring.access = { offers: false };
    mount(createElement(HiringOffersPage), "/app/hiring/offers", "/app/hiring/offers");
    await flush();
    hiring.access = undefined;
    expect(text()).not.toContain("Offers being prepared");
    expect(get).not.toHaveBeenCalled();
  });
});

describe("offer form", () => {
  const options = { suggested: { letterName: "Asha Sample", designation: "Developer", siteId: null, employmentType: "FULL_TIME", expiresOn: "2026-12-30", managerId: "p1", manager: { id: "p1", name: "Dev Test" }, department: { id: "d1", name: "Engineering" } }, designations: [], grades: [], sites: [], templates: [{ id: "t", name: "Standard", body: "{{candidateName}} {{designation}} {{joiningDate}} {{offerExpiryDate}} {{totalPay}} {{managerName}} {{department}}" }], currency: "INR", minBasicPercent: 0, budget: null, companyName: "Acme Test Ltd", aiWording: false };

  it("fills the manager and department from the suggestion and puts an unprintable letter beside its field", async () => {
    serve({ "/offer-options": options });
    mount(createElement(HiringOfferFormPage), "/app/hiring/offers/new", "/app/hiring/offers/new?application=a1");
    await flush();
    expect(text()).toContain("Dev Test");
    expect(text()).toContain("Engineering");
    await setValue(field("Joining date"), "2027-01-11");
    await setValue(field("Amount a year"), "2400000");
    post.mockRejectedValue({ response: { status: 422, data: { code: "HR_OFFER_LETTER_TEXT", message: "The letter can only show letters of the Latin alphabet. Change this: the letter." } } });
    await click("Save draft");
    expect(field("Letter text").getAttribute("aria-invalid")).toBe("true");
    expect(text()).toContain("write INR instead");
  });

  it("previews dates as the server writes them, with the company name the letter will have", async () => {
    serve({ "/offer-options": { ...options, templates: [{ id: "t", name: "Standard", body: "{{companyName}} {{joiningDate}}" }] } });
    mount(createElement(HiringOfferFormPage), "/app/hiring/offers/new", "/app/hiring/offers/new?application=a1");
    await flush();
    await setValue(field("Joining date"), "2027-01-11");
    expect(text()).toContain("11 January 2027");
    expect(text()).toContain("Acme Test Ltd");
  });
});

const token = "a".repeat(43);
const publicOffer = { company: "Acme", accent: "#7a1f5c", state: "OPEN", code: "OFR-0001", letterName: "Asha Sample", designation: "Developer", joiningDate: "2027-01-11", expiresOn: "2026-12-30", extended: false, parts: [{ kind: "TEXT", text: "Dear Asha", filled: false }, { kind: "PAY_TABLE" }], pay: { currency: "INR", lines: [{ label: "Basic", amount: 2400000, basic: true }] }, answeredAt: null };

describe("the candidate's link", () => {
  const open = async (hash: string) => {
    mount(createElement(OfferLinkPage), "/offer", `/offer${hash}`);
    await flush();
  };

  it("says a dead or broken link plainly, with no Try again", async () => {
    await open("#short");
    expect(link.get).not.toHaveBeenCalled();
    expect(text()).toContain("This offer link no longer works.");
    expect(button("Try again")).toBeUndefined();
  });

  it("takes the token out of the address, keeps it for a reload in this tab, and takes the accent from the offer", async () => {
    link.get.mockResolvedValue(publicOffer);
    await open(`#${token}`);
    expect(router.state.location.hash).toBe("");
    expect(sessionStorage.getItem("offer-link-token")).toBe(token);
    expect(document.querySelector("main")!.getAttribute("style")).toContain("#7a1f5c");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await open("");
    expect(link.get).toHaveBeenLastCalledWith(token);
    expect(text()).toContain("Your offer: Developer");
  });

  it("forgets the token once the offer is answered or the link is dead", async () => {
    link.get.mockResolvedValue({ ...publicOffer, state: "ACCEPTED" });
    await open(`#${token}`);
    expect(sessionStorage.getItem("offer-link-token")).toBeNull();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    link.get.mockRejectedValue({ response: { status: 404 } });
    await open(`#${"b".repeat(43)}`);
    expect(sessionStorage.getItem("offer-link-token")).toBeNull();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await open("");
    expect(text()).toContain("Open this page from the link in the email we sent you.");
  });

  it("shows a wrong name beside the field, and a busy server's words, also from a refused PDF", async () => {
    link.get.mockResolvedValue(publicOffer);
    await open(`#${token}`);
    link.accept.mockRejectedValue({ response: { status: 422, data: { code: "HR_OFFER_NAME", message: "Type your name exactly as it is in the letter." } } });
    await setValue(field("Type your full name"), "Somebody");
    await act(async () => { document.getElementById("offer-agree")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await click("Accept offer");
    expect(field("Type your full name").getAttribute("aria-invalid")).toBe("true");
    expect(text()).toContain("exactly as it is in the letter");
    const busy = new Blob([JSON.stringify({ code: "HR_OFFER_BUSY", message: "We could not do this just now. Try again in a few minutes." })]);
    link.letterPdf.mockRejectedValue({ response: { status: 503, data: busy } });
    await click("Download the letter");
    expect(text()).toContain("We could not do this just now.");
  });

  it("accepts only with the name and the tick", async () => {
    link.get.mockResolvedValue(publicOffer);
    link.accept.mockResolvedValue(undefined);
    await open(`#${token}`);
    expect(text()).toContain("INR 24,00,000");
    await click("Accept offer");
    expect(link.accept).not.toHaveBeenCalled();
    expect(text()).toContain("Type your full name.");
    await setValue(field("Type your full name"), "Asha Sample");
    await act(async () => { document.getElementById("offer-agree")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await click("Accept offer");
    expect(link.accept).toHaveBeenCalledWith(token, { name: "Asha Sample", agree: true });
    expect(link.get).toHaveBeenCalledTimes(2);
  });
});
