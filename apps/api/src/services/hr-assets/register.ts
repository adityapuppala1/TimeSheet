/** Adding, editing, deleting and importing assets (programme phase 5 D24, D25, D29). */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  formatHrAssetCode,
  HR_ASSET_CONDITION_LABELS,
  hrAssetConditions,
  hrAssetCreateSchema,
  hrAssetImportSchema,
  hrAssetRemoveSchema,
  hrAssetUpdateSchema,
  type HrAssetCreateInput,
  type HrAssetEventKind,
  type HrAssetImportInput,
  type HrAssetImportResult,
  type HrAssetUpdateInput,
  type HrAssetView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { HR_ASSET_ENTITY, hrAssetState, hrAssetWorker, lockHrAsset, type HrAssetAccess, type HrAssetRecord } from "./access.js";
import { addHrAssetEvent, tickHrPackIssued } from "./moves.js";
import { tellHrAssetIssued } from "./notices.js";
import { hrAssetInvalid } from "./settings.js";
import { HR_ASSET_PLAIN_EVENTS, hrAssetViewOf } from "./views.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

const codeTaken = () => new AppError(409, "This asset number is taken. Type another one, or leave it empty for the next free number.", { code: "HR_ASSET_CODE_TAKEN" });
const serialTaken = () => new AppError(409, "An asset of this type has this serial number already.", { code: "HR_ASSET_SERIAL_TAKEN" });
const costHidden = () => new AppError(403, "You cannot enter the purchase cost.", { code: "HR_ASSET_COST" });

const onUnique = (names: string[]) => {
  if (names.some((n) => n.includes("serialKey"))) return serialTaken();
  return names.some((n) => n.includes("code")) ? codeTaken() : null;
};

const dateOrNull = (day: string | null) => (day === null ? null : new Date(`${day}T00:00:00.000Z`));
/** Unique within a type, whatever its letters look like. */
const serialKeyOf = (typeId: string, serial: string) => (serial === "" ? null : `${typeId}:${serial.toLowerCase()}`);

/** How many taken numbers one asset may jump over: labels a company typed itself. */
const SKIP_MAX = 200;

/** The next free numbers of a prefix. The counter row is held until the commit, so no two assets share one; a number is never given twice. */
async function nextAssetCodes(tx: Tx, prefix: string, count: number, taken: ReadonlySet<string>): Promise<string[]> {
  const scope = `ASSET:${prefix}`;
  const codes: string[] = [];
  let skipped = 0;
  while (codes.length < count) {
    const want = count - codes.length;
    const { nextNumber } = await tx.hrCodeCounter.upsert({ where: { scope }, create: { scope, nextNumber: 1 + want }, update: { nextNumber: { increment: want } }, select: { nextNumber: true } });
    const drawn = Array.from({ length: want }, (_, i) => formatHrAssetCode(prefix, nextNumber - want + i));
    const used = new Set((await tx.hrAsset.findMany({ where: { code: { in: drawn } }, select: { code: true } })).map((a) => a.code.toUpperCase()));
    const free = drawn.filter((c) => !used.has(c) && !taken.has(c));
    skipped += drawn.length - free.length;
    if (skipped > SKIP_MAX) throw codeTaken();
    codes.push(...free);
  }
  return codes;
}

/* ---------- One ---------- */

async function assertSite(tx: Tx, siteId: string | null): Promise<void> {
  if (siteId !== null && (await tx.attendanceSite.count({ where: { id: siteId } })) === 0) throw hrAssetInvalid("Choose a site from the list.");
}

/** A type that takes assets, held in share mode so that it is not archived meanwhile. */
async function holdType(tx: Tx, typeId: string) {
  await tx.$queryRaw`SELECT id FROM \`HrAssetType\` WHERE id = ${typeId} LOCK IN SHARE MODE`;
  const type = await tx.hrAssetType.findUnique({ where: { id: typeId } });
  if (!type || type.archivedAt !== null) throw hrAssetInvalid("Choose a type from the list.");
  return type;
}

/** What is stored of the cost. Somebody who may not see it can leave it out or send null, and nothing changes. */
function costOf(access: HrAssetAccess, cost: number | null | undefined, stored: Pick<HrAssetRecord, "cost" | "currency"> | null): { cost: number | null; currency: string } {
  const kept = { cost: stored?.cost ?? null, currency: stored?.currency ?? access.settings.currency };
  if (!access.seeCost && typeof cost === "number") throw costHidden();
  if (!access.seeCost || cost === undefined || cost === kept.cost) return kept;
  return { cost, currency: access.settings.currency };
}

const plainFields = (input: HrAssetCreateInput | HrAssetUpdateInput) => ({
  typeId: input.typeId,
  model: input.model,
  serial: input.serial,
  serialKey: serialKeyOf(input.typeId, input.serial),
  purchasedOn: dateOrNull(input.purchasedOn),
  warrantyEndsOn: dateOrNull(input.warrantyEndsOn),
  condition: input.condition,
  siteId: input.siteId,
  note: input.note
});

export async function createHrAsset(actor: HrHiringActor, body: unknown): Promise<HrAssetView> {
  const access = await hrAssetWorker(actor, null);
  const input = hrAssetCreateSchema.parse(body);
  const cost = costOf(access, input.cost, null);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    const type = await holdType(tx, input.typeId);
    if (type.needsSerial && input.serial === "") throw hrAssetInvalid("Enter the serial number.");
    await assertSite(tx, input.siteId);
    const code = input.code === "" ? (await nextAssetCodes(tx, type.prefix, 1, new Set()))[0] : input.code;
    await tx.hrAsset.create({ data: { id, code, ...plainFields(input), ...cost, status: "IN_STOCK", statusAt: new Date(), createdById: actor.id }, select: { id: true } });
    await addHrAssetEvent(tx, id, "ADDED", actor.id);
    await auditTx(tx, actor.id, "hr.asset_added", HR_ASSET_ENTITY, id, { code, typeId: type.id }, ipOf(actor));
  }, onUnique);
  return hrAssetViewOf(access, id);
}

const sameValue = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);

export async function updateHrAsset(actor: HrHiringActor, id: string, body: unknown): Promise<HrAssetView> {
  const access = await hrAssetWorker(actor, null);
  const input = hrAssetUpdateSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const asset = await lockHrAsset(tx, id, input.seen);
    const data = { ...plainFields(input), ...costOf(access, input.cost, asset) };
    const fields = (Object.keys(data) as (keyof typeof data)[]).filter((k) => !sameValue(data[k], asset[k]));
    if (fields.length === 0) return;
    if (fields.includes("typeId")) {
      const type = await holdType(tx, input.typeId);
      if (type.needsSerial && input.serial === "") throw hrAssetInvalid("Enter the serial number.");
    }
    if (fields.includes("siteId")) await assertSite(tx, input.siteId);
    await tx.hrAsset.update({ where: { id }, data: { ...data, version: { increment: 1 }, updatedById: actor.id }, select: { id: true } });
    await addHrAssetEvent(tx, id, "EDITED", actor.id);
    await auditTx(tx, actor.id, "hr.asset_updated", HR_ASSET_ENTITY, id, { code: asset.code, fields: fields.filter((f) => f !== "serialKey") }, ipOf(actor));
  }, onUnique);
  return hrAssetViewOf(access, id);
}

/** Only one added by mistake: never reserved, never issued. Anything else is retired, so its history stays. */
export async function removeHrAsset(actor: HrHiringActor, id: string, body: unknown): Promise<void> {
  await hrAssetWorker(actor, null);
  const { seen } = hrAssetRemoveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const asset = await lockHrAsset(tx, id, seen);
    const events = await tx.hrAssetEvent.findMany({ where: { assetId: id }, select: { kind: true } });
    if (!events.every((e) => HR_ASSET_PLAIN_EVENTS.includes(e.kind as HrAssetEventKind))) throw hrAssetState("This asset has a history, so it cannot be deleted. Retire it instead.");
    await tx.hrAssetEvent.deleteMany({ where: { assetId: id } });
    await tx.hrAsset.delete({ where: { id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.asset_deleted", HR_ASSET_ENTITY, id, { code: asset.code }, ipOf(actor));
  });
}

/* ---------- Import (D29) ---------- */

type ImportRow = HrAssetImportInput["rows"][number];
interface Planned {
  row: number;
  input: HrAssetCreateInput;
  prefix: string;
  userId: string | null;
}

const key = (text: string) => text.trim().toLowerCase();

async function lookups(rows: readonly ImportRow[]) {
  const holders = [...new Set(rows.map((r) => r.holder.trim()).filter((h) => h !== ""))];
  const [types, sites, people] = await Promise.all([
    prisma.hrAssetType.findMany({ where: { archivedAt: null } }),
    prisma.attendanceSite.findMany({ select: { id: true, name: true } }),
    prisma.user.findMany({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, { OR: [{ email: { in: holders } }, { employeeCode: { in: holders } }] }] }, select: { id: true, email: true, employeeCode: true, lastWorkingDate: true } })
  ]);
  const today = hrToday();
  const present = people.filter((p) => p.lastWorkingDate === null || p.lastWorkingDate >= today);
  return {
    typeOf: (name: string) => types.find((t) => key(t.name) === key(name)),
    siteOf: (name: string) => sites.find((s) => key(s.name) === key(name)),
    /** An employee code that looks like somebody else's address names nobody. */
    holderOf: (text: string) => {
      const found = present.filter((p) => key(p.email) === key(text) || (p.employeeCode !== null && key(p.employeeCode) === key(text)));
      return found.length === 1 ? found[0].id : undefined;
    }
  };
}

const conditionOf = (text: string) => (text.trim() === "" ? "GOOD" : hrAssetConditions.find((c) => key(c) === key(text) || key(HR_ASSET_CONDITION_LABELS[c]) === key(text)));

function costProblem(cost: string, access: HrAssetAccess): string | null {
  if (cost === "") return null;
  if (!access.seeCost) return "You cannot import the purchase cost. Leave that column empty.";
  return /^\d{1,10}$/.test(cost) ? null : "Write the cost as a whole number, without commas or a currency sign.";
}

/** One row as the form's own rules see it, or the first thing that is wrong. */
function planRow(row: ImportRow, index: number, find: Awaited<ReturnType<typeof lookups>>, access: HrAssetAccess): Planned | string {
  const type = find.typeOf(row.type);
  if (!type) return row.type.trim() === "" ? "Enter a type." : "This type is not in the list. Add it in the settings first.";
  const condition = conditionOf(row.condition);
  if (!condition) return "Write the condition as New, Good, Fair or Damaged.";
  const site = row.site.trim() === "" ? null : find.siteOf(row.site);
  if (site === undefined) return "This site is not in the list.";
  const userId = row.holder.trim() === "" ? null : find.holderOf(row.holder.trim());
  if (userId === undefined) return "No active employee has this work email or employee code.";
  const cost = row.cost.trim();
  const costWrong = costProblem(cost, access);
  if (costWrong !== null) return costWrong;
  const parsed = hrAssetCreateSchema.safeParse({
    code: row.code,
    typeId: type.id,
    model: row.model,
    serial: row.serial,
    purchasedOn: row.purchasedOn.trim() || null,
    cost: cost === "" ? null : Number(cost),
    warrantyEndsOn: row.warrantyEndsOn.trim() || null,
    condition,
    siteId: site?.id ?? null,
    note: ""
  });
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    return issue.message === "Choose a date." ? "Write dates as 2026-12-31." : issue.message;
  }
  if (type.needsSerial && parsed.data.serial === "") return "Enter the serial number.";
  return { row: index + 1, input: parsed.data, prefix: type.prefix, userId };
}

type RowError = HrAssetImportResult["errors"][number];

/** Numbers and serial numbers used twice in the file, or in the register. */
async function clashes(planned: readonly Planned[], db: Tx): Promise<RowError[]> {
  const codes = planned.flatMap((p) => (p.input.code === "" ? [] : [p.input.code]));
  const serials = planned.flatMap((p) => serialKeyOf(p.input.typeId, p.input.serial) ?? []);
  const [codeRows, serialRows] = await Promise.all([
    db.hrAsset.findMany({ where: { code: { in: codes } }, select: { code: true } }),
    db.hrAsset.findMany({ where: { serialKey: { in: serials } }, select: { serialKey: true } })
  ]);
  const usedCodes = new Set(codeRows.map((a) => a.code.toUpperCase()));
  const usedSerials = new Set(serialRows.map((a) => a.serialKey!.toLowerCase()));
  const errors: RowError[] = [];
  for (const { row, input } of planned) {
    const serial = serialKeyOf(input.typeId, input.serial);
    if (input.code !== "" && usedCodes.has(input.code)) errors.push({ row, message: "This asset number is taken, or stands twice in the file." });
    else if (serial !== null && usedSerials.has(serial)) errors.push({ row, message: "This serial number is taken for this type, or stands twice in the file." });
    if (input.code !== "") usedCodes.add(input.code);
    if (serial !== null) usedSerials.add(serial);
  }
  return errors;
}

async function writeImport(tx: Tx, actor: HrHiringActor, access: HrAssetAccess, planned: readonly Planned[]): Promise<Map<string, string[]>> {
  const holders = [...new Set(planned.flatMap((p) => p.userId ?? []))].sort((a, b) => a.localeCompare(b));
  for (const id of holders) await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${id} LOCK IN SHARE MODE`;
  if ((await tx.user.count({ where: { id: { in: holders }, ...ACTIVE_EMPLOYEE_WHERE } })) !== holders.length) throw hrAssetInvalid("Somebody in the file was deactivated meanwhile. Check the file again.");
  const typed = new Set(planned.map((p) => p.input.code).filter((c) => c !== ""));
  const drawn = new Map<string, string[]>();
  for (const prefix of [...new Set(planned.filter((p) => p.input.code === "").map((p) => p.prefix))].sort((a, b) => a.localeCompare(b))) {
    drawn.set(prefix, await nextAssetCodes(tx, prefix, planned.filter((p) => p.input.code === "" && p.prefix === prefix).length, typed));
  }
  const now = new Date();
  const today = hrToday();
  const assets = planned.map((p) => ({ ...p, id: randomUUID(), code: p.input.code === "" ? drawn.get(p.prefix)!.shift()! : p.input.code }));
  await tx.hrAsset.createMany({
    data: assets.map(({ id, code, input, userId }) => ({ id, code, ...plainFields(input), ...costOf(access, input.cost, null), status: userId === null ? "IN_STOCK" : "ISSUED", statusAt: now, createdById: actor.id }))
  });
  const issued = assets.flatMap((a) => (a.userId === null ? [] : [{ ...a, userId: a.userId }]));
  await tx.hrAssetIssue.createMany({
    data: issued.map(({ id, userId, input }) => ({ assetId: id, openKey: id, userId, issuedOn: today, issuedById: actor.id, conditionOut: input.condition, note: "", confirmText: access.settings.confirmText, confirmState: "WAITING", confirmNote: "" }))
  });
  const event = (assetId: string, kind: HrAssetEventKind, at: Date) => ({ assetId, kind, at, byId: actor.id, note: "" });
  await tx.hrAssetEvent.createMany({ data: [...assets.map((a) => event(a.id, "IMPORTED", now)), ...issued.map((a) => event(a.id, "ISSUED", new Date(now.getTime() + 1)))] });
  await auditTx(tx, actor.id, "hr.assets_imported", HR_ASSET_ENTITY, "register", { counts: { added: assets.length, issued: issued.length }, codes: assets.map((a) => a.code) }, ipOf(actor));
  const byHolder = new Map<string, string[]>();
  for (const a of issued) byHolder.set(a.userId, [...(byHolder.get(a.userId) ?? []), a.id]);
  return byHolder;
}

/** All or nothing: with any error in the file nothing is added. */
export async function importHrAssets(actor: HrHiringActor, body: unknown): Promise<HrAssetImportResult> {
  const access = await hrAssetWorker(actor, null);
  const { dryRun, rows } = hrAssetImportSchema.parse(body);
  const find = await lookups(rows);
  const plans = rows.map((row, i) => planRow(row, i, find, access));
  const planned = plans.filter((p): p is Planned => typeof p !== "string");
  const errors = [...plans.flatMap((p, i) => (typeof p === "string" ? [{ row: i + 1, message: p }] : [])), ...(await clashes(planned, prisma))].sort((a, b) => a.row - b.row);
  if (errors.length > 0) return { added: 0, issued: 0, errors };
  const result = { added: planned.length, issued: planned.filter((p) => p.userId !== null).length, errors };
  if (dryRun) return result;
  const byHolder = await hrOrgTransaction((tx) => writeImport(tx, actor, access, planned), onUnique);
  runInBackground(tellHolders(byHolder), "hr-assets");
  return result;
}

async function tellHolders(byHolder: ReadonlyMap<string, string[]>): Promise<void> {
  for (const [userId, assetIds] of byHolder) {
    await tellHrAssetIssued(userId, assetIds);
    await tickHrPackIssued(userId);
  }
}
