/** Pay reviews without a database (programme phase 8): what is sent is what was checked, and who may not approve. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ version: 3, ownLine: false, created: 0, wrote: 0 }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ assertHrmsModuleEnabled: async () => undefined, isHrmsModuleOn: async () => true }));
vi.mock("../../src/services/hr-change/hr-change.service.js", async (original) => ({
  ...(await original<object>()),
  createHrChangeRequest: async () => {
    world.created += 1;
  }
}));
const round = () => ({ id: "r-1", version: world.version, createdById: "u-1", effectiveFrom: "2027-04-01", currency: "INR", budget: null, overBudgetNote: "" });
vi.mock("../../src/services/hr-pay/round-data.js", async (original) => ({ ...(await original<object>()), loadPayRound: async () => round(), loadPayLines: async () => [], excludedFromRound: async () => [] }));
vi.mock("../../src/services/hr-pay/round-access.js", async (original) => ({ ...(await original<object>()), payRoundStaff: async () => ({ round: round(), settings: {}, staff: true, ownLine: world.ownLine }) }));
vi.mock("../../src/services/hr-pay/round-write.js", () => ({
  raiseVersion: async () => undefined,
  // The first step committed; somebody else saves a line before the second.
  writePayRound: async () => {
    world.wrote += 1;
    world.version += 1;
  }
}));
vi.mock("../../src/services/hr-pay/round-view.js", () => ({ viewPayRound: async () => ({}) }));
vi.mock("../../src/services/hr-pay/approvers.js", () => ({ payApproverIds: async () => ["u-2"], payApprovers: async () => [] }));

const { savePayRound, submitPayRound } = await import("../../src/services/hr-pay/rounds.js");
const { asManager } = await vi.importActual<typeof import("../../src/services/hr-pay/round-access.js")>("../../src/services/hr-pay/round-access.js");
const { teamRecords } = await vi.importActual<typeof import("../../src/services/hr-pay/person.js")>("../../src/services/hr-pay/person.js");
const { excludedFromRound } = await vi.importActual<typeof import("../../src/services/hr-pay/round-data.js")>("../../src/services/hr-pay/round-data.js");
const actor = { id: "u-1", permissions: ["hr:view", "hr:pay"] } as never;

beforeEach(() => Object.assign(world, { version: 3, ownLine: false, created: 0, wrote: 0 }));

describe("sending a pay review", () => {
  it("a version that nobody checked is refused, not sent", async () => {
    await expect(submitPayRound(actor, "r-1", { seen: 3, overBudgetNote: "" })).rejects.toMatchObject({ code: "HR_PAY_CHANGED" });
    expect([world.wrote, world.created]).toEqual([1, 0]);
  });

  it("somebody in the review is refused before the form, the lines and the budget are looked at", async () => {
    world.ownLine = true;
    for (const write of [() => submitPayRound(actor, "r-1", {}), () => savePayRound(actor, "r-1", {})]) await expect(write()).rejects.toMatchObject({ statusCode: 403, code: "HR_PAY_OWN_LINE" });
    expect(world.wrote).toBe(0);
  });
});

describe("a manager sees what the person sees: nothing before its first day", () => {
  const TODAY = "2026-12-26";
  const record = (effectiveFrom: string, live = true) => ({ id: effectiveFrom, effectiveFrom, live });
  const line = (since: string) => ({ id: "l-1", current: { effectiveFrom: since, total: 777 }, currentTotal: 777, decision: "RAISE", pay: { currency: "INR", lines: [{ label: "Basic", amount: 888, basic: true }] }, note: "why", writerIds: ["hr"], designationId: "d", problem: "PAY_CHANGED", leftOut: "LEFT", applied: true }) as never;
  const round = (stored: "DRAFT" | "APPLYING" | "DONE" | "CANCELLED", effectiveFrom: string) => ({ stored, effectiveFrom });

  it("a record from today on, not one of tomorrow, and none that was replaced", () => {
    expect(teamRecords([record("2026-12-27"), record(TODAY), record("2026-01-01"), record("2025-01-01", false)], TODAY).map((r) => r.id)).toEqual([TODAY, "2026-01-01"]);
  });

  it("a review from a later day: neither the record that starts until then, nor what was approved in it", () => {
    const later = asManager(line("2027-01-01"), round("DRAFT", "2027-04-01"), TODAY);
    expect([later.hidden, later.current, later.decision, later.problem]).toEqual([true, null, "OPEN", null]);
    expect(JSON.stringify(later)).not.toMatch(/777|888|why|2027/);
    for (const stored of ["APPLYING", "DONE"] as const) {
      const approved = asManager(line("2026-01-01"), round(stored, "2027-04-01"), TODAY);
      expect([approved.hidden, approved.currentTotal, approved.pay, approved.applied, approved.leftOut, approved.writerIds]).toEqual([true, 777, null, null, null, []]);
      expect(JSON.stringify(approved)).not.toMatch(/888|why/);
    }
  });

  it("their own proposals while it is prepared, and everything once it counts, stay as they are", () => {
    for (const r of [round("DRAFT", "2027-04-01"), round("CANCELLED", "2027-04-01"), round("DONE", TODAY)]) expect(asManager(line("2026-01-01"), r, TODAY).hidden).toBeUndefined();
  });
});

describe("who may not approve", () => {
  it("also whoever sent it before, when that request was withdrawn", async () => {
    const db = {
      auditLog: { findMany: async () => [{ actorId: "saver" }] },
      hrChangeRequest: { findMany: async (args: { where: object }) => (JSON.stringify(args.where) === JSON.stringify({ kind: "PAY_ROUND", field: "r-1" }) ? [{ makerId: "withdrew" }] : []) }
    };
    const ids = await excludedFromRound(db as never, { id: "r-1", createdById: "maker" }, [{ userId: "asha", writerIds: ["writer"] }]);
    expect([...ids].sort()).toEqual(["asha", "maker", "saver", "withdrew", "writer"]);
  });
});
