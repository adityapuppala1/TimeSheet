/**
 * Programme phase 2 D4 to D6, D12: the approval request engine, driven through requisitions and positions against the in-memory
 * workspace of tests/helpers/hr-hiring-world.ts. Races on real rows: tests/integration/hr-positions.integration.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { as, code, ctx, DES, ENG, FREE_TEXT, gate, leave, org, POS, refused, REQ, run, setChain, setUpHiringWorld, steps, STEP, user } from "../helpers/hr-hiring-world.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
vi.mock("../../src/services/hr-organisation/ai-features.js", () => ({ isHrJobDescriptionOn: async () => false, draftHrJobDescriptionWithAi: vi.fn() }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
const sent = vi.hoisted(() => [] as { userId: string; category: string; title: string; body: string; link?: string; email?: { fallback: { html: string } } }[]);
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: vi.fn(async (n: (typeof sent)[number]) => {
    sent.push(n);
  })
}));

const engine = await import("../../src/services/hr-approval-requests/approval-requests.service.js");
const rules = await import("../../src/services/hr-approval-requests/approval-rules.js");
const requisitions = await import("../../src/services/hr-requisitions/requisitions.service.js");
const positions = await import("../../src/services/hr-positions/positions.service.js");

/** Raised by ravi, sent by `by`. */
async function submitted(by = "ravi") {
  const { id } = await run(() => requisitions.createHrRequisition(as("ravi"), REQ));
  const view = await run(() => requisitions.submitHrRequisition(as(by), id));
  return { id, requestId: view.approval!.id, view };
}
const request = (id: string) => ctx.world.hrApprovalRequest.find((r) => r.id === id)!;
const stepsOf = (id: string) => ctx.world.hrApprovalStep.filter((s) => s.requestId === id).sort((a, b) => a.sortOrder - b.sortOrder);
const pending = (id: string) => stepsOf(id).find((s) => s.status === "PENDING")!;
const state = (id: string) => stepsOf(id).map((s) => [s.personId, s.status]);
const decide = (who: string, id: string, decision = "APPROVE", stepId = pending(id).id, note?: string) => run(() => engine.decideHrApproval(as(who), id, { stepId, decision, ...(note === undefined ? {} : { note }) }));
const reassign = (id: string, personId: string, who = "hana") => run(() => engine.reassignHrApproval(as(who), id, { stepId: pending(id).id, personId }));
const later = (days: number) => new Date(Date.now() + days * 86_400_000 + 1000);
const sweep = (now?: Date) => run(() => engine.escalateHrApprovals(now));
const statusOf = (id: string) => ctx.world.hrRequisition.find((r) => r.id === id)!.status;

let logged: string[] = [];
beforeEach(() => {
  setUpHiringWorld();
  sent.length = 0;
  logged = [];
  for (const level of ["warn", "error", "info"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  // Never the reason, the justification or a note, on any path a test took.
  const trail = JSON.stringify([ctx.world.auditLog, logged, sent]);
  for (const text of FREE_TEXT) expect(trail).not.toContain(text);
});

describe("submission copies the chain (D4)", () => {
  it("one step PENDING, the rest waiting, each with its resolved person", async () => {
    const { id, requestId, view } = await submitted();
    expect(state(requestId)).toEqual([["mira", "PENDING"], ["devi", "WAITING"], ["hana", "WAITING"]]);
    expect(view).toMatchObject({ status: "PENDING", waitingFor: { id: "mira" }, approval: { requestedBy: { id: "ravi" }, can: { decide: false, withdraw: true, reassign: false } } });
    expect(request(requestId)).toMatchObject({ kind: "REQUISITION", subjectId: id, openKey: `REQUISITION:${id}`, fallbackId: "fay", submittedById: "ravi" });
    expect(pending(requestId).dueAt.getTime() - pending(requestId).askedAt.getTime()).toBe(2 * 86_400_000);
  });

  it("the head is the request's own department's, not the requester's", async () => {
    ctx.world.hrDepartment.find((d) => d.id === "dep-sales")!.headId = "omar";
    const { id } = await run(() => requisitions.createHrRequisition(as("ravi"), { ...REQ, departmentId: "dep-sales" }));
    const view = await run(() => requisitions.submitHrRequisition(as("ravi"), id));
    expect(view.approval!.steps.map((s) => s.person?.id)).toEqual(["mira", "omar", "hana"]);
  });

  it("a request in progress is immune to later edits of the chain and of the organisation", async () => {
    const { requestId } = await submitted();
    setChain("REQUISITION", steps("omar"), "omar");
    ctx.world.hrDepartment[0].headId = "omar";
    user("ravi").managerId = "omar";
    await decide("mira", requestId);
    await decide("devi", requestId);
    expect(state(requestId)).toEqual([["mira", "APPROVED"], ["devi", "APPROVED"], ["hana", "PENDING"]]);
    expect(request(requestId).fallbackId).toBe("fay");
  });

  it("a blocked chain is refused with what to set, and nothing is left behind", async () => {
    const { id } = await run(() => requisitions.createHrRequisition(as("ravi"), REQ));
    const before = JSON.stringify([ctx.world.hrRequisition, ctx.world.auditLog]);
    for (const [chain, fallback] of [[steps("ravi"), "ravi"], [steps("DEPARTMENT_HEAD"), "ravi"]] as const) {
      ctx.world.hrDepartment[0].headId = null;
      setChain("REQUISITION", [...chain], fallback);
      const [status, reason, message] = await refused(() => requisitions.submitHrRequisition(as("ravi"), id));
      expect([status, reason]).toEqual([409, "HR_APPROVAL_NO_APPROVER"]);
      expect(message).toContain("Ask HR to set the approval chain and a fallback person");
    }
    // Never saved: the default chain has no fallback, so a missing department head blocks it.
    ctx.world.hrApprovalChain = [];
    expect(await code(() => requisitions.submitHrRequisition(as("ravi"), id))).toEqual([409, "HR_APPROVAL_NO_APPROVER"]);
    // Every step skipped by its condition: nobody would approve, so it is blocked too.
    ctx.world.hrHeadcountPlan.push({ id: "p", departmentId: ENG, year: 2027, quarter: 1, approved: 50 });
    setChain("REQUISITION", [{ ...STEP, condition: "NOT_IN_BUDGET" }]);
    expect(await code(() => requisitions.submitHrRequisition(as("ravi"), id))).toEqual([409, "HR_APPROVAL_NO_APPROVER"]);
    expect(ctx.world.hrApprovalRequest).toEqual([]);
    expect(JSON.stringify([ctx.world.hrRequisition, ctx.world.auditLog])).toBe(before);
  });
});

describe("deciding (D5)", () => {
  it("each person in turn; the last approval finishes the request and its requisition", async () => {
    const { id, requestId } = await submitted();
    expect(await decide("mira", requestId)).toMatchObject({ status: "PENDING", can: { decide: false } });
    await decide("devi", requestId, "APPROVE", undefined, "a private note");
    expect(statusOf(id)).toBe("PENDING");
    expect(await decide("hana", requestId)).toMatchObject({ status: "APPROVED", steps: [{ status: "APPROVED" }, { status: "APPROVED", note: "a private note" }, { status: "APPROVED" }] });
    expect(statusOf(id)).toBe("APPROVED");
    expect(request(requestId)).toMatchObject({ openKey: null, decidedAt: expect.any(Date) });
  });

  it("a rejection needs a reason, ends the request and leaves later steps unasked", async () => {
    const { id, requestId } = await submitted();
    await expect(decide("mira", requestId, "REJECT")).rejects.toMatchObject({ name: "ZodError" });
    await expect(decide("mira", requestId, "REJECT", undefined, "   ")).rejects.toMatchObject({ name: "ZodError" });
    expect(await decide("mira", requestId, "REJECT", undefined, "a private note")).toMatchObject({ status: "REJECTED" });
    expect(state(requestId)).toEqual([["mira", "REJECTED"], ["devi", "SKIPPED"], ["hana", "SKIPPED"]]);
    expect(ctx.world.hrRequisition[0]).toMatchObject({ id, status: "REJECTED", openKey: null });
    // Once ended, nobody can decide it.
    expect(await code(() => engine.decideHrApproval(as("mira"), requestId, { stepId: stepsOf(requestId)[0].id, decision: "APPROVE" }))).toEqual([409, "HR_APPROVAL_CHANGED"]);
  });

  it("only the person the step names: a stranger gets the 404 of an unknown id, people on the request a 403", async () => {
    const { requestId } = await submitted();
    const stepId = pending(requestId).id;
    const by = (who: string, id = requestId, step = stepId) => code(() => engine.decideHrApproval(as(who), id, { stepId: step, decision: "APPROVE" }));
    expect(await by("omar")).toEqual([404, "HR_APPROVAL_NOT_FOUND"]);
    // Named by a later step whose turn has not come: not asked yet, so not told either.
    expect(await by("devi")).toEqual([404, "HR_APPROVAL_NOT_FOUND"]);
    expect(await by("mira", "nope")).toEqual([404, "HR_APPROVAL_NOT_FOUND"]);
    // The requester, the hiring manager and HR may see it, and still not decide it.
    for (const who of ["ravi", "tara", "hana", "hal"]) expect(await by(who), who).toEqual([403, "HR_APPROVAL_NOT_YOURS"]);
    expect(state(requestId)[0]).toEqual(["mira", "PENDING"]);
  });

  it("a decision never lands on a step the caller was not looking at, or twice", async () => {
    const { requestId } = await submitted();
    const [first, second] = stepsOf(requestId);
    expect(await code(() => engine.decideHrApproval(as("mira"), requestId, { stepId: second.id, decision: "APPROVE" }))).toEqual([409, "HR_APPROVAL_CHANGED"]);
    const both = await Promise.allSettled([1, 2].map(() => decide("mira", requestId, "APPROVE", first.id)));
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { statusCode: 409, code: "HR_APPROVAL_CHANGED" } });
    expect(state(requestId)).toEqual([["mira", "APPROVED"], ["devi", "PENDING"], ["hana", "WAITING"]]);
  });

  it("someone who left cannot decide", async () => {
    const { requestId } = await submitted();
    leave("mira");
    expect(await code(() => engine.decideHrApproval(as("mira"), requestId, { stepId: pending(requestId).id, decision: "APPROVE" }))).toEqual([403, "HR_APPROVAL_NOT_YOURS"]);
  });

  it("a person who approved an earlier step is not asked again", async () => {
    const { requestId } = await submitted();
    await reassign(requestId, "devi");
    await decide("devi", requestId);
    expect(state(requestId)).toEqual([["devi", "APPROVED"], ["devi", "SKIPPED"], ["hana", "PENDING"]]);
  });

  it("someone named twice whose first step went to another person is still asked at the second", async () => {
    setChain("REQUISITION", steps("REPORTING_MANAGER", "mira"));
    const { requestId } = await submitted();
    expect(stepsOf(requestId).map((x) => x.outcome)).toEqual(["ASK", "SKIP_REPEAT"]);
    await reassign(requestId, "omar");
    await decide("omar", requestId);
    expect(state(requestId)).toEqual([["omar", "APPROVED"], ["mira", "PENDING"]]);
    expect(request(requestId).status).toBe("PENDING");
    await decide("mira", requestId);
    expect(request(requestId).status).toBe("APPROVED");
  });
});

describe("nobody approves their own request, whichever way it is tried (D5)", () => {
  it("the chain: a requester who is the manager, the head, the HR approver or a named person is passed over", async () => {
    setChain("REQUISITION", steps("ravi", "DEPARTMENT_HEAD", "REPORTING_MANAGER"));
    ctx.world.hrDepartment[0].headId = "ravi";
    user("ravi").managerId = "ravi";
    const { requestId } = await submitted();
    expect(stepsOf(requestId).map((s) => [s.outcome, s.personId, s.status])).toEqual([["FALLBACK", "fay", "PENDING"], ["SKIP_REPEAT", "fay", "WAITING"], ["SKIP_REPEAT", "fay", "WAITING"]]);
    // One approval by fay answers all three.
    await decide("fay", requestId);
    expect(state(requestId)).toEqual([["fay", "APPROVED"], ["fay", "SKIPPED"], ["fay", "SKIPPED"]]);
    expect(request(requestId).status).toBe("APPROVED");

    // HR's own position: hana asks, and another HR approver decides.
    user("hal").roleId = user("hana").roleId;
    ctx.world.userRole.push({ id: "x", userId: "hal", roleId: user("hana").roleId });
    setChain("POSITION", steps("HR_APPROVER"));
    const p = await run(() => positions.createHrPosition(as("hana"), POS));
    expect((await run(() => positions.submitHrPosition(as("hana"), p.id))).approval!.steps).toMatchObject([{ person: { id: "hal" } }]);
  });

  it("the fallback: a requester who is the fallback is never given the step, however late it is", async () => {
    setChain("REQUISITION", steps("REPORTING_MANAGER"), "ravi");
    const { requestId } = await submitted();
    expect(pending(requestId).dueAt).toBeNull();
    leave("mira");
    expect(await sweep(later(30))).toEqual({ moved: 0 });
    expect(state(requestId)).toEqual([["mira", "PENDING"]]);
    expect(await code(() => engine.decideHrApproval(as("ravi"), requestId, { stepId: pending(requestId).id, decision: "APPROVE" }))).toEqual([403, "HR_APPROVAL_NOT_YOURS"]);
  });

  it("a reassignment: not to the requester, and not to HR who sent it for them", async () => {
    const { requestId } = await submitted("hal");
    expect(request(requestId)).toMatchObject({ requestedById: "ravi", submittedById: "hal" });
    for (const id of ["ravi", "hal"]) expect(await code(() => reassign(requestId, id)), id).toEqual([422, "HR_APPROVAL_PERSON_INVALID"]);
    expect(state(requestId)[0]).toEqual(["mira", "PENDING"]);
  });

  it("the one who sends it for somebody else is passed over too, in the chain and as the fallback", async () => {
    setChain("REQUISITION", steps("HR_APPROVER", "hana", "REPORTING_MANAGER"), "hana");
    const { id } = await run(() => requisitions.createHrRequisition(as("ravi"), REQ));
    // hana is the only HR approver, the named person and the fallback: nobody is left for the first two steps.
    expect(await code(() => requisitions.submitHrRequisition(as("hana"), id))).toEqual([409, "HR_APPROVAL_NO_APPROVER"]);
    setChain("REQUISITION", steps("HR_APPROVER", "hana", "REPORTING_MANAGER"), "fay");
    const view = await run(() => requisitions.submitHrRequisition(as("hana"), id));
    expect(view.approval!.steps.map((s) => s.person?.id)).toEqual(["fay", "fay", "mira"]);
  });

  it("the person being replaced is never asked, given the step, or told by an escalation", async () => {
    const { id } = await run(() => requisitions.createHrRequisition(as("ravi"), { ...REQ, reason: "REPLACEMENT", replacesId: "devi" }));
    const path = await run(() => requisitions.previewHrRequisitionPath(as("ravi"), { positionId: null, departmentId: ENG, openings: 1, hireBy: REQ.hireBy, replacesId: "devi" }));
    expect(path.steps.map((s) => s.person?.id)).toEqual(["mira", "fay", "hana"]);
    const { approval } = await run(() => requisitions.submitHrRequisition(as("ravi"), id));
    expect(approval!.steps.map((s) => s.person?.id)).toEqual(["mira", "fay", "hana"]);
    expect(await code(() => reassign(approval!.id, "devi"))).toEqual([422, "HR_APPROVAL_PERSON_INVALID"]);
    // Even a step that somehow names them.
    pending(approval!.id).personId = "devi";
    expect(await code(() => decide("devi", approval!.id))).toEqual([403, "HR_APPROVAL_NOT_YOURS"]);
    pending(approval!.id).personId = "mira";
    request(approval!.id).fallbackId = "devi";
    expect(await sweep(later(30))).toEqual({ moved: 0 });
    expect(sent.some((n) => n.userId === "devi")).toBe(false);

    const p = await run(() => positions.createHrPosition(as("hal"), { ...POS, replacementForId: "devi" }));
    expect((await run(() => positions.submitHrPosition(as("hal"), p.id))).approval!.steps.map((s) => s.person?.id)).toEqual(["fay", "hana"]);
  });

  it("the decision itself: a step that somehow names the requester is still refused", async () => {
    const { requestId } = await submitted("hal");
    for (const who of ["ravi", "hal"]) {
      pending(requestId).personId = who;
      expect(await code(() => decide(who, requestId)), who).toEqual([403, "HR_APPROVAL_NOT_YOURS"]);
    }
  });

  it("when the owner has left, the sender becomes the requester and the same rules hold", async () => {
    const { id } = await run(() => requisitions.createHrRequisition(as("ravi"), REQ));
    leave("ravi");
    user("hal").managerId = "omar";
    const view = await run(() => requisitions.submitHrRequisition(as("hal"), id));
    expect(view.approval).toMatchObject({ requestedBy: { id: "hal" } });
    expect(view.approval!.steps.map((s) => s.person?.id)).toEqual(["omar", "devi", "hana"]);
  });
});

describe("moving on (D6)", () => {
  it("a late step goes to the fallback once, remembers who was asked, and only the fallback can decide it", async () => {
    const { requestId } = await submitted();
    const stepId = pending(requestId).id;
    expect(await sweep(later(1))).toEqual({ moved: 0 });
    expect(await sweep(later(2))).toEqual({ moved: 1 });
    expect(pending(requestId)).toMatchObject({ id: stepId, personId: "fay", movedFromId: "mira", dueAt: null });
    expect(await sweep(later(90))).toEqual({ moved: 0 });
    expect(await code(() => engine.decideHrApproval(as("mira"), requestId, { stepId, decision: "APPROVE" }))).toEqual([403, "HR_APPROVAL_NOT_YOURS"]);
    // mira was asked, so she may still read it.
    expect(await run(() => requisitions.getHrRequisition(as("mira"), request(requestId).subjectId))).toMatchObject({ approval: { can: { decide: false }, steps: [{ movedFrom: { id: "mira" } }, {}, {}] } });
    await decide("fay", requestId);
    expect(ctx.world.auditLog.find((a) => a.action === "hr.approval_escalated")).toMatchObject({ actorType: "SYSTEM", metadata: { from: "mira", to: "fay", stepId } });
    expect(ctx.world.auditLog.find((a) => a.action === "hr.approval_escalated")!.actorId ?? null).toBeNull();
  });

  it("someone who leaves is replaced at once", async () => {
    const { requestId } = await submitted();
    leave("mira");
    expect(await sweep()).toEqual({ moved: 1 });
    expect(state(requestId)[0]).toEqual(["fay", "PENDING"]);
  });

  it("an inactive fallback: the step stays where it is, and HR can reassign it", async () => {
    const { requestId } = await submitted();
    leave("fay");
    expect(await sweep(later(5))).toEqual({ moved: 0 });
    expect(state(requestId)[0]).toEqual(["mira", "PENDING"]);
    leave("mira");
    expect(await sweep(later(5))).toEqual({ moved: 0 });
    for (const bad of ["mira", "bot", "nobody", "OMAR"]) expect((await code(() => reassign(requestId, bad)))[0], bad).toBe(422);
    expect(await reassign(requestId, "omar")).toMatchObject({ steps: [{ person: { id: "omar" }, movedFrom: { id: "mira" } }, {}, {}] });
    await decide("omar", requestId);
    expect(state(requestId).slice(0, 2)).toEqual([["omar", "APPROVED"], ["devi", "PENDING"]]);
  });

  it("a fallback who already approved: the step is skipped and the request moves on, and finishes only on a real approval", async () => {
    setChain("REQUISITION", steps("fay", "devi", "omar"));
    const { id, requestId } = await submitted();
    await decide("fay", requestId);
    expect(await sweep(later(2))).toEqual({ moved: 1 });
    expect(state(requestId)).toEqual([["fay", "APPROVED"], ["devi", "SKIPPED"], ["omar", "PENDING"]]);
    expect(await sweep(later(5))).toEqual({ moved: 1 });
    expect(state(requestId)[2]).toEqual(["omar", "SKIPPED"]);
    expect(statusOf(id)).toBe("APPROVED");
    // The rule on its own: skips alone never finish anything.
    expect(rules.nextHrApprovalStep([{ id: "a", sortOrder: 1, personId: "x", status: "SKIPPED", escalateAfterDays: 1 }])).toEqual({ skip: [], ask: null });
    expect(rules.approvedBy([{ id: "a", sortOrder: 1, personId: "x", status: "SKIPPED", escalateAfterDays: 1 }]).size).toBe(0);
  });

  it("reassigning refuses the same person and one who already approved", async () => {
    const { requestId } = await submitted();
    expect(await code(() => reassign(requestId, "mira"))).toEqual([422, "HR_APPROVAL_PERSON_INVALID"]);
    await decide("mira", requestId);
    expect(await code(() => reassign(requestId, "mira"))).toEqual([422, "HR_APPROVAL_PERSON_INVALID"]);
    expect(ctx.world.auditLog.filter((a) => a.action === "hr.approval_reassigned")).toEqual([]);
  });

  it("two sweeps at once move it once; a decision and a sweep never both count", async () => {
    const { requestId } = await submitted();
    const moved = await Promise.all([sweep(later(3)), sweep(later(3))]);
    expect(moved.map((m) => m.moved).sort()).toEqual([0, 1]);
    const [d, s] = await Promise.all([decide("fay", requestId), sweep(later(3))]);
    expect([d.status, s.moved]).toEqual(["PENDING", 0]);
    expect(state(requestId)).toEqual([["fay", "APPROVED"], ["devi", "PENDING"], ["hana", "WAITING"]]);
  });

  it("is left alone while its module is off", async () => {
    const { requestId } = await submitted();
    gate.hiring = false;
    expect(await sweep(later(9))).toEqual({ moved: 0 });
    expect(state(requestId)[0]).toEqual(["mira", "PENDING"]);
  });
});

describe("while the module is off, or lost in a downgrade (D1)", () => {
  it("reads and rejecting work; approving and reassigning are refused", async () => {
    const { id, requestId } = await submitted();
    gate.hiring = false;
    expect((await run(() => engine.listHrApprovalInbox("mira"))).total).toBe(1);
    // "Roles & access": the kinds of a module the role has lost are left out.
    expect((await run(() => engine.listHrApprovalInbox("mira", ["REQUISITION", "POSITION", "OFFER", "EXPENSE", "GOAL_CHANGE"]))).total).toBe(0);
    expect(await run(() => requisitions.getHrRequisition(as("ravi"), id))).toMatchObject({ can: { edit: false, submit: false, withdraw: true } });
    expect(await code(() => decide("mira", requestId))).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(await code(() => reassign(requestId, "omar"))).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(await decide("mira", requestId, "REJECT", undefined, "a private note")).toMatchObject({ status: "REJECTED" });
  });
});

describe("the inbox (D12)", () => {
  it("holds what waits for the caller, with the step to send back, and nobody else's", async () => {
    const { requestId, id } = await submitted();
    const mine = await run(() => engine.listHrApprovalInbox("mira"));
    expect(mine).toEqual({
      total: 1,
      items: [{ requestId, stepId: pending(requestId).id, kind: "REQUISITION", subjectId: id, code: "REQ-0001", title: REQ.title, department: "Engineering", openings: 1, requestedBy: expect.objectContaining({ id: "ravi" }), since: expect.any(String), dueAt: expect.any(String), inBudget: false }]
    });
    for (const who of ["devi", "hana", "ravi", "omar"]) expect((await run(() => engine.listHrApprovalInbox(who))).total, who).toBe(0);
    await decide("mira", requestId);
    expect((await run(() => engine.listHrApprovalInbox("mira"))).total).toBe(0);
    expect((await run(() => engine.listHrApprovalInbox("devi"))).total).toBe(1);
  });

  it("tells the next approver, then the requester and whoever sent it, with the code and title only", async () => {
    const { id, requestId } = await submitted("hal");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ userId: "mira", category: "hr.approval_waiting", title: "REQ-0001 is waiting for your approval", body: "Requisition REQ-0001, Backend engineer, is waiting for your approval.", link: `/app/hiring/requisitions/${id}` });
    await decide("mira", requestId, "REJECT", undefined, "a private note");
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.slice(1).map((n) => [n.userId, n.category, n.title, n.link]).sort()).toEqual([
      ["hal", "hr.approval_decided", "REQ-0001 was rejected", `/app/hiring/requisitions/${id}`],
      ["ravi", "hr.approval_decided", "REQ-0001 was rejected", `/app/hiring/requisitions/${id}`]
    ]);
  });
});

describe("a position's approval", () => {
  it("the notice and its email open the position over My approvals", async () => {
    const { id } = await run(() => positions.createHrPosition(as("hal"), { ...POS, designationId: DES }));
    await run(() => positions.submitHrPosition(as("hal"), id));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].link).toBe(`/app/my-approvals?position=${id}`);
    expect(sent[0].email?.fallback.html).toContain(`/app/my-approvals?position=${id}"`);
  });

  it("opens it; a rejection returns it to a draft that can be sent again", async () => {
    const { id } = await run(() => positions.createHrPosition(as("hal"), { ...POS, designationId: DES }));
    const first = await run(() => positions.submitHrPosition(as("hal"), id));
    await decide("devi", first.approval!.id, "REJECT", undefined, "a private note");
    expect(ctx.world.hrPosition[0]).toMatchObject({ status: "DRAFT", vacantSince: null });
    vi.setSystemTime(Date.now() + 60_000);
    const again = await run(() => positions.submitHrPosition(as("hal"), id));
    expect(again.approval!.id).not.toBe(first.approval!.id);
    await decide("devi", again.approval!.id);
    await decide("hana", again.approval!.id);
    expect(await run(() => positions.getHrPosition(as("hal"), id))).toMatchObject({ status: "OPEN", vacant: true, vacantDays: 0 });
  });
});

describe('an approver who lost the module ("Roles & access")', () => {
  let workspaces = 0;
  const lose = (denies: object) => {
    workspaces += 1;
    org.id = `org-lost-${workspaces}`;
    ctx.client.globalNotificationSettings = { findUnique: async () => ({ roleModuleDenies: denies }) };
  };
  afterEach(() => {
    org.id = "org-1";
  });

  it("is replaced by the fallback person at once, like somebody who left", async () => {
    const hrAdmin = user("hana").roleId;
    user("fay").roleId = hrAdmin;
    for (const held of ctx.world.userRole.filter((r) => r.userId === "fay")) held.roleId = hrAdmin;
    const { requestId } = await submitted();
    lose({ "hiring.requisitions": ["EMPLOYEE"] });
    expect(await sweep()).toEqual({ moved: 0 });
    lose({ "hiring.requisitions": ["MANAGER"] });
    expect(await sweep()).toEqual({ moved: 1 });
    expect(state(requestId)[0]).toEqual(["fay", "PENDING"]);
    expect(await sweep()).toEqual({ moved: 0 });
  });

  it("does not take a step over, neither as the fallback nor when HR chooses them", async () => {
    const { requestId } = await submitted();
    lose({ "hiring.requisitions": ["MANAGER"] });
    expect(await sweep(later(5))).toEqual({ moved: 0 });
    expect(await code(() => reassign(requestId, "devi"))).toEqual([422, "HR_APPROVAL_PERSON_INVALID"]);
    expect(state(requestId)[0]).toEqual(["mira", "PENDING"]);
    await reassign(requestId, "omar");
    expect(state(requestId)[0]).toEqual(["omar", "PENDING"]);
  });
});
