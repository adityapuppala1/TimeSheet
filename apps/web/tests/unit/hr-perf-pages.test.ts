// @vitest-environment jsdom
/** Performance screens: the goal sheet, the manager's review, a lost race and calibration. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_PERF_DEFAULT_SETTINGS, hrPerfCycleDefaults, type HrPerfEntryView } from "@timesheet/shared";
import { HrCycleProgress } from "../../src/components/performance/HrCycleProgress";
import { HrCycleForm } from "../../src/components/performance/HrCycleForm";
import { HrCalibration } from "../../src/components/performance/HrCalibration";
import { PerfEntryPage } from "../../src/pages/PerfEntry";
import { PerfMyGoalsPage } from "../../src/pages/PerfMyGoals";
import { PerfPlanPage, PerfPlansPage } from "../../src/pages/PerfPlans";
import { hrPerfApi } from "../../src/services/hr-perf-api";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of [get, post, put, del]) mock.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "MANAGER", permissions: [] } as never, hydrated: true } as never);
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
  return qc;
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
const field = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText));
  expect(label, labelText).toBeTruthy();
  return document.getElementById(label!.getAttribute("for")!) as HTMLTextAreaElement;
};
const type = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const person = { id: "p1", name: "Ishaan Test" };
const scale = HR_PERF_DEFAULT_SETTINGS.scales[0]!;
const goalOf = (id: string, title: string, weight: number) => ({ id, title, description: "", category: "", weight, measure: "Measured", dueOn: "2026-12-01", link: null, linked: null, checkIns: [] });
const can = { editGoals: false, submitGoals: false, withdrawGoals: false, decideGoals: false, changeGoals: false, checkIn: false, editSelf: false, editReview: true, askPeers: false, acknowledge: false, reopen: [], leaveGoalsOut: false, leaveOut: false, withdrawResult: false, startPlan: false, aiGoalWording: false, aiComment: false, aiGaps: false };
const step = { startsOn: "2026-07-01", dueOn: "2027-01-15" };
const entry = {
  id: "e1",
  version: 3,
  as: "REVIEWER",
  person,
  designation: "Engineer",
  reviewer: { id: "me1", name: "Meera Test" },
  cycle: { id: "c1", name: "H2 2026", periodStart: "2026-07-01", periodEnd: "2026-12-31", status: "OPEN", phases: { GOALS: step, SELF: step, PEER: null, REVIEW: step, CALIBRATION: null }, publishOn: "2027-01-29", goalsWeight: 70, competenciesWeight: 30 },
  scale,
  competencies: [{ id: "c-1", name: "Teamwork", description: "" }],
  state: "ACTIVE",
  goalsLeftOut: false,
  sheet: { status: "APPROVED", version: 2, goals: [goalOf("g1", "Release the API", 60), goalOf("g2", "Fewer tickets", 40)], submittedAt: null, decidedAt: null, decidedBy: null, note: "", changes: [] },
  self: null,
  review: null,
  peers: null,
  workFacts: { ticketsClosed: 96, onTimeRate: 91, approvedHours: 1012 },
  result: null,
  ratingChanges: [],
  hrNotes: [],
  goalCategories: [],
  can
} as unknown as HrPerfEntryView;

const openReview = async () => {
  get.mockImplementation(async () => ({ data: entry }));
  mount(createElement(PerfEntryPage), "/app/reviews/:entryId", "/app/reviews/e1?tab=review");
  await flush();
};
const rate = async (group: string, value: number) => {
  const found = document.querySelector(`[role="group"][aria-label="${group}"]`)!;
  await act(async () => { (found.querySelectorAll("button")[value - 1] as HTMLButtonElement).click(); });
};

describe("manager review", () => {
  it("shows the mockup's parts and works the score out by weight", async () => {
    await openReview();
    expect(text()).toContain("Review: Ishaan Test");
    expect(text()).toContain("70% of score");
    expect(text()).toContain("30% of score");
    expect(text()).toContain("Work in this period");
    expect(text()).toContain("For context only.");
    expect(text()).toContain("1,012");
    expect(button("Save draft")).toBeTruthy();
    await rate("Rating of Release the API", 4);
    await rate("Rating of Fewer tickets", 5);
    await rate("Rating of Teamwork", 3);
    // goals 4.40, competencies 3.00, 70/30
    expect(text()).toContain("3.98");
    expect(text()).not.toContain("AI draft");
  });

  it("does not submit with gaps and names them", async () => {
    await openReview();
    await click("Submit review");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Write what this person does well.");
    expect(text()).toContain("Rate “Teamwork”.");
    // A filled field loses its message without another try.
    await rate("Rating of Teamwork", 4);
    expect(text()).not.toContain("Rate “Teamwork”.");
    expect(text()).toContain("Write what this person does well.");
  });

  it("keeps the text after a lost race and offers the latest", async () => {
    await openReview();
    put.mockRejectedValue({ response: { status: 409, data: { code: "HR_PERF_CHANGED", message: "Somebody else saved this review." } } });
    await type(field("Strengths"), "Explains clearly");
    await click("Save draft");
    expect(text()).toContain("Somebody else saved this review.");
    expect(text()).toContain("Your text is still here");
    expect(button("Load the latest")).toBeTruthy();
    expect(field("Strengths").value).toBe("Explains clearly");
  });

  it("saves once with the version it read", async () => {
    await openReview();
    put.mockResolvedValue({ data: { version: 1, savedAt: "2026-12-25T10:00:00.000Z" } });
    await type(field("What to improve"), "Ask earlier");
    await click("Save draft");
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]![1]).toMatchObject({ version: 0, content: { improvements: "Ask earlier" } });
    expect(text()).toContain("Draft saved");
  });
});

describe("a review nobody has written", () => {
  it("says what it waits for instead of showing empty cards", async () => {
    const blank = { status: "DRAFT", version: 0, submittedAt: null, by: null, score: null, returnedNote: "", content: { goals: [], competencies: [], strengths: "", improvements: "", development: "", promotion: { suggested: false, note: "" } } };
    get.mockImplementation(async () => ({ data: { ...entry, review: blank, sheet: { ...entry.sheet!, status: "DRAFT" }, can: { ...can, editReview: false } } }));
    mount(createElement(PerfEntryPage), "/app/reviews/:entryId", "/app/reviews/e1?tab=review");
    await flush();
    expect(text()).toContain("The review starts once the goals are approved.");
    expect(text()).not.toContain("Not rated");
  });
});

describe("calibration", () => {
  const view = {
    cycle: { id: "c1", name: "H2 2026", version: 1 },
    scale,
    rows: [{ entryId: "e1", person, designation: "Engineer", reviewer: { id: "r1", name: "Kiran Test" }, selfScore: 3, score: 4.4, managerRating: 4, finalRating: 4, locked: false, flags: ["SELF_DIFFERS"] }],
    grid: [{ reviewer: { id: "r1", name: "Kiran Test" }, counts: [0, 0, 0, 1, 0] }],
    total: [0, 0, 0, 1, 0],
    waiting: 2,
    callerIsIn: false,
    can: { change: true, finish: true, reopen: false }
  };
  const cycle = { id: "c1", name: "H2 2026", cycle: { publishOn: "2027-01-29" }, can: { exportRatings: false } } as never;

  it("moves a person only when a rating is chosen and a reason given", async () => {
    get.mockImplementation(async () => ({ data: view }));
    mount(createElement(HrCalibration, { cycle }), "/c", "/c");
    await flush();
    expect(text()).toContain("1 of 3 reviews submitted");
    expect(text()).toContain("Ratings by manager");
    expect(text()).toContain("guide 25%");
    expect(text()).toContain("People to discuss");
    expect(document.querySelector('[data-testid="perf-discuss-head"]')?.textContent).toBe("PersonManagerSelfManager ratingWhyFinal rating");
    const trigger = button("Final rating for Ishaan Test: 4. Change")!;
    await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await flush();
    expect(post).not.toHaveBeenCalled();
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent?.startsWith("5 ·")) as HTMLElement;
    await act(async () => { item.click(); });
    await flush();
    expect(text()).toContain("Change Ishaan Test from 4 to 5");
    await click("Change rating");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Write something first.");
    post.mockResolvedValue({ data: view });
    await type(field("Why the rating changes"), "Led the release");
    expect(text()).not.toContain("Write something first.");
    await click("Change rating");
    expect(post.mock.calls[0]).toEqual(["/hr/performance/entries/e1/final-rating", { from: 4, to: 5, reason: "Led the release" }]);
  });
});

const refused = (status: number, data: object = {}) => ({ response: { status, data } });
const openEntry = async (view: unknown, tab = "review") => {
  get.mockImplementation(async (url: string) => ({ data: url === "/hr/status" ? { enabled: {}, entitled: {} } : view }));
  const qc = mount(createElement(PerfEntryPage), "/app/reviews/:entryId", `/app/reviews/e1?tab=${tab}`);
  await flush();
  return qc;
};
const refetch = async (qc: QueryClient) => {
  await act(async () => { await qc.invalidateQueries(); });
  await flush();
};
/** Types a name into a search picker and picks what it finds; the search waits a moment after the last key. */
const pick = async (label: string, name: string) => {
  await type(field(label), name);
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  await flush();
  await click(name);
};

describe("named peer feedback", () => {
  it("tells a declined request from one that is waiting", async () => {
    const asked = [["Asha Test", true, false], ["Bela Test", false, true], ["Chand Test", false, false]].map(([name, answered, declined], i) => ({ person: { id: `q${i}`, name }, answered, declined }));
    get.mockImplementation(async () => ({ data: { ...entry, peers: { anonymous: false, asked, received: 1, shown: "YES", minimum: null, answers: [] } } }));
    mount(createElement(PerfEntryPage), "/app/reviews/:entryId", "/app/reviews/e1?tab=review");
    await flush();
    const words = [...document.querySelectorAll('ul[aria-label="People asked"] li')].map((li) => li.textContent);
    expect(words).toEqual(["Asha TestAnswered", "Bela TestDeclined", "Chand TestWaiting"]);
  });
});

describe("anonymous peer feedback", () => {
  const found = ["Asha Test", "Bela Test", "Chand Test", "Dev Test"].map((name, i) => ({ id: `q${i}`, name }));
  const round = (asked: unknown[]) => ({ ...entry, can: { ...can, askPeers: true }, peers: { anonymous: true, asked, received: null, shown: "HIDDEN_UNTIL_DUE", minimum: 3, answers: [] } });
  const serve = (view: unknown) => get.mockImplementation(async (url: string) => ({ data: url.endsWith("/people") ? { items: found } : view }));

  it("collects the minimum number of people before sending them together", async () => {
    serve(round([]));
    mount(createElement(PerfEntryPage), "/app/reviews/:entryId", "/app/reviews/e1?tab=review");
    await flush();
    expect(text()).toContain("Choose at least 3 people. Their names are never shown with their answers.");
    await pick("Ask someone for feedback", "Asha Test");
    await pick("Ask someone for feedback", "Bela Test");
    await pick("Ask someone for feedback", "Dev Test");
    await click("Remove Dev Test");
    expect((button("Ask for feedback") as HTMLButtonElement).disabled).toBe(true);
    await pick("Ask someone for feedback", "Chand Test");
    expect(put).not.toHaveBeenCalled();
    put.mockResolvedValue({ data: round([]) });
    await click("Ask for feedback");
    expect(put.mock.calls[0]).toEqual(["/hr/performance/entries/e1/peers", { version: 3, peerIds: ["q0", "q1", "q2"] }]);
  });

  it("adds one more person once the minimum is met", async () => {
    const asked = found.slice(0, 3).map((p) => ({ person: p, answered: null, declined: null }));
    serve(round(asked));
    mount(createElement(PerfEntryPage), "/app/reviews/:entryId", "/app/reviews/e1?tab=review");
    await flush();
    expect(text()).not.toContain("Choose at least");
    put.mockResolvedValue({ data: round(asked) });
    await pick("Ask someone for feedback", "Dev Test");
    await click("Ask for feedback");
    expect(put.mock.calls[0]![1]).toEqual({ version: 3, peerIds: ["q0", "q1", "q2", "q3"] });
  });
});

describe("autosave and another tab", () => {
  const draftAt = (version: number, strengths: string) => ({ ...entry, review: { status: "DRAFT", version, submittedAt: null, by: null, returnedNote: "", score: null, content: { goals: [], competencies: [], strengths, improvements: "", development: "", promotion: { suggested: false, note: "" } } } });

  it("does not save over a newer version and keeps what was typed", async () => {
    const qc = await openEntry(draftAt(1, "Old"));
    await type(field("Strengths"), "Typed here");
    get.mockImplementation(async () => ({ data: draftAt(2, "From the other tab") }));
    await refetch(qc);
    expect(text()).toContain("saved somewhere else");
    expect(button("Load the latest")).toBeTruthy();
    expect(field("Strengths").value).toBe("Typed here");
    await click("Save draft");
    expect(put).not.toHaveBeenCalled();
    await click("Load the latest");
    expect(field("Strengths").value).toBe("From the other tab");
  });

  it("takes its own save as no conflict", async () => {
    const qc = await openEntry(draftAt(1, "Old"));
    put.mockResolvedValue({ data: { version: 2, savedAt: "2026-12-25T10:00:00.000Z" } });
    await type(field("Strengths"), "Mine");
    await click("Save draft");
    get.mockImplementation(async () => ({ data: draftAt(2, "Mine") }));
    await refetch(qc);
    expect(text()).not.toContain("saved somewhere else");
  });
});

const planView = {
  id: "pl1",
  version: 4,
  person,
  manager: null,
  status: "ACTIVE",
  startsOn: "2026-10-01",
  endsOn: "2026-12-31",
  nextReviewOn: null,
  outcome: null,
  plan: { reason: "Invented reason", targets: [], support: "Invented support", reviewDates: [], startsOn: "2026-10-01", endsOn: "2026-12-31" },
  notes: [],
  readAt: null,
  outcomeNote: "",
  can: { edit: false, start: false, remove: false, extend: false, note: false, close: false, markRead: false }
};

describe("losing access", () => {
  const pages = [
    { name: "review", view: entry, shown: "Review: Ishaan Test", open: () => openEntry(entry) },
    {
      name: "plan",
      view: planView,
      shown: "Invented reason",
      open: async () => {
        get.mockImplementation(async () => ({ data: planView }));
        const qc = mount(createElement(PerfPlanPage), "/plans/:planId", "/plans/pl1");
        await flush();
        return qc;
      }
    }
  ];
  for (const page of pages) {
    it.each([403, 404])(`drops the ${page.name} on %i`, async (status) => {
      const qc = await page.open();
      expect(text()).toContain(page.shown);
      get.mockRejectedValue(refused(status));
      await refetch(qc);
      expect(text()).toContain("This page was not found.");
      expect(text()).not.toContain(page.shown);
      expect(qc.getQueryCache().getAll().some((q) => q.state.data === page.view)).toBe(false);
    });

    it(`keeps the ${page.name} when a refresh fails for another reason`, async () => {
      const qc = await page.open();
      get.mockRejectedValue(refused(500));
      await refetch(qc);
      expect(text()).toContain("This could not be refreshed.");
      expect(text()).toContain(page.shown);
    });
  }
});

describe("new improvement plan", () => {
  const open = async (permissions: string[]) => {
    useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "MANAGER", permissions } as never } as never);
    get.mockImplementation(async () => ({ data: { items: [], total: 0, page: 1, canCreate: true } }));
    mount(createElement(PerfPlansPage), "/plans", "/plans");
    await flush();
    await click("New plan");
  };

  it("offers a manager only to HR", async () => {
    await open([]);
    expect(text()).not.toContain("Manager for this plan");
    expect(text()).toContain("You will be the manager for this plan.");
  });

  it("keeps the picker for hr:config", async () => {
    await open(["hr:config"]);
    expect(text()).toContain("Manager for this plan");
    expect(text()).toContain("Leave empty to use their manager.");
  });

  it("drops a message as soon as its field is filled", async () => {
    await open([]);
    await click("Save draft");
    expect(text()).toContain("Say why this plan is needed.");
    await type(document.querySelector("textarea")!, "Targets were missed twice.");
    expect(text()).not.toContain("Say why this plan is needed.");
    expect(text()).toContain("Say what support the person gets.");
  });
});

describe("marking a result as read", () => {
  const published = { finalRating: 4, finalLabel: "Above", publishedAt: "2026-12-20T10:00:00.000Z", adjusted: false, acknowledgedAt: null, acknowledgementComment: "" };
  const mineAt = (result: object) => ({ ...entry, as: "SELF", state: "PUBLISHED", result, can: { ...can, editReview: false, acknowledge: true } });

  it("sends the publication it read, and shows the new result when it changed", async () => {
    await openEntry(mineAt(published));
    get.mockImplementation(async () => ({ data: mineAt({ ...published, finalRating: 3, finalLabel: "Meets", publishedAt: "2026-12-24T10:00:00.000Z" }) }));
    post.mockRejectedValue(refused(409, { code: "HR_PERF_CHANGED", message: "Changed." }));
    await click("I have read this");
    expect(post.mock.calls[0]).toEqual(["/hr/performance/entries/e1/acknowledge", { comment: "", publishedAt: published.publishedAt }]);
    expect(text()).toContain("This result has changed.");
    expect(text()).toContain("3 · Meets");
  });
});

describe("goal sheet", () => {
  const sheet = (linked: object | null) => ({ ...entry.sheet!, goals: entry.sheet!.goals.map((g, i) => (i === 0 && linked ? { ...g, link: { kind: "GOAL", id: "cg1" }, linked } : g)) });

  it("names the owner of a company goal", async () => {
    await openEntry({ ...entry, sheet: sheet({ kind: "GOAL", id: "cg1", name: "Faster invoicing", progress: 42, owner: "Arjun Test" }) }, "goals");
    expect(text()).toContain("Owner: Arjun Test");
  });

  it("shows the server's problems beside their goals", async () => {
    await openEntry({ ...entry, as: "SELF", sheet: sheet(null), can: { ...can, editReview: false, changeGoals: true } }, "goals");
    await click("Propose a change");
    await click("Send change");
    await type(field("Why the goals should change"), "New priority");
    post.mockRejectedValue(refused(422, { code: "HR_PERF_INCOMPLETE", message: "Some parts are missing.", problems: [{ path: "goals.g2.dueOn", message: "Choose a date inside the new period." }] }));
    const send = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Send change") as HTMLButtonElement;
    await act(async () => { send.click(); });
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const row = [...document.querySelectorAll("li")].find((li) => li.textContent?.includes("Fewer tickets"))!;
    expect(row.textContent).toContain("Choose a date inside the new period.");
  });
});

describe("draft cycle", () => {
  it("shows the names of people left out and of reviewers chosen earlier", async () => {
    const options = { defaults: hrPerfCycleDefaults("2026-12-25", HR_PERF_DEFAULT_SETTINGS), scales: HR_PERF_DEFAULT_SETTINGS.scales, competencies: [], departments: [], advanced: false };
    const cycle = { ...options.defaults, audience: { ...options.defaults.audience, excludeIds: ["x1"] }, reviewers: [{ personId: "x2", reviewerId: "x3" }] };
    const saved = { id: "c1", version: 1, cycle, names: [{ id: "x1", name: "Lata Test" }, { id: "x2", name: "Nila Test" }, { id: "x3", name: "Om Test" }], can: { open: false } };
    mount(createElement(HrCycleForm, { options, saved: saved as never, onSaved: () => undefined }), "/c", "/c");
    await flush();
    expect(text()).toContain("Lata Test");
    expect(text()).toContain("Nila Test, reviewed by Om Test");
    expect(text()).not.toContain("Person 1");
  });
});

describe("deleting", () => {
  it("sends the version with the delete", async () => {
    del.mockResolvedValue({ data: null });
    await hrPerfApi.removeCycle("c1", 2);
    await hrPerfApi.removePlan("pl1", 5);
    expect(del.mock.calls).toEqual([
      ["/hr/performance/cycles/c1", { params: { version: 2 } }],
      ["/hr/performance/plans/pl1", { params: { version: 5 } }]
    ]);
  });
});

describe("reminding a step", () => {
  it("offers Remind only on the steps the server allows, and sends that step", async () => {
    get.mockImplementation(async () => ({ data: { items: [], total: 0, page: 1 } }));
    const step = (name: string, canRemind: boolean) => ({ step: name, done: 1, total: 3, overdue: 0, canRemind });
    const cycle = { id: "c1", name: "H2 2026", cycle: { phases: {} }, progress: [step("SELF", true), step("PEER", false)], attention: { reviewerLeft: 0, managerChanged: 0 }, calibration: null, publish: { ready: 0, missing: 3 }, can: { handOver: false, remind: true, publish: false } };
    mount(createElement(HrCycleProgress, { cycle: cycle as never, onCycle: () => undefined, reload: () => undefined }), "/c", "/c");
    await flush();
    const reminders = [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Remind");
    expect(reminders).toHaveLength(1);
    post.mockResolvedValue({ data: { told: 2 } });
    await act(async () => { reminders[0]!.click(); });
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(post.mock.calls[0])).toContain("SELF");
  });
});

describe("handing over", () => {
  const rowOf = (id: string, name: string, handOver: boolean) => ({ id, version: 2, person: { id, name }, designation: null, department: null, reviewer: null, cycle: { id: "c1", name: "H2 2026" }, state: "ACTIVE", goals: null, goalChangeWaiting: false, self: null, review: "NONE", overdue: [], managerNow: null, can: { handOver } });
  const cycle = { id: "c1", name: "H2 2026", cycle: { phases: {} }, progress: [], attention: { reviewerLeft: 3, managerChanged: 0 }, calibration: null, publish: { ready: 0, missing: 3 }, can: { handOver: true, remind: true, publish: false } };

  it("offers and sends only the rows the server allows", async () => {
    get.mockImplementation(async () => ({ data: { items: [rowOf("e1", "Asha Test", true), rowOf("e2", "Bela Test", true), rowOf("e3", "Meera Test", false)], total: 3, page: 1 } }));
    mount(createElement(HrCycleProgress, { cycle: cycle as never, onCycle: () => undefined, reload: () => undefined }), "/c", "/c");
    await flush();
    expect(button("Hand over Asha Test")).toBeTruthy();
    expect(button("Hand over Meera Test")).toBeUndefined();
    const show = document.querySelector('select[aria-label="Show"]') as HTMLSelectElement;
    await act(async () => {
      show.value = "ATTENTION";
      show.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    await click("Hand over all 2 shown");
    post.mockResolvedValue({ data: cycle });
    const send = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === "Hand over") as HTMLButtonElement;
    await act(async () => { send.click(); });
    await flush();
    expect(post.mock.calls[0]![1]).toEqual({ items: [{ entryId: "e1", version: 2, reviewerId: null }, { entryId: "e2", version: 2, reviewerId: null }] });
  });
});

describe("my goals", () => {
  it("puts the title and its buttons first, and says ready to send only while the sheet can be written", async () => {
    const mine = { entries: [{ id: "e1", cycle: entry.cycle, state: "ACTIVE", reviewer: entry.reviewer, result: null, next: null }], peerRequests: [], plans: [] };
    let shown: HrPerfEntryView = { ...entry, as: "SELF", can: { ...can, editReview: false, changeGoals: true } };
    get.mockImplementation(async (url: string) => ({ data: url.endsWith("/mine") ? mine : shown }));
    mount(createElement(PerfMyGoalsPage), "/app/my-goals", "/app/my-goals");
    await flush();
    const at = (label: string) => text().indexOf(label);
    expect(at("My goals")).toBeGreaterThanOrEqual(0);
    expect(at("Propose a change")).toBeGreaterThanOrEqual(0);
    expect(at("Propose a change")).toBeLessThan(at("Total weight"));
    expect(at("My goals")).toBeLessThan(at("Manager approves"));
    expect(text()).not.toContain("Ready to send");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    shown = { ...shown, sheet: { ...entry.sheet!, status: "DRAFT" }, can: { ...shown.can, changeGoals: false, editGoals: true, submitGoals: true } };
    mount(createElement(PerfMyGoalsPage), "/app/my-goals", "/app/my-goals");
    await flush();
    expect(text()).toContain("Ready to send");
  });
});
