/**
 * HRMS phase 6, Task 1: the maker-checker engine changes (plan 6 D5, D10, D11), driven through the REAL engine
 * (services/hr-change/hr-change.service.ts) against the in-memory tenant of tests/helpers/hr-change-world.ts, through
 * the REAL tenant context, with the test-only handler.
 *
 *   - allowDeletedSubject (D10): RETENTION_ERASE must reach a DELETED former employee's HR record. Without the flag a
 *     deleted user is the same 404 as before; an AI agent is never a subject.
 *   - hrOwnHiddenWhere (D5): plan 5's own-probation rule, generalised to every HR_SUBJECT_HIDDEN_KINDS kind (the two
 *     probation kinds and the five phase 6 kinds): a request about the caller that they did not make leaves every inbox
 *     scope, count and the hint, and is the same 404 on view and reveal. PROFILE_SENSITIVE is unchanged.
 *   - erasedAt (D11): a request whose details the retention erase removed answers 409 HR_REQUEST_ERASED on view and
 *     reveal, and lists with "Erased" for both masks.
 *
 * The HRMS gate is mocked open; the engine's notices are mocked (not sent).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_CHANGE_KIND_LABELS, hrChangeKinds, type HrChangeKind } from "@timesheet/shared";
import { AppError } from "../../src/middleware/error.js";
import { HR_PROBATION_CHANGE_KINDS, HR_SUBJECT_HIDDEN_KINDS } from "../../src/utils/hr-audit-visibility.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { makeTestHandler } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  assertHrmsModuleEnabled: vi.fn(async () => ({})),
  getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
}));

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const registry = await import("../../src/services/hr-change/registry.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");

const ORG = "org-1";
const PHASE6_HIDDEN: HrChangeKind[] = ["EXIT_INITIATE", "NOTICE_WAIVE", "LWD_CHANGE", "FNF_SIGNOFF", "RETENTION_ERASE"];

let world: HrChangeWorld;
let client: Record<string, any>;

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** A request row as the engine stores it (no handler needed to read it back). */
function addRequest(r: { id: string; kind: HrChangeKind; subjectUserId: string; makerId: string; status?: string } & Record<string, unknown>) {
  const now = Date.now();
  world.hrChangeRequest.push({
    field: "-",
    fieldLabel: "Exit",
    payloadEnc: "v1:sealed",
    beforeEnc: null,
    payloadHash: "f".repeat(64),
    beforeMasked: "No exit",
    afterMasked: "Termination, last day 14 Jan 2027",
    reason: "Asked for by HR",
    checkerId: null,
    status: "PENDING",
    decisionNote: null,
    viaFallback: false,
    flag: null,
    matchIdx: null,
    pendingKey: r.status && r.status !== "PENDING" ? null : `${r.kind}:${r.subjectUserId}:-`,
    createdAt: new Date(now - 60_000),
    decidedAt: null,
    expiresAt: new Date(now + 86_400_000),
    erasedAt: null,
    ...r
  });
}

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  ({ client } = hrWorldClient(world));
  addHrUser(world, { id: "maker", role: "HR_ADMIN", name: "Meera Test" });
  addHrUser(world, { id: "checker", role: "HR_ADMIN", name: "Ravi Test" });
  addHrUser(world, { id: "hr-asha", role: "HR", name: "Asha Test" });
  addHrUser(world, { id: "kiran", role: "EMPLOYEE", name: "Kiran Test", designation: "Analyst" });
  registry.resetHrChangeHandlersForTests();
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
});

describe("allowDeletedSubject (D10)", () => {
  function deleteKiran() {
    const kiran = world.user.find((u) => u.id === "kiran")!;
    kiran.status = "INACTIVE";
    kiran.deletedAt = new Date("2026-06-30T00:00:00Z");
  }
  const create = (subjectUserId = "kiran") =>
    run(() =>
      svc.createHrChangeRequest(actor("maker", "HR_ADMIN"), {
        kind: "PROFILE_SENSITIVE",
        subjectUserId,
        payload: { field: "designation", value: "Former analyst" },
        reason: "Records review"
      })
    );

  it("allowDeletedSubject lets a deleted human be a subject; without it a deleted user is 404 as before", async () => {
    deleteKiran();
    // As before: no flag, and allowInactiveSubject alone, both refuse a deleted user.
    registry.registerHrChangeHandler(makeTestHandler());
    expect(await refusedWith(create())).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ allowInactiveSubject: true }));
    expect(await refusedWith(create())).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    expect(world.hrChangeRequest).toHaveLength(0);

    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ allowInactiveSubject: true, allowDeletedSubject: true }));
    // Canonical ids (B1): a re-cased id stores the database's.
    const view = await create("KIRAN");
    expect(view).toMatchObject({ status: "PENDING", subject: { id: "kiran" } });
    expect(world.hrChangeRequest[0].subjectUserId).toBe("kiran");
    // The checker can approve it: the approval never re-checks the subject's status.
    const approved = await run(() => svc.approveHrChangeRequest(actor("checker", "HR_ADMIN"), view.id, { payloadHash: view.payloadHash }));
    expect(approved.status).toBe("APPROVED");
    expect(world.user.find((u) => u.id === "kiran")!.designation).toBe("Former analyst");
  });

  it("never an AI agent, even with both flags; and the maker is always an active human", async () => {
    registry.registerHrChangeHandler(makeTestHandler({ allowInactiveSubject: true, allowDeletedSubject: true }));
    addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true, deletedAt: new Date("2026-01-01T00:00:00Z"), status: "INACTIVE" });
    expect(await refusedWith(create("bot"))).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    const maker = world.user.find((u) => u.id === "maker")!;
    maker.deletedAt = new Date("2026-06-30T00:00:00Z");
    expect(await refusedWith(create())).toMatchObject({ statusCode: 403, code: "HR_NOT_MAKER" });
  });

  it("registration refuses a non-boolean flag, and allowDeletedSubject without allowInactiveSubject", () => {
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ allowDeletedSubject: "yes" as never }))).toThrow(/allowDeletedSubject/);
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ allowDeletedSubject: true }))).toThrow(/allowInactiveSubject/);
    expect(registry.hrChangeHandler("PROFILE_SENSITIVE")).toBeNull();
  });
});

describe("hrOwnHiddenWhere (D5)", () => {
  it("HR_SUBJECT_HIDDEN_KINDS is the two probation kinds the five phase 6 kinds and a change of pay, defined once", () => {
    expect([...HR_SUBJECT_HIDDEN_KINDS]).toEqual([...HR_PROBATION_CHANGE_KINDS, ...PHASE6_HIDDEN, "PAY_RECORD"]);
    expect(HR_SUBJECT_HIDDEN_KINDS).not.toContain("PROFILE_SENSITIVE");
    expect(HR_SUBJECT_HIDDEN_KINDS).not.toContain("DOCUMENT_PURGE");
    expect(svc.hrOwnHiddenWhere("hr-asha")).toEqual({
      NOT: { kind: { in: [...HR_SUBJECT_HIDDEN_KINDS] }, subjectUserId: "hr-asha", NOT: { makerId: "hr-asha" } }
    });
    // The old name is gone: one rule, one name.
    expect((svc as Record<string, unknown>).hrOwnProbationHiddenWhere).toBeUndefined();
  });

  it("hrOwnHiddenWhere hides every HR_SUBJECT_HIDDEN_KINDS request about the caller unless they made it; PROFILE_SENSITIVE unchanged", async () => {
    // Asha (HR, hr:view) is the subject of one pending request of every hidden kind, made by Meera.
    for (const kind of HR_SUBJECT_HIDDEN_KINDS) addRequest({ id: `about-asha-${kind}`, kind, subjectUserId: "hr-asha", makerId: "maker" });
    // And a profile change about her, which she still sees (plan 2 D5).
    addRequest({ id: "about-asha-profile", kind: "PROFILE_SENSITIVE", subjectUserId: "hr-asha", makerId: "maker" });
    // One about Kiran she may see, and one she made about herself (a maker always sees her own).
    addRequest({ id: "about-kiran", kind: "EXIT_INITIATE", subjectUserId: "kiran", makerId: "maker" });
    addRequest({ id: "hers", kind: "LWD_CHANGE", subjectUserId: "HR-ASHA", makerId: "hr-asha" });

    const asha = actor("hr-asha", "HR");
    const pending = await run(() => svc.listHrChangeRequests(asha, { scope: "pending" }));
    expect(pending.items.map((i) => i.id).sort()).toEqual(["about-asha-profile", "about-kiran", "hers"]);
    expect(pending.counts.pending).toBe(3);
    for (const kind of HR_SUBJECT_HIDDEN_KINDS) {
      expect(await refusedWith(run(() => svc.getHrChangeRequestView(asha, `about-asha-${kind}`))), kind).toMatchObject({ statusCode: 404 });
      expect(await refusedWith(run(() => svc.revealHrChangeRequest(asha, `about-asha-${kind}`))), kind).toMatchObject({ statusCode: 404 });
    }
    expect((await run(() => svc.getHrChangeRequestView(asha, "hers"))).id).toBe("hers");

    // The hint: with only hidden requests about her, there is nothing she may see.
    world.hrChangeRequest = world.hrChangeRequest.filter((r) => HR_SUBJECT_HIDDEN_KINDS.includes(r.kind) && r.subjectUserId === "hr-asha" && r.makerId === "maker");
    ({ client } = hrWorldClient(world));
    expect(await run(() => svc.hasVisibleHrChangeRequests(asha))).toBe(false);
    // Everyone else with hr:view still sees them all.
    const ravi = await run(() => svc.listHrChangeRequests(actor("checker", "HR_ADMIN"), { scope: "pending" }));
    expect(ravi.counts.pending).toBe(HR_SUBJECT_HIDDEN_KINDS.length);
  });
});

describe("plan 8 R2: listSubjectHrChanges ANDs hrOwnHiddenWhere", () => {
  it("listSubjectHrChanges hides a PROBATION_EXTEND and an EXIT_INITIATE about the caller made by someone else; their own request and PROFILE_SENSITIVE stay", async () => {
    addRequest({ id: "probation-about-asha", kind: "PROBATION_EXTEND", subjectUserId: "hr-asha", makerId: "maker" });
    addRequest({ id: "exit-about-asha", kind: "EXIT_INITIATE", subjectUserId: "HR-ASHA", makerId: "maker" });
    addRequest({ id: "profile-about-asha", kind: "PROFILE_SENSITIVE", subjectUserId: "hr-asha", makerId: "maker" });
    addRequest({ id: "hers", kind: "LWD_CHANGE", subjectUserId: "hr-asha", makerId: "hr-asha" });
    const kinds: HrChangeKind[] = ["PROBATION_EXTEND", "EXIT_INITIATE", "PROFILE_SENSITIVE", "LWD_CHANGE"];
    // As the subject (any casing of her own id), and as an hr:view holder reading her own page id.
    for (const asha of [actor("hr-asha", "HR"), { ...actor("hr-asha", "HR"), id: "HR-ASHA" }, actor("hr-asha", "EMPLOYEE")]) {
      const ids = (await run(() => svc.listSubjectHrChanges(asha, "hr-asha", kinds))).map((r) => r.id).sort();
      expect(ids, asha.id).toEqual(["hers", "profile-about-asha"]);
    }
    // Anyone else with hr:view still sees them all.
    const ravi = (await run(() => svc.listSubjectHrChanges(actor("checker", "HR_ADMIN"), "hr-asha", kinds))).map((r) => r.id).sort();
    expect(ravi).toEqual(["exit-about-asha", "hers", "probation-about-asha", "profile-about-asha"]);
  });
});

describe("erased requests (D11)", () => {
  it("an erased request answers 409 HR_REQUEST_ERASED on view and reveal, and lists with 'Erased' masks", async () => {
    addRequest({
      id: "erased",
      kind: "PROFILE_SENSITIVE",
      subjectUserId: "kiran",
      makerId: "maker",
      status: "APPROVED",
      checkerId: "checker",
      decidedAt: new Date(Date.now() - 30_000),
      reason: "Erased",
      beforeMasked: null,
      afterMasked: null,
      payloadEnc: "",
      erasedAt: new Date()
    });
    addRequest({ id: "kept", kind: "PROFILE_SENSITIVE", subjectUserId: "kiran", makerId: "maker", status: "APPROVED", checkerId: "checker", decidedAt: new Date(Date.now() - 40_000), beforeMasked: "XXXXst", afterMasked: "XXXXer" });
    const ravi = actor("checker", "HR_ADMIN");
    for (const read of [() => svc.getHrChangeRequestView(ravi, "erased"), () => svc.revealHrChangeRequest(ravi, "erased")]) {
      const refused = await refusedWith(run(read));
      expect(refused).toMatchObject({ statusCode: 409, code: "HR_REQUEST_ERASED" });
      expect(refused.message).toBe("This request's details were erased under the retention policy.");
    }
    // A reveal of an erased request writes no audit row.
    expect(world.auditLog.filter((a) => a.action === "hr.change_revealed")).toHaveLength(0);
    const decided = await run(() => svc.listHrChangeRequests(ravi, { scope: "decided" }));
    const erased = decided.items.find((i) => i.id === "erased")!;
    expect([erased.beforeMasked, erased.afterMasked]).toEqual(["Erased", "Erased"]);
    // A request that was not erased is untouched.
    const kept = decided.items.find((i) => i.id === "kept")!;
    expect([kept.beforeMasked, kept.afterMasked]).toEqual(["XXXXst", "XXXXer"]);
    expect((await run(() => svc.getHrChangeRequestView(ravi, "kept"))).afterMasked).toBe("XXXXer");
  });
});

describe("the kinds", () => {
  it("the kinds list, labels and Prisma enum agree (each migration appends its own)", () => {
    expect([...hrChangeKinds]).toEqual([
      "PROFILE_SENSITIVE",
      "PROBATION_EXTEND",
      "PROBATION_TERMINATE",
      "NOTICE_WAIVE",
      "LWD_CHANGE",
      "PAYROLL_REOPEN",
      "DOCUMENT_PURGE",
      "FNF_SIGNOFF",
      "EXIT_INITIATE",
      "RETENTION_ERASE",
      "JOINING_DETAILS",
      "PAY_RECORD",
      "PAY_ROUND",
      "DOCUMENT_CHANGE"
    ]);
    expect(HR_CHANGE_KIND_LABELS.EXIT_INITIATE).toBe("Exit started by HR");
    expect(HR_CHANGE_KIND_LABELS.RETENTION_ERASE).toBe("HR record erasure");
    expect(Object.keys(HR_CHANGE_KIND_LABELS).sort()).toEqual([...hrChangeKinds].sort());

    const prismaDir = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
    const schema = readFileSync(path.join(prismaDir, "schema.prisma"), "utf8").replace(/\r\n/g, "\n");
    const start = schema.indexOf("\nenum HrChangeKind {");
    const body = schema.slice(start + "\nenum HrChangeKind {".length, schema.indexOf("\n}", start));
    expect(body.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//"))).toEqual(hrChangeKinds);
    // 1b created the first eight, phase 6 appends two, programme phase 5 one, phase 8 two, the document changes the last (each migration's own test pins its SQL).
    const sqlOf = (name: string) => readFileSync(path.join(prismaDir, "migrations", name, "migration.sql"), "utf8");
    const kindsIn = (sql: string, from: RegExp) => {
      const m = sql.match(from);
      expect(m).not.toBeNull();
      return [...m![1].matchAll(/'+([A-Z_]+)'+/g)].map((x) => x[1]);
    };
    expect(kindsIn(sqlOf("20261214120000_hrms_change_requests"), /`kind`\s+ENUM\(([^)]*)\)/)).toEqual(hrChangeKinds.slice(0, 8));
    expect(kindsIn(sqlOf("20261215160000_hrms_offboarding"), /MODIFY `kind` ENUM\(([^)]*)\)/)).toEqual(hrChangeKinds.slice(0, 10));
    expect(kindsIn(sqlOf("20261229100000_hrms_joining"), /MODIFY `kind` ENUM\(([^)]*)\)/)).toEqual(hrChangeKinds.slice(0, 11));
    expect(kindsIn(sqlOf("20270101100000_hrms_exits_pay"), /MODIFY `kind` ENUM\(([^)]*)\)/)).toEqual(hrChangeKinds.slice(0, 13));
    expect(kindsIn(sqlOf("20270110100000_hr_document_changes"), /MODIFY `kind` ENUM\(([^)]*)\)/)).toEqual(hrChangeKinds);
  });
});
