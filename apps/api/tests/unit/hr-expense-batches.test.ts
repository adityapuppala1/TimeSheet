/**
 * Whoever approved an expense claim does not pay it while somebody else could (services/hr-expenses/batches.service.ts), against the
 * in-memory tenant of tests/helpers/hr-change-world.ts. Invented data. Races run on MySQL in integration/hr-support.integration.test.ts.
 */
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", () => ({ HRMS_SETTINGS_ID: "global", isHrmsModuleOn: vi.fn(async () => true), assertHrmsModuleEnabled: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hr-support/notices.js", () => ({ tellHrExpense: vi.fn() }));

const batches = await import("../../src/services/hr-expenses/batches.service.js");

let world: HrChangeWorld;
let client: Record<string, any>;
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const as = (id: string) => {
  const role = world.user.find((u) => u.id === id)!.roleId.replace("role-", "");
  return { id, role, permissions: permissionsOf(role) } as never;
};
const refusal = (fn: () => Promise<unknown>) => run(fn).then(() => null, (e) => [e.statusCode, e.code, e.message]);
const PAID = { paidOn: "2026-12-01", reference: "" };
const create = (who: string, ...claimIds: string[]) => batches.createHrExpenseBatch(as(who), { claimIds });

/** An approved claim of emp's, approved by these people, and first by `earlier` before it was sent back. */
function claim(n: number, approvers: string[], earlier?: string): string {
  const id = `00000000-0000-4000-8000-00000000000${n}`;
  world.hrExpenseClaim.push({ id, code: `EXP-${n}`, personId: "emp", title: "Taxi", status: "APPROVED", currency: "INR", total: new Prisma.Decimal("100"), billableTotal: new Prisma.Decimal(0), projectId: null, version: 1, createdAt: new Date(), submittedAt: new Date() });
  const request = (key: string, at: string, people: string[]) => {
    world.hrApprovalRequest.push({ id: key, kind: "EXPENSE", subjectId: id, status: "APPROVED", createdAt: new Date(at) });
    people.forEach((personId, i) => world.hrApprovalStep.push({ id: `${key}-${i}`, requestId: key, sortOrder: i, personId, status: "APPROVED" }));
    world.hrApprovalStep.push({ id: `${key}-skipped`, requestId: key, sortOrder: 9, personId: "zara", status: "SKIPPED" });
  };
  if (earlier) request(`r${n}-old`, "2026-11-01", [earlier]);
  request(`r${n}`, "2026-11-20", approvers);
  return id;
}
const payers = (...ids: string[]) => world.hrExpenseSettings.splice(0, 1, { id: "default", currency: "INR", categories: [], receiptAbove: null, windowDays: 90, lateRule: "WARN", fixedRates: [], payerIds: ids, version: 1 });
const audits = (action: string) => world.auditLog.filter((a) => a.action === action);

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  for (const [id, role] of [["hana", "HR_ADMIN"], ["zara", "SUPER_ADMIN"], ["fin", "EMPLOYEE"], ["fay", "EMPLOYEE"], ["emp", "EMPLOYEE"]]) addHrUser(world, { id, role });
  client = hrWorldClient(world).client;
  // The database answers a Decimal whatever was written.
  const { create: write } = client.hrExpenseBatch;
  client.hrExpenseBatch.create = (args: any) => write({ ...args, data: { ...args.data, total: new Prisma.Decimal(args.data.total) } });
  client.globalTicketSettings = { findUnique: async () => ({ defaultCurrency: "INR" }) };
});

describe("paying a claim you approved", () => {
  it("is refused while another payer is there, both when the batch is made and when it is marked paid", async () => {
    payers("fin", "fay");
    const mine = claim(1, ["fin"]);
    expect(await refusal(() => create("fin", mine))).toEqual([409, "HR_EXPENSE_OWN_APPROVAL", "You approved EXP-1, so another person has to pay it."]);
    const batch = await run(() => create("fay", mine));
    expect((await run(() => batches.getHrExpenseBatch(as("fin"), batch.id))).can.markPaid).toBe(false);
    expect((await refusal(() => batches.payHrExpenseBatch(as("fin"), batch.id, PAID)))?.[1]).toBe("HR_EXPENSE_OWN_APPROVAL");
    expect((await run(() => batches.payHrExpenseBatch(as("fay"), batch.id, PAID))).status).toBe("PAID");
    expect(audits("hr.expense_batch_paid_own_approval")).toEqual([]);
  });

  it("is allowed with nobody else to pay it, and written down", async () => {
    payers("fin", "fay", "emp");
    // fay left, emp is the claimant: neither can pay it.
    world.user.find((u) => u.id === "fay")!.status = "INACTIVE";
    const batch = await run(() => create("fin", claim(1, ["fin"]), claim(2, ["hana"])));
    expect(batch.can.markPaid).toBe(true);
    await run(() => batches.payHrExpenseBatch(as("fin"), batch.id, PAID));
    expect(audits("hr.expense_batch_paid_own_approval")).toMatchObject([{ actorId: "fin", entityId: batch.id, metadata: { claims: ["EXP-1"] } }]);
  });

  it("another payer who approved it as well is nobody to ask", async () => {
    payers("fin", "fay");
    const batch = await run(() => create("fin", claim(1, ["fin", "fay"])));
    expect(batch.can.markPaid).toBe(true);
  });

  it("only the approval that stands counts, not one from before the claim was sent back", async () => {
    payers("fin", "fay");
    expect(await refusal(() => create("fin", claim(1, ["hana"], "fin")))).toBeNull();
  });

  it("with nobody named, HR admins and super admins pay: one who acts as another role is still there to ask", async () => {
    payers();
    world.user.find((u) => u.id === "zara")!.status = "INACTIVE";
    const mine = claim(1, ["hana"]);
    addHrUser(world, { id: "switched", role: "EMPLOYEE", held: ["HR_ADMIN"] });
    expect((await refusal(() => create("hana", mine)))?.[1]).toBe("HR_EXPENSE_OWN_APPROVAL");
    world.user.find((u) => u.id === "switched")!.status = "INACTIVE";
    expect(await refusal(() => create("hana", mine))).toBeNull();
  });
});
