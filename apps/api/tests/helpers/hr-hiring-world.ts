/**
 * The phase 2 tests' workspace: hr-change-world.ts with a small company in it, and the module gate those tests mock.
 *
 *   ravi raises (asha reports to him). His manager is mira, the head of Engineering is devi, hana is the HR approver, fay the fallback.
 *   hal is HR without hr:config; tara is a hiring manager; omar has nothing to do with any of it; bot is an AI agent account.
 *   addRecruiters() adds rhea and ruth (phase 3): neither sees the other's jobs.
 */
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "./hr-change-world.js";
import { runInTenant } from "./tenant-context.js";
import { expect, vi } from "vitest";

export const ENG = "dep-eng";
export const SALES = "dep-sales";
export const DES = "des-eng";

export const gate = { core: true, positions: true, hiring: true, onboarding: false, documents: false, assets: false, positionRequired: false, overBudgetRule: "ANYONE" };
type Module = "core" | "positions" | "hiring" | "onboarding" | "documents" | "assets";
/** hrms-settings.service.js for vi.mock: the gate above decides. */
export const hrmsSettingsMock = () => {
  const status = () => ({ entitled: { ...gate }, enabled: { ...gate }, documentStorageMb: 500 });
  return {
    HRMS_SETTINGS_ID: "global",
    isHrmsModuleOn: async (m: Module) => gate[m],
    assertHrmsModuleEnabled: async (m: Module) => {
      if (!gate[m]) throw new AppError(403, "This part of People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
    },
    getHrmsStatus: async () => status(),
    getHrmsStatusCached: async () => status(),
    getHrmsSettings: async () => ({ positionRequired: gate.positionRequired, overBudgetRule: gate.overBudgetRule })
  };
};

export const ctx = {} as { world: HrChangeWorld; client: Record<string, any>; raw: { sql: string; values: unknown[] }[] };
/** Tests that store files set a UUID, which the file store insists on. */
export const org = { id: "org-1" };
export const run = <T>(fn: () => Promise<T>) => runInTenant(ctx.client as never, fn, org.id);
const ROLE: Record<string, string> = { hana: "HR_ADMIN", hugo: "HR_ADMIN", hal: "HR", rhea: "RECRUITER", ruth: "RECRUITER" };
export const as = (id: string) => ({ id, permissions: permissionsOf(ROLE[id] ?? "EMPLOYEE"), ip: "10.0.0.9" });

export async function refused(fn: () => Promise<unknown>): Promise<[number, string | undefined, string]> {
  const error = await run(fn).then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  const { statusCode, code, message } = error as AppError;
  return [statusCode, code, message];
}
export const code = async (fn: () => Promise<unknown>) => (await refused(fn)).slice(0, 2);
export const user = (id: string) => ctx.world.user.find((u) => u.id === id)!;
export const leave = (id: string, lastWorkingDate: Date | null = null) => Object.assign(user(id), { status: "INACTIVE", lastWorkingDate });

export const STEP = { approver: "REPORTING_MANAGER", personId: null as string | null, condition: "ALWAYS", escalateAfterDays: 2 };
export const steps = (...approvers: string[]) => approvers.map((a) => (/^[A-Z_]+$/.test(a) ? { ...STEP, approver: a } : { ...STEP, approver: "PERSON", personId: a }));
export function setChain(kind: string, chain: unknown[], fallbackId = "fay"): void {
  ctx.world.hrApprovalChain = ctx.world.hrApprovalChain.filter((c) => c.kind !== kind);
  ctx.world.hrApprovalChain.push({ kind, steps: chain, fallbackId, updatedById: "hana", updatedAt: new Date(), createdAt: new Date() });
}

/** The tests' dates are written out, and a hire by date may not have passed. */
const NOW = new Date("2026-12-25T06:00:00.000Z");

export function setUpHiringWorld(): void {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "mira", role: "MANAGER" });
  addHrUser(world, { id: "ravi", role: "MANAGER", managerId: "mira", department: "Engineering", designation: "Engineer" });
  addHrUser(world, { id: "asha", role: "EMPLOYEE", managerId: "ravi", department: "eng ", designation: "Engineer" });
  addHrUser(world, { id: "devi", role: "MANAGER" });
  addHrUser(world, { id: "fay", role: "MANAGER" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN" });
  addHrUser(world, { id: "hal", role: "HR" });
  addHrUser(world, { id: "tara", role: "EMPLOYEE" });
  addHrUser(world, { id: "omar", role: "EMPLOYEE" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true });
  for (const u of world.user) Object.assign(u, { managerId: u.managerId ?? null, lastWorkingDate: null, siteId: null, employmentType: null });
  const dept = { parentId: null, headId: null, costCentre: null, archivedAt: null };
  world.hrDepartment.push({ ...dept, id: ENG, name: "Engineering", code: "ENG", headId: "devi" }, { ...dept, id: SALES, name: "Sales", code: "SAL" });
  world.hrDesignation.push({ id: DES, name: "Engineer", gradeId: "g-2", jobFamily: null, archivedAt: null });
  world.hrGrade.push({ id: "g-2", name: "L2", rank: 2, archivedAt: null });
  const text = (kind: string, textKey: string, targetId: string) => world.hrOrgText.push({ id: `${kind}-${textKey}`, kind, textKey, text: textKey, targetId, isName: true });
  text("DEPARTMENT", "engineering", ENG);
  text("DEPARTMENT", "eng", ENG);
  text("DEPARTMENT", "sales", SALES);
  text("DESIGNATION", "engineer", DES);
  world.hrmsSettings.push({ id: "global", enabled: true, aiFeatures: null });
  ctx.world = world;
  const { client, raw } = hrWorldClient(world);
  // The people counts are raw SQL: answered from the world, one row per exact spelling.
  const locks = client.$queryRaw;
  client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    // countRequisitionsToOpen.
    if (/SELECT COUNT\(\*\) AS n, MIN\(r\.hireBy\)/.test(text)) {
      const open = world.hrRequisition.filter((r) => r.status === "APPROVED" && !world.hrJob.some((j) => j.requisitionId === r.id));
      return [{ n: BigInt(open.length), hireBy: open.map((r) => r.hireBy as Date).sort((a, b) => a.getTime() - b.getTime())[0] ?? null }];
    }
    if (!text.includes("GROUP BY u.department")) return locks(strings, ...values);
    const counts = new Map<string | null, bigint>();
    for (const u of world.user) if (u.status === "ACTIVE" && !u.deletedAt && !u.isAgent && u.accountType === "EMPLOYEE") counts.set(u.department, (counts.get(u.department) ?? 0n) + 1n);
    return [...counts].map(([t, people]) => ({ text: t, people }));
  };
  Object.assign(ctx, { client, raw });
  Object.assign(gate, { core: true, positions: true, hiring: true, onboarding: false, documents: false, assets: false, positionRequired: false, overBudgetRule: "ANYONE" });
  setChain("REQUISITION", steps("REPORTING_MANAGER", "DEPARTMENT_HEAD", "HR_APPROVER"));
  setChain("POSITION", steps("DEPARTMENT_HEAD", "HR_APPROVER"));
}

export function addRecruiters(): void {
  for (const id of ["rhea", "ruth"]) Object.assign(addHrUser(ctx.world, { id, role: "RECRUITER" }), { managerId: null, lastWorkingDate: null, siteId: null, employmentType: null });
}

export const REQ = {
  positionId: null as string | null,
  title: "Backend engineer",
  departmentId: ENG,
  siteId: null,
  openings: 1,
  employmentType: "FULL_TIME",
  reason: "NEW",
  replacesId: null as string | null,
  hireBy: "2027-02-15",
  experienceMin: 2,
  experienceMax: 5 as number | null,
  skills: ["TypeScript", "SQL"],
  justification: "Two releases a month need one more person",
  hiringManagerId: "tara",
  recruiterId: null as string | null,
  description: ""
};
export const POS = {
  title: "Backend engineer",
  departmentId: ENG,
  designationId: DES,
  gradeId: null,
  siteId: null as string | null,
  reportsToId: null as string | null,
  employmentType: "FULL_TIME",
  budgeted: false,
  targetDate: null,
  replacementForId: null as string | null,
  reason: "The team is growing"
};
/** What must never reach an audit row, an error or a log. */
export const FREE_TEXT = [REQ.justification, POS.reason, "a private note"];
