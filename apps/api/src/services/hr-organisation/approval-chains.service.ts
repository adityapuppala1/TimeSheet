/**
 * Approval chains (programme phase 1 D6): the settings, and the facts chain-resolver.ts works on. The request engine
 * (services/hr-approval-requests, phase 2) loads its chain and facts here too, so the settings page's test shows what a request
 * would do.
 */
import type { Prisma } from "@prisma/client";
import {
  hrApprovalChainInputSchema,
  hrApprovalChainKinds,
  hrChainTestInputSchema,
  hrOrgTextKey,
  permissions,
  type HrApprovalChainKind,
  type HrApprovalChainView,
  type HrChainApprover,
  type HrChainCondition,
  type HrChainStep,
  type HrChainTestResult,
  type HrOrgPerson
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { tellRoleHolders } from "../admin-notices.js";
import { auditTx } from "../audit.service.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { APPROVAL_KIND_MODULE } from "../module-access-kinds.js";
import { keepWithModule } from "../module-access.service.js";
import { resolveHrApprovalChain, type HrChainFacts } from "./chain-resolver.js";
import { hrDepartmentHeadFor } from "./org-rules.js";
import { assertHrOrgPeople, HR_ORG_PERSON_WHERE, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople, type HrOrgActor } from "./org-shared.js";

type Tx = Prisma.TransactionClient;

const DEFAULT_DAYS = 2;
const step = (approver: Exclude<HrChainApprover, "PERSON">, condition: HrChainCondition = "ALWAYS"): HrChainStep => ({ approver, personId: null, condition, escalateAfterDays: DEFAULT_DAYS });

/** Suggested until someone saves the chain. */
const DEFAULT_STEPS: Record<HrApprovalChainKind, HrChainStep[]> = {
  REQUISITION: [step("REPORTING_MANAGER"), step("DEPARTMENT_HEAD"), step("HR_APPROVER")],
  POSITION: [step("REPORTING_MANAGER"), step("DEPARTMENT_HEAD"), step("HR_APPROVER")],
  OFFER: [step("DEPARTMENT_HEAD"), step("HR_APPROVER")],
  EXPENSE: [step("REPORTING_MANAGER"), step("HR_APPROVER")],
  GOAL_CHANGE: [step("REPORTING_MANAGER")]
};

const kindNotFound = () => new AppError(404, "This approval chain was not found.", { code: "HR_ORG_NOT_FOUND" });

function kindOf(param: string): HrApprovalChainKind {
  const kind = hrApprovalChainKinds.find((k) => k === param);
  if (!kind) throw kindNotFound();
  return kind;
}

interface Chain {
  steps: HrChainStep[];
  fallbackId: string | null;
  /** null: never saved, or not readable as a chain. */
  updatedAt: Date | null;
}

function chainOf(kind: HrApprovalChainKind, row: { steps: unknown; fallbackId: string; updatedAt: Date } | undefined): Chain {
  const parsed = row && hrApprovalChainInputSchema.safeParse({ steps: row.steps, fallbackId: row.fallbackId });
  return parsed?.success ? { ...parsed.data, updatedAt: row!.updatedAt } : { steps: DEFAULT_STEPS[kind], fallbackId: null, updatedAt: null };
}

/** The kinds a feature submits requests for. */
const IN_USE: ReadonlySet<HrApprovalChainKind> = new Set<HrApprovalChainKind>([
  "REQUISITION",
  "POSITION",
  "OFFER",
  "EXPENSE"
]);

const personIds = (chain: Pick<Chain, "steps" | "fallbackId">) => [...chain.steps.map((s) => s.personId), chain.fallbackId];

function viewOf(kind: HrApprovalChainKind, chain: Chain, people: ReadonlyMap<string, HrOrgPerson>): HrApprovalChainView {
  return {
    kind,
    steps: chain.steps.map((s) => ({ ...s, person: hrOrgPersonOf(people, s.personId) })),
    fallback: hrOrgPersonOf(people, chain.fallbackId),
    configured: chain.updatedAt !== null,
    inUse: IN_USE.has(kind),
    updatedAt: chain.updatedAt?.toISOString() ?? null
  };
}

const ROW = { kind: true, steps: true, fallbackId: true, updatedAt: true } as const;

export async function listHrApprovalChains(): Promise<{ items: HrApprovalChainView[] }> {
  const rows = await prisma.hrApprovalChain.findMany({ select: ROW });
  const chains = hrApprovalChainKinds.map((kind) => ({ kind, chain: chainOf(kind, rows.find((r) => r.kind === kind)) }));
  const people = await loadHrOrgPeople(prisma, chains.flatMap(({ chain }) => personIds(chain)));
  return { items: chains.map(({ kind, chain }) => viewOf(kind, chain, people)) };
}

/** The chain as the audit log keeps it: the kind of each step and ids, never a name. null: never saved. */
const auditedChain = (row: { steps: unknown; fallbackId: string | null } | null) => row && { steps: row.steps, fallbackId: row.fallbackId };

const CHANGED_TITLE: Record<HrApprovalChainKind, string> = {
  REQUISITION: "requisitions",
  POSITION: "positions",
  OFFER: "offers",
  EXPENSE: "expenses",
  GOAL_CHANGE: "goal changes"
};

/** An HR admin may change who approves; the super admins hear about it. */
async function tellSuperAdmins(actor: HrOrgActor, kind: HrApprovalChainKind): Promise<void> {
  if (actor.role === "SUPER_ADMIN") return;
  await tellRoleHolders(["SUPER_ADMIN"], actor.id, {
    title: `The approval chain for ${CHANGED_TITLE[kind]} was changed`,
    body: "Check who approves now. The audit log has the chain before and after.",
    link: "/app/settings?tab=people&section=chains"
  });
}

export async function saveHrApprovalChain(actor: HrOrgActor, kindParam: string, body: unknown): Promise<HrApprovalChainView> {
  const kind = kindOf(kindParam);
  const input = hrApprovalChainInputSchema.parse(body);
  await assertHrmsModuleEnabled("core");
  const saved = await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT kind FROM \`HrApprovalChain\` WHERE kind = ${kind} FOR UPDATE`;
    await assertHrOrgPeople(tx, personIds(input).filter((id): id is string => id !== null));
    const before = await tx.hrApprovalChain.findUnique({ where: { kind }, select: ROW });
    const data = { ...input, updatedById: actor.id };
    const row = await tx.hrApprovalChain.upsert({ where: { kind }, create: { kind, ...data }, update: data, select: ROW });
    await auditTx(tx, actor.id, "hr.approval_chain_updated", "HrApprovalChain", kind, { counts: { steps: input.steps.length }, before: auditedChain(before), after: auditedChain(row) }, ipOf(actor));
    return row;
  });
  await tellSuperAdmins(actor, kind);
  const chain = chainOf(kind, saved);
  return viewOf(kind, chain, await loadHrOrgPeople(prisma, personIds(chain)));
}

/* ------------------------------------------------------------------ *
 * Resolving
 * ------------------------------------------------------------------ */

/** Active hr:approve holders by id. Super admins come last: they stand in when no HR approver is free. */
async function hrApproverIds(db: Tx): Promise<string[]> {
  const rows = await db.user.findMany({
    where: { AND: [HR_ORG_PERSON_WHERE, holdsRoleWhere(grants(permissions.HR_APPROVE))] },
    select: { id: true, role: { select: { name: true } } },
    orderBy: { id: "asc" }
  });
  const isSuper = (r: (typeof rows)[number]) => r.role.name === "SUPER_ADMIN";
  return [...rows.filter((r) => !isSuper(r)), ...rows.filter(isSuper)].map((r) => r.id);
}

/** The department that owns this text. */
export async function hrDepartmentIdOfText(db: Tx, department: string | null): Promise<string | null> {
  const textKey = hrOrgTextKey(department);
  if (textKey === "") return null;
  return (await db.hrOrgText.findFirst({ where: { kind: "DEPARTMENT", textKey }, select: { targetId: true } }))?.targetId ?? null;
}

/** The department's head, else the nearest ancestor's. */
async function departmentHeadOf(db: Tx, departmentId: string | null): Promise<string | null> {
  if (departmentId === null) return null;
  return hrDepartmentHeadFor(await db.hrDepartment.findMany({ select: { id: true, parentId: true, headId: true } }), departmentId);
}

export interface HrChainRequest {
  /** Whoever lost the module of this kind in "Roles & access" is passed over like somebody who left. */
  kind: HrApprovalChainKind;
  requesterId: string;
  inBudget: boolean;
  /** The request's own department (phase 2 D4). Omitted: the requester's. */
  departmentId?: string;
  /** Others who may not decide it: the person who submitted it for the requester, and the person being replaced. */
  excludedIds?: readonly (string | null)[];
}

/** The saved chain, or the suggested default. */
export async function loadHrApprovalChain(db: Tx, kind: HrApprovalChainKind): Promise<Pick<Chain, "steps" | "fallbackId">> {
  return chainOf(kind, (await db.hrApprovalChain.findUnique({ where: { kind }, select: ROW })) ?? undefined);
}

/** Everything resolveHrApprovalChain needs, plus the people it can name. null when the requester is not an active person. */
export async function loadHrChainFacts(
  db: Tx,
  chain: Pick<Chain, "steps" | "fallbackId">,
  request: HrChainRequest
): Promise<{ facts: HrChainFacts; people: Map<string, HrOrgPerson> } | null> {
  const requester = await db.user.findFirst({ where: { id: request.requesterId, ...HR_ORG_PERSON_WHERE }, select: { id: true, managerId: true, department: true } });
  if (!requester) return null;
  const departmentId = request.departmentId ?? (await hrDepartmentIdOfText(db, requester.department));
  const departmentHeadId = await departmentHeadOf(db, departmentId);
  const excluded = new Set(request.excludedIds);
  const approvers = (await hrApproverIds(db)).filter((id) => !excluded.has(id));
  const people = await loadHrOrgPeople(db, [...personIds(chain), requester.managerId, departmentHeadId, ...approvers]);
  const able = new Set(await keepWithModule([...people.keys()], APPROVAL_KIND_MODULE[request.kind]));
  return {
    // The id as the database spells it: a person must never pass as somebody else by typing their id differently.
    facts: { requesterId: requester.id, inBudget: request.inBudget, managerId: requester.managerId, departmentHeadId, hrApproverIds: approvers.filter((id) => able.has(id)), isActive: (id) => !excluded.has(id) && able.has(id) && people.get(id)?.active === true },
    people
  };
}

/** The settings page's test: the unsaved chain on screen, or the saved one. Writes nothing. */
export async function testHrApprovalChain(kindParam: string, body: unknown): Promise<HrChainTestResult> {
  const kind = kindOf(kindParam);
  const { requesterId, inBudget, chain: unsaved } = hrChainTestInputSchema.parse(body);
  const chain = unsaved ?? (await loadHrApprovalChain(prisma, kind));
  const loaded = await loadHrChainFacts(prisma, chain, { kind, requesterId, inBudget });
  if (!loaded) throw new AppError(422, "Choose an active person to test with.", { code: "HR_ORG_PERSON_INVALID" });
  const { steps, blocked } = resolveHrApprovalChain(chain, loaded.facts);
  return { steps: steps.map(({ approver, outcome, personId }) => ({ approver, outcome, person: hrOrgPersonOf(loaded.people, personId) })), blocked };
}
