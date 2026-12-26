/**
 * Departments, designations, grades and the text they own (programme phase 1 D1 to D4, D9). Routes: hr-organisation.controller.ts.
 *
 * People's text is never rewritten. A department owns text through HrOrgText: its current name and its aliases, one row per
 * hrOrgTextKey, unique, archived departments included. Renaming keeps the old name as an alias.
 *
 * THE LOCK. Every department write first locks every HrDepartment row in id order. The table is small, and it makes the tree
 * checks (no cycle, no archive with live children, no restore under an archived parent) safe against each other. A designation,
 * grade or alias write locks its own row. Audit rows carry ids and field names only.
 */
import type { Prisma } from "@prisma/client";
import {
  hrDepartmentInputSchema,
  hrDesignationInputSchema,
  hrGradeInputSchema,
  hrOrgAliasInputSchema,
  hrOrgAliasKinds,
  hrOrgTextKey,
  type HrDepartmentView,
  type HrDesignationView,
  type HrGradeView,
  type HrOrgAliasKind,
  type HrOrganisationView,
  type HrUnmatchedText
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { isHrDepartmentMatchOn, suggestHrOrgMatchesWithAi } from "./ai-features.js";
import { groupHrOrgPeople, suggestHrOrgMatch, wouldMakeHrOrgCycle, type HrOrgMatchTarget } from "./org-rules.js";
import { assertHrOrgPeople, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople, type HrOrgActor } from "./org-shared.js";
import { EMPLOYEE_SQL } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

/** The VARCHAR(191) key column. NFKC can make a key longer than the text it came from. */
const TEXT_KEY_MAX = 191;
const ENTITY = { DEPARTMENT: "HrDepartment", DESIGNATION: "HrDesignation" } as const satisfies Record<HrOrgAliasKind, string>;
const NOUN: Record<HrOrgAliasKind, string> = { DEPARTMENT: "department", DESIGNATION: "designation" };

const notFound = (what: string, status: 404 | 422 = 404) => new AppError(status, status === 404 ? `This ${what} was not found.` : `Choose a ${what} from the list.`, { code: "HR_ORG_NOT_FOUND" });
const nameTaken = (what: string) => new AppError(409, `Another ${what} already uses this name or spelling.`, { code: "HR_ORG_NAME_TAKEN" });
const codeTaken = () => new AppError(409, "Another department already uses this code.", { code: "HR_ORG_CODE_TAKEN" });
const cycle = () => new AppError(409, "A department can't sit under itself or one of its own sub-departments.", { code: "HR_ORG_CYCLE" });
const hasChildren = () => new AppError(409, "Move or archive its sub-departments first.", { code: "HR_ORG_HAS_CHILDREN" });
const parentArchived = () => new AppError(409, "Its parent department is archived. Restore the parent first.", { code: "HR_ORG_PARENT_ARCHIVED" });
const aliasTaken = () => new AppError(409, "This text already belongs to another entry.", { code: "HR_ORG_ALIAS_TAKEN" });
const aliasIsName = () => new AppError(409, "This is the current name, so it can't be removed. Rename the entry instead.", { code: "HR_ORG_ALIAS_TAKEN" });
const textInvalid = () => new AppError(422, "Use a shorter text with at least one letter or number.", { code: "HR_ORG_INVALID" });

function keyOf(text: string): string {
  const key = hrOrgTextKey(text);
  if (key === "" || key.length > TEXT_KEY_MAX) throw textInvalid();
  return key;
}

const names = (indexes: string[], ...any: string[]) => indexes.some((n) => any.includes(n));

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

/**
 * Active people by the text on their record, one row per exact spelling. Raw because the column's unicode_ci would merge an
 * accented and a plain spelling into one group, which hrOrgTextKey tells apart. Employees only.
 */
export async function countHrOrgPeople(kind: HrOrgAliasKind, db: Tx = prisma) {
  const rows =
    kind === "DEPARTMENT"
      ? await db.$queryRaw<{ text: string | null; people: bigint | number }[]>`
          SELECT u.department COLLATE utf8mb4_bin AS text, COUNT(*) AS people FROM \`User\` u
          WHERE u.status = 'ACTIVE' AND u.deletedAt IS NULL AND ${EMPLOYEE_SQL}
          GROUP BY u.department COLLATE utf8mb4_bin`
      : await db.$queryRaw<{ text: string | null; people: bigint | number }[]>`
          SELECT u.designation COLLATE utf8mb4_bin AS text, COUNT(*) AS people FROM \`User\` u
          WHERE u.status = 'ACTIVE' AND u.deletedAt IS NULL AND ${EMPLOYEE_SQL}
          GROUP BY u.designation COLLATE utf8mb4_bin`;
  return groupHrOrgPeople(rows.map((r) => ({ text: r.text, people: Number(r.people) })));
}

type OrgText = { kind: string; textKey: string; text: string; targetId: string; isName: boolean };

async function loadOrganisation() {
  const [departments, designations, grades, texts, inDepartments, inDesignations] = await Promise.all([
    prisma.hrDepartment.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] }),
    prisma.hrDesignation.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] }),
    prisma.hrGrade.findMany({ orderBy: [{ rank: "asc" }, { name: "asc" }, { id: "asc" }] }),
    prisma.hrOrgText.findMany({ orderBy: { text: "asc" }, select: { kind: true, textKey: true, text: true, targetId: true, isName: true } }),
    countHrOrgPeople("DEPARTMENT"),
    countHrOrgPeople("DESIGNATION")
  ]);
  const heads = await loadHrOrgPeople(prisma, departments.map((d) => d.headId));
  return { departments, designations, grades, texts, heads, people: { DEPARTMENT: inDepartments, DESIGNATION: inDesignations } };
}

function viewOf(org: Awaited<ReturnType<typeof loadOrganisation>>) {
  const textsOf = new Map<string, OrgText[]>();
  for (const t of org.texts) textsOf.set(t.targetId, [...(textsOf.get(t.targetId) ?? []), t]);
  const owned = (id: string) => textsOf.get(id) ?? [];
  const aliases = (id: string) => owned(id).filter((t) => !t.isName).map((t) => t.text);
  const people = (kind: HrOrgAliasKind, id: string) => owned(id).reduce((sum, t) => sum + (org.people[kind].byKey.get(t.textKey)?.people ?? 0), 0);
  const gradeById = new Map(org.grades.map((g) => [g.id, { id: g.id, name: g.name }]));
  const inGrade = new Map<string, number>();
  for (const d of org.designations) if (d.gradeId !== null && d.archivedAt === null) inGrade.set(d.gradeId, (inGrade.get(d.gradeId) ?? 0) + 1);

  const departments = org.departments.map((d): HrDepartmentView => ({
    id: d.id,
    name: d.name,
    code: d.code,
    parentId: d.parentId,
    head: hrOrgPersonOf(org.heads, d.headId),
    costCentre: d.costCentre,
    aliases: aliases(d.id),
    people: people("DEPARTMENT", d.id),
    archived: d.archivedAt !== null
  }));
  const designations = org.designations.map((d): HrDesignationView => ({
    id: d.id,
    name: d.name,
    grade: d.gradeId === null ? null : (gradeById.get(d.gradeId) ?? null),
    jobFamily: d.jobFamily,
    aliases: aliases(d.id),
    people: people("DESIGNATION", d.id),
    archived: d.archivedAt !== null
  }));
  const grades = org.grades.map((g): HrGradeView => ({ id: g.id, name: g.name, rank: g.rank, designations: inGrade.get(g.id) ?? 0, archived: g.archivedAt !== null }));

  const live: Record<HrOrgAliasKind, HrOrgMatchTarget[]> = { DEPARTMENT: departments.filter((d) => !d.archived), DESIGNATION: designations.filter((d) => !d.archived) };
  const unmatched = hrOrgAliasKinds.flatMap((kind) => {
    const known = new Set(org.texts.filter((t) => t.kind === kind).map((t) => t.textKey));
    return [...org.people[kind].byKey]
      .filter(([key]) => !known.has(key))
      .map(([, group]): HrUnmatchedText => {
        const match = suggestHrOrgMatch(group.text, live[kind]);
        return { kind, ...group, suggestion: match ? { id: match.id, name: match.name, source: "rules" } : null };
      })
      .sort((a, b) => b.people - a.people || a.text.localeCompare(b.text));
  });
  return { departments, designations, grades, unmatched, live };
}

export async function getHrOrganisation(canManage: boolean): Promise<HrOrganisationView> {
  const [org, coreOn, aiMatching] = await Promise.all([loadOrganisation(), isHrmsModuleOn("core"), isHrDepartmentMatchOn()]);
  const { departments, designations, grades, unmatched } = viewOf(org);
  return { departments, designations, grades, unmatched, peopleWithoutDepartment: org.people.DEPARTMENT.blank, canEdit: canManage && coreOn, aiMatching: aiMatching && coreOn };
}

/** D7: the rules first; AI, when switched on, only sees what they could not match. An AI failure leaves the rules' answer. */
export async function suggestHrOrganisationMatches(actor: HrOrgActor): Promise<{ items: HrUnmatchedText[] }> {
  await assertHrmsModuleEnabled("core");
  const { unmatched, live } = viewOf(await loadOrganisation());
  if (!(await isHrDepartmentMatchOn())) return { items: unmatched };
  await Promise.all(
    hrOrgAliasKinds.map(async (kind) => {
      const open = unmatched.filter((u) => u.kind === kind && u.suggestion === null);
      const matches = await suggestHrOrgMatchesWithAi(kind, open.map((u) => u.text), live[kind], actor.id);
      for (const [index, target] of matches) open[index].suggestion = { id: target.id, name: target.name, source: "ai" };
    })
  );
  return { items: unmatched };
}

const departmentView = async (id: string) => viewOf(await loadOrganisation()).departments.find((d) => d.id === id)!;
const designationView = async (id: string) => viewOf(await loadOrganisation()).designations.find((d) => d.id === id)!;
const gradeView = async (id: string) => viewOf(await loadOrganisation()).grades.find((g) => g.id === id)!;

/* ------------------------------------------------------------------ *
 * Shared by the writes
 * ------------------------------------------------------------------ */

/** Makes `name` the entry's name. The old name stays as an alias; an alias of its own may become the name. */
async function takeName(tx: Tx, kind: HrOrgAliasKind, targetId: string, name: string, actorId: string): Promise<void> {
  const textKey = keyOf(name);
  // Locked, so an alias being removed right now cannot vanish under the update below.
  await tx.$queryRaw`SELECT id FROM \`HrOrgText\` WHERE kind = ${kind} AND textKey = ${textKey} FOR UPDATE`;
  const owner = await tx.hrOrgText.findFirst({ where: { kind, textKey }, select: { id: true, targetId: true } });
  if (owner && owner.targetId !== targetId) throw nameTaken(NOUN[kind]);
  await tx.hrOrgText.updateMany({ where: { kind, targetId, isName: true }, data: { isName: false } });
  if (owner) await tx.hrOrgText.update({ where: { id: owner.id }, data: { isName: true, text: name } });
  else await tx.hrOrgText.create({ data: { kind, textKey, text: name, targetId, isName: true, createdById: actorId } });
}

/** The names of the fields that differ. */
function changedFields<T extends object>(input: T, current: { [K in keyof T]: unknown }): string[] {
  return (Object.keys(input) as (keyof T & string)[]).filter((k) => input[k] !== current[k]);
}

const blankToNull = (text: string | null) => (text === "" ? null : text);

/* ------------------------------------------------------------------ *
 * Departments
 * ------------------------------------------------------------------ */

/** See THE LOCK in the header. */
async function lockTree(tx: Tx) {
  await tx.$queryRaw`SELECT id FROM \`HrDepartment\` ORDER BY id FOR UPDATE`;
  return tx.hrDepartment.findMany({ select: { id: true, name: true, code: true, parentId: true, headId: true, costCentre: true, archivedAt: true } });
}
type TreeRow = Awaited<ReturnType<typeof lockTree>>[number];

function departmentIn(tree: readonly TreeRow[], id: string): TreeRow {
  const row = tree.find((d) => d.id === id);
  if (!row) throw notFound("department");
  return row;
}

/** An unchanged parent or head is left alone, so an old value never blocks an unrelated edit. */
async function checkDepartment(tx: Tx, tree: readonly TreeRow[], input: { code: string; parentId: string | null; headId: string | null }, current: TreeRow | null): Promise<void> {
  if (tree.some((d) => d.code === input.code && d.id !== current?.id)) throw codeTaken();
  if (input.parentId !== null && input.parentId !== current?.parentId) {
    const parent = tree.find((d) => d.id === input.parentId);
    if (!parent || parent.archivedAt !== null) throw notFound("department", 422);
    if (current && wouldMakeHrOrgCycle(tree, current.id, parent.id)) throw cycle();
  }
  if (input.headId !== null && input.headId !== current?.headId) await assertHrOrgPeople(tx, [input.headId]);
}

const departmentClash = (indexes: string[]) => {
  if (names(indexes, "HrDepartment_code_key", "code")) return codeTaken();
  return names(indexes, "HrOrgText_kind_textKey_key", "textKey") ? nameTaken("department") : null;
};

export async function saveHrDepartment(actor: HrOrgActor, id: string | null, body: unknown): Promise<HrDepartmentView> {
  const parsed = hrDepartmentInputSchema.parse(body);
  const input = { ...parsed, costCentre: blankToNull(parsed.costCentre) };
  await assertHrmsModuleEnabled("core");
  const savedId = await hrOrgTransaction(async (tx) => {
    const tree = await lockTree(tx);
    const current = id === null ? null : departmentIn(tree, id);
    const changed = current ? changedFields(input, current) : [];
    if (current && changed.length === 0) return current.id;
    await checkDepartment(tx, tree, input, current);
    const row = current
      ? await tx.hrDepartment.update({ where: { id: current.id }, data: { ...input, updatedById: actor.id }, select: { id: true } })
      : await tx.hrDepartment.create({ data: { ...input, createdById: actor.id }, select: { id: true } });
    if (input.name !== current?.name) await takeName(tx, "DEPARTMENT", row.id, input.name, actor.id);
    await auditTx(tx, actor.id, current ? "hr.department_updated" : "hr.department_created", ENTITY.DEPARTMENT, row.id, { changed }, ipOf(actor));
    return row.id;
  }, departmentClash);
  return departmentView(savedId);
}

export async function setHrDepartmentArchived(actor: HrOrgActor, id: string, archived: boolean): Promise<HrDepartmentView> {
  await assertHrmsModuleEnabled("core");
  await hrOrgTransaction(async (tx) => {
    const tree = await lockTree(tx);
    const current = departmentIn(tree, id);
    if ((current.archivedAt !== null) === archived) return;
    if (archived && tree.some((d) => d.parentId === id && d.archivedAt === null)) throw hasChildren();
    if (!archived && tree.some((d) => d.id === current.parentId && d.archivedAt !== null)) throw parentArchived();
    await tx.hrDepartment.update({ where: { id }, data: { archivedAt: archived ? new Date() : null, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, archived ? "hr.department_archived" : "hr.department_restored", ENTITY.DEPARTMENT, id, undefined, ipOf(actor));
  });
  return departmentView(id);
}

/* ------------------------------------------------------------------ *
 * Designations
 * ------------------------------------------------------------------ */

async function lockDesignation(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM \`HrDesignation\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrDesignation.findUnique({ where: { id }, select: { id: true, name: true, gradeId: true, jobFamily: true, archivedAt: true } });
  if (!row) throw notFound("designation");
  return row;
}

const designationClash = (indexes: string[]) => (names(indexes, "HrOrgText_kind_textKey_key", "textKey") ? nameTaken("designation") : null);

export async function saveHrDesignation(actor: HrOrgActor, id: string | null, body: unknown): Promise<HrDesignationView> {
  const parsed = hrDesignationInputSchema.parse(body);
  const input = { ...parsed, jobFamily: blankToNull(parsed.jobFamily) };
  await assertHrmsModuleEnabled("core");
  const savedId = await hrOrgTransaction(async (tx) => {
    const current = id === null ? null : await lockDesignation(tx, id);
    const changed = current ? changedFields(input, current) : [];
    if (current && changed.length === 0) return current.id;
    if (input.gradeId !== null && input.gradeId !== current?.gradeId) {
      const grade = await tx.hrGrade.findUnique({ where: { id: input.gradeId }, select: { id: true, archivedAt: true } });
      // The id column ignores case; only the exact id may be stored.
      if (grade?.id !== input.gradeId || grade.archivedAt !== null) throw notFound("grade", 422);
    }
    const row = current
      ? await tx.hrDesignation.update({ where: { id: current.id }, data: { ...input, updatedById: actor.id }, select: { id: true } })
      : await tx.hrDesignation.create({ data: { ...input, createdById: actor.id }, select: { id: true } });
    if (input.name !== current?.name) await takeName(tx, "DESIGNATION", row.id, input.name, actor.id);
    await auditTx(tx, actor.id, current ? "hr.designation_updated" : "hr.designation_created", ENTITY.DESIGNATION, row.id, { changed }, ipOf(actor));
    return row.id;
  }, designationClash);
  return designationView(savedId);
}

export async function setHrDesignationArchived(actor: HrOrgActor, id: string, archived: boolean): Promise<HrDesignationView> {
  await assertHrmsModuleEnabled("core");
  const rowId = await hrOrgTransaction(async (tx) => {
    const current = await lockDesignation(tx, id);
    if ((current.archivedAt !== null) === archived) return current.id;
    await tx.hrDesignation.update({ where: { id: current.id }, data: { archivedAt: archived ? new Date() : null, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, archived ? "hr.designation_archived" : "hr.designation_restored", ENTITY.DESIGNATION, current.id, undefined, ipOf(actor));
    return current.id;
  });
  return designationView(rowId);
}

/* ------------------------------------------------------------------ *
 * Grades: no aliases, so the name key is on the row
 * ------------------------------------------------------------------ */

const GRADE_ENTITY = "HrGrade";

async function lockGrade(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM \`HrGrade\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrGrade.findUnique({ where: { id }, select: { id: true, name: true, rank: true, archivedAt: true } });
  if (!row) throw notFound("grade");
  return row;
}

const gradeClash = (indexes: string[]) => (names(indexes, "HrGrade_nameKey_key", "nameKey") ? nameTaken("grade") : null);

export async function saveHrGrade(actor: HrOrgActor, id: string | null, body: unknown): Promise<HrGradeView> {
  const input = hrGradeInputSchema.parse(body);
  await assertHrmsModuleEnabled("core");
  const nameKey = keyOf(input.name);
  const savedId = await hrOrgTransaction(async (tx) => {
    const current = id === null ? null : await lockGrade(tx, id);
    const changed = current ? changedFields(input, current) : [];
    if (current && changed.length === 0) return current.id;
    const row = current
      ? await tx.hrGrade.update({ where: { id: current.id }, data: { ...input, nameKey, updatedById: actor.id }, select: { id: true } })
      : await tx.hrGrade.create({ data: { ...input, nameKey, createdById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, current ? "hr.grade_updated" : "hr.grade_created", GRADE_ENTITY, row.id, { changed }, ipOf(actor));
    return row.id;
  }, gradeClash);
  return gradeView(savedId);
}

export async function setHrGradeArchived(actor: HrOrgActor, id: string, archived: boolean): Promise<HrGradeView> {
  await assertHrmsModuleEnabled("core");
  const rowId = await hrOrgTransaction(async (tx) => {
    const current = await lockGrade(tx, id);
    if ((current.archivedAt !== null) === archived) return current.id;
    await tx.hrGrade.update({ where: { id: current.id }, data: { archivedAt: archived ? new Date() : null, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, archived ? "hr.grade_archived" : "hr.grade_restored", GRADE_ENTITY, current.id, undefined, ipOf(actor));
    return current.id;
  });
  return gradeView(rowId);
}

/* ------------------------------------------------------------------ *
 * Aliases
 * ------------------------------------------------------------------ */

/** Adding a text its target already owns is a success: a double click changes nothing. */
export async function addHrOrgAlias(actor: HrOrgActor, body: unknown): Promise<void> {
  const { kind, text, targetId } = hrOrgAliasInputSchema.parse(body);
  await assertHrmsModuleEnabled("core");
  const textKey = keyOf(text);
  const ownerOf = (db: Tx) => db.hrOrgText.findFirst({ where: { kind, textKey }, select: { targetId: true } });
  try {
    await hrOrgTransaction(async (tx) => {
      // Both requests of a race pass the owner check; the unique key then lets one insert through.
      const target =
        kind === "DEPARTMENT"
          ? await tx.hrDepartment.findUnique({ where: { id: targetId }, select: { id: true } })
          : await tx.hrDesignation.findUnique({ where: { id: targetId }, select: { id: true } });
      if (target?.id !== targetId) throw notFound(NOUN[kind], 422);
      const owner = await ownerOf(tx);
      if (owner?.targetId === targetId) return;
      if (owner) throw aliasTaken();
      await tx.hrOrgText.create({ data: { kind, textKey, text, targetId, createdById: actor.id } });
      await auditTx(tx, actor.id, "hr.org_alias_added", ENTITY[kind], targetId, { kind }, ipOf(actor));
    }, (indexes) => (names(indexes, "HrOrgText_kind_textKey_key", "textKey") ? aliasTaken() : null));
  } catch (error) {
    if (error instanceof AppError && error.code === "HR_ORG_ALIAS_TAKEN" && (await ownerOf(prisma))?.targetId === targetId) return;
    throw error;
  }
}

const aliasRemoveSchema = z.strictObject({ kind: hrOrgAliasInputSchema.shape.kind, text: hrOrgAliasInputSchema.shape.text });

export async function removeHrOrgAlias(actor: HrOrgActor, body: unknown): Promise<void> {
  const { kind, text } = aliasRemoveSchema.parse(body);
  await assertHrmsModuleEnabled("core");
  const textKey = keyOf(text);
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrOrgText\` WHERE kind = ${kind} AND textKey = ${textKey} FOR UPDATE`;
    const row = await tx.hrOrgText.findFirst({ where: { kind, textKey }, select: { id: true, targetId: true, isName: true } });
    if (!row) throw notFound("alias");
    if (row.isName) throw aliasIsName();
    await tx.hrOrgText.deleteMany({ where: { id: row.id } });
    await auditTx(tx, actor.id, "hr.org_alias_removed", ENTITY[kind], row.targetId, { kind }, ipOf(actor));
  });
}
