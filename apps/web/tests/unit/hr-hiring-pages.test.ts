// @vitest-environment jsdom
/** HRMS programme phase 3 screens: the what a hiring manager sees, reject, apply and settings. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_DEFAULT_REJECTION_REASONS, HR_DEFAULT_STAGES } from "@timesheet/shared";
import { HrAddCandidateSheet } from "../../src/components/hiring/HrAddCandidate";
import { HrImportCandidatesSheet } from "../../src/components/hiring/HrImportCandidates";
import { HrLoadError } from "../../src/components/people/hr-org-ui";
import { HrSettingsSections } from "../../src/components/people/HrSettingsSections";
import { HrHiringSettings } from "../../src/components/people/HrHiringSettings";
import { contrast, LIGHT_SURFACE } from "../../src/lib/careers-accent";
import { CareersJobPage, CareersPage } from "../../src/pages/Careers";
import { HiringCandidatePage } from "../../src/pages/HiringCandidate";
import { HiringJobsPage } from "../../src/pages/HiringJobs";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));
const careers = { branding: vi.fn(), page: vi.fn(), job: vi.fn(), readResume: vi.fn(), apply: vi.fn() };
vi.mock("../../src/services/careers-api", () => ({ careersApi: { branding: () => careers.branding(), page: () => careers.page(), job: (s: string) => careers.job(s), readResume: (s: string, f: File) => careers.readResume(s, f), apply: (...a: unknown[]) => careers.apply(...a) } }));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // react-router builds a Request per navigation; jsdom's AbortSignal is not one Node accepts.
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of [get, post, put, ...Object.values(careers)]) mock.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "RECRUITER", permissions: ["hr:hiring", "hr:config"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function mount(node: ReactElement, route: string, at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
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

const stages = [...HR_DEFAULT_STAGES];
const card = { id: "a1", candidateId: "c1", name: "Asha Sample", headline: "Developer at Sample Co", experienceYears: 4, noticeDays: 30, stageId: "applied", status: "ACTIVE", source: { id: "REFERRAL", name: "Referral" }, appliedAt: "2026-12-01", stageDays: 2, waiting: false, possibleDuplicate: false };
const options = { requisitions: [], pipelines: [], recruiters: [], rejectionReasons: HR_DEFAULT_REJECTION_REASONS.map((r) => ({ id: r.id, name: r.name })), sources: [], careersEnabled: false, maxOpenJobs: 5, openJobs: 1, ai: { resumeFill: false, evidence: false, update: false } };
const application = (over: Record<string, unknown> = {}) => ({
  ...card,
  job: { id: "j1", code: "JOB-0001", title: "Backend engineer", status: "OPEN", stages, skills: ["SQL"] },
  contact: { email: "asha@example.com", phone: "+91 90000 00001" },
  currentCompany: "Sample Co", currentTitle: "Developer", location: "Pune", expectedPay: "18 lakh a year", answers: [], referral: null, rejection: null,
  resume: { id: "f1", fileName: "asha.pdf", sizeBytes: 2048, mime: "application/pdf" },
  resumeRefused: false,
  evidence: { readAt: "2026-12-02", rows: [{ skill: "SQL", quote: "Tuned queries in MySQL", page: 1, line: 14 }, { skill: "API design", quote: null, page: null, line: null }] },
  timeline: [], otherApplications: [], possibleDuplicates: [],
  privacy: { noticeAcceptedAt: "2026-12-01", keepForOtherJobs: false, eraseOn: null },
  can: { move: true, reject: true, reopen: false, withdraw: true, note: true, email: true, edit: true, addFile: true, readEvidence: true, draftUpdate: false, merge: true, erase: true, exportData: true },
  ...over
});
const managerCan = { move: true, reject: false, reopen: false, withdraw: false, note: true, email: false, edit: false, addFile: false, readEvidence: true, draftUpdate: false, merge: false, erase: false, exportData: false };

describe("candidate page", () => {
  const open = async (view: unknown) => {
    serve({ "/applications/a1": view, "/jobs/options": options });
    mount(createElement(HiringCandidatePage), "/app/hiring/candidates/:applicationId", "/app/hiring/candidates/a1");
    await flush();
  };

  it("shows the evidence with no score or verdict", async () => {
    await open(application());
    expect(text()).toContain("Tuned queries in MySQL");
    expect(text()).toContain("Page 1, line 14");
    expect(text()).toContain("Not found. Ask in the interview.");
    expect(text()).toContain("cannot remove every clue");
    expect(text()).not.toMatch(/\d+ of \d+ (found|skills)/);
  });

  it("hides contact, pay and hiring controls from a hiring manager", async () => {
    await open(application({ contact: null, expectedPay: null, can: managerCan }));
    expect(text()).not.toContain("asha@example.com");
    expect(text()).not.toContain("Expected pay");
    expect(text()).toContain("The résumé file itself may contain contact details.");
    for (const label of ["Reject", "Write an email", "Export data", "Erase candidate", "Edit"]) expect(button(label), label).toBeUndefined();
    expect(button("Move to Screening")).toBeTruthy();
  });

  it("says that a board sent a résumé that could not be accepted", async () => {
    await open(application({ resume: null }));
    expect(text()).toContain("No résumé yet.");
    act(() => root!.unmount());
    await open(application({ resume: null, resumeRefused: true }));
    expect(text()).toContain("Résumé missing.");
    expect(text()).toContain("Ask the person for a PDF or Word file.");
  });

  it("rejects only with a reason, keeps the note internal and sends the email choice", async () => {
    await open(application());
    post.mockResolvedValue({ data: application({ status: "REJECTED" }) });
    await click("Reject");
    expect(text()).toContain("Never sent.");
    const confirm = () => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Reject")!;
    await act(async () => { confirm().dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Choose a reason.");
    await setValue(field("Reason"), "skills");
    await setValue(field("Internal note"), "Needs more SQL");
    await act(async () => { confirm().dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/hiring/applications/a1/reject", { fromStageId: "applied", reasonId: "skills", note: "Needs more SQL", emailCandidate: false });
  });
});

describe("apply form", () => {
  const careersJob = { slug: "backend-x", title: "Backend engineer", department: "Engineering", location: "Pune", workMode: "HYBRID", employmentType: "FULL_TIME", experienceMin: 3, experienceMax: 6, closesOn: null, company: "Acme", description: "Build things.", skills: ["SQL"], process: "A call, then interviews.", questions: [], privacyNotice: "We use your details for this job only.", noticeHash: "b".repeat(64), aiNotice: [], resumeFill: false };
  const attach = async () => {
    const input = field("Your résumé");
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "cv.pdf", { type: "application/pdf" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  };
  const fill = async () => {
    await setValue(field("Full name"), "Asha Sample");
    await setValue(field("Email"), "asha@example.com");
    await setValue(field("Phone"), "+91 90000 00001");
    await attach();
    await act(async () => { document.getElementById("careers-accept")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  };
  const open = async () => {
    careers.branding.mockResolvedValue({ displayName: "Acme", hasLogo: false, logoVersion: null });
    careers.job.mockResolvedValue(careersJob);
    mount(createElement(CareersJobPage), "/careers/:slug", "/careers/backend-x?s=job-board");
    await flush();
  };

  it("asks for no photo, age or gender, sends the form and says thank you", async () => {
    careers.apply.mockResolvedValue({ received: true });
    await open();
    expect(text()).toContain("People make every hiring decision here.");
    expect([...document.querySelectorAll("label")].map((l) => l.textContent).join(" ")).not.toMatch(/photo|age\b|gender|birth/i);
    await fill();
    await click("Send application");
    expect(careers.apply).toHaveBeenCalledWith("backend-x", expect.objectContaining({ email: "asha@example.com", noticeHash: careersJob.noticeHash, source: "job-board" }), expect.any(File));
    expect(text()).toContain("Thank you. Your application is in.");
  });

  it("reloads a changed notice and keeps what was typed", async () => {
    careers.apply.mockRejectedValue({ response: { status: 409, data: { code: "HR_CAREERS_NOTICE_CHANGED" } } });
    await open();
    await fill();
    await click("Send application");
    expect(careers.job).toHaveBeenCalledTimes(2);
    expect(text()).toContain("The privacy notice changed");
    expect(field("Full name").value).toBe("Asha Sample");
    expect(document.getElementById("careers-accept")!.getAttribute("aria-checked")).toBe("false");
  });
});

describe("hiring settings", () => {
  const view = {
    version: 3,
    pipelines: [{ id: "p1", name: "Standard", archived: false, stages }],
    rejectionReasons: [...HR_DEFAULT_REJECTION_REASONS],
    sources: [],
    careers: { enabled: false, headline: "", intro: "", process: "", privacyNotice: "Notice" },
    candidateRetentionDays: 180, talentPoolDays: 365, reapplyDays: 90,
    filesReady: true, maxOpenJobs: 5, openJobs: 2, used: { pipelines: ["p1"], rejectionReasons: ["skills"], sources: [] }
  };

  it("reorders stages with buttons and saves the whole row with its version", async () => {
    serve({ "/hr/hiring/settings": view });
    put.mockRejectedValue({ response: { data: { code: "HR_HIRING_SETTINGS_CHANGED", message: "Somebody else saved these settings." } } });
    mount(createElement(HrHiringSettings, { readOnly: false }), "/s", "/s");
    await flush();
    expect(text()).toContain("Open jobs: 2. Your plan allows 5.");
    expect(button("Remove Must-have skills missing")).toBeUndefined();
    await click("Move Screening down");
    await click("Save");
    const sent = put.mock.calls[0][1] as { version: number; pipelines: Array<{ stages: Array<{ id: string }> }> };
    expect(sent.version).toBe(3);
    expect(sent.pipelines[0].stages.map((s) => s.id)).toEqual(["applied", "interview", "screening", "offer", "hired"]);
    expect(sent).not.toHaveProperty("openJobs");
    expect(text()).toContain("Somebody else saved these settings.");
    expect(button("Load the latest")).toBeTruthy();
  });
});

describe("careers header, colour and résumé box", () => {
  const careersPage = (accent: string | null) => ({ company: "Sample Works", accent, headline: "", intro: "", jobs: [{ slug: "a", title: "Backend engineer", department: "Engineering", location: "Pune", workMode: "ONSITE", employmentType: "FULL_TIME", experienceMin: 0, experienceMax: null, closesOn: null }] });
  const open = async (accent: string | null) => {
    careers.branding.mockResolvedValue({ hasLogo: false, logoVersion: null });
    careers.page.mockResolvedValue(careersPage(accent));
    mount(createElement(CareersPage), "/careers", "/careers");
    await flush();
  };

  it("names the company beside its initial when no branding is set, in the app's colour", async () => {
    await open(null);
    expect(document.querySelector("header b")!.textContent).toBe("Sample Works");
    expect(document.querySelector("[data-careers-tile]")!.textContent).toBe("S");
    expect(document.querySelector("main")!.getAttribute("style")).toBeNull();
    expect(text()).toContain("Any experience");
  });

  it("shows the contact address only when there is one", async () => {
    await open(null);
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
    careers.page.mockResolvedValue({ ...careersPage(null), contactEmail: "jobs@example.com" });
    mount(createElement(CareersPage), "/careers", "/careers");
    await flush();
    expect([...document.querySelectorAll('a[href="mailto:jobs@example.com"]')].map((a) => a.textContent)).toEqual(["jobs@example.com"]);
  });

  it("uses the page's colour, with text that reads on it", async () => {
    await open("#ffe000");
    const style = document.querySelector("main")!.style;
    expect(style.getPropertyValue("--accent-fill")).toBe("#ffe000");
    expect(style.getPropertyValue("--accent-on")).toBe("#0b1220");
    expect(contrast(style.getPropertyValue("--accent-link"), LIGHT_SURFACE)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the résumé a labelled file input that also takes a dropped file", async () => {
    careers.branding.mockResolvedValue({ hasLogo: false, logoVersion: null });
    careers.job.mockResolvedValue({ ...careersPage(null).jobs[0], company: "Sample Works", accent: null, description: "d", skills: [], process: "", questions: [], privacyNotice: "n", noticeHash: "b".repeat(64), aiNotice: [], resumeFill: false });
    mount(createElement(CareersJobPage), "/careers/:slug", "/careers/a");
    await flush();
    const input = field("Your résumé");
    expect(input.type).toBe("file");
    expect(input.tabIndex).toBe(0);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [new File(["x"], "cv.pdf", { type: "application/pdf" })] } });
    await act(async () => { input.closest("label")!.dispatchEvent(drop); });
    expect(drop.defaultPrevented).toBe(true);
    expect(text()).toContain("cv.pdf");
  });
});

describe("hiring settings, the rest", () => {
  const view = {
    version: 1,
    pipelines: [{ id: "p1", name: "Standard", archived: false, stages }],
    rejectionReasons: [...HR_DEFAULT_REJECTION_REASONS],
    sources: [],
    careers: { enabled: false, headline: "", intro: "", process: "", privacyNotice: "" },
    candidateRetentionDays: 180, talentPoolDays: 365, reapplyDays: 90,
    filesReady: true, maxOpenJobs: null, openJobs: 3, used: { pipelines: ["p1"], rejectionReasons: ["skills"], sources: [] }
  };
  const open = async (routes: Record<string, unknown> = {}) => {
    serve({ "/hr/hiring/settings": view, ...routes });
    mount(createElement(HrHiringSettings, { readOnly: false }), "/s", "/s");
    await flush();
  };

  it("says the count plainly and keeps the place of a missing remove button", async () => {
    await open();
    expect(text()).toContain("Open jobs: 3. No limit on your plan.");
    expect(document.querySelectorAll('section[aria-label="Reasons for not selecting"] [data-row-spacer]')).toHaveLength(1);
  });

  it("saves a chosen colour, and an empty one for the default", async () => {
    await open();
    put.mockResolvedValue({ data: view });
    await setValue(document.querySelector('input[type="color"]')!, "#aa3300");
    expect(document.querySelector<HTMLElement>("[data-accent-preview]")!.style.getPropertyValue("--accent-fill")).toBe("#aa3300");
    await click("Use the default colour");
    expect(document.querySelector<HTMLElement>("[data-accent-preview]")!.style.getPropertyValue("--accent-fill")).toBe("");
    await setValue(document.querySelector('input[type="color"]')!, "#aa3300");
    await click("Save");
    expect((put.mock.calls[0][1] as { careers: { accent: string } }).careers.accent).toBe("#aa3300");
  });

  it("saves a contact address and says that it is public", async () => {
    await open();
    put.mockResolvedValue({ data: view });
    expect(text()).toContain("Public: anyone can see it on the careers page");
    await setValue(field("Contact email"), "jobs@example.com");
    await click("Save");
    expect((put.mock.calls[0][1] as { careers: { contactEmail: string } }).careers.contactEmail).toBe("jobs@example.com");
  });

  it("is disabled, with the reason, while People (HR) is off", async () => {
    await open({ "/hr/status": { entitled: { core: true, hiring: true }, enabled: { core: false, hiring: false } } });
    expect(text()).toContain("People (HR) is off, so these settings cannot be changed.");
    expect(document.querySelector("fieldset")!.disabled).toBe(true);
    expect(button("Save")!.disabled).toBe(true);
  });
});

describe("HR settings by address", () => {
  it("opens the named section and scrolls to it", async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id); };
    get.mockRejectedValue(new Error("not needed here"));
    mount(createElement(HrSettingsSections, { readOnly: true }), "/s", "/s?section=hiring");
    await flush();
    expect(scrolled).toContain("people-section-hiring");
    const header = [...document.querySelectorAll("#people-section-hiring button[aria-expanded]")][0];
    expect(header.getAttribute("aria-expanded")).toBe("true");
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});

describe("hiring by address", () => {
  const status = { entitled: { core: true }, enabled: { core: true } };
  const access = { hiring: true, positions: true, canRaise: false, seesAll: false, hasAny: false, waiting: 0, recruits: false, jobs: false, refer: true };

  it("sends somebody with no part in hiring away, without an error or Try again", async () => {
    serve({ "/hr/status": status, "/requisitions/access": access, "/hr/hiring/jobs": { items: [], total: 0 } });
    mount(createElement(HiringJobsPage), "/app/hiring/jobs", "/app/hiring/jobs");
    await flush();
    expect(text()).toBe("Another page");
  });

  it("offers Try again for a failure, and not for something that is not there", () => {
    const failed = (code: number) => createElement(HrLoadError, { error: { response: { status: code } }, fallback: "No.", onRetry: async () => undefined });
    mount(failed(404), "/s", "/s");
    expect(button("Try again")).toBeUndefined();
    act(() => root!.unmount());
    mount(failed(500), "/s", "/s");
    expect(button("Try again")).toBeTruthy();
  });
});

describe("job pickers", () => {
  const row = (id: string, status: string, canAdd: boolean) => ({ id, code: id, title: "Job", status, canAdd });
  const pages = () =>
    get.mockImplementation(async (url: string, config?: { params?: { status?: string; page: number } }) => {
      if (!url.endsWith("/hr/hiring/jobs")) throw new Error(`unexpected ${url}`);
      const { status, page } = config!.params!;
      if (status === "ON_HOLD") return { data: { items: [row("HELD", "ON_HOLD", true)], total: 1 } };
      return { data: { items: [page === 1 ? row("FIRST", "OPEN", false) : row("SECOND", "OPEN", true)], total: 2 } };
    });
  const choices = () => [...document.querySelectorAll("select option")].map((o) => o.textContent);

  it("reads every page of open and held jobs and offers those a candidate can be added to", async () => {
    pages();
    mount(createElement(HrAddCandidateSheet, { jobId: null, sources: [], resumeFill: false, onClose: () => undefined }), "/s", "/s");
    await flush();
    expect(choices()).toContain("SECOND, Job");
    expect(choices()).toContain("HELD, Job");
    expect(choices()).not.toContain("FIRST, Job");
  });

  it("offers the same jobs for an import", async () => {
    pages();
    mount(createElement(HrImportCandidatesSheet, { sources: [], onClose: () => undefined }), "/s", "/s");
    await flush();
    expect(choices()).toContain("SECOND, Job");
    expect(choices()).not.toContain("FIRST, Job");
  });
});
