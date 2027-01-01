/**
 * HRMS phase 2 (plan 2 Task 5): requestHrProfileChange (services/hr-profile/profile-request.service.ts),
 * the route-side front of a PROFILE_SENSITIVE request, driven through the REAL engine and handler
 * against the in-memory tenant of tests/helpers/hr-change-world.ts.
 *
 * What it adds before the engine (which re-checks under its locks): the friendly refusals
 * (HR_BANK_COOLING, a future date of birth, HR_SAME_VALUE) and the subject-shaped answer. HR_SAME_VALUE
 * is only ever told to the owner: anyone else, hr:sensitive:view included, would get an unaudited,
 * unthrottled equality oracle over a masked field (a date of birth's mask shows MM-DD, so its year
 * would fall in a hundred tries). Invented, masked data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { HR_AADHAAR_FULL_MESSAGE } from "@timesheet/shared";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  const status = () => ({ entitled: { core: true }, enabled: { core: gate.coreOn }, documentStorageMb: 0 });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const registry = await import("../../src/services/hr-change/registry.js");
const { PROFILE_CHANGE_HANDLER } = await import("../../src/services/hr-profile/profile-change.handler.js");
const { requestHrProfileChange, parseHrProfileRequest } = await import("../../src/services/hr-profile/profile-request.service.js");

const ORG = "org-1";
const HOUR_MS = 60 * 60 * 1000;

let world: HrChangeWorld;
let client: Record<string, any>;

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
const ASHA = () => actor("asha", "EMPLOYEE");
const EVE = () => actor("eve", "EMPLOYEE");
const HAL = () => actor("hal", "HR");
const HANA = () => actor("hana", "HR_ADMIN");
const VERA = () => ({ id: "vera", role: "VIEWER", permissions: ["hr:view"], ip: "10.0.0.9" });
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const ask = (a: { id: string }, subject: string, body: unknown) => run(() => requestHrProfileChange(a as never, subject, body));
const body = (field: string, value: unknown) => ({ field, value, reason: "Updated documents received" });

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function seedProfile(userId: string, over: Record<string, unknown> = {}) {
  world.employeeProfile.push({
    userId,
    legalName: null,
    panEnc: null,
    panLast4: null,
    aadhaarLast4: null,
    uanEnc: null,
    uanLast4: null,
    bankAccountEnc: null,
    bankAccountLast4: null,
    bankAccountIdx: null,
    bankIfsc: null,
    bankName: null,
    accountHolderName: null,
    previousWorkEmail: null,
    workEmailChangedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...over
  });
}

beforeEach(() => {
  gate.coreOn = true;
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  ({ client } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", email: "asha@example.test", dateOfBirth: new Date("1990-05-14T00:00:00Z") });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test" });
  addHrUser(world, { id: "vera", role: "EMPLOYEE", name: "Vera Viewer" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal HR" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Admin" });
  addHrUser(world, { id: "hugo", role: "HR_ADMIN", name: "Hugo Admin" });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(PROFILE_CHANGE_HANDLER);
});

afterEach(() => registry.resetHrChangeHandlersForTests());

describe("requestHrProfileChange", () => {
  it("the owner asks for their own PAN change and gets the subject view: masked, theirs, cancellable, no reason and no flag", async () => {
    const view = await ask(ASHA(), "asha", body("pan", " abcde1234f "));
    expect(view).toEqual({
      id: expect.any(String),
      status: "PENDING",
      field: "pan",
      fieldLabel: "PAN",
      beforeMasked: null,
      afterMasked: "XXXX234F",
      makerName: "Asha Test",
      madeByMe: true,
      decisionNote: null,
      createdAt: expect.any(String),
      decidedAt: null,
      expiresAt: expect.any(String),
      canCancel: true
    });
    expect(JSON.stringify(view)).not.toContain("ABCDE1234F");
    expect(JSON.stringify(view)).not.toContain("Updated documents");
    expect(world.hrChangeRequest).toHaveLength(1);
  });

  it("HR (hr:manage) asks for someone else; the canonical subject id is the one stored", async () => {
    const view = await ask(HAL(), "ASHA", body("uan", "100200300400"));
    expect(view.madeByMe).toBe(true);
    expect(world.hrChangeRequest[0].subjectUserId).toBe("asha");
  });

  it("a deactivated or unverified subject is still refused for PROFILE_SENSITIVE (allowInactiveSubject is DOCUMENT_PURGE's alone)", async () => {
    expect(PROFILE_CHANGE_HANDLER.allowInactiveSubject).toBeUndefined();
    addHrUser(world, { id: "olu", role: "EMPLOYEE", name: "Olu Gone", status: "INACTIVE" });
    addHrUser(world, { id: "pim", role: "EMPLOYEE", name: "Pim Pending", status: "PENDING_VERIFICATION" });
    for (const subject of ["olu", "pim"]) {
      const error = await refusedWith(ask(HAL(), subject, body("uan", "100200300400")));
      // The handler's own mayMake cannot run without an active subject: the engine's HR_NOT_MAKER.
      expect([error.statusCode, error.code], subject).toEqual([403, "HR_NOT_MAKER"]);
    }
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("refuses the current value with 422 HR_SAME_VALUE for the owner only, writing nothing", async () => {
    const error = await refusedWith(ask(ASHA(), "asha", body("dateOfBirth", "1990-05-14")));
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe("HR_SAME_VALUE");
    expect(error.message).toBe("That is already the current value.");
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("never tells a non-owner that a value is the current one, with or without hr:sensitive:view (no equality oracle)", async () => {
    // A same-value request from HR goes ahead like any other: the checker sees before and after.
    for (const who of [HAL(), HANA()]) {
      world.hrChangeRequest.length = 0;
      const view = await ask(who, "asha", body("dateOfBirth", "1990-05-14"));
      expect(view.status).toBe("PENDING");
      expect(view.beforeMasked).toBe(view.afterMasked);
    }
  });

  it("hr:sensitive:view with no request pending: a matching and a non-matching guess have the same outcome", async () => {
    expect(permissionsOf("HR_ADMIN")).toContain("hr:sensitive:view");
    const outcomes = [];
    for (const guess of ["1990-05-14", "1991-05-14"]) {
      world.hrChangeRequest.length = 0;
      const view = await ask(HANA(), "asha", body("dateOfBirth", guess));
      outcomes.push({ status: view.status, madeByMe: view.madeByMe, canCancel: view.canCancel, rows: world.hrChangeRequest.length });
    }
    expect(outcomes[0]).toEqual({ status: "PENDING", madeByMe: true, canCancel: true, rows: 1 });
    expect(outcomes[1]).toEqual(outcomes[0]);
  });

  it("hr:sensitive:view with a request pending: a matching and a non-matching guess get the same 409 HR_REQUEST_PENDING", async () => {
    await ask(HAL(), "asha", body("dateOfBirth", "1985-01-01"));
    expect(world.hrChangeRequest).toHaveLength(1);
    const answers = [];
    for (const guess of ["1990-05-14", "1991-05-14"]) {
      const error = await refusedWith(ask(HANA(), "asha", body("dateOfBirth", guess)));
      answers.push({ status: error.statusCode, code: error.code, message: error.message });
    }
    expect(answers[0]).toEqual({ status: 409, code: "HR_REQUEST_PENDING", message: "A change to this is already waiting for approval." });
    expect(answers[1]).toEqual(answers[0]);
    expect(world.hrChangeRequest).toHaveLength(1);
  });

  it("refuses a bank change with HR_BANK_COOLING within 72 hours of a work-email change, before anything else (Review Focus 2)", async () => {
    seedProfile("asha", { workEmailChangedAt: new Date(Date.now() - 2 * HOUR_MS), previousWorkEmail: "old@example.test" });
    const bank = { accountNumber: "000123456789", ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Asha Test" };
    for (const who of [ASHA(), HAL()]) {
      const error = await refusedWith(ask(who, "asha", body("bank", bank)));
      expect(error.statusCode).toBe(409);
      expect(error.code).toBe("HR_BANK_COOLING");
      expect(error.message).not.toContain("000123456789");
    }
    // A PAN change is not held by the cooling.
    expect((await ask(ASHA(), "asha", body("pan", "ABCDE1234F"))).status).toBe("PENDING");
    expect(world.hrChangeRequest).toHaveLength(1);
  });

  it("refuses a date of birth in the future with 422 HR_DOB_FUTURE", async () => {
    const error = await refusedWith(ask(ASHA(), "asha", body("dateOfBirth", "2199-01-01")));
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe("HR_DOB_FUTURE");
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("takes an ESI number as a request, with the number in the sealed part only", async () => {
    expect((await ask(ASHA(), "asha", body("esiNumber", "1234567890"))).status).toBe("PENDING");
    expect(world.hrChangeRequest).toHaveLength(1);
    expect(JSON.stringify([world.hrChangeRequest, world.auditLog, world.employeeProfile])).not.toContain("1234567890");
  });

  it("refuses a 12-digit Aadhaar with the fixed message, and writes nothing (Review Focus 1)", async () => {
    for (const value of ["1234 5678 9012", "1234-5678-9012", "123456789012"]) {
      const error = await ask(ASHA(), "asha", body("aadhaarLast4", value)).then(
        () => null,
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(ZodError);
      const messages = (error as ZodError).issues.map((i) => i.message);
      expect(messages).toContain(HR_AADHAAR_FULL_MESSAGE);
      expect(JSON.stringify((error as ZodError).issues)).not.toMatch(/5678|9012/);
    }
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("a third employee gets 404 (the same as an unknown id); hr:view without hr:manage gets 403 HR_NOT_MAKER", async () => {
    for (const subject of ["asha", "nobody"]) {
      const error = await refusedWith(ask(EVE(), subject, body("pan", "ABCDE1234F")));
      expect(error.statusCode).toBe(404);
      expect(error.code).toBe("HR_PERSON_NOT_FOUND");
    }
    const viewer = await refusedWith(ask(VERA(), "asha", body("pan", "ABCDE1234F")));
    expect(viewer.statusCode).toBe(403);
    expect(viewer.code).toBe("HR_NOT_MAKER");
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("answers 403 HRMS_MODULE_OFF while core is off, before the cooling or the same-value check (Review Focus 5)", async () => {
    gate.coreOn = false;
    seedProfile("asha", { workEmailChangedAt: new Date(Date.now() - HOUR_MS) });
    const bank = { accountNumber: "000123456789", ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Asha Test" };
    for (const b of [body("bank", bank), body("dateOfBirth", "1990-05-14")]) {
      const error = await refusedWith(ask(ASHA(), "asha", b));
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe("HRMS_MODULE_OFF");
    }
  });

  it("parseHrProfileRequest is strict: an extra key, a missing reason or an unknown field is a ZodError", () => {
    for (const bad of [
      { ...body("pan", "ABCDE1234F"), subjectUserId: "eve" },
      { field: "pan", value: "ABCDE1234F" },
      body("salary", "1"),
      body("pan", 42),
      "not an object"
    ]) {
      expect(() => parseHrProfileRequest(bad), JSON.stringify(bad)).toThrow(ZodError);
    }
    expect(parseHrProfileRequest(body("pan", " abcde1234f "))).toEqual({ field: "pan", value: "ABCDE1234F", reason: "Updated documents received" });
  });
});
