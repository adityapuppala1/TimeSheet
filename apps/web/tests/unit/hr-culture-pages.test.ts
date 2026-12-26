// @vitest-environment jsdom
/** Announcements, surveys and training: the pages of an employee, a manager and HR. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { HR_SURVEY_ANONYMOUS_PROMISE, HR_SURVEY_NAMED_WARNING, hrSurveyAnsweredText } from "@timesheet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudienceField } from "../../src/components/people/AudienceField";
import { AnnouncementsPage } from "../../src/pages/Announcements";
import { MyTrainingPage } from "../../src/pages/MyTraining";
import { PeopleAnnouncementsPage } from "../../src/pages/PeopleAnnouncements";
import { PeopleSurveysPage } from "../../src/pages/PeopleSurveys";
import { PeopleTrainingPage } from "../../src/pages/PeopleTraining";
import { SurveysPage } from "../../src/pages/Surveys";
import { TeamTrainingPage } from "../../src/pages/TeamTraining";
import { useAuthStore } from "../../src/store/auth";

const calls = { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() };
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => calls.get(...a), post: (...a: unknown[]) => calls.post(...a), put: (...a: unknown[]) => calls.put(...a), delete: (...a: unknown[]) => calls.del(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const fn of Object.values(calls)) fn.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "HR", permissions: ["hr:view", "hr:manage"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function mount(node: ReactElement, at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: at.split("?")[0], element: node }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === label).at(-1);
const press = async (label: string) => {
  const found = button(label);
  expect(found, label).toBeDefined();
  act(() => found!.click());
  await flush();
};
function type(el: Element, value: string) {
  const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement }[el.tagName] ?? HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); });
}
const field = (label: string) => document.getElementById([...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.htmlFor ?? "")!;
const serve = (routes: Record<string, unknown>) =>
  calls.get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw new Error(`unexpected ${url}`);
  });

describe("announcements", () => {
  const item = { id: "a1", title: "New travel rules", body: "Book ahead.\nSee https://example.com/travel", publishedAt: "2026-12-20T09:00:00.000Z", expiresAt: null, needsConfirm: true, round: 2, read: false, confirmedAt: null, changedSince: false };
  it("counts opening as read, once, and confirms the round that was read", async () => {
    serve({ "/mine": { items: [item], unread: 1, toConfirm: 1 } });
    const after = { items: [{ ...item, read: true }], unread: 0, toConfirm: 1 };
    calls.post.mockResolvedValue({ data: after });
    mount(createElement(AnnouncementsPage), "/app/announcements");
    await flush();
    expect(text()).toContain("1 not read, 1 to confirm.");
    expect(calls.post).not.toHaveBeenCalled();
    act(() => document.querySelector<HTMLButtonElement>("article h2 button")!.click());
    await flush();
    expect(calls.post.mock.calls).toEqual([["/hr/announcements/mine/a1/read", {}]]);
    expect(document.querySelector<HTMLAnchorElement>("article a")!.rel).toContain("noopener");
    await press("I have read this");
    expect(calls.post).toHaveBeenLastCalledWith("/hr/announcements/mine/a1/confirm", { round: 2 });
  });

  it("asks before it publishes, and says who gets it", async () => {
    const view = { id: "a1", version: 3, title: "New travel rules", body: "Book ahead.", state: "DRAFT", audience: { kind: "DEPARTMENT", ids: ["d1"], text: "Sales" }, needsConfirm: true, sendEmail: true, publishAt: null, expiresAt: null, author: "Meera Test", counts: null, can: { edit: true, publish: true, withdraw: false, remove: true, remind: false } };
    serve({ "/hr/announcements": { items: [], total: 0, page: 1, pageSize: 25, aiHelp: true, can: { write: true } }, "/a1": view });
    calls.post.mockResolvedValue({ data: view });
    mount(createElement(PeopleAnnouncementsPage), "/app/people/announcements?id=a1");
    await flush();
    await press("Publish");
    expect(calls.post).not.toHaveBeenCalled();
    expect(text()).toContain("People see it at once. It is for: Sales. A notice and an email go out.");
    await press("Publish");
    expect(calls.post).toHaveBeenCalledWith("/hr/announcements/a1/publish", { version: 3 });
  });
});

const QUESTIONS = [
  { id: "q1", kind: "RATING", text: "How is your workload?", required: true, options: [] },
  { id: "q2", kind: "TEXT", text: "What would help?", required: false, options: [] }
];
describe("answering a survey", () => {
  const survey = { id: "s1", title: "Pulse", intro: "", anonymous: true, closesAt: "2027-01-20T12:00:00.000Z", questions: QUESTIONS, answered: false };

  it("says the promise first, names what is missing, and sends the promise with the answers", async () => {
    serve({ "/mine": { items: [survey], waiting: 1 } });
    calls.post.mockResolvedValue({ data: { items: [{ ...survey, answered: true }], waiting: 0 } });
    mount(createElement(SurveysPage), "/app/surveys");
    await flush();
    expect(text().indexOf(HR_SURVEY_ANONYMOUS_PROMISE)).toBeGreaterThan(-1);
    expect(text().indexOf(HR_SURVEY_ANONYMOUS_PROMISE)).toBeLessThan(text().indexOf("How is your workload?"));
    await press("Send my answers");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Choose a number.");
    expect(calls.post).not.toHaveBeenCalled();
    act(() => document.querySelector<HTMLInputElement>('input[type="radio"][value="4"]')!.click());
    type(document.querySelector("textarea")!, "  Fewer meetings ");
    await press("Send my answers");
    expect(text()).toContain("the app does not know which ones are yours");
    await press("Send");
    expect(calls.post).toHaveBeenCalledWith("/hr/surveys/mine/s1/answers", { anonymous: true, answers: [{ questionId: "q1", value: "4", text: "" }, { questionId: "q2", value: null, text: "Fewer meetings" }] });
    expect(text()).toContain("Your answers are in and can't be changed.");
    expect(document.querySelector("form")).toBeNull();
  });

  it("warns when it is not anonymous", async () => {
    serve({ "/mine": { items: [{ ...survey, anonymous: false }], waiting: 1 } });
    mount(createElement(SurveysPage), "/app/surveys");
    await flush();
    expect(text()).toContain(HR_SURVEY_NAMED_WARNING);
    expect(text()).not.toContain(HR_SURVEY_ANONYMOUS_PROMISE);
  });
});

describe("the small words of a count", () => {
  it("says one has and two have, and never a small number of an open anonymous survey", async () => {
    const news = { id: "a1", version: 3, title: "Rules", body: "Text.", state: "LIVE", audience: { kind: "ALL", ids: [], text: "Everybody" }, needsConfirm: true, sendEmail: true, publishAt: "2026-12-20T09:00:00.000Z", expiresAt: null, author: "Meera Test", counts: { people: 9, read: 2, confirmed: 1 }, can: { edit: true, publish: false, withdraw: true, remove: false, remind: true } };
    serve({ "/hr/announcements": { items: [], total: 0, page: 1, pageSize: 25, aiHelp: false, can: { write: true } }, "/a1": news, "/a1/people": { items: [], total: 0, page: 1, pageSize: 25 } });
    mount(createElement(PeopleAnnouncementsPage), "/app/people/announcements?id=a1");
    await flush();
    expect(text()).toContain("2 of 9 have read it, 1 has confirmed.");
    expect(hrSurveyAnsweredText({ people: 40, answered: null })).toBe("Fewer than 5 of 40");
    expect(hrSurveyAnsweredText({ people: 40, answered: 9 })).toBe("9 of 40");
    expect(hrSurveyAnsweredText({ people: 40, answered: 5, atLeast: true })).toBe("At least 5 of 40");
  });
  it("says under the list of roles that an extra role counts", () => {
    mount(createElement(AudienceField, { value: { kind: "ROLE", ids: [] }, onChange: () => undefined, options: { departments: [], sites: [], roles: [{ id: "HR", name: "HR" }] } as never, count: async () => 1 }), "/x");
    expect(text()).toContain("Everybody who holds one of these roles gets it, also as an extra role.");
  });
});

describe("a survey for HR", () => {
  const view = { id: "s1", version: 4, title: "Pulse", intro: "", state: "CLOSED", anonymous: true, audience: { kind: "ALL", ids: [], text: "Everybody" }, opensAt: "2026-12-01T09:00:00.000Z", closesAt: "2026-12-10T09:00:00.000Z", questions: QUESTIONS, breakdown: "DEPARTMENT", counts: { people: 20, answered: 9 }, can: { edit: false, publish: false, close: false, extend: false, remove: false, remind: false } };
  const list = { items: [], can: { write: true } };
  const results = {
    state: "SHOWN",
    anonymous: true,
    breakdown: "DEPARTMENT",
    counts: view.counts,
    questions: [
      { id: "q1", kind: "RATING", text: "How is your workload?", answers: 9, options: ["1", "2", "3", "4", "5"], counts: [0, 1, 2, 4, 2], mean: 3.8, split: { groups: [], others: [0, 1, 2, 4, 2] }, texts: null, named: null },
      { id: "q2", kind: "TEXT", text: "What would help?", answers: null, options: [], counts: null, mean: null, split: null, texts: null, named: null }
    ],
    aiQuestions: []
  };

  it("shows the figures, puts small groups together and hides what is too few", async () => {
    serve({ "/hr/surveys": list, "/results": results, "/s1": view });
    mount(createElement(PeopleSurveysPage), "/app/people/surveys?id=s1");
    await flush();
    for (const words of ["9 of 20", "9 answers, 3.8 of 5 on average", "Smaller groups together", "Fewer than 5 people answered, so nothing is shown."]) expect(text(), words).toContain(words);
    expect(button("Find the themes")).toBeUndefined();
  });

  it("shows no results of an open anonymous survey, and warns that closing is for good", async () => {
    serve({ "/hr/surveys": list, "/results": { ...results, state: "NOT_CLOSED", questions: [] }, "/s1": { ...view, state: "OPEN", can: { ...view.can, close: true, extend: true, remind: true } } });
    calls.post.mockResolvedValue({ data: { reminded: 11 } });
    mount(createElement(PeopleSurveysPage), "/app/people/surveys?id=s1");
    await flush();
    expect(text()).toContain("show after it has closed");
    await press("Close now");
    expect(text()).toContain("it can't be opened again");
    await press("Cancel");
    await press("Remind now");
    await press("Send reminder");
    expect(calls.post).toHaveBeenCalledWith("/hr/surveys/s1/remind", {});
  });

  it("starts anonymous when the workspace says so, and checks the form before it asks the server", async () => {
    serve({ "/hr/surveys": list, "/options": { departments: [], sites: [], roles: [], anonymousByDefault: true } });
    calls.post.mockImplementation(async (url: string) => ({ data: url.endsWith("/count") ? { people: 12 } : view }));
    mount(createElement(PeopleSurveysPage), "/app/people/surveys");
    await flush();
    await press("New survey");
    expect(text()).toContain(HR_SURVEY_ANONYMOUS_PROMISE);
    await press("Save draft");
    expect(text()).toContain("Write a title.");
    expect(text()).toContain("Write the question.");
    type(field("Title"), "Pulse");
    type([...document.querySelectorAll<HTMLElement>("fieldset input")].find((el) => (el as HTMLInputElement).maxLength === 300)!, "How is work?");
    await press("Save draft");
    const [url, body] = calls.post.mock.calls.at(-1)! as [string, { anonymous: boolean; questions: { text: string }[] }];
    expect(url).toBe("/hr/surveys");
    expect(body).toMatchObject({ title: "Pulse", anonymous: true, breakdown: "NONE", questions: [{ kind: "RATING", text: "How is work?", options: [] }] });
  });
});

const NO = { finish: false, upload: false, check: false, takeBack: false, linkGoal: false, chooseSession: false };
const record = (over: object = {}) => ({
  id: "r1", version: 2, person: { id: "u1", name: "Ana Test", avatarUrl: null, active: true }, department: "Sales",
  course: { id: "c1", title: "First aid", summary: "", provider: "Red Cross", link: "https://example.com/aid", needsCertificate: true },
  state: "OVERDUE", dueOn: "2026-12-01", completedOn: null, expiresOn: null, returnNote: "", session: null, certificate: null, goal: null, can: NO, ...over
});
const SESSION = { id: "x1", startsAt: "2027-02-01T09:00:00.000Z", endsAt: "2027-02-01T12:00:00.000Z", place: "Room 1", seats: 8, taken: 8, cancelled: false };

describe("my training", () => {
  it("says why a certificate came back, books a seat and offers no full session", async () => {
    const item = { ...record({ returnNote: "The name is cut off.", can: { ...NO, upload: true, chooseSession: true } }), sessions: [SESSION, { ...SESSION, id: "x2", taken: 3 }] };
    serve({ "/mine": { items: [item], goals: [] } });
    calls.post.mockResolvedValue({ data: { items: [item], goals: [] } });
    mount(createElement(MyTrainingPage), "/app/training");
    await flush();
    for (const words of ["1 course to do.", "Overdue", "The name is cut off.", "5 of 8 seats free"]) expect(text(), words).toContain(words);
    const select = field("Choose a session") as HTMLSelectElement;
    expect([...select.options].find((o) => o.value === "x1")!.disabled).toBe(true);
    type(select, "x2");
    await flush();
    expect(calls.post).toHaveBeenCalledWith("/hr/training/mine/r1/session", { version: 2, sessionId: "x2" });
    expect(button("I have done it")).toBeUndefined();
  });

  it("does not send a certificate without a file", async () => {
    serve({ "/mine": { items: [{ ...record({ can: { ...NO, upload: true } }), sessions: [] }], goals: [] } });
    mount(createElement(MyTrainingPage), "/app/training");
    await flush();
    await press("Add the certificate");
    await press("Send to HR");
    expect(text()).toContain("Choose the certificate first.");
    expect(calls.post).not.toHaveBeenCalled();
  });
});

describe("training of others", () => {
  it("opens a manager's page on what is late", async () => {
    serve({ "/team": { items: [record(), record({ id: "r2", state: "DONE", completedOn: "2026-11-01", person: { id: "u2", name: "Ben Test", avatarUrl: null, active: true } })], counts: { people: 2, open: 1, overdue: 1, expiring: 0 } } });
    mount(createElement(TeamTrainingPage), "/app/team/training");
    await flush();
    expect(text()).toContain("Ana Test");
    expect(text()).not.toContain("Ben Test");
    await press("Everything");
    expect(text()).toContain("Ben Test");
  });

  const course = { id: "c1", version: 1, archived: false, title: "First aid", summary: "", provider: "", link: "", needsCertificate: true, validMonths: 24, selfComplete: true, counts: { open: 1, overdue: 1, done: 4, toCheck: 1 } };
  it("lets HR send a certificate back only with a reason", async () => {
    serve({ "/hr/training": { courses: [course], can: { write: true } }, "/options": { departments: [], designations: [] }, "/records": { items: [record({ state: "CHECK", certificate: { id: "f1", name: "aid.pdf", mime: "application/pdf", sizeBytes: 900 }, can: { ...NO, check: true } })], total: 1, page: 1, pageSize: 50 } });
    calls.post.mockResolvedValue({ data: { ok: true } });
    mount(createElement(PeopleTrainingPage), "/app/people/training?tab=people&course=c1");
    await flush();
    expect(calls.get).toHaveBeenCalledWith("/hr/training/records", { params: { courseId: "c1", state: undefined, departmentId: undefined, q: undefined, page: "1" } });
    await press("Open");
    expect(text()).toContain("aid.pdf");
    await press("Send back");
    expect(button("Send back")!.disabled).toBe(true);
    type(field("What is wrong with it?"), "It has no date.");
    await press("Send back");
    expect(calls.post).toHaveBeenCalledWith("/hr/training/records/r1/check", { decision: "SEND_BACK", version: 2, note: "It has no date." });
  });

  it("gives a course to a department with days instead of a date", async () => {
    serve({ "/hr/training": { courses: [course], can: { write: true } }, "/options": { departments: [{ id: "d1", name: "Sales" }], designations: [] }, "/courses/c1": { ...course, sessions: [SESSION], rules: [] } });
    calls.post.mockResolvedValue({ data: { added: 3, skipped: 1 } });
    mount(createElement(PeopleTrainingPage), "/app/people/training?course=c1");
    await flush();
    expect(text()).toContain("A certificate, checked by HR");
    await press("Give this course");
    type(field("Who gets it?"), "DEPARTMENT");
    await flush();
    await press("Give the course");
    expect(text()).toContain("Choose one.");
    type(field("Department"), "d1");
    await press("Give the course");
    expect(calls.post).toHaveBeenCalledWith("/hr/training/courses/c1/assign", { kind: "DEPARTMENT", ids: ["d1"], dueDays: 30 });
  });
});
