/**
 * The platform's list of legal rules against a REAL control database: it starts empty, loading drafts approves nothing, a second person
 * approves, and the overall approval counts only for the calculation it was given for. EXAMPLE figures.
 */
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { platformRoles, type PayrollRulesView, type PlatformRole } from "@timesheet/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { clearRules, seedRules } from "../helpers/hr-salary-world.js";

const { controlPrisma } = await import("../../src/config/control-prisma.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { PLATFORM_REASON_HEADER } = await import("../../src/middleware/platform-admin-auth.js");
const { payrollRulesRouter } = await import("../../src/controllers/payroll-rules.controller.js");
const { isSalaryApprovedByProfessional, loadFileFormats, loadLegalRules } = await import("../../src/services/salary-tax/platform.js");
const { approvePlatformAction, rejectPlatformAction } = await import("../../src/services/platform-governance.service.js");
const { RULE_DRAFTS } = await import("../../src/services/salary-tax/rule-drafts.js");

const RUN = Date.now().toString(36);
const label = (id: string) => `${id}-${RUN}@integration.test`;
/** The console router signs in before this router; the test says who that was. */
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const [id, role] = String(req.headers["x-test-admin"] ?? "").split("/");
  if (role) req.platformAdmin = { id: id!, name: id!, email: label(id!), role: role as PlatformRole, mustChangePassword: false, mfaEnrolmentRequired: false };
  next();
});
app.use("/rules", payrollRulesRouter);
app.use(errorHandler);
type Verb = "get" | "post" | "put";
/** With a reason, as the console asks for one where a route needs it. */
const call = (verb: Verb, path: string, who: string, body: object = {}, reason = "Asked for in the test") => {
  const made = request(app)[verb](`/rules${path}`).set("x-test-admin", who).set(PLATFORM_REASON_HEADER, reason);
  return verb === "get" ? made : made.send(body);
};
const ok = async (verb: Verb, path: string, who: string, body: object = {}): Promise<PayrollRulesView> => {
  const r = await call(verb, path, who, body);
  expect([r.status, r.body.message ?? null], `${verb} ${path}`).toEqual([200, null]);
  return r.body as PayrollRulesView;
};
const professional = { name: "Test Professional", qualification: "None, a test", confirmedOn: "2026-04-01" };
const source = { title: "Example act", reference: "Section 1", issuedOn: "2026-01-01", address: "https://example.test/act" };
const LIMIT = RULE_DRAFTS.find((d) => d.rule.kind === "DEDUCTION_LIMIT")!.rule;
const rule = (over: object = {}) => ({ ...LIMIT, from: "2026-04-01", to: null, standing: "NOT_CONFIRMED", note: "", source, ...over });
const enter = async (who = "o1/OPERATOR", over: object = {}) => {
  const before = new Set((await controlPrisma.payrollRule.findMany({ select: { id: true } })).map((r) => r.id));
  return (await ok("post", "/", who, rule(over))).rules.find((r) => !before.has(r.id))!;
};
const approve = (id: string, version: number, who = "a/OWNER") => call("post", `/${id}/approve`, who, { version, professional });

beforeEach(clearRules);
afterAll(async () => {
  await clearRules();
  await controlPrisma.platformAuditLog.deleteMany({ where: { actorLabel: { contains: RUN } } });
});

describe("the list of legal rules", () => {
  it("starts empty, and loading the researched values makes drafts that no calculation takes", async () => {
    const empty = await ok("get", "/", "r/READ_ONLY");
    expect(empty).toMatchObject({ rules: [], draftsToLoad: RULE_DRAFTS.length, platform: { enabled: false, approval: null } });
    expect(empty.gaps.length).toBeGreaterThan(5);
    const loaded = await ok("post", "/load-drafts", "o1/OPERATOR");
    expect(loaded.rules).toHaveLength(RULE_DRAFTS.length);
    expect(loaded.draftsToLoad).toBe(0);
    for (const r of loaded.rules) {
      expect(r).toMatchObject({ state: "DRAFT", approvedBy: null, professional: null, can: { approve: false } });
      expect(["CONFIRMED", "EXPLAINED_ONLY", "NOT_CONFIRMED"]).toContain(r.standing);
      expect(r.source.title && r.source.address && r.source.issuedOn).toBeTruthy();
    }
    expect(loaded.gaps.length).toBeGreaterThanOrEqual(empty.gaps.length);
    // By rule, state and first day, never by the number of an entry.
    expect(loaded.gaps.join()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    // Said in every month: February needs the answer about March.
    expect(loaded.gaps.join()).toContain("Tax year of pay");
    expect(loaded.gaps.join()).toMatch(/Professional tax \(Karnataka\): the rule from \d{4}-\d{2}-\d{2} is not approved/);
    expect((await loadLegalRules()).every((r) => r.approval.state === "DRAFT")).toBe(true);
    // Again, and twice at once: nothing twice.
    await Promise.all([call("post", "/load-drafts", "o1/OPERATOR"), call("post", "/load-drafts", "o2/OPERATOR")]);
    expect(await controlPrisma.payrollRule.count()).toBe(RULE_DRAFTS.length);
  });

  it("is approved by another person than any who wrote on it, who names the professional", async () => {
    const mine = await enter("a/OWNER");
    expect((await approve(mine.id, 1, "a/OWNER")).body.code).toBe("PAYROLL_RULE_OWN");
    expect((await approve(mine.id, 1, "A/OWNER")).body.code).toBe("PAYROLL_RULE_OWN");
    // Another owner changes it: now neither can.
    const changed = (await ok("put", `/${mine.id}`, "b/OWNER", { version: 1, rule: rule({ note: "Read again" }) })).rules[0]!;
    for (const who of ["a/OWNER", "b/OWNER"]) expect((await approve(mine.id, changed.version, who)).status).toBe(403);
    expect((await call("post", `/${mine.id}/approve`, "c/OWNER", { version: changed.version })).status).toBe(422);
    expect((await call("post", `/${mine.id}/approve`, "c/OWNER", { version: changed.version, professional: { ...professional, confirmedOn: "2999-01-01" } })).status).toBe(422);
    expect((await approve(mine.id, 1, "c/OWNER")).body.code).toBe("PAYROLL_RULE_CHANGED");
    const done = await approve(mine.id, changed.version, "c/OWNER");
    expect((done.body as PayrollRulesView).rules[0]).toMatchObject({ state: "APPROVED", approvedBy: label("c"), professional, can: { edit: false, approve: false } });
    const audit = await controlPrisma.platformAuditLog.findMany({ where: { actorLabel: { contains: RUN } } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["payroll.rule_entered", "payroll.rule_changed", "payroll.rule_approved"]));
  });

  it("holds one approved rule for a day, however many approve at once, and an approved rule is never edited", async () => {
    const [one, two] = [await enter(), await enter()];
    const both = await Promise.all([approve(one!.id, 1), approve(two!.id, 1, "b/OWNER"), approve(one!.id, 1, "b/OWNER")]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    const [approved] = await controlPrisma.payrollRule.findMany({ where: { state: "APPROVED" } });
    const edit = await call("put", `/${approved!.id}`, "o1/OPERATOR", { version: approved!.version, rule: rule({ note: "x" }) });
    expect([edit.status, edit.body.code]).toEqual([409, "PAYROLL_RULE_STATE"]);
    // A last day only moves back; then the next rule fits.
    const ended = await ok("post", `/${approved!.id}/end`, "o1/OPERATOR", { version: approved!.version, to: "2026-08-31" });
    const version = ended.rules.find((r) => r.id === approved!.id)!.version;
    expect((await call("post", `/${approved!.id}/end`, "o1/OPERATOR", { version, to: "2026-12-31" })).body.code).toBe("PAYROLL_RULE_STATE");
    const next = await enter("o1/OPERATOR", { from: "2026-09-01" });
    expect((await approve(next.id, 1)).status).toBe(200);
    // Withdrawn stays in the list, for the results that used it.
    await ok("post", `/${next.id}/withdraw`, "o1/OPERATOR", { version: 2, reason: "Wrong figure" });
    expect((await controlPrisma.payrollRule.findUniqueOrThrow({ where: { id: next.id } })).state).toBe("WITHDRAWN");
  });

  it("refuses values the calculation can't read, a wrong scope and unknown fields", async () => {
    for (const over of [{ values: {} }, { values: { ...(LIMIT.values as object), extra: 1 } }, { scope: "IN-KA" }, { kind: "PAY_POLICY" }, { extra: true }]) expect((await call("post", "/", "o1/OPERATOR", rule(over))).status, JSON.stringify(over)).toBe(422);
    expect((await call("post", `/${randomUUID()}/approve`, "a/OWNER", { version: 1, professional })).status).toBe(404);
    expect(await controlPrisma.payrollRule.count()).toBe(0);
  });

  it("holds the format of a file: two people, a named professional, no use to a calculation, and refused when it can't be read", async () => {
    const column = (field: string, style: string | null = null) => ({ header: "", field, text: "", style, mayBeEmpty: false });
    const values = { name: "Made up", file: "PF", extension: "txt", separator: "#", headerRow: false, byteOrderMark: false, lineEnd: "LF", columns: [column("UAN"), column("PF_OWN", "0.00")] };
    const layout = (over: object = {}) => ({ kind: "FILE_FORMAT", scope: "IN/PF", values: { ...values, ...over } });
    for (const over of [{ ...layout(), scope: "IN/ESI" }, { ...layout(), scope: "IN" }, layout({ separator: "7" }), layout({ columns: [column("UAN")] }), layout({ columns: [column("PF_OWN")] }), layout({ sql: "x" })]) expect((await call("post", "/", "o1/OPERATOR", rule(over))).status, JSON.stringify(over)).toBe(422);
    const gaps = (await ok("get", "/", "r/READ_ONLY")).gaps;
    const mine = await enter("a/OWNER", layout());
    expect((await loadFileFormats("2026-05-01")).formats).toEqual([]);
    expect((await approve(mine.id, 1, "a/OWNER")).body.code).toBe("PAYROLL_RULE_OWN");
    expect((await call("post", `/${mine.id}/approve`, "b/OWNER", { version: 1 })).status).toBe(422);
    const done = await approve(mine.id, 1, "b/OWNER");
    expect([done.status, (done.body as PayrollRulesView).gaps]).toEqual([200, gaps]);
    expect((await loadFileFormats("2026-05-01")).formats.map((f) => f.id)).toEqual([mine.id]);
    expect(await loadLegalRules()).toEqual([]);
  });

  it("is read by every platform role and changed by those who may", async () => {
    const r = await enter();
    const tries: Array<[Verb, string, object]> = [
      ["get", "/", {}],
      ["post", "/", rule()],
      ["post", "/load-drafts", {}],
      ["put", `/${r.id}`, { version: 99, rule: rule() }],
      ["post", `/${r.id}/end`, { version: 99, to: "2026-12-31" }],
      ["post", `/${r.id}/withdraw`, { version: 99, reason: "x" }],
      ["post", `/${r.id}/approve`, { version: 99, professional }],
      ["put", "/platform", { version: 99, enabled: true, lastCheckOn: null }],
      ["post", "/platform/approval", { version: 99, professional }],
      ["post", "/platform/approval/withdraw", { version: 99 }]
    ];
    const OPERATE = [1, 2, 3, 4, 5];
    for (const role of platformRoles) {
      for (const [i, [verb, path, body]] of tries.entries()) {
        const { status } = await call(verb, path, `x-${role}/${role}`, body);
        const may = i === 0 || role === "OWNER" || (role === "OPERATOR" && OPERATE.includes(i));
        expect(status === 403, `${role} ${verb} ${path} ${status}`).toBe(!may);
      }
    }
    for (const [verb, path, body] of tries.slice(1)) expect((await request(app)[verb](`/rules${path}`).send(body)).status).toBe(401);
  });
});

describe("the overall approval", () => {
  const save = (who: string, version: number, over: object = {}) => call("put", "/platform", who, { version, enabled: true, lastCheckOn: null, ...over });
  const ask = (who: string, version: number, over: object = {}) => call("post", "/platform/approval", who, { version, professional, ...over }).set(PLATFORM_REASON_HEADER, "The professional has written to us");
  const agree = (id: string, who: string) => approvePlatformAction(id, { id: who, email: label(who) });
  const refusedAs = (p: Promise<unknown>) => p.then(() => 200, (e: { statusCode?: number; status?: number }) => e.statusCode ?? e.status);
  const version = async () => (await ok("get", "/", "a/OWNER")).platform.version;
  beforeEach(async () => void (await controlPrisma.pendingPlatformAction.deleteMany({ where: { action: "payroll.approval" } })));
  afterAll(async () => void (await controlPrisma.pendingPlatformAction.deleteMany({ where: { action: "payroll.approval" } })));

  it("counts only when another owner agrees, and is taken back by one at once", async () => {
    await seedRules({ trial: true });
    // The switch can't carry an approval any more.
    expect((await save("a/OWNER", await version(), { approval: professional })).status).toBe(422);
    expect((await ask("o1/OPERATOR", await version())).status).toBe(403);
    expect((await call("post", "/platform/approval", "a/OWNER", { version: await version(), professional }, "")).body.code).toBe("REASON_REQUIRED");
    expect((await ask("a/OWNER", (await version()) + 1)).body.code).toBe("PAYROLL_RULE_CHANGED");
    expect((await ask("a/OWNER", await version(), { professional: { ...professional, confirmedOn: "2999-01-01" } })).status).toBe(422);
    const asked = await ask("a/OWNER", await version());
    expect([asked.status, asked.body.pending]).toEqual([202, true]);
    expect(await isSalaryApprovedByProfessional()).toBe(false);
    expect((await ok("get", "/", "b/OWNER")).platform).toMatchObject({ approval: null, approvalWaits: { professional, requestedBy: label("a") } });
    expect((await ask("b/OWNER", await version())).status).toBe(409);
    expect(await refusedAs(agree(asked.body.requestId, "a"))).toBe(403);
    expect(await isSalaryApprovedByProfessional()).toBe(false);
    // Two at once: one of them.
    expect((await Promise.all([refusedAs(agree(asked.body.requestId, "b")), refusedAs(agree(asked.body.requestId, "c"))])).sort()).toEqual([200, 409]);
    expect(await isSalaryApprovedByProfessional()).toBe(true);
    expect((await ok("get", "/", "a/OWNER")).platform).toMatchObject({ approval: professional, approvalWaits: null });
    // The switch and the day of the check leave it as it is.
    expect((await save("a/OWNER", await version(), { lastCheckOn: "2026-04-02" })).status).toBe(200);
    expect(await isSalaryApprovedByProfessional()).toBe(true);
    expect((await call("post", "/platform/approval/withdraw", "o1/OPERATOR", { version: await version() })).status).toBe(403);
    // It counts in every workspace at once, so it needs a reason, and the reason is on record.
    expect((await call("post", "/platform/approval/withdraw", "a/OWNER", { version: await version() }, "")).body.code).toBe("REASON_REQUIRED");
    expect(await isSalaryApprovedByProfessional()).toBe(true);
    await ok("post", "/platform/approval/withdraw", "a/OWNER", { version: await version() });
    expect(await isSalaryApprovedByProfessional()).toBe(false);
    expect((await controlPrisma.platformAuditLog.findFirstOrThrow({ where: { action: "payroll.platform_approval_withdrawn", actorLabel: label("a") } })).reason).toBeTruthy();
  });

  it("a request doesn't outlive a withdrawal, there is one at a time, and none while an approval stands", async () => {
    await seedRules({ trial: true });
    const first = await ask("a/OWNER", await version());
    expect(await refusedAs(agree(first.body.requestId, "b"))).toBe(200);
    expect(await ask("a/OWNER", await version())).toMatchObject({ status: 409, body: { message: expect.stringContaining("An approval stands already") } });
    // One that was waiting all the same, from before this rule.
    const row = await controlPrisma.pendingPlatformAction.findUniqueOrThrow({ where: { id: first.body.requestId } });
    const same = { ...row, id: undefined, approvedAt: undefined };
    const old = async () => (await controlPrisma.pendingPlatformAction.create({ data: { ...same, params: {}, body: { ...(row.body as object), version: await version() }, status: "PENDING", approvedById: null, approvedByLabel: null } })).id;
    const waiting = await old();
    await ok("post", "/platform/approval/withdraw", "c/OWNER", { version: await version() });
    expect(await controlPrisma.pendingPlatformAction.findUniqueOrThrow({ where: { id: waiting } })).toMatchObject({ status: "REJECTED", approvedByLabel: label("c") });
    expect(await refusedAs(agree(waiting, "b"))).toBe(409);
    // And one that slipped past that: it was asked about another version.
    const late = await old();
    await controlPrisma.payrollPlatform.updateMany({ data: { version: { increment: 1 } } });
    expect(await refusedAs(agree(late, "b"))).toBe(409);
    expect(await isSalaryApprovedByProfessional()).toBe(false);
    // Two at once: one request.
    const now = await version();
    expect((await Promise.all([ask("a/OWNER", now), ask("b/OWNER", now), ask("c/OWNER", now)])).map((r) => r.status).sort()).toEqual([202, 409, 409]);
    expect(await controlPrisma.pendingPlatformAction.count({ where: { action: "payroll.approval", status: "PENDING" } })).toBe(1);
  });

  it("a refusal that comes a moment after the approval changes nothing", async () => {
    await seedRules({ trial: true });
    const { requestId } = (await ask("a/OWNER", await version())).body as { requestId: string };
    let refusal: Promise<number> | undefined;
    await controlPrisma.$transaction(async (tx) => {
      await tx.pendingPlatformAction.update({ where: { id: requestId }, data: { status: "APPROVED", approvedByLabel: label("b") } });
      // It still reads PENDING, and then waits for this one.
      refusal = refusedAs(rejectPlatformAction(requestId, { id: "c", email: label("c") }, "No"));
      await new Promise((r) => setTimeout(r, 1500));
    }, { timeout: 15_000 });
    expect(await refusal).toBe(409);
    expect(await controlPrisma.pendingPlatformAction.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({ status: "APPROVED", approvedByLabel: label("b") });
  });

  it("is for the calculation and the approved rules it was asked for", async () => {
    await seedRules({ trial: true });
    const asked = await ask("a/OWNER", await version());
    await controlPrisma.payrollRule.updateMany({ where: { kind: "DEDUCTION_LIMIT" }, data: { version: { increment: 1 } } });
    expect(await refusedAs(agree(asked.body.requestId, "b"))).toBe(409);
    expect(await isSalaryApprovedByProfessional()).toBe(false);
    // The format of a file is no rule of the calculation: approving one meanwhile takes nothing from the request.
    const beside = await ask("a/OWNER", await version());
    const format = await enter("a/OWNER", { kind: "FILE_FORMAT", scope: "IN/PF", values: { name: "Made up", file: "PF", extension: "txt", separator: "#", headerRow: false, byteOrderMark: false, lineEnd: "LF", columns: [{ header: "", field: "PF_OWN", text: "", style: "0.00", mayBeEmpty: false }] } });
    expect((await approve(format.id, 1, "b/OWNER")).status).toBe(200);
    await agree(beside.body.requestId, "b");
    expect(await isSalaryApprovedByProfessional()).toBe(true);
    await seedRules();
    // 5: the calculation before declarations. Its approval doesn't cover this one.
    for (const approvedEngineVersion of [1, 5]) {
      await controlPrisma.payrollPlatform.updateMany({ data: { approvedEngineVersion } });
      expect(await isSalaryApprovedByProfessional()).toBe(false);
      expect((await ok("get", "/", "a/OWNER")).platform).toMatchObject({ approval: null, approvalOutdated: true });
    }
    // Asked for before the update of the program, and agreed to after it.
    await seedRules({ trial: true });
    const before = await ask("a/OWNER", await version());
    const row = await controlPrisma.pendingPlatformAction.findUniqueOrThrow({ where: { id: before.body.requestId } });
    await controlPrisma.pendingPlatformAction.update({ where: { id: row.id }, data: { body: { ...(row.body as object), engineVersion: 5 } } });
    expect(await refusedAs(agree(row.id, "b"))).toBe(409);
    expect(await isSalaryApprovedByProfessional()).toBe(false);
  });
});
