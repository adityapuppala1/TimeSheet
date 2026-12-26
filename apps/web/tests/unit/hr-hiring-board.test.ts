// @vitest-environment jsdom
/** HRMS programme phase 3: the job board and the candidate page. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_DEFAULT_STAGES } from "@timesheet/shared";
import { eventSentence, nextSteps, stageDates } from "../../src/lib/hr-hiring-view";
import { HiringCandidatePage } from "../../src/pages/HiringCandidate";
import { HiringJobPage } from "../../src/pages/HiringJob";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // react-router builds a Request per navigation; jsdom's AbortSignal is not one Node accepts.
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of [get, post, put]) mock.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "RECRUITER", permissions: ["hr:hiring"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(node: ReactElement, route: string, at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
  await flush();
}
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const press = async (el: Element, init: Event) => {
  await act(async () => { el.dispatchEvent(init); });
  await flush();
};
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await press(button(label)!, new MouseEvent("click", { bubbles: true }));
};
const key = (k: string) => new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')];
const openMenu = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  button(label)!.focus();
  await press(button(label)!, key("Enter"));
};
const choose = async (name: string) => {
  const item = menuItems().find((i) => i.textContent === name)!;
  expect(item, name).toBeTruthy();
  await press(item, new MouseEvent("click", { bubbles: true }));
};
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw new Error(`unexpected ${url}`);
  });

const stages = [...HR_DEFAULT_STAGES];
const card = { id: "a1", candidateId: "c1", name: "Asha Sample", headline: "Developer at Sample Co", experienceYears: 6, noticeDays: 30, stageId: "applied", status: "ACTIVE", source: { id: "REFERRAL", name: "Referral" }, appliedAt: "2026-12-01", stageDays: 0, waiting: false, possibleDuplicate: false };
const can = { edit: false, open: false, hold: false, resume: false, close: false, addCandidate: false, move: true, reject: true, email: false };
const job = { id: "j1", code: "JOB-0001", title: "Backend engineer", location: "Pune", openings: 1, hired: 0, active: 1, waiting: 0, status: "OPEN", visibility: "PUBLIC", daysOpen: 3, hireBy: "2027-02-01", publicPath: null, totalApplications: 1, hiringManager: null, recruiter: null, requisition: { id: "r1", code: "REQ-0001" }, closeReason: null, stages, sources: [{ id: "REFERRAL", name: "Referral" }], can };
const boardOf = (...cards: Array<typeof card>) => ({ columns: stages.map((stage) => { const items = cards.filter((c) => c.stageId === stage.id); return { stage, total: items.length, items }; }) });
const application = (over: Record<string, unknown> = {}) => ({
  ...card,
  stageId: "interview",
  job: { id: "j1", code: "JOB-0001", title: "Backend engineer", status: "OPEN", stages, skills: [] },
  contact: { email: "asha@example.com", phone: "" },
  currentCompany: "", currentTitle: "", location: "", expectedPay: null, answers: [], rejection: null,
  referral: { by: { id: "u2", name: "Ishaan Test" }, relationship: "Worked together.", note: "" },
  resume: { id: "f1", fileName: "asha.pdf", sizeBytes: 2048, mime: "application/pdf" },
  resumeRefused: false,
  evidence: null,
  timeline: [
    { id: "e2", kind: "MOVED", at: "2026-12-14T10:00:00Z", by: { id: "u3", name: "Rahul Test" }, from: "Screening", to: "Interview", text: null },
    { id: "e1", kind: "APPLIED", at: "2026-12-09T10:00:00Z", by: null, from: null, to: null, text: null }
  ],
  otherApplications: [], possibleDuplicates: [],
  privacy: { noticeAcceptedAt: null, keepForOtherJobs: false, eraseOn: null },
  can: { move: true, reject: true, reopen: false, withdraw: true, note: true, email: true, edit: true, addFile: true, readEvidence: false, draftUpdate: false, merge: false, erase: false, exportData: false },
  ...over
});

const openJob = async (view: unknown, board: unknown, more: Record<string, unknown> = {}) => {
  serve({ "/jobs/j1": view, "/jobs/j1/board": board, ...more });
  await mount(createElement(HiringJobPage), "/app/hiring/jobs/:id", "/app/hiring/jobs/j1");
};
const column = (name: string) => document.querySelector(`section[aria-label="${name}"]`)!.textContent ?? "";

describe("job board", () => {
  it("shows the card's line and a New badge, and asks for no job options without the right to add", async () => {
    await openJob(job, boardOf(card));
    expect(column("Applied")).toContain("6 yrs · Referral");
    expect(column("Applied")).toContain("New");
    expect(document.querySelector("select[aria-label^='Move']")).toBeNull();
    expect(get.mock.calls.some(([url]) => String(url).endsWith("/jobs/options"))).toBe(false);
    expect(text()).not.toContain("Suggested next steps");
  });

  it("moves only on a choice, keeps focus with the card, then puts it back and says why when refused", async () => {
    await openJob(job, boardOf(card));
    let refuse: (reason: unknown) => void = (_reason) => undefined;
    post.mockImplementation(() => new Promise((_, reject) => { refuse = reject; }));
    await openMenu("Move Asha Sample");
    await press(document.activeElement!, key("ArrowDown"));
    expect(post).not.toHaveBeenCalled();
    await choose("Screening");
    expect(post).toHaveBeenCalledWith("/hr/hiring/applications/a1/move", { fromStageId: "applied", toStageId: "screening" });
    expect(column("Screening")).toContain("Asha Sample");
    expect(document.activeElement).toBe(button("Move Asha Sample"));
    await act(async () => refuse({ response: { data: { message: "Somebody else moved this application." } } }));
    await flush();
    expect(column("Applied")).toContain("Asha Sample");
    expect(text()).toContain("Asha Sample was not moved. Somebody else moved this application.");
    expect(document.activeElement).toBe(button("Move Asha Sample"));
  });

  it("neither offers Hired nor moves a hired card for someone who may not hire", async () => {
    const hired = { ...card, id: "a2", name: "Hari Hired", stageId: "hired", status: "HIRED" };
    await openJob({ ...job, can: { ...can, reject: false } }, boardOf(card, hired));
    expect(button("Move Hari Hired")).toBeUndefined();
    expect(document.querySelector('[data-card="a2"]')!.getAttribute("draggable")).toBe("false");
    await openMenu("Move Asha Sample");
    expect(menuItems().map((i) => i.textContent)).toEqual(["Screening", "Interview", "Offer"]);
  });

  it("has nothing to move or drag on a closed job", async () => {
    await openJob({ ...job, status: "CLOSED", can: { ...can, move: false } }, boardOf(card));
    expect(button("Move Asha Sample")).toBeUndefined();
    expect(document.querySelector('[data-card="a1"]')!.getAttribute("draggable")).toBe("false");
  });

  it("suggests at most three replies, longest wait first, and opens the email sheet", async () => {
    const waiting = [2, 9, 4, 6].map((days, i) => ({ ...card, id: `w${i}`, name: `Person ${days}`, stageDays: days, waiting: true }));
    await openJob({ ...job, can: { ...can, email: true } }, boardOf(...waiting), { "/applications/w1": application({ id: "w1", name: "Person 9" }) });
    const section = document.querySelector('section[aria-label="Suggested next steps"]')!;
    expect([...section.querySelectorAll("li p")].map((p) => p.textContent)).toEqual(["Reply to Person 9, who has waited 9 days.", "Reply to Person 6, who has waited 6 days.", "Reply to Person 4, who has waited 4 days."]);
    expect(section.textContent).toContain("Résumés are not compared.");
    expect(section.textContent).not.toContain("AI draft");
    await click("Write to Person 9");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("The email starts with “Hi Person” and ends with your company name");
  });

  it("badges a card with the next step the server names, and asks for no list of upcoming interviews", async () => {
    await openJob(job, boardOf({ ...card, nextStep: { kind: "FEEDBACK_DUE", at: null, round: "Skills", timeZone: null } } as typeof card));
    expect(column("Applied")).toContain("Feedback due");
    const asked = get.mock.calls.filter(([url]) => String(url).endsWith("/hr/hiring/interviews")).map(([, config]) => (config as { params: { state: string } }).params.state);
    expect(asked).toEqual(["FEEDBACK"]);
  });

  it("says in the suggested steps whether an expiring offer was opened", async () => {
    const out = { id: "o1", code: "OFR-0001", applicationId: "a1", candidateName: "Asha Sample", status: "SENT", expiresSoon: true, expiresOn: "2027-01-01", openedAt: null };
    serve({ "/jobs/j1": { ...job, can: { ...can, email: true } }, "/jobs/j1/board": boardOf(card), "/hr/status": { entitled: { core: true }, enabled: { core: true } }, "/requisitions/access": { offers: true }, "/hr/hiring/offers": { items: [out], total: 1, page: 1 } });
    await mount(createElement(HiringJobPage), "/app/hiring/jobs/:id", "/app/hiring/jobs/j1");
    expect(text()).toContain("and has not been opened.");
  });

  it("warns that closing a draft uses up its request", async () => {
    await openJob({ ...job, status: "DRAFT", active: 0, can: { ...can, move: false, close: true } }, boardOf());
    await click("Close job");
    expect(text()).toContain("uses up its approved request REQ-0001 for good");
  });
});

describe("candidate page", () => {
  const open = async (view: unknown) => {
    serve({ "/applications/a1": view, "/jobs/options": { rejectionReasons: [] } });
    await mount(createElement(HiringCandidatePage), "/app/hiring/candidates/:applicationId", "/app/hiring/candidates/a1");
  };

  it("shows who referred them, the date of each stage reached and sentences in the timeline", async () => {
    await open(application());
    expect(text()).toContain("Backend engineer · Interview stage · Referred by Ishaan Test");
    const steps = [...document.querySelectorAll('ol[aria-label="Stages"] li')].map((li) => li.textContent);
    expect(steps.slice(0, 3)).toEqual(["Applied (done)9 Dec", "Screening (done)", "Interview (current step)14 Dec"]);
    expect(text()).toContain("Moved to Interview by Rahul Test");
    expect(text()).toContain("Applied through a referral");
    expect(text()).not.toContain("virus checked");
  });

  it("shows why the data cannot be exported while feedback is owed", async () => {
    const refused = new Blob([JSON.stringify({ code: "HR_FEEDBACK_FIRST", message: "Give your feedback on this candidate first." })], { type: "application/json" });
    const view = application({ can: { ...application().can, exportData: true } });
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/export")) throw { response: { status: 409, data: refused } };
      if (url.endsWith("/applications/a1")) return { data: view };
      throw new Error(`unexpected ${url}`);
    });
    await mount(createElement(HiringCandidatePage), "/app/hiring/candidates/:applicationId", "/app/hiring/candidates/a1");
    await click("Export data");
    expect(text()).toContain("Give your feedback on this candidate first.");
  });

  it("moves by the menu only when a stage is chosen", async () => {
    await open(application());
    post.mockResolvedValue({ data: application({ stageId: "offer" }) });
    await openMenu("Move Asha Sample");
    expect(post).not.toHaveBeenCalled();
    await choose("Offer");
    expect(post).toHaveBeenCalledWith("/hr/hiring/applications/a1/move", { fromStageId: "interview", toStageId: "offer" });
  });

  it("takes a résumé from the upload box and refuses the wrong kind in plain words", async () => {
    await open(application());
    put.mockResolvedValue({ data: application() });
    const attach = async (name: string) => {
      const input = document.querySelector<HTMLInputElement>('[aria-label="Replace the résumé"] input[type="file"]')!;
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], name)] });
      await press(input, new Event("change", { bubbles: true }));
    };
    await attach("notes.txt");
    expect(text()).toContain("Choose a PDF or Word (.docx) file.");
    expect(put).not.toHaveBeenCalled();
    await attach("new.pdf");
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("shows why shared contact details cannot be changed", async () => {
    await open(application());
    put.mockRejectedValue({ response: { status: 403, data: { code: "HR_CANDIDATE_SHARED", message: "This person also applied for a job you do not work on." } } });
    await click("Edit");
    await click("Save");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("This person also applied for a job you do not work on.");
  });
});

describe("board and timeline rules", () => {
  it("leaves out people who are not waiting and stages with no event", () => {
    expect(nextSteps(boardOf(card) as never)).toEqual([]);
    expect(stageDates([], stages)).toEqual({});
  });

  it("says who added someone", () => {
    const added = { id: "e", kind: "APPLIED" as const, at: "2026-12-09", by: { id: "u", name: "Rahul Test" } as never, from: null, to: null, text: null };
    expect(eventSentence(added, { id: "ADDED", name: "Added by hand" })).toBe("Added by Rahul Test");
  });
});
