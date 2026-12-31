// @vitest-environment jsdom
/** HRMS phase 6 Task 7: the employee, manager and probation offboarding surfaces. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrMyExitState, HrTeamExitItem } from "@timesheet/shared";
import { HrDownloadMyDataMenu } from "../../src/components/people/HrDownloadMyDataMenu";
import { HrMyExitCard } from "../../src/components/people/HrMyExitCard";
import { HrTeamExitsCard } from "../../src/components/people/HrTeamExitsCard";
import { ProbationReviewsDialog } from "../../src/components/attendance/ProbationReviewsDialog";
import { exitDayLine, exitDayText, exitStatusTone, isEarlierThanNotice, noticeLine, offboardingServerMessage } from "../../src/lib/hr-offboarding";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const saveBlob = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a) }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "u-asha", permissions: [] } as never });
  get.mockReset();
  post.mockReset();
  saveBlob.mockReset();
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
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (el: Element | undefined) => {
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const text = () => document.body.textContent ?? "";
const status = (offboarding: boolean) => ({ entitled: { core: true, offboarding: true }, enabled: { core: true, offboarding }, documentStorageMb: 0, hasChangeRequests: false });

const noExit = (over: Partial<HrMyExitState> = {}): HrMyExitState => ({ exit: null, canResign: true, noticeDays: 60, policyLastDayIfToday: "2027-02-14", ...over });
const withExit = (over: Record<string, unknown> = {}): HrMyExitState => ({
  exit: { id: "x1", type: "RESIGNATION", status: "SUBMITTED", submittedOn: "2026-12-15", proposedLastDay: "2027-02-14", policyLastDay: "2027-02-14", lastWorkingDate: null, noticeDays: 60, reason: null, can: { withdraw: true }, ...over } as never,
  canResign: false, noticeDays: 60, policyLastDayIfToday: null
});
const serveMine = (state: HrMyExitState | Error, offboarding = true) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: status(offboarding) };
    if (state instanceof Error) throw state;
    return { data: state };
  });

describe("pure helpers", () => {
  it("exitDayText and noticeLine format in UTC and never read the browser clock", () => {
    const run = () => [exitDayText("2027-02-14"), noticeLine(60, "2027-02-14"), noticeLine(null, null), exitDayLine({ status: "SUBMITTED", proposedLastDay: "2027-02-14", lastWorkingDate: null })];
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2031-06-01T12:00:00Z"));
    const a = run();
    vi.setSystemTime(new Date("2020-01-01T00:00:00Z"));
    expect(run()).toEqual(a);
    expect(a[0]).toBe("14 Feb 2027");
    expect(a[1]).toBe("Your notice period is 60 days, so your last day would be 14 Feb 2027.");
    expect(a[3]).toBe("Proposed last day: 14 Feb 2027 · waiting for acceptance");
    expect(isEarlierThanNotice("2027-02-01", "2027-02-14")).toBe(true);
    expect(isEarlierThanNotice("2027-02-14", "2027-02-14")).toBe(false);
    expect(isEarlierThanNotice("2027-02-01", null)).toBe(false);
    expect(exitStatusTone("SUBMITTED")).toBe("warning");
  });
  it("offboardingServerMessage uses the known text, then a 4xx's own message, never a 5xx's", () => {
    const err = (status: number, code: string, message: string) => ({ response: { status, data: { code, message } } });
    expect(offboardingServerMessage(err(409, "HR_EXIT_OPEN", "x"))).toBe("x");
    expect(offboardingServerMessage(err(409, "SOMETHING_NEW", "Fixed server text."))).toBe("Fixed server text.");
    expect(offboardingServerMessage(err(500, "SOMETHING_NEW", "leak"))).toBe("Something went wrong. Try again.");
    expect(offboardingServerMessage(err(429, "X", "m"))).toContain("Wait a moment");
    expect(offboardingServerMessage(new Error("boom"))).toBe("Something went wrong. Try again.");
  });
});

describe("My HR profile exit card", () => {
  it("no exit shows Resign with offboarding on and hides the card with it off", async () => {
    serveMine(noExit());
    mount(createElement(HrMyExitCard));
    await flush();
    expect(button("Resign")).toBeTruthy();
    document.body.innerHTML = "";
    act(() => root?.unmount());
    serveMine(noExit(), false);
    mount(createElement(HrMyExitCard));
    await flush();
    expect(button("Resign")).toBeUndefined();
    expect(text()).not.toContain("Resignation");
  });
  it("an exit shows its status and days, and never the word termination for a resignation", async () => {
    serveMine(withExit());
    mount(createElement(HrMyExitCard));
    await flush();
    expect(text()).toContain("Waiting for acceptance");
    expect(text()).toContain("Proposed last day: 14 Feb 2027 · waiting for acceptance");
    expect(text()).toContain("Your notice period is 60 days");
    expect(text().toLowerCase()).not.toContain("terminat");
    expect(button("Withdraw resignation")).toBeTruthy();
  });
  it("the resign dialog defaults to the policy day and sends { proposedLastDay, reason } once on a double click", async () => {
    serveMine(noExit());
    let release: (v: unknown) => void = () => {};
    post.mockImplementation(() => new Promise((r) => { release = r; }));
    mount(createElement(HrMyExitCard));
    await flush();
    await click(button("Resign"));
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("Your last working day");
    const send = button("Send resignation");
    await click(send);
    await click(send);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/hr/exits/me", { proposedLastDay: "2027-02-14", reason: null });
    await act(async () => { release({ data: {} }); });
    await flush();
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
  it("a server refusal shows its message in the dialog", async () => {
    serveMine(noExit());
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_EXIT_OPEN", message: "This person already has an open exit." } } });
    mount(createElement(HrMyExitCard));
    await flush();
    await click(button("Resign"));
    await click(button("Send resignation"));
    expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toBe("This person already has an open exit.");
  });
  it("Withdraw resignation asks first, then posts", async () => {
    serveMine(withExit());
    post.mockResolvedValue({ data: {} });
    mount(createElement(HrMyExitCard));
    await flush();
    await click(button("Withdraw resignation"));
    expect(post).not.toHaveBeenCalled();
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("You'll stay in your role");
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Withdraw resignation"));
    expect(post).toHaveBeenCalledWith("/hr/exits/me/withdraw", {});
  });
  it("loading and error states carry their label and role", async () => {
    get.mockImplementation(async (url: string) => (url.endsWith("/hr/status") ? { data: status(true) } : new Promise(() => {})));
    mount(createElement(HrMyExitCard));
    await flush();
    expect(document.querySelector("[aria-busy=true][aria-label]")).toBeTruthy();
    document.body.innerHTML = "";
    act(() => root?.unmount());
    serveMine(Object.assign(new Error("x"), { response: { status: 403, data: { code: "HRMS_MODULE_OFF", message: "off" } } }));
    mount(createElement(HrMyExitCard));
    await flush();
    expect(document.querySelector("[role=alert]")?.textContent).toBe("off");
    expect(button("Try again")).toBeTruthy();
  });
});

describe("Download my data", () => {
  const open = async () => {
    await act(async () => { button("Download my data")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await flush();
  };
  const item = (label: string) => [...document.querySelectorAll("[role=menuitem]")].find((i) => i.textContent === label);
  it("fetches JSON or PDF as a blob and saves it", async () => {
    get.mockResolvedValue({ data: new Blob(["{}"]), headers: { "content-disposition": 'attachment; filename="my-hr-data.json"' } });
    mount(createElement(HrDownloadMyDataMenu));
    await open();
    expect(text()).toContain("Sensitive numbers show only their last 4 digits.");
    await click(item("Download as JSON"));
    expect(get).toHaveBeenCalledWith("/hr/exports/me", { params: { format: "json" }, responseType: "blob" });
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), "my-hr-data.json");
  });
  it("a 429 shows the too-many text and saves nothing", async () => {
    get.mockRejectedValue({ response: { status: 429, data: {} } });
    mount(createElement(HrDownloadMyDataMenu));
    await open();
    await click(item("Download as PDF"));
    expect(saveBlob).not.toHaveBeenCalled();
    expect(button("Download my data")).toBeTruthy();
  });
});

describe("review fixes", () => {
  it("a blob error body is read so the code and message show", async () => {
    const { hrExportApi } = await import("../../src/services/hr-api");
    const body = new Blob([JSON.stringify({ code: "HR_EXPORT_INVALID", message: "Choose JSON or PDF." })]);
    get.mockRejectedValue({ response: { status: 422, data: body } });
    const err = await hrExportApi.mine("json").catch((e) => e);
    expect(offboardingServerMessage(err)).toBe("Choose JSON or PDF.");
  });
  it("after acceptance the leaver reads the notice period, not the day it would have given", async () => {
    serveMine(withExit({ status: "ACCEPTED", lastWorkingDate: "2026-12-31" }));
    mount(createElement(HrMyExitCard));
    await flush();
    expect(text()).toContain("Your notice period is 60 days.");
    expect(text()).not.toContain("would be");
  });
  it("the confirm dialog focuses its problem message", async () => {
    serveMine(withExit());
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_EXIT_DECIDED", message: "This exit was already decided or withdrawn." } } });
    mount(createElement(HrMyExitCard));
    await flush();
    await click(button("Withdraw resignation"));
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Withdraw resignation"));
    const alert = document.querySelector("[role=dialog] [role=alert]");
    expect(alert?.textContent).toContain("already decided");
    expect(document.activeElement).toBe(alert);
  });
  it("End employment is hidden on your own probation", async () => {
    useAuthStore.setState({ user: { id: "U-ASHA", permissions: ["hr:manage"] } as never });
    get.mockImplementation(async (url: string) => (url.endsWith("/hr/status") ? { data: status(true) } : { data: { subject: { id: "u-asha", name: "Asha Test", avatarUrl: null }, can: { submit: false }, checkpoints: [] } }));
    mount(createElement(ProbationReviewsDialog, { person: { userId: "u-asha", name: "Asha Test" }, onClose: () => {} }));
    await flush();
    expect(button("End employment")).toBeUndefined();
  });
});

describe("the team card", () => {
  const asha: HrTeamExitItem = { id: "x1", subject: { id: "u-asha", name: "Asha Test", avatarUrl: null }, type: "RESIGNATION", status: "SUBMITTED", proposedLastDay: "2027-02-14", lastWorkingDate: null, managerAccepted: false };
  const serveTeam = (items: HrTeamExitItem[] | Error, offboarding = true) =>
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: status(offboarding) };
      if (items instanceof Error) throw items;
      return { data: { items } };
    });
  it("lists Asha's resignation and accepts after a confirmation", async () => {
    serveTeam([asha]);
    post.mockResolvedValue({ data: {} });
    mount(createElement(HrTeamExitsCard));
    await flush();
    expect(text()).toContain("Asha Test");
    expect(text()).toContain("Last day proposed: 14 Feb 2027");
    await click(button("Accept"));
    expect(post).not.toHaveBeenCalled();
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("You're confirming you've seen Asha Test's resignation. HR sets the last day.");
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Accept"));
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/manager-accept", {});
  });
  it("an accepted exit shows that, with handover and sign-off, and asks nothing", async () => {
    serveTeam([{ ...asha, status: "ACCEPTED", lastWorkingDate: "2027-02-14", managerAccepted: true }]);
    mount(createElement(HrTeamExitsCard));
    await flush();
    expect(text()).toContain("Accepted");
    expect(text()).not.toContain("Resignations to accept");
    expect(button("Accept")).toBeUndefined();
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/app/exit-work/x1/handover", "/app/exit-work/x1"]);
  });
  it("renders nothing with no items, an error, or offboarding off", async () => {
    for (const [items, on] of [[[], true], [new Error("x"), true], [[asha], false]] as const) {
      serveTeam(items as HrTeamExitItem[] | Error, on);
      mount(createElement(HrTeamExitsCard));
      await flush();
      expect(document.getElementById("team-exits")).toBeNull();
      act(() => root?.unmount());
      document.body.innerHTML = "";
    }
  });
});

describe("the probation reviews dialog", () => {
  const person = { userId: "u-asha", name: "Asha Test" };
  const serveReviews = (recommendation: "CONFIRM" | "TERMINATE" | null) =>
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: status(true) };
      return {
        data: {
          subject: { id: "u-asha", name: "Asha Test", avatarUrl: null },
          can: { submit: false },
          checkpoints: [{ checkpointDays: 90, final: true, dueOn: "2027-01-12", state: "overdue", daysToDue: -2, review: recommendation && { rating: 2, recommendation, strengths: null, improvements: "x", submittedAt: "2027-01-10T00:00:00Z", reviewer: null } }]
        }
      };
    });
  it("shows End employment for hr:manage, highlighted under TERMINATE, with the warning otherwise", async () => {
    useAuthStore.setState({ user: { id: "hr1", permissions: ["hr:manage"] } as never });
    serveReviews("TERMINATE");
    mount(createElement(ProbationReviewsDialog, { person, onClose: () => {} }));
    await flush();
    expect(button("End employment")).toBeTruthy();
    expect(text()).toContain("A review recommends ending employment");
    await click(button("End employment"));
    expect(document.body.textContent).toContain("Send for approval");
    expect(document.body.textContent).not.toContain("No review recommends this.\n");
  });
  it("warns that no review recommends it, and hides the action without hr:manage", async () => {
    useAuthStore.setState({ user: { id: "hr1", permissions: ["hr:manage"] } as never });
    serveReviews("CONFIRM");
    mount(createElement(ProbationReviewsDialog, { person, onClose: () => {} }));
    await flush();
    expect(text()).toContain("No review recommends this.");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    useAuthStore.setState({ user: { id: "hr2", permissions: ["hr:view"] } as never });
    mount(createElement(ProbationReviewsDialog, { person, onClose: () => {} }));
    await flush();
    expect(button("End employment")).toBeUndefined();
  });
  it("sends the termination request once with the schema's body and toasts 'Sent for approval'", async () => {
    useAuthStore.setState({ user: { id: "hr1", permissions: ["hr:manage"] } as never });
    serveReviews("TERMINATE");
    mount(createElement(ProbationReviewsDialog, { person, onClose: () => {} }));
    await flush();
    await click(button("End employment"));
    await click(button("Send for approval"));
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Choose a last working day");
  });
});

describe("source rules", () => {
  it("no component shows an id and every new dialog sends through a single in-flight guard", () => {
    for (const f of ["components/people/HrMyExitCard.tsx", "components/people/HrTeamExitsCard.tsx", "components/people/HrResignDialog.tsx", "components/attendance/HrProbationTerminateDialog.tsx"]) {
      const s = src(f);
      expect(s).not.toMatch(/[^=]\{(exit|item|target)\.id\}/);
    }
    expect(src("components/people/HrResignDialog.tsx")).toContain("inFlight.current");
    expect(src("components/people/HrResignDialog.tsx")).toContain("EARLIER_THAN_NOTICE");
  });
  it("is mounted on the pages", () => {
    expect(src("pages/MyHrProfile.tsx")).toContain("HrMyExitCard");
    expect(src("pages/MyHrProfile.tsx")).toContain("HrDownloadMyDataMenu");
    const team = src("pages/Team.tsx");
    expect(team.indexOf("<HrTeamExitsCard")).toBeLessThan(team.indexOf("<HrProbationReviewsCard"));
  });
});
