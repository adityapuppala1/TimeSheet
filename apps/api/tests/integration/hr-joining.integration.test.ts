/**
 * Programme phase 5 (Joining and assets) against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only.
 * What only a real database can prove (plan D31): the migration re-runs cleanly; an asset is with one person; what a joiner sends lands
 * before a conversion, a withdrawal or a new link, or not at all; one version and one document of a letter; one reminder and one request,
 * however many replicas run.
 *
 * Each race holds the row the requests queue on, so they really overlap (hr-positions.integration.test.ts).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import mariadb from "mariadb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: true, offboarding: true, payroll: false, assets: true };
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...(await importOriginal<object>()), isHrmsModuleOn: async () => true, assertHrmsModuleEnabled: async () => status(), getHrmsStatus: async () => status(), getHrmsStatusCached: async () => status() };
});
vi.mock("../../src/services/storage-quota.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  holdWorkspaceStorage: async () => ({ settle: async () => undefined, release: async () => undefined }),
  recordWorkspaceStorage: async () => undefined
}));
/** The invented workspace has no row in the control database. */
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getSubModuleDenies: async () => [] }));
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  seatHeadroom: async () => ({ limit: 100, used: 10 }),
  assertSeatAvailable: async () => undefined,
  syncSeatsAfterChange: async () => undefined
}));
/** The dev box sends REAL email: nothing here may reach a mailer. What would have left is kept. */
const out = vi.hoisted(() => ({ mails: [] as Array<{ to: string; templateKey: string; vars: Record<string, string> }>, notices: [] as Array<{ userId: string; category: string }>, ok: true }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchTransactional: async (m: { to: string; templateKey: string; vars: Record<string, string> }) => {
    out.mails.push(m);
    return { ok: out.ok, status: out.ok ? "SENT" : "FAILED" };
  },
  dispatchNotification: async (n: { userId: string; category: string }) => {
    out.notices.push(n);
  },
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), sendMail: async () => ({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/set-password-link.service.js", () => ({ issueSetPasswordLink: async () => "https://integration.test/reset-password?token=t&welcome=1" }));
vi.mock("../../src/services/workspace-directory.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), rememberWorkspaceMembership: async () => undefined, tenantBaseUrl: () => "https://integration.test" }));
vi.mock("../../src/services/hr-checklists/checklist-notices.js", () => ({ noticeHrChecklistAssigned: async () => undefined }));
vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), assertUploadIsClean: async () => ({ scanned: false, clean: true }) }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Invented" }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
await import("../../src/services/hr-change/handlers/index.js");
const { approveHrChangeRequest, getHrChangeRequestView } = await import("../../src/services/hr-change/hr-change.service.js");
const preJoiners = await import("../../src/services/hr-pre-joiners/pre-joiner.service.js");
const { convertHrPreJoiner } = await import("../../src/services/hr-pre-joiners/pre-joiner-convert.js");
const settings = await import("../../src/services/hr-joining/settings.js");
const portal = await import("../../src/services/hr-joining/portal.js");
const files = await import("../../src/services/hr-joining/documents.js");
const hrPortal = await import("../../src/services/hr-joining/hr-portal.js");
const plans = await import("../../src/services/hr-joining/plan.js");
const letters = await import("../../src/services/hr-letters/letters.service.js");
const { fileHrLetter } = await import("../../src/services/hr-letters/filing.js");
const { forgetHrJoinerEmailsTx } = await import("../../src/services/hr-joining/subject-record.js");
const { loadHrOwnAuditRefs } = await import("../../src/services/hr-export/subject-audit.js");
const { hrAuditWhere } = await import("../../src/utils/hr-audit-visibility.js");
const { runHrJoiningForOrg } = await import("../../src/workers/hr-joining.worker.js");
const register = await import("../../src/services/hr-assets/register.js");
const moves = await import("../../src/services/hr-assets/moves.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { hrChecklistToday } = await import("../../src/services/hr-checklists/run-views.js");
const checklists = await import("../../src/services/hr-checklists/run.service.js");
const tasks = await import("../../src/services/hr-checklists/task.service.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20261229100000_hrms_joining/migration.sql", import.meta.url));
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const FOLLOW_UP = fileURLToPath(new URL("../../prisma/migrations/20261231200000_hrms_joining_followup/migration.sql", import.meta.url));
const DAY = 86_400_000;

let tenant: PrismaClient;
let dir = "";
let typeId = "";
let laptop = "";
const who = { hr: "", hrAdmin: "", manager: "", ivy: "", ian: "" };
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-joining-integration");
const HR = () => ({ id: who.hr, role: "HR", permissions: ["hr:view", "hr:manage", "hr:documents:sensitive", "hr:payroll", "hr:sensitive:view", "hr:config"], ip: "127.0.0.1" });
const ADMIN = () => ({ id: who.hrAdmin, role: "HR_ADMIN", permissions: ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"], ip: "127.0.0.1" });
const day = (ahead: number) => new Date(Date.parse(hrChecklistToday()) + ahead * DAY).toISOString().slice(0, 10);
const quiet = () => new Promise((resolve) => setTimeout(resolve, 400));
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

/** Runs `racing` while `lock` holds what they queue on, then lets them go. */
async function race(lock: (tx: Prisma.TransactionClient) => Promise<unknown>, racing: (() => Promise<unknown>)[]): Promise<Outcome[]> {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      await lock(tx);
      markHeld();
      await released;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  await held;
  const outcomes = racing.map((fn) => settled(run(fn)));
  await new Promise((resolve) => setTimeout(resolve, 500));
  release();
  await done;
  return Promise.all(outcomes);
}
const won = (outcomes: Outcome[]) => outcomes.filter((o) => o.ok).length;
/** Every loser got one of these codes: never a 500. */
function lostWith(outcomes: Outcome[], ...codes: string[]) {
  for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ code: expect.stringMatching(new RegExp(`^(${[...codes, "HR_REQUEST_BUSY"].join("|")})$`)) });
}
const lockRow = (table: string, id: string) => (tx: Prisma.TransactionClient) => tx.$queryRawUnsafe(`SELECT * FROM \`${table}\` WHERE id = ? FOR UPDATE`, id);

/* ---------- Joiners ---------- */

let people = 0;
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const lastToken = (email: string) => out.mails.filter((m) => m.to === email && m.vars.joiningLink).at(-1)!.vars.joiningLink.split("#")[1];
async function joiner() {
  const email = `joiner-${++people}-${RUN}@integration.test`;
  const { id } = await run(() => preJoiners.createHrPreJoiner(HR(), { name: "Invented Joiner", personalEmail: email, plannedJoinDate: day(3), employmentType: "FULL_TIME", designation: "Tester", managerId: who.manager }));
  await run(() => preJoiners.acceptHrPreJoiner(HR(), id));
  await run(() => hrPortal.sendHrJoinerLink(HR(), id, { endOthers: true }));
  return { id, email, token: lastToken(email) };
}
const PAN = "ABCDE1234F";
const BANK = { accountNumber: "123456789012", ifsc: "HDFC0001234", accountHolderName: "Invented Joiner", bankName: "Invented Bank" };
const save = (token: string, over: object = { nationality: "Indian", pan: PAN }) => () => portal.saveHrPublicDetails(token, over);
const upload = (token: string, id: string, tag: string) => () => files.addHrPublicDocument(token, id, JSON.stringify({ typeId, expiresOn: null, maskedCopyConfirmed: false }), { buffer: pdf(tag), originalName: "degree.pdf" });
const convert = (id: string, tag: string) => () => convertHrPreJoiner(HR(), id, { workEmail: `work-${tag}-${RUN}@integration.test`, employeeCode: `J5-${RUN}-${tag}`, joinDate: day(0) });
const userOf = async (id: string) => (await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id }, select: { userId: true } })).userId;
const onDisk = async () => (fs.existsSync(path.join(dir, ORG)) ? (await fsp.readdir(path.join(dir, ORG))).sort() : []);

/* ---------- Assets ---------- */

let serials = 0;
const asset = () => run(() => register.createHrAsset(HR(), { code: "", typeId: laptop, model: "Invented Book", serial: `SN-${RUN}-${++serials}`, purchasedOn: null, warrantyEndsOn: null, condition: "GOOD", siteId: null, note: "" }));
const issue = (id: string, userId: string, seen = 1) => () => moves.issueHrAsset(HR(), id, { seen, userId, issuedOn: day(0), condition: "GOOD", dueBackOn: null, note: "" });

const TABLES = [
  "hrAssetEvent", "hrAssetIssue", "hrAsset", "hrAssetSettings", "hrLetter", "hrBackgroundCheck", "hrJoiningPlan", "hrDocumentHint", "hrJoinerQuestion", "hrJoinerPolicyRead", "hrJoinerDetails",
  "hrJoinerPortal", "hrJoinerLink", "hrJoiningSettings", "hrChangeRequest", "hrChecklistTask", "hrChecklistRun", "hrDocument", "employeeProfile", "hrPreJoiner"
] as const;

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-joining-it-"));
  setHrDocumentsDirForTests(dir);
  for (const [key, name] of [["hr", "HR"], ["hrAdmin", "HR_ADMIN"], ["manager", "EMPLOYEE"], ["ivy", "EMPLOYEE"], ["ian", "EMPLOYEE"]] as const) {
    const role = await tenant.role.findUniqueOrThrow({ where: { name }, select: { id: true } });
    who[key] = (await tenant.user.create({ data: { name: `Joining ${key} Test`, email: `hr-joining-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id }, select: { id: true } })).id;
  }
  typeId = (await tenant.hrDocumentType.create({ data: { name: `Test joiner degree ${RUN}`, category: "EDUCATION", sensitive: false, employeeCanUpload: true, requiresVerification: true, sortOrder: 900 }, select: { id: true } })).id;
  laptop = (await tenant.hrAssetType.findFirstOrThrow({ where: { name: "Laptop" }, select: { id: true } })).id;
  const { rules, ...rest } = await run(() => settings.getHrJoiningSettings());
  const asked = Object.fromEntries(Object.entries(rules).map(([type, r]) => [type, { ...r, documents: [{ typeId, required: true }] }]));
  await run(() => settings.saveHrJoiningSettings(HR(), { ...rest, rules: asked, portalEnabled: true, askPolicies: false }));
});
afterAll(async () => {
  await quiet();
  setHrDocumentsDirForTests(null);
  if (dir) await fsp.rm(dir, { recursive: true, force: true });
  if (!tenant) return;
  for (const table of TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  await tenant.hrDocumentType.deleteMany({ where: { id: typeId } });
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr." } } });
  await tenant.user.deleteMany({ where: { email: { endsWith: `-${RUN}@integration.test` } } });
  await tenant.$disconnect();
});
beforeEach(() => {
  out.mails.length = 0;
  out.notices.length = 0;
  out.ok = true;
});

describe("the migration", () => {
  it("runs again, whole, over its own output: no change, no counter reset, no type or task twice", async () => {
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      const shape = async () => {
        const [columns, keys] = [
          await conn.query("SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) LIKE 'hr%' OR TABLE_NAME = 'EmployeeProfile' AND TABLE_SCHEMA = DATABASE() ORDER BY 1, ORDINAL_POSITION"),
          await conn.query("SELECT LOWER(TABLE_NAME) AS t, INDEX_NAME, COLUMN_NAME, CAST(NON_UNIQUE AS CHAR) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) LIKE 'hr%' ORDER BY 1, 2, SEQ_IN_INDEX")
        ];
        const rows = await Promise.all([tenant.hrDocumentType.count(), tenant.hrAssetType.count(), tenant.hrChecklistTemplateTask.count(), tenant.hrChecklistTemplate.findMany({ orderBy: { id: "asc" }, select: { id: true, version: true } }), tenant.hrCodeCounter.findMany({ orderBy: { scope: "asc" } })]);
        return JSON.stringify([columns, keys, rows]);
      };
      await asset();
      const before = await shape();
      for (const part of ["JOINING_DETAILS", "draftKey", "openKey", "serialKey", "tokenHash", "hiddenFromPerson", "esiEnc"]) expect(before).toContain(part);
      expect(await tenant.hrChecklistTemplateTask.count({ where: { action: { not: null } } })).toBe(10);
      await conn.query(fs.readFileSync(MIGRATION, "utf8"));
      await conn.query(fs.readFileSync(FOLLOW_UP, "utf8"));
      expect(await shape()).toBe(before);
    } finally {
      await conn.end();
    }
  });
});

describe("assets", () => {
  it("issued twice at once: one person has it", async () => {
    for (let round = 0; round < 3; round++) {
      const { id } = await asset();
      const outcomes = await race(lockRow("HrAsset", id), [issue(id, who.ivy), issue(id, who.ian)]);
      expect(won(outcomes)).toBe(1);
      lostWith(outcomes, "HR_ASSET_STATE", "HR_ASSET_CHANGED");
      expect(await tenant.hrAssetIssue.findMany({ where: { assetId: id }, select: { openKey: true, userId: true } })).toEqual([{ openKey: id, userId: outcomes[0].ok ? who.ivy : who.ian }]);
      expect(await tenant.hrAsset.findUniqueOrThrow({ where: { id }, select: { status: true, version: true } })).toEqual({ status: "ISSUED", version: 2 });
    }
  });

  it.each([
    ["set aside for somebody else", (id: string) => () => moves.reserveHrAsset(HR(), id, { seen: 1, userId: who.ian, preJoinerId: null }), "RESERVED"],
    ["retired", (id: string) => () => moves.moveHrAsset(HR(), "retire", id, { seen: 1, condition: null, note: "" }), "RETIRED"],
    ["deleted", (id: string) => () => register.removeHrAsset(HR(), id, { seen: 1 }), null]
  ])("issued while it is %s: one of the two", async (_what, other, status) => {
    for (let round = 0; round < 2; round++) {
      const { id } = await asset();
      const outcomes = await race(lockRow("HrAsset", id), [issue(id, who.ivy), other(id)]);
      expect(won(outcomes)).toBe(1);
      lostWith(outcomes, "HR_ASSET_STATE", "HR_ASSET_CHANGED", "HR_ASSET_NOT_FOUND");
      expect((await tenant.hrAsset.findUnique({ where: { id }, select: { status: true } }))?.status ?? null).toBe(outcomes[0].ok ? "ISSUED" : status);
      expect(await tenant.hrAssetIssue.count({ where: { assetId: id } })).toBe(outcomes[0].ok ? 1 : 0);
    }
  });

  it("nothing is issued to somebody whose account is being closed", async () => {
    const { id } = await asset();
    const { id: leaver } = await tenant.user.create({ data: { name: "Joining leaver Test", email: `leaver-${RUN}@integration.test`, passwordHash: "x", status: "ACTIVE", roleId: (await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" } })).id }, select: { id: true } });
    const [outcome] = await race(async (tx) => tx.user.update({ where: { id: leaver }, data: { status: "INACTIVE" }, select: { id: true } }), [issue(id, leaver)]);
    expect(outcome).toMatchObject({ ok: false, error: { code: "HR_ASSET_HOLDER" } });
    expect(await tenant.hrAssetIssue.count({ where: { assetId: id } })).toBe(0);
  });

  it("two replicas ask once for a confirmation that is late", async () => {
    const { id } = await asset();
    await run(issue(id, who.ivy));
    await quiet();
    await tenant.hrAssetIssue.updateMany({ where: { assetId: id }, data: { createdAt: new Date(Date.now() - 4 * DAY) } });
    out.notices.length = 0;
    await Promise.all([1, 2].map(() => run(() => runHrJoiningForOrg())));
    await quiet();
    expect(out.notices.filter((n) => n.userId === who.ivy && n.category === "hr.asset")).toHaveLength(1);
  });
});

describe("the joiner's link", () => {
  it("a new link that ends the others, while the old one saves: what came first stays, and the old one is dead", async () => {
    for (let round = 0; round < 2; round++) {
      const { id, email, token } = await joiner();
      const outcomes = await race(lockRow("HrPreJoiner", id), [save(token), () => hrPortal.sendHrJoinerLink(HR(), id, { endOthers: true })]);
      expect(outcomes[1].ok).toBe(true);
      lostWith(outcomes, "HR_JOINING_LINK");
      expect(await tenant.hrJoinerDetails.count({ where: { preJoinerId: id } })).toBe(outcomes[0].ok ? 1 : 0);
      expect(await settled(run(save(token)))).toMatchObject({ ok: false, error: { statusCode: 404, code: "HR_JOINING_LINK" } });
      const page = await run(save(lastToken(email)));
      expect(JSON.stringify(page)).not.toContain(PAN);
      expect(await tenant.hrJoinerLink.count({ where: { preJoinerId: id, endedAt: null } })).toBe(1);
    }
  });

  it("a mail that did not leave ends nothing", async () => {
    const { id, token } = await joiner();
    out.ok = false;
    expect(await settled(run(() => hrPortal.sendHrJoinerLink(HR(), id, { endOthers: true })))).toMatchObject({ ok: false, error: { statusCode: 502, code: "HR_JOINING_MAIL_FAILED" } });
    await run(save(token));
    expect(await tenant.hrJoinerLink.count({ where: { preJoinerId: id } })).toBe(1);
  });

  it("two files of one kind at once: one is current", async () => {
    const { id, token } = await joiner();
    const outcomes = await race(lockRow("HrPreJoiner", id), [upload(token, id, "one"), upload(token, id, "two")]);
    lostWith(outcomes);
    expect(won(outcomes)).toBeGreaterThan(0);
    const rows = await tenant.hrDocument.findMany({ where: { preJoinerId: id }, select: { isCurrent: true, versionGroupId: true } });
    expect(rows.filter((r) => r.isCurrent)).toHaveLength(1);
    expect(rows).toHaveLength(won(outcomes));
    expect(new Set(rows.map((r) => r.versionGroupId)).size).toBe(1);
  });

  it("where several of a type are allowed, the joiner's file follows only their own: one HR filed and named keeps its place and name", async () => {
    const { id, token } = await joiner();
    await tenant.hrDocumentType.update({ where: { id: typeId }, data: { allowSeveral: true } });
    try {
      const documentId = randomUUID();
      const named = { id: documentId, versionGroupId: documentId, isCurrent: true, status: "PENDING" as const, preJoinerId: id, typeId, label: "M.Tech", fileName: "x.pdf", mime: "application/pdf", sizeBytes: 1, sha256: "s", storageKey: `test/${documentId}.bin`, dataKeyEnc: "e", uploadedById: who.ivy };
      await tenant.hrDocument.create({ data: named });
      await run(upload(token, id, "own-first"));
      await run(upload(token, id, "own-second"));
      const rows = await tenant.hrDocument.findMany({ where: { preJoinerId: id, isCurrent: true }, select: { id: true, label: true, uploadedById: true, version: true } });
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.id === documentId)).toMatchObject({ label: "M.Tech", uploadedById: who.ivy });
      expect(rows.find((r) => r.id !== documentId)).toMatchObject({ label: null, uploadedById: id, version: 2 });
    } finally {
      await tenant.hrDocumentType.update({ where: { id: typeId }, data: { allowSeveral: false } });
    }
  });
});

describe("joining", () => {
  it("converted while the joiner saves and uploads: what came first moves along, what came later is the dead link and leaves no file", async () => {
    for (let round = 0; round < 3; round++) {
      const { id, token } = await joiner();
      const before = await onDisk();
      const outcomes = await race(lockRow("HrPreJoiner", id), [save(token), upload(token, id, `convert ${round}`), convert(id, `race-${round}`)]);
      expect(outcomes[2]).toMatchObject({ ok: true });
      lostWith(outcomes, "HR_JOINING_LINK");
      const userId = (await userOf(id))!;
      expect(await tenant.hrDocument.count({ where: { preJoinerId: id } })).toBe(0);
      expect(await tenant.hrDocument.count({ where: { userId, typeId } })).toBe(outcomes[1].ok ? 1 : 0);
      if (!outcomes[1].ok) expect(await onDisk()).toEqual(before);
      const profile = await tenant.employeeProfile.findUnique({ where: { userId }, select: { nationality: true } });
      expect(profile?.nationality ?? null).toBe(outcomes[0].ok ? "Indian" : null);
      await quiet();
      expect(await tenant.hrChangeRequest.count({ where: { subjectUserId: userId, kind: "JOINING_DETAILS" } })).toBe(outcomes[0].ok ? 1 : 0);
      expect(await settled(run(save(token)))).toMatchObject({ ok: false, error: { code: "HR_JOINING_LINK" } });
    }
  });

  it("what was done before the checklist started is ticked at the start and at the conversion, but not over a reopen by hand", async () => {
    const template = await tenant.hrChecklistTemplate.create({ data: { name: `Done already ${RUN}`, kind: "ONBOARDING", createdById: who.hr }, select: { id: true } });
    const actions = ["APPOINTMENT_LETTER", "BUDDY", "GOALS"];
    await tenant.hrChecklistTemplateTask.createMany({ data: actions.map((action, i) => ({ templateId: template.id, title: action, ownerRole: "HR" as const, offsetDays: 0, required: true, action, sortOrder: i + 1 })) });
    const { id } = await joiner();
    const draft = await run(() => letters.createHrLetter(HR(), "joiners", id, { kind: "APPOINTMENT", personName: "Invented Joiner", body: "Dear {{personName}},\n\nWelcome as {{designation}} from {{joiningDate}}.", letterDate: day(0), skillCategory: null, contractEndsOn: null, confirmedOn: null, pay: null }));
    await run(() => letters.issueHrLetter(HR(), draft.id, { seen: draft.seen }));
    const plan = await run(() => plans.getHrJoiningPlan(HR(), "joiners", id));
    await run(() => plans.saveHrJoiningPlan(HR(), "joiners", id, { seen: plan.seen, buddyId: who.ivy, firstWeek: [], goals: [] }));

    const started = await run(() => checklists.startHrChecklistRun(HR(), { templateId: template.id, preJoinerId: id }));
    const statuses = async () => Object.fromEntries((await tenant.hrChecklistTask.findMany({ where: { runId: started.id } })).map((t) => [t.action, t.status]));
    expect(await statuses()).toEqual({ APPOINTMENT_LETTER: "DONE", BUDDY: "DONE", GOALS: "TODO" });

    const buddy = await tenant.hrChecklistTask.findFirstOrThrow({ where: { runId: started.id, action: "BUDDY" }, select: { id: true } });
    await run(() => tasks.reopenHrChecklistTask(HR(), buddy.id));
    await run(convert(id, "done-before"));
    expect(await statuses()).toEqual({ APPOINTMENT_LETTER: "DONE", BUDDY: "TODO", GOALS: "TODO" });
    await tenant.hrChecklistTemplateTask.deleteMany({ where: { templateId: template.id } });
    await tenant.hrChecklistTemplate.delete({ where: { id: template.id } });
  });

  it("converted twice at once: one account, one plan, one request; a second person approves, and what is on file stays", async () => {
    const { id, token } = await joiner();
    await run(save(token, { pan: PAN, bank: BANK, parentName: "Invented Parent" }));
    const { id: laptopId } = await asset();
    await run(() => moves.reserveHrAsset(HR(), laptopId, { seen: 1, userId: null, preJoinerId: id }));
    const view = await run(() => plans.getHrJoiningPlan(HR(), "joiners", id));
    await run(() => plans.saveHrJoiningPlan(HR(), "joiners", id, { seen: view.seen, buddyId: who.ivy, firstWeek: [], goals: [] }));
    const outcomes = await race(lockRow("HrPreJoiner", id), [convert(id, "twice-a"), convert(id, "twice-b")]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_PRE_JOINER_CHANGED", "HR_PRE_JOINER_CLOSED");
    const userId = (await userOf(id))!;
    await quiet();
    await Promise.all([1, 2].map(() => run(() => runHrJoiningForOrg())));
    expect(await tenant.hrJoiningPlan.findMany({ where: { OR: [{ userId }, { preJoinerId: id }] }, select: { userId: true, buddyId: true } })).toEqual([{ userId, buddyId: who.ivy }]);
    expect(await tenant.hrAsset.findUniqueOrThrow({ where: { id: laptopId }, select: { status: true, reservedUserId: true, reservedPreJoinerId: true } })).toEqual({ status: "RESERVED", reservedUserId: userId, reservedPreJoinerId: null });
    const requests = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: userId, kind: "JOINING_DETAILS" }, select: { id: true, status: true } });
    expect(requests).toEqual([{ id: expect.any(String), status: "PENDING" }]);
    expect(await tenant.employeeProfile.findUniqueOrThrow({ where: { userId }, select: { panLast4: true, parentName: true } })).toEqual({ panLast4: null, parentName: "Invented Parent" });
    // Somebody typed a PAN meanwhile: the approval does not write over it.
    await tenant.employeeProfile.update({ where: { userId }, data: { panLast4: "9999", panEnc: "kept" } });
    const asked = await run(() => getHrChangeRequestView(ADMIN(), requests[0].id));
    expect(JSON.stringify(asked)).not.toMatch(/ABCDE1234F|123456789012/);
    const { payloadHash } = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: requests[0].id }, select: { payloadHash: true } });
    // Whoever converted made the account, so somebody else decides.
    await run(() => approveHrChangeRequest(ADMIN(), requests[0].id, { payloadHash }));
    expect(await tenant.employeeProfile.findUniqueOrThrow({ where: { userId }, select: { panLast4: true, bankAccountLast4: true } })).toEqual({ panLast4: "9999", bankAccountLast4: "9012" });
    expect(await tenant.hrJoinerDetails.count({ where: { preJoinerId: id } })).toBe(0);
  });

  it("withdrawn against a conversion or a save: one end of it, and nothing left open", async () => {
    for (let round = 0; round < 2; round++) {
      const { id, token } = await joiner();
      const { id: laptopId } = await asset();
      await run(() => moves.reserveHrAsset(HR(), laptopId, { seen: 1, userId: null, preJoinerId: id }));
      const outcomes = await race(lockRow("HrPreJoiner", id), [convert(id, `withdraw-${round}`), () => preJoiners.withdrawHrPreJoiner(HR(), id, { reason: "OTHER" }), save(token)]);
      expect(won(outcomes.slice(0, 2))).toBe(1);
      lostWith(outcomes, "HR_PRE_JOINER_CHANGED", "HR_PRE_JOINER_CLOSED", "HR_JOINING_LINK");
      await quiet();
      expect(await tenant.hrJoinerLink.count({ where: { preJoinerId: id, endedAt: null } })).toBe(0);
      if (outcomes[1].ok) expect(await tenant.hrJoinerDetails.count({ where: { preJoinerId: id } })).toBe(0);
      expect((await tenant.hrAsset.findUniqueOrThrow({ where: { id: laptopId } })).status).toBe(outcomes[0].ok ? "RESERVED" : "IN_STOCK");
      expect(await settled(run(save(token)))).toMatchObject({ ok: false, error: { code: "HR_JOINING_LINK" } });
    }
  });

  it("two replicas send one reminder, and only to somebody with something left to do", async () => {
    const { id, email } = await joiner();
    out.mails.length = 0;
    await Promise.all([1, 2].map(() => run(() => runHrJoiningForOrg())));
    await run(() => runHrJoiningForOrg());
    expect(out.mails.filter((m) => m.to === email).map((m) => m.templateKey)).toEqual(["hr.joiner_reminder"]);
    // The older link goes on working beside the new one.
    expect(await tenant.hrJoinerLink.count({ where: { preJoinerId: id, endedAt: null } })).toBe(2);
  });

  it("a mail that could not leave is sent by a later run, once", async () => {
    const { id, email, token } = await joiner();
    await tenant.hrJoinerPortal.update({ where: { preJoinerId: id }, data: { remindedAt: new Date() } });
    out.ok = false;
    await run(() => portal.askHrPublicQuestion(token, { text: "Is there parking?" }));
    const question = await tenant.hrJoinerQuestion.findFirstOrThrow({ where: { preJoinerId: id }, select: { id: true } });
    await run(() => hrPortal.answerHrJoinerQuestion(HR(), question.id, { answer: "Yes, it is free." }));
    await quiet();
    expect((await tenant.hrJoinerPortal.findUniqueOrThrow({ where: { preJoinerId: id } })).mailsDue).toEqual(["ANSWER"]);
    out.ok = true;
    out.mails.length = 0;
    await tenant.hrJoinerPortal.update({ where: { preJoinerId: id }, data: { mailDueAt: new Date(Date.now() - 1000) } });
    await Promise.all([1, 2].map(() => run(() => runHrJoiningForOrg())));
    const mine = out.mails.filter((m) => m.to === email);
    expect(mine.map((m) => m.templateKey)).toEqual(["hr.joiner_answer"]);
    expect(JSON.stringify(mine)).not.toContain("free");
    expect(await tenant.hrJoinerLink.count({ where: { preJoinerId: id } })).toBe(2);
  });
});

describe("access that HR ended", () => {
  it("a reminder at the same moment brings nothing back, in either order", async () => {
    for (let round = 0; round < 2; round++) {
      const { id, email, token } = await joiner();
      out.mails.length = 0;
      const outcomes = await race(lockRow("HrPreJoiner", id), [() => hrPortal.endHrJoinerAccess(HR(), id, {}), () => runHrJoiningForOrg()]);
      expect(won(outcomes)).toBe(2);
      await quiet();
      await run(() => runHrJoiningForOrg());
      // A reminder that left first took its link with it: that one was ended too, or it was never made.
      expect(await tenant.hrJoinerPortal.findUniqueOrThrow({ where: { preJoinerId: id }, select: { accessEndedAt: true, mailDueAt: true } })).toEqual({ accessEndedAt: expect.any(Date), mailDueAt: null });
      expect(await tenant.hrJoinerLink.count({ where: { preJoinerId: id, endedAt: null } })).toBe(0);
      expect(await settled(run(save(token)))).toMatchObject({ ok: false, error: { code: "HR_JOINING_LINK" } });
      await run(() => hrPortal.sendHrJoinerLink(HR(), id, { endOthers: true }));
      await run(save(lastToken(email)));
    }
  });
});

describe("the mail log of somebody who is erased", () => {
  it("loses the mails to every address they had, and nobody else's", async () => {
    const template = "hr.joiner_link";
    const mails = [
      { id: `${RUN}-old`, to: "old@integration.test", template, metadata: { hrPersonId: `${RUN}-gone` } },
      { id: `${RUN}-now`, to: "now@integration.test", template },
      { id: `${RUN}-other`, to: "other@integration.test", template, metadata: { hrPersonId: `${RUN}-other` } },
      { id: `${RUN}-nothing`, to: "third@integration.test", template },
      { id: `${RUN}-account`, to: "now@integration.test", template: "welcome", metadata: { hrPersonId: `${RUN}-gone` } }
    ];
    for (const mail of mails) await tenant.emailLog.create({ data: { ...mail, subject: "x", status: "SENT" } });
    await tenant.$transaction((tx) => forgetHrJoinerEmailsTx(tx, [`${RUN}-gone`], ["now@integration.test"]));
    const left = await tenant.emailLog.findMany({ where: { id: { startsWith: RUN } }, select: { id: true } });
    expect(left.map((m) => m.id).sort()).toEqual([`${RUN}-account`, `${RUN}-nothing`, `${RUN}-other`]);
  });
});

describe("what somebody reads about themselves in the audit", () => {
  it("not that they have a background check or a hidden document; others with the right do, and rows without metadata stay", async () => {
    const [hidden, plain] = await Promise.all([true, false].map((hiddenFromPerson) => tenant.hrDocumentType.create({ data: { name: `Report ${hiddenFromPerson} ${RUN}`, category: "OTHER", hiddenFromPerson }, select: { id: true } })));
    const files = await Promise.all([hidden, plain].map((type, i) => tenant.hrDocument.create({ data: { id: randomUUID(), userId: who.ivy, typeId: type.id, fileName: "x.pdf", mime: "application/pdf", sizeBytes: 1, sha256: "s", status: "NOT_REQUIRED", uploadedById: who.hr, storageKey: `${RUN}-${i}`, dataKeyEnc: "e" }, select: { id: true } })));
    const check = await tenant.hrBackgroundCheck.create({ data: { userId: who.ivy, status: "CLEAR", provider: "Invented", updatedById: who.hr }, select: { id: true } });
    const rows: [string, string, string, object?][] = [
      ["hidden", "HrDocument", files[0].id],
      ["plain", "HrDocument", files[1].id, { subjectUserId: who.ivy }],
      // From before they joined: it names no user.
      ["check", "HrBackgroundCheck", check.id, { preJoinerId: "x", subjectUserId: null }],
      ["other", "HrBackgroundCheck", "somebody-else", { subjectUserId: who.ian }]
    ];
    for (const [name, entity, entityId, metadata] of rows) await tenant.auditLog.create({ data: { id: `${RUN}-a-${name}`, actorId: who.hr, action: entity === "HrDocument" ? "hr.document_viewed" : "hr.background_check_viewed", entity, entityId, ...(metadata ? { metadata } : {}) } });
    const seenBy = async (id: string) => {
      const own = await run(() => loadHrOwnAuditRefs(id));
      const found = await tenant.auditLog.findMany({ where: { AND: [{ id: { startsWith: `${RUN}-a-` } }, hrAuditWhere(ADMIN().permissions, id, own)] }, select: { id: true } });
      return found.map((r) => r.id.slice(RUN.length + 3)).sort();
    };
    expect(await seenBy(who.ivy)).toEqual(["other", "plain"]);
    expect(await seenBy(who.manager)).toEqual(["check", "hidden", "other", "plain"]);
  });
});

describe("letters", () => {
  const LETTER = { kind: "CONFIRMATION", personName: "Invented Joiner", body: "Dear {{personName}},\n\nYou are confirmed as from {{confirmedOn}}.", letterDate: "2026-12-20", skillCategory: null, contractEndsOn: null, confirmedOn: "2026-12-19", pay: null };
  const letter = (id: string) => tenant.hrLetter.findUniqueOrThrow({ where: { id }, select: { status: true, documentId: true, draftKey: true } });

  it("issued twice at once, and filed twice at once: one version, one document", async () => {
    const draft = await run(() => letters.createHrLetter(HR(), "people", who.ivy, LETTER));
    const outcomes = await race(lockRow("User", who.ivy), [1, 2].map(() => () => letters.issueHrLetter(HR(), draft.id, { seen: draft.seen })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_LETTER_STATE", "HR_JOINING_CHANGED");
    await Promise.all([1, 2].map(() => run(() => fileHrLetter(draft.id))));
    await quiet();
    const issued = await letter(draft.id);
    expect(issued).toMatchObject({ status: "ISSUED", draftKey: null, documentId: expect.any(String) });
    const type = await tenant.hrDocumentType.findFirstOrThrow({ where: { code: "ISSUED_CONFIRMATION" }, select: { id: true } });
    expect(await tenant.hrDocument.findMany({ where: { userId: who.ivy, typeId: type.id }, select: { id: true } })).toEqual([{ id: issued.documentId }]);

    // Revised twice at once: one draft. Issued: the first version is replaced, and so is its document.
    const now = await run(() => letters.getHrLetter(HR(), draft.id));
    const revised = await race(lockRow("User", who.ivy), [1, 2].map(() => () => letters.reviseHrLetter(HR(), draft.id, { seen: now.seen })));
    expect(won(revised)).toBe(1);
    lostWith(revised, "HR_LETTER_STATE", "HR_JOINING_CHANGED");
    const next = await tenant.hrLetter.findFirstOrThrow({ where: { code: draft.code, version: 2 }, select: { id: true, seen: true } });
    await run(() => letters.issueHrLetter(HR(), next.id, { seen: next.seen }));
    await run(() => fileHrLetter(next.id));
    await quiet();
    expect((await letter(draft.id)).status).toBe("REPLACED");
    expect(await tenant.hrDocument.count({ where: { userId: who.ivy, typeId: type.id, isCurrent: true } })).toBe(1);
  });

  it("a letter of a joiner, issued during the conversion, is the employee's", async () => {
    const { id } = await joiner();
    const draft = await run(() => letters.createHrLetter(HR(), "joiners", id, { ...LETTER, kind: "APPOINTMENT", body: "Dear {{personName}},\n\nWelcome as {{designation}} from {{joiningDate}}.", confirmedOn: null }));
    const outcomes = await race(lockRow("HrPreJoiner", id), [() => letters.issueHrLetter(HR(), draft.id, { seen: draft.seen }), convert(id, "letter")]);
    expect(outcomes[1].ok).toBe(true);
    lostWith(outcomes, "HR_JOINING_CHANGED", "HR_LETTER_STATE");
    await quiet();
    await run(() => runHrJoiningForOrg());
    const userId = await userOf(id);
    const row = await tenant.hrLetter.findUniqueOrThrow({ where: { id: draft.id }, select: { userId: true, status: true, documentId: true } });
    expect([row.userId, row.status]).toEqual([userId, outcomes[0].ok ? "ISSUED" : "DRAFT"]);
    if (row.documentId) expect((await tenant.hrDocument.findUniqueOrThrow({ where: { id: row.documentId } })).userId).toBe(userId);
  });
});
