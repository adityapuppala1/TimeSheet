/**
 * Security review fix: the OpenUI confirm dialog shows the SERVER's facts about the target, never
 * the model's card text; Confirm stays disabled until they load; any 403/404/error fails closed.
 */
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { clampOpenUiFieldKind } from "@timesheet/shared";
import { resolveOpenUiAction } from "../../src/lib/openui-actions";
import { SubjectFacts, canConfirm, loadSubject, type SubjectLoaders } from "../../src/components/ai/openui/confirm-subject";
import OpenUiRich from "../../src/components/ai/openui/OpenUiRich";
import type { TimesheetEntryDetail } from "../../src/services/api";
import type { LeaveRequestRow } from "../../src/services/leave-api";

const ID = "11111111-1111-4111-8111-111111111111";
const entry = { id: ID, status: "SUBMITTED", workDate: "2026-12-01T00:00:00.000Z", totalHours: "7.5", user: { id: "u", name: "Real Person", email: "r@x" }, project: { id: "p", name: "Apollo" } } as unknown as TimesheetEntryDetail;
const leave = { id: ID, status: "PENDING", startDate: "2026-12-10", endDate: "2026-12-12", days: 3, leaveType: { name: "Annual" }, user: { id: "u", name: "Leave Person", email: "l@x" } } as unknown as LeaveRequestRow;
const notFound = () => Promise.reject(Object.assign(new Error("nf"), { response: { status: 404 } }));
const html = (state: Parameters<typeof SubjectFacts>[0]["state"]) => renderToStaticMarkup(createElement(SubjectFacts, { state }));

describe("mutate plans carry the subject they will hit", () => {
  it("approve/reject/submit name the same kind and id as the request", () => {
    for (const [action, target] of [["approve", `timesheet:${ID}`], ["reject", `leave:${ID}`], ["submit_timesheet", `timesheet:${ID}`]] as const) {
      const plan = resolveOpenUiAction({ action, target });
      expect(plan?.kind).toBe("mutate");
      if (plan?.kind !== "mutate") continue;
      expect(plan.subject).toEqual({ kind: target.split(":")[0], id: ID });
      expect(plan.build("n").url).toContain(plan.subject.id);
    }
  });
});

describe("loadSubject", () => {
  it("shows server facts for a timesheet entry, not card text", async () => {
    const loaders: SubjectLoaders = { timesheet: vi.fn(() => Promise.resolve(entry)), leave: vi.fn(notFound) };
    const state = await loadSubject({ kind: "timesheet", id: ID }, loaders);
    expect(loaders.timesheet).toHaveBeenCalledWith(ID);
    const out = html(state);
    for (const s of ["Real Person", "2026-12-01", "7.5h", "Apollo", "SUBMITTED"]) expect(out).toContain(s);
    expect(canConfirm(state, false)).toBe(true);
  });
  it("shows leave dates, type and status", async () => {
    const state = await loadSubject({ kind: "leave", id: ID }, { timesheet: notFound, leave: () => Promise.resolve(leave) });
    const out = html(state);
    for (const s of ["Leave Person", "Annual", "2026-12-10 to 2026-12-12", "PENDING"]) expect(out).toContain(s);
  });
  it("fails closed on 404 and 403", async () => {
    for (const status of [403, 404]) {
      const fail = () => Promise.reject({ response: { status } });
      const state = await loadSubject({ kind: "leave", id: ID }, { timesheet: fail, leave: fail });
      expect(state.status).toBe("error");
      expect(canConfirm(state, false)).toBe(false);
      expect(html(state)).toContain("not found, or you cannot act on it");
    }
  });
  it("fails closed on network errors and on a record whose id differs", async () => {
    const other = { ...entry, id: "22222222-2222-4222-8222-222222222222" };
    for (const t of [() => Promise.reject(new Error("net")), () => Promise.resolve(other)]) {
      const state = await loadSubject({ kind: "timesheet", id: ID }, { timesheet: t, leave: notFound });
      expect(state.status).toBe("error");
      expect(canConfirm(state, false)).toBe(false);
    }
  });
});

describe("canConfirm", () => {
  it("is disabled while loading, with no state, and while busy", () => {
    expect(canConfirm(null, false)).toBe(false);
    expect(canConfirm({ status: "loading" }, false)).toBe(false);
    expect(html({ status: "loading" })).toContain("Loading the record");
    expect(canConfirm({ status: "ready", facts: [] }, true)).toBe(false);
  });
});

describe("FormField kind clamp", () => {
  it("only allows text, number, date", () => {
    expect(clampOpenUiFieldKind("date")).toBe("date");
    expect(clampOpenUiFieldKind("number")).toBe("number");
    for (const k of ["file", "password", "hidden", "submit", undefined, 3]) expect(clampOpenUiFieldKind(k)).toBe("text");
  });
  it("never draws a hostile kind; valid kinds still render", () => {
    const out = renderToStaticMarkup(createElement(OpenUiRich, { content: '```openui\nroot = Stack([f])\nf = FormField("Upload", "doc", "file")\n```' }));
    expect(out).not.toContain('type="file"');
    // The schema rejects it (the answer falls back); the renderer clamp is the second lock.
    const ok = renderToStaticMarkup(createElement(OpenUiRich, { content: '```openui\nroot = Stack([f])\nf = FormField("When", "d", "date")\n```' }));
    expect(ok).toContain('type="date"');
  });
});
