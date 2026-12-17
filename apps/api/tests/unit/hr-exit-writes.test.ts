/**
 * HRMS phase 6, Task 1: the three exit writers (services/hr-offboarding/exit-writes.ts; plan 6 D2, D3, D14), driven
 * against the in-memory tenant of tests/helpers/hr-change-world.ts. The writers run inside the caller's transaction; the
 * world's $transaction is serialised and rolled back on throw, like the real one. All data here is invented.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { acceptSubmittedExitTx, createAcceptedExitTx, setExitLastDayTx } from "../../src/services/hr-offboarding/exit-writes.js";
import { HR_EXIT_CREATING_KINDS, hrExitOpenKey, pendingExitCreatingRequest } from "../../src/services/hr-offboarding/exit-access.js";
import { addHrUser, emptyHrWorld, hrWorldClient, seedHrRoles, type HrChangeWorld, type HrWorldClient } from "../helpers/hr-change-world.js";

let world: HrChangeWorld;
let w: HrWorldClient;

const tx = <T>(fn: (t: any) => Promise<T>): Promise<T> => w.client.$transaction(fn);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "kiran", role: "EMPLOYEE", name: "Kiran Test", lastWorkingDate: null });
  w = hrWorldClient(world);
});

const created = () =>
  tx((t) =>
    createAcceptedExitTx(t, {
      userId: "kiran",
      type: "TERMINATION",
      lastWorkingDate: "2027-01-14",
      noticeDays: 30,
      rehireEligible: false,
      makerId: "maker",
      checkerId: "checker",
      requestId: "req-1",
      today: "2026-12-15"
    })
  );

describe("exit-writes", () => {
  it("createAcceptedExitTx: an ACCEPTED exit with the open key, the request, both people and User.lastWorkingDate", async () => {
    const { exitId } = await created();
    const exit = world.hrExit.find((e) => e.id === exitId)!;
    expect(exit).toMatchObject({
      userId: "kiran",
      type: "TERMINATION",
      status: "ACCEPTED",
      openKey: "exit:kiran",
      submittedById: "maker",
      makerId: "maker",
      acceptedById: "checker",
      requestId: "req-1",
      noticeDays: 30,
      rehireEligible: false
    });
    expect([day(exit.submittedOn), day(exit.policyLastDay), day(exit.proposedLastDay), day(exit.lastWorkingDate)]).toEqual(["2026-12-15", "2027-01-14", "2027-01-14", "2027-01-14"]);
    expect(day(world.user.find((u) => u.id === "kiran")!.lastWorkingDate)).toBe("2027-01-14");
  });

  it("createAcceptedExitTx: a second open exit is 409 HR_EXIT_OPEN and writes nothing", async () => {
    await created();
    world.user.find((u) => u.id === "kiran")!.lastWorkingDate = new Date("2027-01-14T00:00:00Z");
    await expect(created()).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_OPEN" });
    expect(world.hrExit).toHaveLength(1);
  });

  it("acceptSubmittedExitTx: locks the exit, accepts a SUBMITTED one and mirrors the day; anything else is 409 HR_EXIT_DECIDED", async () => {
    world.hrExit.push({ id: "exit-1", userId: "kiran", type: "RESIGNATION", status: "SUBMITTED", openKey: hrExitOpenKey("kiran"), lastWorkingDate: null, rehireEligible: null, requestId: null });
    await tx((t) => acceptSubmittedExitTx(t, "exit-1", { lastWorkingDate: "2027-02-12", acceptedById: "hr-asha", requestId: null }));
    expect(w.raw.map((r) => r.sql)).toContain("SELECT id FROM `HrExit` WHERE id = ? FOR UPDATE");
    const exit = world.hrExit[0];
    expect(exit).toMatchObject({ status: "ACCEPTED", acceptedById: "hr-asha", requestId: null, rehireEligible: null });
    expect(day(exit.lastWorkingDate)).toBe("2027-02-12");
    expect(day(world.user.find((u) => u.id === "kiran")!.lastWorkingDate)).toBe("2027-02-12");

    await expect(tx((t) => acceptSubmittedExitTx(t, "exit-1", { lastWorkingDate: "2027-02-20", acceptedById: "hr-asha", requestId: "req-2", rehireEligible: true }))).rejects.toMatchObject({
      statusCode: 409,
      code: "HR_EXIT_DECIDED"
    });
    expect(day(world.hrExit[0].lastWorkingDate)).toBe("2027-02-12");
    await expect(tx((t) => acceptSubmittedExitTx(t, "nope", { lastWorkingDate: "2027-02-20", acceptedById: "hr-asha", requestId: null }))).rejects.toMatchObject({
      statusCode: 404,
      code: "HR_EXIT_NOT_FOUND"
    });
  });

  it("acceptSubmittedExitTx writes the request and the rehire answer only when given", async () => {
    world.hrExit.push({ id: "exit-1", userId: "kiran", type: "RESIGNATION", status: "SUBMITTED", openKey: "exit:kiran", lastWorkingDate: null, rehireEligible: null, requestId: null });
    await tx((t) => acceptSubmittedExitTx(t, "exit-1", { lastWorkingDate: "2027-01-05", acceptedById: "checker", requestId: "req-9", rehireEligible: true }));
    expect(world.hrExit[0]).toMatchObject({ requestId: "req-9", rehireEligible: true });
  });

  it("setExitLastDayTx moves an ACCEPTED exit and User.lastWorkingDate, returning the old day; not ACCEPTED is 409", async () => {
    const { exitId } = await created();
    expect(await tx((t) => setExitLastDayTx(t, exitId, "2027-01-31"))).toEqual({ from: "2027-01-14" });
    expect(day(world.hrExit[0].lastWorkingDate)).toBe("2027-01-31");
    expect(day(world.user.find((u) => u.id === "kiran")!.lastWorkingDate)).toBe("2027-01-31");
    world.hrExit[0].status = "COMPLETED";
    await expect(tx((t) => setExitLastDayTx(t, exitId, "2027-02-02"))).rejects.toMatchObject({ statusCode: 409, code: "HR_EXIT_DECIDED" });
  });

  it("pendingExitCreatingRequest: a pending, unexpired EXIT_INITIATE or PROBATION_TERMINATE about the person, else null", async () => {
    expect([...HR_EXIT_CREATING_KINDS]).toEqual(["EXIT_INITIATE", "PROBATION_TERMINATE"]);
    const now = new Date("2026-12-15T10:00:00Z");
    const base = { subjectUserId: "kiran", status: "PENDING", expiresAt: new Date("2026-12-20T00:00:00Z"), createdAt: new Date("2026-12-14T00:00:00Z") };
    world.hrChangeRequest.push({ id: "r-profile", kind: "PROFILE_SENSITIVE", ...base });
    world.hrChangeRequest.push({ id: "r-expired", kind: "EXIT_INITIATE", ...base, expiresAt: new Date("2026-12-15T09:00:00Z") });
    world.hrChangeRequest.push({ id: "r-decided", kind: "EXIT_INITIATE", ...base, status: "APPROVED" });
    expect(await pendingExitCreatingRequest(w.client as never, "kiran", now)).toBeNull();
    world.hrChangeRequest.push({ id: "r-term", kind: "PROBATION_TERMINATE", ...base });
    expect(await pendingExitCreatingRequest(w.client as never, "KIRAN", now)).toBe("PROBATION_TERMINATE");
    expect(await pendingExitCreatingRequest(w.client as never, "ravi", now)).toBeNull();
  });

  it("hrExitOpenKey: exit:<id>, hashed past 191 characters", () => {
    expect(hrExitOpenKey("kiran")).toBe("exit:kiran");
    const long = "x".repeat(190);
    expect(hrExitOpenKey(long)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hrExitOpenKey(long)).toBe(hrExitOpenKey(long));
  });
});
