/**
 * Access round, part C: an HR Admin runs the settings of attendance and HR, and cannot use them to widen their own reach. Each form is
 * saved whole, so the server has to take an unchanged reserved field and refuse a changed one. (Attendance: attendance-settings-routes;
 * the committee's members: hr-support-routes and hrms-routes, by route.)
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_DEFAULT_EXPENSE_SETTINGS, HR_DEFAULT_HELPDESK_SETTINGS, HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, HR_DEFAULT_PAY_SETTINGS } from "@timesheet/shared";

type Row = Record<string, unknown>;
const stored: Record<string, Row | null> = { help: null, expenses: null, pay: null, hrms: null, offers: null };
const audits: unknown[][] = [];

const table = (key: string) => ({
  findUnique: async () => stored[key],
  upsert: async () => stored[key],
  create: async ({ data }: { data: Row }) => (stored[key] = data),
  update: async ({ data }: { data: Row }) => (stored[key] = { ...stored[key], ...data })
});
const db = {
  $queryRaw: async () => [],
  hrHelpdeskSettings: table("help"),
  hrExpenseSettings: table("expenses"),
  hrPaySettings: table("pay"),
  hrmsSettings: table("hrms"),
  hrInterviewOfferSettings: table("offers"),
  hrHiringSettings: { findUnique: async () => null },
  hrCase: { groupBy: async () => [] },
  hrExpenseLine: { groupBy: async () => [] },
  hrApprovalChain: { count: async () => 0, findUnique: async () => null },
  hrPayRecord: { updateMany: async () => ({ count: 0 }) },
  globalTicketSettings: { findUnique: async () => ({ defaultCurrency: "USD" }) },
  user: { count: async () => 0 }
};
vi.mock("../../src/config/prisma.js", () => ({ prisma: db }));
vi.mock("../../src/config/tenant-context.js", async (original) => ({ ...(await original<object>()), requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: async (...a: unknown[]) => audits.push(a),
  auditTx: async (_tx: unknown, ...a: unknown[]) => audits.push(a)
}));
vi.mock("../../src/services/hr-organisation/org-shared.js", async (original) => ({
  ...(await original<object>()),
  hrOrgTransaction: (work: (tx: unknown) => unknown) => work(db),
  assertHrOrgPeople: async () => undefined,
  loadHrOrgPeople: async () => new Map()
}));
vi.mock("../../src/services/hr-support/people.js", async (original) => ({ ...(await original<object>()), activeHrPeople: async (_tx: unknown, ids: string[]) => new Set(ids) }));
vi.mock("../../src/services/hr-pay/approvers.js", () => ({ payApproverIds: async () => [] }));
vi.mock("../../src/services/hr-interviews/settings.js", async (original) => ({ ...(await original<object>()), getHrInterviewOfferSettings: async () => ({ version: 1, minBasicPercent: 40 }) }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), assertHrmsModuleEnabled: async () => undefined }));

const { saveHrHelpdeskSettings } = await import("../../src/services/hr-helpdesk/settings.js");
const { saveHrExpenseSettings } = await import("../../src/services/hr-expenses/settings.js");
const { saveHrPaySettings } = await import("../../src/services/hr-pay/settings.js");
const { saveHrInterviewOfferSettings } = await import("../../src/services/hr-interviews/settings.js");
const { saveHrmsSettings, getHrmsSettings } = await import("../../src/services/hrms-settings.service.js");
const { changedSettings, withoutReservedSettings } = await import("../../src/services/super-admin-settings.js");

const as = (role: string) => ({ id: "u-1", role, permissions: ["hr:view", "hr:config", "hr:pay"] }) as never;
const ONLY = { statusCode: 403, code: "SETTING_SUPER_ADMIN_ONLY" };
const metaOf = () => audits.at(-1)![4];

beforeEach(() => {
  Object.assign(stored, { help: null, expenses: null, pay: null, offers: null });
  stored.hrms = { id: "global", enabled: true, documentsEnabled: false, onboardingEnabled: false, offboardingEnabled: false, payrollEnabled: false, checkerFallbackToSuperAdmin: false, includeBankInPayrollExport: false, accessLogRetentionYears: 7, noticeDaysByType: {}, probationReviewCheckpoints: [30, 60, 90], hrRecordRetentionYears: 7, updatedAt: new Date(), updatedById: "x" };
  audits.length = 0;
});

describe("the one rule", () => {
  const current = { a: 1, ids: ["x"], note: null };
  it("a super admin saves everything; anyone else saves the rest, and an unchanged reserved value is left out", () => {
    const input = { a: 2, ids: ["x"], note: null };
    expect(withoutReservedSettings({ id: "s", role: "SUPER_ADMIN" }, { ...input, ids: [] }, current, ["ids"])).toEqual({ a: 2, ids: [], note: null });
    expect(withoutReservedSettings({ id: "h", role: "HR_ADMIN" }, input, current, ["ids", "note"])).toEqual({ a: 2 });
    expect(() => withoutReservedSettings({ id: "h", role: "HR_ADMIN" }, { ids: ["x", "y"] }, current, ["ids"])).toThrow(/super admin/);
  });
  it("an audit row names what changed", () => {
    expect(changedSettings({ a: 1, ids: ["y"], note: "", gone: undefined }, current)).toEqual(["ids"]);
  });
});

describe("HR settings", () => {
  const save = async (role: string, change: Row) => {
    const { updatedAt: _at, encryptionKeysConfigured: _keys, ...body } = await getHrmsSettings();
    return saveHrmsSettings({ id: "u-1", role }, { ...body, ...change });
  };
  it("an HR Admin changes the notice days; the fallback, the access log and bank details in the file are a super admin's", async () => {
    await save("HR_ADMIN", { noticeDaysByType: { FULL_TIME: 45 } });
    expect(stored.hrms).toMatchObject({ noticeDaysByType: { FULL_TIME: 45 }, checkerFallbackToSuperAdmin: false });
    expect(metaOf()).toEqual({ changed: ["noticeDaysByType"] });
    for (const change of [{ checkerFallbackToSuperAdmin: true }, { accessLogRetentionYears: 1 }, { includeBankInPayrollExport: true }]) {
      await expect(save("HR_ADMIN", { noticeDaysByType: {}, ...change })).rejects.toMatchObject(ONLY);
    }
    expect(stored.hrms).toMatchObject({ noticeDaysByType: { FULL_TIME: 45 } });
    await save("SUPER_ADMIN", { checkerFallbackToSuperAdmin: true });
    expect(stored.hrms).toMatchObject({ checkerFallbackToSuperAdmin: true });
  });
});

describe("pay settings", () => {
  it("an HR Admin sets the currency, and never who may see pay", async () => {
    const body = { ...HR_DEFAULT_PAY_SETTINGS, minBasicPercent: 40 };
    const currency = body.currency === "USD" ? "EUR" : "USD";
    await saveHrPaySettings(as("HR_ADMIN"), { ...body, currency });
    expect(stored.pay).toMatchObject({ currency, version: 1 });
    expect(metaOf()).toEqual({ version: 1, changed: ["currency"], addedIds: [], removedIds: [] });
    const next = { ...body, currency, version: 1 };
    for (const change of [{ staffIds: ["friend"] }, { managersSeePay: !body.managersSeePay }, { employeesSeePay: !body.employeesSeePay }, { includeInPayrollExport: !body.includeInPayrollExport }]) {
      await expect(saveHrPaySettings(as("HR_ADMIN"), { ...next, ...change })).rejects.toMatchObject(ONLY);
    }
    await saveHrPaySettings(as("SUPER_ADMIN"), { ...next, staffIds: ["friend"] });
    expect(stored.pay).toMatchObject({ staffIds: ["friend"] });
    expect(metaOf()).toEqual({ version: 2, changed: ["staffIds"], addedIds: ["friend"], removedIds: [] });
  });
});

describe("expense settings", () => {
  it("an HR Admin sets the window, and never who pays claims", async () => {
    const body = { ...HR_DEFAULT_EXPENSE_SETTINGS, currency: "USD" };
    await saveHrExpenseSettings(as("HR_ADMIN"), { ...body, windowDays: body.windowDays + 1 });
    expect(stored.expenses).toMatchObject({ windowDays: body.windowDays + 1 });
    await expect(saveHrExpenseSettings(as("HR_ADMIN"), { ...body, version: 1, payerIds: ["u-1"] })).rejects.toMatchObject(ONLY);
    await saveHrExpenseSettings(as("SUPER_ADMIN"), { ...body, version: 1, payerIds: ["u-2"] });
    expect(stored.expenses).toMatchObject({ payerIds: ["u-2"] });
  });
});

describe("helpdesk settings", () => {
  it("an HR Admin adds and edits categories; whether AI reads one is a super admin's, and starts off", async () => {
    const [first, ...rest] = HR_DEFAULT_HELPDESK_SETTINGS.categories;
    const added = { ...first, id: "new-one", name: "Visas", aiAllowed: false };
    await saveHrHelpdeskSettings(as("HR_ADMIN"), { ...HR_DEFAULT_HELPDESK_SETTINGS, categories: [{ ...first, name: "Renamed" }, ...rest, added] });
    expect(stored.help).toMatchObject({ version: 1 });
    const now = stored.help!.categories as Row[];
    const flipped = now.map((c, i) => (i === 0 ? { ...c, aiAllowed: !c.aiAllowed } : c));
    const withAi = [...now, { ...added, id: "new-two", name: "Loans", aiAllowed: true }];
    for (const categories of [flipped, withAi]) {
      await expect(saveHrHelpdeskSettings(as("HR_ADMIN"), { ...HR_DEFAULT_HELPDESK_SETTINGS, version: 1, categories })).rejects.toMatchObject(ONLY);
    }
    await saveHrHelpdeskSettings(as("SUPER_ADMIN"), { ...HR_DEFAULT_HELPDESK_SETTINGS, version: 1, categories: withAi });
    expect(stored.help).toMatchObject({ version: 2 });
  });
});

describe("switching a module off", () => {
  const save = async (role: string, change: Row) => {
    const { updatedAt: _at, encryptionKeysConfigured: _keys, ...body } = await getHrmsSettings();
    return saveHrmsSettings({ id: "u-1", role }, { ...body, ...change });
  };
  it("payroll, HR help and People (HR) itself are a super admin's to switch off: they carry the two-person lock and the private reports", async () => {
    Object.assign(stored.hrms!, { payrollEnabled: true, helpdeskEnabled: true, expensesEnabled: true });
    for (const change of [{ payrollEnabled: false }, { helpdeskEnabled: false }, { enabled: false }]) {
      await expect(save("HR_ADMIN", change)).rejects.toMatchObject({ ...ONLY, details: { fields: Object.keys(change) } });
    }
    expect(stored.hrms).toMatchObject({ enabled: true, payrollEnabled: true, helpdeskEnabled: true });
    await save("HR_ADMIN", { expensesEnabled: false });
    expect(stored.hrms).toMatchObject({ expensesEnabled: false, payrollEnabled: true });
    await save("SUPER_ADMIN", { payrollEnabled: false });
    expect(stored.hrms).toMatchObject({ payrollEnabled: false });
    // Off already: an HR Admin's save goes through, and never writes the off again over a switch-on in between.
    await save("HR_ADMIN", { documentsEnabled: false, noticeDaysByType: { INTERN: 7 } });
    expect(stored.hrms).toMatchObject({ noticeDaysByType: { INTERN: 7 }, payrollEnabled: false });
  });
});

describe("interview and offer settings", () => {
  it("an HR Admin sets the dates and wording, and never whether offers need approval or approvers see the pay", async () => {
    const body = { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS };
    await saveHrInterviewOfferSettings(as("HR_ADMIN"), { ...body, offerDays: body.offerDays + 1 });
    expect(stored.offers).toMatchObject({ offerDays: body.offerDays + 1, offerApproval: true, approversSeePay: false, version: 1 });
    for (const change of [{ offerApproval: false }, { approversSeePay: true }]) {
      await expect(saveHrInterviewOfferSettings(as("HR_ADMIN"), { ...body, version: 1, ...change })).rejects.toMatchObject({ ...ONLY, details: { fields: Object.keys(change) } });
    }
    expect(stored.offers).toMatchObject({ offerApproval: true, approversSeePay: false, version: 1 });
    await saveHrInterviewOfferSettings(as("SUPER_ADMIN"), { ...body, version: 1, offerApproval: false });
    expect(stored.offers).toMatchObject({ offerApproval: false, version: 2 });
  });
});
