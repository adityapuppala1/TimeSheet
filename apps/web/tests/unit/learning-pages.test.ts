// @vitest-environment jsdom
/** Learning courses: the quiz, the package frame, the catalogue, paths, results and drafts. Invented people only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DraftsTab } from "../../src/components/learning/DraftsTab";
import { PathsTab } from "../../src/components/learning/PathsTab";
import { ResultsTab } from "../../src/components/learning/ResultsTab";
import { TeamLearning } from "../../src/components/learning/TeamLearning";
import { LearningCoursePage } from "../../src/pages/LearningCourse";
import { MyLearningPage } from "../../src/pages/MyLearning";
import { BackendHealthGate } from "../../src/components/BackendHealthGate";
import { useOutage } from "../../src/lib/buddy/outage";
import { useAuthStore } from "../../src/store/auth";

const health = { level: "healthy" };
vi.mock("../../src/hooks/use-backend-health", () => ({ useBackendHealth: () => ({ level: health.level, lastOkAt: null, newServerVersion: null, checkNow: () => undefined }) }));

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

let router: ReturnType<typeof createMemoryRouter>;
function mount(node: ReactElement, at: string, pattern?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createMemoryRouter([{ path: pattern ?? at.split("?")[0]!, element: node }], { initialEntries: [at] });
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
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  act(() => (el as HTMLElement).click());
  await flush();
};
const radio = (label: string) => [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.querySelector("input, button");
function type(label: string, value: string) {
  const el = document.getElementById([...document.querySelectorAll("label")].filter((l) => l.textContent?.startsWith(label)).at(-1)?.htmlFor ?? "")!;
  const proto = el.tagName === "SELECT" ? HTMLSelectElement : el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); });
}
const serve = (routes: Record<string, unknown>) =>
  calls.get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw new Error(`unexpected ${url}`);
  });

const row = (id: string, state: string, kind = "QUIZ", title = "Check yourself") => ({ id, kind, title, minutes: 5, required: true, preview: false, state });
const course = (lesson: ReturnType<typeof row>, patch: object = {}) => ({
  id: "c1", title: "Fire safety", summary: "What to do.", category: "Safety",
  record: { id: "r1", state: "TO_DO", optional: false, dueOn: "2027-01-31", completedOn: null, expiresOn: null },
  sections: [{ id: "s1", title: "Basics", lessons: [lesson] }], share: { done: 0, of: 1 }, next: lesson.id, waitsForHr: false, certificateId: null, can: { start: false }, ...patch
});
const lessonPage = (patch: object) => ({ id: "l1", courseId: "c1", kind: "QUIZ", title: "Check yourself", state: "STARTED", body: null, link: null, file: null, positionSeconds: 0, quiz: null, ...patch });
const quiz = { questions: 1, passPercent: 80, attempts: 2, attemptsLeft: 2, timeLimitMinutes: null, openAttemptId: null, results: [] };
const asked = { id: "q1", kind: "SINGLE", text: "Where do you meet?", options: [{ id: "o1", text: "At the gate" }, { id: "o2", text: "At your desk" }] };
const attempt = { id: "a1", number: 1, startedAt: "2027-01-10T09:00:00.000Z", endsAt: null, questions: [asked], answers: [] };
const failed = { id: "a1", number: 1, scorePercent: 0, passPercent: 80, passed: false, late: false, courseDone: false, attemptsLeft: 0, review: [{ ...asked, chosen: ["o2"], right: false, correct: null, explanation: null }] };

async function openQuiz() {
  serve({ "/mine/courses/c1": course(row("l1", "STARTED")) });
  calls.post.mockImplementation(async (url: string) => {
    if (url.endsWith("/open")) return { data: lessonPage({ quiz }) };
    if (url.endsWith("/quiz")) return { data: attempt };
    if (url.endsWith("/finish")) return { data: { open: null, result: failed } };
    throw new Error(`unexpected ${url}`);
  });
  mount(createElement(LearningCoursePage), "/app/learning/courses/c1?lesson=l1", "/app/learning/courses/:courseId");
  await flush();
  await press("Start the quiz");
}

describe("coming to a course", () => {
  const open = (state: string) => {
    serve({ "/mine/courses/c1": course(row("l1", state)) });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    router = createMemoryRouter([{ path: "/", element: createElement("p", null, "Start") }, { path: "/app/learning/courses/:courseId", element: createElement(LearningCoursePage) }], { initialEntries: ["/"] });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
  };
  it("puts the focus on the course, because the link that was pressed is gone", async () => {
    open("OPEN");
    await act(async () => { await router.navigate("/app/learning/courses/c1"); });
    await flush();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain("What to do.");
  });
});

describe("an External account", () => {
  it("is offered no catalogue, even by its address", async () => {
    serve({ "/hr/status": { entitled: {}, enabled: {}, learner: false }, "/hr/learning/mine": { courses: [], paths: [], suggestions: [], certificates: [] } });
    mount(createElement(MyLearningPage), "/app/learning?tab=catalogue");
    await flush();
    expect(text()).toContain("You have no courses yet");
    expect(text()).not.toMatch(/catalogue/i);
    expect(calls.get.mock.calls.some(([url]) => String(url).includes("catalogue"))).toBe(false);
  });
});

describe("a quiz", () => {
  it("keeps an answer over a lost connection, and shows no right answer after the last failed attempt", async () => {
    calls.put.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ data: { open: attempt, result: null } });
    await openQuiz();
    await click(radio("At your desk"));
    expect(text()).toContain("Not saved yet.");
    expect((radio("At your desk") as HTMLInputElement).checked).toBe(true);
    act(() => { window.dispatchEvent(new Event("online")); });
    await flush();
    expect(calls.put).toHaveBeenCalledTimes(2);
    expect(text()).toContain("Your answers are saved.");
    const pages = () => calls.get.mock.calls.filter(([url]) => String(url).endsWith("/mine/courses/c1")).length;
    const before = pages();
    await press("Finish");
    // The course beside the result is asked for again at once.
    expect(pages()).toBeGreaterThan(before);
    expect(calls.post.mock.calls.filter((c) => String(c[0]).endsWith("/finish")).at(-1)).toEqual(["/hr/learning/mine/attempts/a1/finish", { answers: [{ questionId: "q1", optionIds: ["o2"] }] }]);
    expect(text()).toContain("Not passed");
    expect(text()).toContain("No attempt is left. Ask HR if you need another one.");
    expect(text()).toContain("Wrong");
    expect(text()).not.toContain("Correct");
    // Nothing answered is in the address or kept in the browser.
    expect(router.state.location.search + JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/o2|q1/);
  });

  it("asks before finishing with a question that has no answer", async () => {
    await openQuiz();
    await press("Finish");
    expect(text()).toContain("1 question has no answer and counts as wrong.");
    expect(calls.post.mock.calls.map((c) => c[0]).filter((u) => String(u).endsWith("/finish"))).toHaveLength(0);
  });
});

describe("a quiz without a connection", () => {
  const gate = () => {
    const root2 = createRoot(document.body.appendChild(document.createElement("div")));
    const client = new QueryClient();
    act(() => root2.render(createElement(QueryClientProvider, { client }, createElement(BackendHealthGate))));
    return () => act(() => root2.unmount());
  };
  const overlay = () => text().includes("Can't reach the server") || text().includes("Can’t reach the server");
  const finishes = () => calls.post.mock.calls.filter((c) => String(c[0]).endsWith("/finish"));
  const browser = (online: boolean) => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
    act(() => void window.dispatchEvent(new Event(online ? "online" : "offline")));
  };
  beforeEach(() => {
    health.level = "down";
  });
  afterEach(() => {
    health.level = "healthy";
    browser(true);
    vi.restoreAllMocks();
    useOutage.setState({ level: "healthy", quizOpen: false });
  });

  it("stays usable: the overlay is not put over it, and is back once it is left", async () => {
    calls.put.mockRejectedValue(new Error("offline"));
    const away = gate();
    await flush();
    expect(overlay()).toBe(true);
    await openQuiz();
    expect(overlay()).toBe(false);
    await click(radio("At your desk"));
    expect((radio("At your desk") as HTMLInputElement).checked).toBe(true);
    expect(text()).toContain("your answers are kept here and sent when the connection is back");
    act(() => root!.unmount());
    root = undefined;
    await flush();
    expect(overlay()).toBe(true);
    away();
  });

  it("finishes by itself when the connection is back, once, with the answers given last", async () => {
    calls.put.mockRejectedValue(new Error("offline"));
    await openQuiz();
    browser(false);
    await click(radio("At the gate"));
    await click(radio("At your desk"));
    await press("Finish");
    expect(text()).toContain("the quiz is finished by itself when the connection is back");
    expect(text()).toContain("Where do you meet?");
    expect(finishes()).toHaveLength(0);
    calls.put.mockResolvedValue({ data: { open: attempt, result: null } });
    browser(true);
    act(() => void window.dispatchEvent(new Event("online")));
    await flush();
    await flush();
    expect(finishes()).toEqual([["/hr/learning/mine/attempts/a1/finish", { answers: [{ questionId: "q1", optionIds: ["o2"] }] }]]);
    expect(text()).toContain("Not passed");
  });

  it("can be taken back while it waits", async () => {
    calls.put.mockRejectedValue(new Error("offline"));
    await openQuiz();
    browser(false);
    await click(radio("At your desk"));
    await press("Finish");
    const waiting = button("Don't finish yet")!;
    waiting.focus();
    await press("Don't finish yet");
    expect(document.activeElement).toBe(button("Finish"));
    calls.put.mockResolvedValue({ data: { open: attempt, result: null } });
    browser(true);
    await flush();
    expect(finishes()).toHaveLength(0);
    expect(text()).toContain("Your answers are saved.");
  });
});

describe("a package lesson", () => {
  async function open(record: object, launch: () => Promise<unknown>) {
    serve({ "/mine/courses/c1": course(row("l1", "STARTED", "SCORM", "Module"), record) });
    calls.post.mockImplementation(async (url: string) => (url.endsWith("/open") ? { data: lessonPage({ kind: "SCORM", title: "Module" }) } : launch()));
    mount(createElement(LearningCoursePage), "/app/learning/courses/c1?lesson=l1", "/app/learning/courses/:courseId");
    await flush();
    await press("Open the package");
  }

  it("frames it without the right to take over the window", async () => {
    await open({}, async () => ({ data: { url: "https://packages.example.test/p/abc/" } }));
    const frame = document.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin");
    expect(frame.getAttribute("src")).toBe("https://packages.example.test/p/abc/");
    expect(document.querySelector("article button")?.textContent ?? "").not.toBe("Mark as done");
  });

  it("says why when packages can't be played here", async () => {
    await open({}, async () => Promise.reject({ response: { status: 409, data: { code: "HR_LEARNING_PACKAGES_OFF", message: "No separate address for packages is set up." } } }));
    expect(text()).toContain("No separate address for packages is set up.");
    expect(document.querySelector("iframe")).toBeNull();
  });
});

describe("the catalogue", () => {
  it("is empty for an account that has no courses", async () => {
    serve({ "/mine": { courses: [], paths: [], suggestions: [], certificates: [] }, "/mine/catalogue": { items: [], categories: [], total: 0, page: 1, pageSize: 24 } });
    mount(createElement(MyLearningPage), "/app/learning?tab=catalogue");
    await flush();
    expect(document.querySelectorAll("a[href^='/app/learning/courses/']")).toHaveLength(0);
    expect(calls.post).not.toHaveBeenCalled();
  });
});

const path = { id: "p1", version: 1, title: "New joiner", summary: "", archived: false, courses: [{ courseId: "c1", title: "Fire safety", dueDays: 14, published: true }], counts: { active: 0, done: 0 }, rules: [], people: [] };

describe("assigning a path", () => {
  it("says that the first courses are still on the way", async () => {
    serve({ "/paths": { items: [path] }, "/paths/p1": path });
    calls.post.mockResolvedValue({ data: path });
    mount(createElement(PathsTab, { courses: [] }), "/app/people/learning");
    await flush();
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("New joiner")));
    await press("Assign");
    type("Who gets it?", "NEW_JOINER");
    await flush();
    await press("Assign");
    expect(calls.post.mock.calls[0]).toEqual(["/hr/learning/paths/p1/assign", { kind: "NEW_JOINER" }]);
    expect(text()).toContain("Their first courses and messages are on the way");
  });
});

const person = { id: "u1", name: "Ravi Test", email: "ravi@example.test", designationName: null, departmentName: null };
const results = { courseId: "c1", title: "Fire safety", people: [{ recordId: "r1", person, state: "TO_DO", share: { done: 1, of: 2 }, completedOn: null, certificateId: null, quizzes: [{ lessonId: "l1", title: "Check yourself", attempts: 2, best: 40, passed: false, latestAttemptId: "a1", attemptsLeft: 0 }] }] };

describe("results of a course", () => {
  it("opens somebody's answers only after saying that it is recorded", async () => {
    serve({ "/courses/c1/results": results, "/attempts/a1": { ...failed, review: null } });
    mount(createElement(ResultsTab, { courseId: "c1" }), "/app/people/learning/courses/c1");
    await flush();
    await press("Latest answers");
    expect(text()).toContain("That you opened them is recorded.");
    expect(calls.get.mock.calls.map((c) => c[0])).not.toContain("/hr/learning/attempts/a1");
    await press("Open");
    expect(calls.get.mock.calls.map((c) => c[0])).toContain("/hr/learning/attempts/a1");
  });

  it("asks why before allowing one more attempt", async () => {
    serve({ "/courses/c1/results": results });
    calls.post.mockResolvedValue({ data: results });
    mount(createElement(ResultsTab, { courseId: "c1" }), "/app/people/learning/courses/c1");
    await flush();
    await press("Allow one more attempt");
    await press("Allow");
    expect(calls.post).not.toHaveBeenCalled();
    type("Why", "The network failed during the quiz.");
    await press("Allow");
    expect(calls.post.mock.calls[0]).toEqual(["/hr/learning/attempts/more", { recordId: "r1", lessonId: "l1", reason: "The network failed during the quiz." }]);
  });
});

describe("AI drafts", () => {
  it("shows that AI help is off and offers no new draft", async () => {
    serve({ "/drafts": { items: [], aiHelp: false } });
    mount(createElement(DraftsTab, { courses: [] }), "/app/people/learning");
    await flush();
    expect(text()).toContain("AI drafts are switched off, or no AI is set up");
    expect(button("New draft")).toBeUndefined();
  });
});

describe("a manager", () => {
  const team = { items: [], people: [person], suggestions: [], can: { suggest: false } };
  it("may suggest only when the server says so", async () => {
    serve({ "/team": team });
    mount(createElement(TeamLearning), "/app/team/training");
    await flush();
    expect(text()).toContain("Courses with lessons");
    expect(button("Suggest a course")).toBeUndefined();
  });
});
