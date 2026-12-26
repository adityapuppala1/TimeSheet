// @vitest-environment jsdom
/** HRMS programme phase 5: the joiner's private page and HR's view of it. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrPublicJoining } from "@timesheet/shared";
import { actionPath } from "../../src/components/joining/ChecklistActionLink";
import { detailsPayload } from "../../src/components/joining/portal/DetailsStep";
import { BackgroundPanel } from "../../src/components/joining/BackgroundPanel";
import { Question } from "../../src/components/joining/JoinerPortalPanel";
import { LettersPanel } from "../../src/components/joining/LettersPanel";
import { hrJoiningApi } from "../../src/services/hr-joining-api";
import { useAuthStore } from "../../src/store/auth";
import { dayAndMonth, leftToDo, mainStepKey, stepButton, stepLine } from "../../src/lib/hr-joining";
import { longDay } from "../../src/lib/hr-requisitions";
import { JoiningLinkPage } from "../../src/pages/JoiningLink";

const link = { get: vi.fn(), saveDetails: vi.fn(), upload: vi.fn(), check: vi.fn(), policyFile: vi.fn(), accept: vi.fn(), ask: vi.fn(), question: vi.fn(), cannotJoin: vi.fn() };
vi.mock("../../src/services/joining-link-api", () => ({ joiningLinkApi: new Proxy({}, { get: (_, key: string) => (...a: unknown[]) => (link as Record<string, (...x: unknown[]) => unknown>)[key](...a) }) }));
vi.mock("../../src/services/careers-api", () => ({ careersApi: { branding: async () => ({ displayName: null, workspaceName: "Acme Technologies" }), page: async () => ({ accent: null }) } }));
vi.mock("../../src/services/api", async (original) => ({ ...(await original<typeof import("../../src/services/api")>()), brandingLogoUrl: () => null }));

const TOKEN = "A".repeat(43);
const step = (key: string, kind: HrPublicJoining["steps"][number]["kind"], title: string, state: HrPublicJoining["steps"][number]["state"] = "TODO") => ({ key, kind, title, state, required: true, reason: null, at: null });
const masked = { legalName: null, dateOfBirth: null, pan: null, aadhaarLast4: null, uan: null, esiNumber: null, bank: "••••6789" };
const PAGE: HrPublicJoining = {
  company: "Acme Technologies",
  accent: null,
  firstName: "Rohan",
  designation: "Senior engineer",
  joiningDate: "2027-01-11",
  managerName: "Meera Joshi",
  buddyName: null,
  linkExpiresOn: "2027-01-10",
  steps: [step("OFFER", "OFFER", "Accept your offer", "DONE"), step("BANK", "BANK", "Bank details"), step("degree", "DOCUMENT", "Degree certificate", "AGAIN")],
  fields: [{ key: "bank", group: "BANK", required: true }],
  details: { open: { parentName: null, currentAddress: null, permanentAddress: null, nationality: null, maritalStatus: null, bloodGroup: null, emergencyContacts: [] }, masked },
  documents: [{ typeId: "degree", title: "Degree certificate", notice: null, required: true, needsExpiry: false, maskedCopyOnly: false, state: "AGAIN", reason: null, file: { id: "f1", mime: "image/jpeg", sentAt: "2026-12-22T10:00:00Z", hints: ["BLURRED"] }, canCheck: false }],
  policies: [],
  firstWeek: [{ id: "a", day: 1, date: "2027-01-11", title: "Meet your manager", withPerson: "Meera Joshi" }],
  office: null,
  questions: [],
  askFrom: [],
  cannotJoinAt: null
};

let root: Root | undefined;
let router: ReturnType<typeof createMemoryRouter>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of Object.values(link)) mock.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function mount(node: ReactElement, at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createMemoryRouter([{ path: "/joining", element: node }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const type = async (labelText: string, value: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText));
  expect(label, labelText).toBeTruthy();
  const input = document.getElementById(label!.getAttribute("for")!) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the joiner's page", () => {
  it("shows the welcome, progress, steps, warning and first week, and cleans the address", async () => {
    link.get.mockResolvedValue(PAGE);
    mount(createElement(JoiningLinkPage), `/joining#${TOKEN}`);
    await flush();
    expect(router.state.location.hash).toBe("");
    expect(link.get).toHaveBeenCalledWith(TOKEN);
    for (const words of ["Welcome, Rohan", "You join on Monday 11 January. Two things are left to do.", "1 of 3 done", "33%", "For your salary", "This photo looks blurred", "Your first week", "Monday", "Ask a person in HR"]) expect(text(), words).toContain(words);
    expect(document.title).toBe("Joining · Acme Technologies");
    expect(document.title).not.toContain("Rohan");
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("states the file size the server takes", async () => {
    link.get.mockResolvedValue(PAGE);
    mount(createElement(JoiningLinkPage), `/joining#${TOKEN}`);
    await flush();
    await click("Upload: Degree certificate");
    expect(text()).toContain("up to 10 MB");
  });

  it("types the account number twice and sends only what was typed", async () => {
    link.get.mockResolvedValue(PAGE);
    link.saveDetails.mockResolvedValue(PAGE);
    mount(createElement(JoiningLinkPage), `/joining#${TOKEN}`);
    await flush();
    await click("Add: Bank details");
    expect(text()).toContain("On file: ••••6789");
    await type("Account number", "123456789012");
    await type("IFSC code", "HDFC0001234");
    await type("Bank name", "HDFC Bank");
    await type("Name on the account", "Rohan Iyer");
    await type("Type the account number again", "123456789000");
    await click("Save");
    expect(text()).toContain("The two account numbers are not the same.");
    expect(link.saveDetails).not.toHaveBeenCalled();
    await type("Type the account number again", "123456789012");
    await click("Save");
    expect(link.saveDetails).toHaveBeenCalledWith(TOKEN, { bank: { accountNumber: "123456789012", ifsc: "HDFC0001234", bankName: "HDFC Bank", accountHolderName: "Rohan Iyer" } });
    expect(text()).toContain("Saved.");
  });

  it("says when the link has ended, without offering to try again", async () => {
    link.get.mockRejectedValue({ response: { status: 404 } });
    mount(createElement(JoiningLinkPage), `/joining#${TOKEN}`);
    await flush();
    expect(text()).toContain("This link has ended");
    expect(button("Try again")).toBeUndefined();
  });

  it("asks for the email link when there is no token", async () => {
    mount(createElement(JoiningLinkPage), "/joining");
    await flush();
    expect(text()).toContain("Open your link again");
    expect(link.get).not.toHaveBeenCalled();
  });
});

describe("the day of a time something happened", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = zone;
  });

  it("is the reader's own day, and a calendar day stays as it is", () => {
    process.env.TZ = "Asia/Kolkata";
    // 02:00 on 26 December in India.
    expect(longDay("2026-12-25T20:30:00.000Z")).toBe("26 Dec 2026");
    expect(dayAndMonth("2026-12-25T20:30:00.000Z")).toBe("26 December");
    process.env.TZ = "America/New_York";
    expect(longDay("2026-12-26")).toBe("26 Dec 2026");
    expect(dayAndMonth("2026-12-26")).toBe("26 December");
  });
});

describe("plain rules", () => {
  it("words the steps", () => {
    expect(leftToDo(3)).toBe("Three things are left to do.");
    expect(leftToDo(0)).toBe("Everything we asked for is in.");
    expect(stepButton(PAGE.steps[0])).toBeNull();
    expect(stepButton(PAGE.steps[2])).toBe("Upload");
    expect(mainStepKey(PAGE.steps)).toBe("degree");
    expect(stepLine(PAGE.steps[1], [])).toBe("For your salary");
  });

  it("leaves an untouched sealed value out and clears an emptied open one", () => {
    expect(detailsPayload({ pan: "", nationality: "", accountAgain: "1" })).toEqual({ nationality: null });
  });

  it("links a checklist task to where it is done", () => {
    const viewer = { id: "me", hrView: true };
    expect(actionPath("BUDDY", { id: "j1", preJoiner: true }, "hr", viewer)).toBe("/app/people/onboarding/j1?tab=plan");
    expect(actionPath("ASSETS", { id: "u1" }, "hr", viewer)).toBe("/app/people/u1#assets");
    expect(actionPath("POLICIES", { id: "me" }, "mine", viewer)).toBe("/app/profile?tab=policies");
    expect(actionPath("LETTERS" as never, { id: "u1" }, "hr", { id: "me", hrView: false })).toBeNull();
  });
});

describe("HR's side", () => {
  const signIn = (permissions: string[]) => useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "HR", permissions } as never, hydrated: true } as never);

  it("does not let a letter with pay be saved by someone who may not see pay", async () => {
    signIn(["hr:view", "hr:manage"]);
    vi.spyOn(hrJoiningApi, "letters").mockResolvedValue({
      items: [],
      options: { kinds: ["APPOINTMENT"], templates: [{ id: "a", kind: "APPOINTMENT", name: "Standard", body: "Your pay is {{totalPay}}." }], suggested: { personName: "Rohan Iyer", skillCategory: null, contractEndsOn: null, confirmedOn: null, pay: null } },
      can: { create: true, seePay: false }
    } as never);
    mount(createElement(LettersPanel, { subject: "joiners", id: "j1" }), "/joining");
    await flush();
    await click("New letter");
    expect(text()).toContain("You need the right to see pay to save it.");
    expect((button("Save draft") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a closed check's status to somebody who may see it", async () => {
    signIn(["hr:view", "hr:manage", "hr:documents:sensitive"]);
    vi.spyOn(hrJoiningApi, "background").mockResolvedValue({ seen: 2, status: "CLEAR", provider: "Checkers", agreed: true, note: "", report: null, updatedAt: "2026-12-01T00:00:00Z", updatedBy: null, can: { see: true, edit: false } });
    mount(createElement(BackgroundPanel, { subject: "people", id: "u1" }), "/joining");
    await flush();
    expect(text()).toContain("Checked by Checkers");
    expect(text()).not.toContain("Recorded by HR");
  });

  it("offers the latest when somebody else answered first", async () => {
    signIn(["hr:view", "hr:manage"]);
    vi.spyOn(hrJoiningApi, "answer").mockRejectedValue({ response: { status: 409, data: { code: "HR_JOINING_ANSWERED", message: "This question was answered already. Load the latest." } } });
    const onStale = vi.fn();
    mount(createElement(Question, { q: { id: "q1", joiner: { id: "j1", name: "Rohan" }, text: "Where do I park?", askedAt: "2026-12-20T00:00:00Z", answer: null, answeredAt: null, answeredBy: null } as never, canAnswer: true, onAnswered: vi.fn(), onStale }), "/joining");
    const box = document.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Behind the building.");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Send answer");
    await click("Load the latest");
    expect(onStale).toHaveBeenCalled();
  });
});
