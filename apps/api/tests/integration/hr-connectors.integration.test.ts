/**
 * Outside services for hiring (part F item 7) against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only,
 * and only the test service, which asks nobody anything. What only a real database can prove: a call is made once however many run at once,
 * a message is taken once, a check needs the consent and the right, a job that closes and a person who is erased take their items along.
 */
import { randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, HR_DEFAULT_OFFER_LETTER, type HrServiceKind, type HrServicePanel } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { JOB } from "../helpers/hr-hiring-jobs.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ on: true }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const ON = { core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: true, hiring: true, connectors: true };
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...(await importOriginal<object>()), isHrmsModuleOn: async () => gate.on, assertHrmsModuleEnabled: async () => status(), getHrmsStatus: async () => status(), getHrmsStatusCached: async () => status() };
});
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getPlanningEntitlements: async () => ({ maxOpenJobs: 1000 }) }));
const scan = vi.hoisted(() => ({ fail: null as unknown }));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => { if (scan.fail) throw scan.fail; } }));
vi.mock("../../src/services/storage-quota.service.js", async (importOriginal) => {
  const held = async () => ({ settle: async () => undefined, release: async () => undefined });
  return { ...(await importOriginal<object>()), holdStorage: held, holdWorkspaceStorage: held, recordWorkspaceStorage: async () => undefined };
});
/** The dev box sends REAL email: nothing here may reach a mailer. */
const out = vi.hoisted(() => ({ mailOk: true, mails: [] as Array<{ templateKey: string; vars?: Record<string, string>; to?: string }>, notices: [] as Array<{ userId: string; title: string; body: string }> }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchTransactional: async (m: { templateKey: string; vars?: Record<string, string>; to?: string }) => {
    out.mails.push(m);
    return { ok: out.mailOk, status: out.mailOk ? "SENT" : "FAILED" };
  },
  dispatchNotification: async (n: (typeof out.notices)[number]) => { out.notices.push(n); },
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), sendMail: async () => ({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Invented" }));
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));
/** What happens between the first look at an item and the lock. */
const prismaTransaction = vi.hoisted(() => ({ current: null as (() => Promise<void>) | null }));
vi.mock("../../src/services/hr-organisation/org-shared.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-organisation/org-shared.js")>();
  const hrOrgTransaction = async (...args: Parameters<typeof real.hrOrgTransaction>) => {
    const first = prismaTransaction.current;
    prismaTransaction.current = null;
    await first?.();
    return real.hrOrgTransaction(...args);
  };
  return { ...real, hrOrgTransaction };
});
/** Every call that reached a service, and what the next ones answer. */
const wire = vi.hoisted(() => ({ calls: [] as Array<{ action: string; onceKey: string; payload: unknown; externalId: string | null; sentKey?: string }>, fail: [] as unknown[], repeatSafe: true, cancelsByKey: true, test: true, state: null as unknown, receipt: null as unknown, during: null as (() => Promise<unknown>) | null }));
vi.mock("../../src/services/hr-connectors/test-provider.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-connectors/test-provider.js")>();
  return {
    ...real,
    hrTestProvider: (kind: HrServiceKind) => {
      const provider = real.hrTestProvider(kind);
      return {
        ...provider,
        repeatSafe: wire.repeatSafe,
        cancelsByKey: wire.cancelsByKey,
        test: wire.test,
        state: async (...[values, id]: Parameters<typeof provider.state>) => (wire.state ?? (await provider.state(values, id))) as Awaited<ReturnType<typeof provider.state>>,
        send: async (...[values, call]: Parameters<typeof provider.send>) => {
          wire.calls.push(call);
          const during = wire.during;
          wire.during = null;
          if (during) await during();
          const failure = wire.fail.shift();
          if (failure) throw failure;
          return (wire.receipt ?? (await provider.send(values, call))) as Awaited<ReturnType<typeof provider.send>>;
        }
      };
    }
  };
});

const { env } = await import("../../src/config/env.js");
const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const jobs = await import("../../src/services/hr-hiring/jobs.service.js");
const additions = await import("../../src/services/hr-hiring/additions.js");
const candidates = await import("../../src/services/hr-hiring/candidates.service.js");
const interviewSettings = await import("../../src/services/hr-interviews/settings.js");
const offers = await import("../../src/services/hr-offers/offers.service.js");
const sending = await import("../../src/services/hr-offers/sending.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { hrChecklistToday } = await import("../../src/services/hr-checklists/run-views.js");
const connections = await import("../../src/services/hr-connectors/connections.js");
const requests = await import("../../src/services/hr-connectors/requests.js");
const { takeHrServiceMessage } = await import("../../src/services/hr-connectors/incoming.js");
const { runHrServiceTasks } = await import("../../src/services/hr-connectors/outbox.js");
const { fileSignedHrLetters, sweepHrServiceFiles } = await import("../../src/services/hr-connectors/files.js");
const { sendHrFirstContacts } = await import("../../src/services/hr-connectors/first-contact.js");
const applications = await import("../../src/services/hr-hiring/applications.service.js");
const hiringSettings = await import("../../src/services/hr-hiring/settings.js");
const answers = await import("../../src/services/hr-offers/answers.js");
const { fileHrOfferLetter } = await import("../../src/services/hr-offers/filing.js");
const { HR_DEFAULT_PRIVACY_NOTICE } = await import("@timesheet/shared");
const worker = await import("../../src/workers/hr-services.worker.js");
const { AppError } = await import("../../src/middleware/error.js");
const { HrServiceFailure, signHrServiceMessage } = await import("../../src/services/hr-connectors/provider.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
const DEPARTMENT = `dep-services-${RUN}`;
const DAY = 86_400_000;
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<</Type/Catalog>>\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
let tenant: PrismaClient;
let dir = "";
const who = { hr: "", rec: "", manager: "", stranger: "", setup: "" };
const run = async <T>(fn: () => Promise<T>) => {
  const answer = await runInTenant(tenant, fn, ORG, "hr-connectors-integration");
  await runInTenant(tenant, () => Promise.all(later.list.splice(0)), ORG, "hr-connectors-integration");
  return answer;
};
const HR = () => ({ id: who.hr, role: "SUPER_ADMIN", permissions: ["hr:view", "hr:manage", "hr:hiring", "hr:config", "hr:documents:sensitive"], ip: "127.0.0.1" });
const REC = () => ({ id: who.rec, role: "RECRUITER", permissions: ["hr:hiring", "hr:view"], ip: "127.0.0.1" });
const nobody = () => ({ id: who.stranger, role: "ADMIN", permissions: [], ip: "127.0.0.1" });
const code = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code ?? String((e as { statusCode?: number }).statusCode ?? "error"));
const day = (ahead: number) => new Date(Date.parse(hrChecklistToday()) + ahead * DAY).toISOString().slice(0, 10);

async function openJob() {
  const id = randomUUID();
  await tenant.hrRequisition.create({
    data: { id, code: `T-${id.slice(0, 12)}`, title: "Invented engineer", departmentId: DEPARTMENT, openings: 1, employmentType: "FULL_TIME", reason: "NEW", hireBy: new Date("2099-02-15"), experienceMin: 0, skills: ["Testing"], justification: "Invented", description: "", hiringManagerId: who.manager, requestedById: who.manager, status: "APPROVED" }
  });
  const job = await run(() => jobs.createHrJob(HR(), { requisitionId: id, job: { ...JOB, recruiterId: who.rec } }));
  return run(() => jobs.openHrJob(HR(), job.id));
}
let people = 0;
const PERSON = { name: "Invented Person", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", expectedPay: "", sourceId: null, personInformed: true };
const add = (jobId: string) => run(() => additions.addHrCandidate(HR(), { jobId, ...PERSON, email: `service-${++people}-${RUN}@integration.test` }, null));
const connect = async (kind: HrServiceKind, answer: string, more: { key?: string; sameAccount?: boolean } = {}) => {
  const { key = "invented-key-123", ...account } = { sameAccount: true, ...more };
  const version = (await tenant.hrServiceConnection.findUnique({ where: { id: kind } }))?.version ?? 0;
  return run(() => connections.connectHrService(HR(), kind, { version, provider: "TEST", values: { key, answer, address: "" }, ...account }));
};
const CONSENT = { checks: ["IDENTITY", "EDUCATION"], agreed: true, consentHow: "FORM", consentOn: day(-1) };
const CHECK_BY_HAND = { by: "HAND", title: "Invented Checks Ltd", openedOn: day(0), ...CONSENT };
const only = (panel: HrServicePanel) => panel.items[0]!;
const upload = () => ({ buffer: Buffer.from(PDF), originalName: "report.pdf" });

const TABLES = ["hrServiceFile", "hrServiceEvent", "hrServiceTask", "hrServiceRequest", "hrServiceConnection", "hrOfferEvent", "hrOfferVersion", "hrOffer", "hrApplicationEvent", "hrCandidateFile", "hrApplication", "hrCandidate", "hrJob", "hrRequisition", "hrInterviewOfferSettings", "hrHiringSettings"] as const;
async function clear() {
  for (const table of TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-services-it-"));
  setHrDocumentsDirForTests(dir);
  Object.assign(env as object, { HR_TEST_CONNECTIONS: ["hr-connectors-integration"] });
  await clear();
  for (const [key, name] of [["hr", "HR"], ["rec", "RECRUITER"], ["manager", "EMPLOYEE"], ["stranger", "ADMIN"], ["setup", "HR_ADMIN"]] as const) {
    const role = await tenant.role.findUniqueOrThrow({ where: { name }, select: { id: true } });
    who[key] = (await tenant.user.create({ data: { name: `Services ${key} Test`, email: `hr-service-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id }, select: { id: true } })).id;
  }
  await tenant.hrDepartment.create({ data: { id: DEPARTMENT, name: `Services dept ${RUN}`, code: `S${RUN}`.slice(0, 20).toUpperCase(), createdById: who.hr } });
  await run(() => interviewSettings.saveHrInterviewOfferSettings(HR(), { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, offerApproval: false }));
});
beforeEach(() => {
  gate.on = true;
  scan.fail = null;
  Object.assign(out, { mailOk: true, mails: [], notices: [] });
  Object.assign(wire, { calls: [], fail: [], repeatSafe: true, cancelsByKey: true, test: true, state: null, receipt: null, during: null });
});
afterAll(async () => {
  setHrDocumentsDirForTests(null);
  if (dir) await fsp.rm(dir, { recursive: true, force: true });
  if (!tenant) return;
  await clear();
  await tenant.hrDepartment.deleteMany({ where: { id: DEPARTMENT } });
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: Object.values(who) } }, { action: { startsWith: "hr." } }] } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await tenant.$disconnect();
});

describe("the keys of a service", () => {
  it("are stored encrypted, never answered, kept when left empty, and gone with the connection", async () => {
    const saved = await connect("JOB_BOARD", "LATER");
    expect(saved.webhookSecret).toMatch(/^[\w-]{43}$/);
    const stored = await tenant.hrServiceConnection.findUniqueOrThrow({ where: { id: "JOB_BOARD" }, omit: { secretsEnc: false, webhookSecretEnc: false } });
    expect(JSON.stringify(stored)).not.toMatch(/invented-key-123/);
    expect(JSON.stringify(stored)).not.toContain(saved.webhookSecret);
    const board = saved.setup.kinds[0]!.connection!;
    expect(board).toMatchObject({ test: true, testCode: "OK", secretsSet: ["key"], values: { answer: "LATER", address: "" } });
    expect(JSON.stringify(saved.setup)).not.toContain("invented-key-123");
    const changed = await run(() => connections.connectHrService(HR(), "JOB_BOARD", { version: board.version, provider: "TEST", values: { key: "", answer: "GOOD", address: "" } }));
    expect(changed.webhookSecret).toBeNull();
    expect(changed.setup.kinds[0]!.connection).toMatchObject({ testCode: "OK", secretsSet: ["key"] });
    expect(await code(run(() => connections.disconnectHrService(HR(), "JOB_BOARD", { version: board.version })))).toBe("HR_SERVICE_CHANGED");
    await run(async () => connections.disconnectHrService(HR(), "JOB_BOARD", { version: changed.setup.kinds[0]!.connection!.version }));
    expect(await tenant.hrServiceConnection.count({ where: { id: "JOB_BOARD" } })).toBe(0);
    const audit = JSON.stringify(await tenant.auditLog.findMany({ where: { action: { startsWith: "hr.service_" } } }));
    expect(audit).not.toMatch(/invented-key-123/);
  });
});

describe("a posting", () => {
  it("by hand: recorded once per board, seen by who may see the job, taken down by a person", async () => {
    const job = await openJob();
    const body = { by: "HAND", title: "Campus board", url: "https://campus.example.com/1", openedOn: day(0) };
    const panel = await run(() => requests.startHrService(REC(), "JOB_BOARD", job.id, body));
    expect(only(panel)).toMatchObject({ byHand: true, status: "OPEN", url: body.url, can: { close: true, refresh: false } });
    expect(panel.posting!.text).toContain("Backend engineer");
    expect(await code(run(() => requests.startHrService(REC(), "JOB_BOARD", job.id, body)))).toBe("HR_SERVICE_STATE");
    expect(await code(run(() => requests.getHrServicePanel(nobody(), "JOB_BOARD", job.id)))).toBe("HR_JOB_NOT_FOUND");
    expect(await code(run(() => requests.stepHrService(nobody(), "JOB_BOARD", only(panel).id, "close", { version: only(panel).version })))).toBe("HR_SERVICE_NOT_FOUND");
    const done = await run(() => requests.stepHrService(REC(), "JOB_BOARD", only(panel).id, "close", { version: only(panel).version }));
    expect(only(done)).toMatchObject({ status: "DONE" });
    expect(await code(run(() => requests.stepHrService(REC(), "JOB_BOARD", only(panel).id, "close", { version: only(panel).version })))).toBe("HR_SERVICE_CHANGED");
    expect(wire.calls).toEqual([]);
  });

  it("through the service: sent once however many run at once, applications come in once, and closing the job takes it down", async () => {
    await connect("JOB_BOARD", "GOOD");
    const job = await openJob();
    const both = await Promise.all([1, 2].map(() => code(run(() => requests.startHrService(REC(), "JOB_BOARD", job.id, { by: "SERVICE" })))));
    expect(both.sort()).toEqual(["HR_SERVICE_STATE", "allowed"]);
    await Promise.all([1, 2, 3].map(() => run(() => runHrServiceTasks())));
    expect(wire.calls.map((c) => c.action)).toEqual(["PUBLISH"]);
    expect(JSON.stringify(wire.calls)).not.toMatch(/justification|budget|recruiter/i);
    const item = only(await run(() => requests.getHrServicePanel(REC(), "JOB_BOARD", job.id)));
    expect(item).toMatchObject({ status: "OPEN", byHand: false, outdated: false });
    for (let turn = 0; turn < 2; turn++) {
      const { version } = await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id: item.id } });
      await run(() => requests.stepHrService(REC(), "JOB_BOARD", item.id, "refresh", { version }));
      await tenant.hrServiceTask.updateMany({ data: { onceKey: randomUUID() }, where: { requestId: item.id, action: "FETCH", status: "DONE" } }).catch(() => undefined);
    }
    const applications = await tenant.hrApplication.findMany({ where: { jobId: job.id } });
    expect(applications.map((a) => a.source)).toEqual(["JOB_BOARD"]);
    expect(out.mails).toEqual([]);
    await run(() => jobs.closeHrJob(HR(), job.id, { reason: "CANCELLED" }));
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => c.action)).toEqual(["PUBLISH", "CLOSE"]);
    expect(only(await run(() => requests.getHrServicePanel(REC(), "JOB_BOARD", job.id)))).toMatchObject({ status: "DONE" });
  });

  it("a lost answer: tried again with the same key where the service recognises it, and left to a person where it does not", async () => {
    await connect("JOB_BOARD", "LATER");
    const lost = () => new HrServiceFailure("NO_ANSWER", "MAYBE", true);
    const first = await openJob();
    wire.fail = [lost()];
    await run(() => requests.startHrService(REC(), "JOB_BOARD", first.id, { by: "SERVICE" }));
    await tenant.hrServiceTask.updateMany({ where: { status: "WAITING" }, data: { runAfter: new Date(0) } });
    await run(() => runHrServiceTasks());
    expect(wire.calls).toHaveLength(2);
    expect(wire.calls[0]!.onceKey).toBe(wire.calls[1]!.onceKey);

    Object.assign(wire, { calls: [], fail: [lost()], repeatSafe: false });
    const second = await openJob();
    const item = only(await run(() => requests.startHrService(REC(), "JOB_BOARD", second.id, { by: "SERVICE" })));
    expect(item).toMatchObject({ status: "FAILED", error: "UNCLEAR", can: { again: true } });
    await tenant.hrServiceTask.updateMany({ data: { runAfter: new Date(0) } });
    await run(() => runHrServiceTasks());
    expect(wire.calls).toHaveLength(1);
    expect(out.notices.map((n) => n.title)).toEqual([expect.stringContaining("could not be reached")]);
  });

  it("a runner that died while it was at it counts as a lost answer", async () => {
    wire.repeatSafe = false;
    const job = await openJob();
    wire.fail = [new HrServiceFailure("BUSY", "NO", true)];
    const item = only(await run(() => requests.startHrService(REC(), "JOB_BOARD", job.id, { by: "SERVICE" })));
    expect(item.status).toBe("WAITING");
    await tenant.hrServiceTask.updateMany({ where: { requestId: item.id }, data: { status: "RUNNING", lockedUntil: new Date(0) } });
    await run(() => runHrServiceTasks());
    expect(wire.calls).toHaveLength(1);
    expect(await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ status: "FAILED", errorCode: "UNCLEAR" });
  });
});

describe("a background check", () => {
  it("needs the consent, on a day that has come, and the right to sensitive documents", async () => {
    const job = await openJob();
    const { id } = await add(job.id);
    expect(await code(run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", id, { ...CHECK_BY_HAND, agreed: false })))).toBe("error");
    expect(await code(run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", id, { ...CHECK_BY_HAND, consentOn: day(1) })))).toBe("HR_SERVICE_INVALID");
    expect(await code(run(() => requests.startHrService(REC(), "BACKGROUND_CHECK", id, CHECK_BY_HAND)))).toBe("403");
    expect(await code(run(() => requests.getHrServicePanel(REC(), "BACKGROUND_CHECK", id)))).toBe("403");
    expect(await code(run(() => requests.getHrServicePanel(nobody(), "BACKGROUND_CHECK", id)))).toBe("HR_APPLICATION_NOT_FOUND");
    expect(await tenant.hrServiceRequest.count({ where: { applicationId: id } })).toBe(0);
  });

  it("by hand: the result, a sealed note and a sealed report, and an opened report is on record", async () => {
    const job = await openJob();
    const { id } = await add(job.id);
    const started = only(await run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", id, CHECK_BY_HAND)));
    expect(started).toMatchObject({ status: "OPEN", consent: { on: day(-1), how: "FORM", by: { id: who.hr } }, checks: ["IDENTITY", "EDUCATION"] });
    const finished = only(await run(() => requests.finishHrCheck(HR(), started.id, { version: started.version, result: "CONCERN", note: "One date differs." })));
    expect(finished).toMatchObject({ status: "DONE", result: "CONCERN", note: "One date differs." });
    const withFile = only(await run(() => requests.uploadHrServiceFile(HR(), "BACKGROUND_CHECK", started.id, { version: String(finished.version) }, upload())));
    expect(withFile.file!.name).toBe("report.pdf");
    const raw = await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id: started.id }, omit: { noteEnc: false } });
    expect(raw.noteEnc).not.toContain("date");
    const opened = await run(() => requests.openHrServiceFile(HR(), "BACKGROUND_CHECK", started.id));
    expect(opened.bytes.equals(PDF)).toBe(true);
    expect(await code(run(() => requests.openHrServiceFile(REC(), "BACKGROUND_CHECK", started.id)))).toBe("HR_SERVICE_NOT_FOUND");
    expect(await tenant.auditLog.count({ where: { action: "hr.service_file_opened", entityId: started.id } })).toBe(1);
  });

  it("through the service: only name, email and the checks leave; the result and the report come back; the notice names nobody", async () => {
    await connect("BACKGROUND_CHECK", "GOOD");
    const job = await openJob();
    const { id } = await add(job.id);
    const started = only(await run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", id, { by: "SERVICE", ...CONSENT })));
    const [call] = wire.calls;
    expect(call!.payload).toEqual({ kind: "BACKGROUND_CHECK", person: { name: "Invented Person", email: expect.stringContaining("@integration.test") }, checks: ["IDENTITY", "EDUCATION"] });
    const { version } = await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id: started.id } });
    await run(() => requests.stepHrService(HR(), "BACKGROUND_CHECK", started.id, "refresh", { version }));
    const done = only(await run(() => requests.getHrServicePanel(HR(), "BACKGROUND_CHECK", id)));
    expect(done).toMatchObject({ status: "DONE", result: "CLEAR", file: { name: "test-report.pdf" } });
    expect(out.notices).toHaveLength(1);
    expect(JSON.stringify(out.notices)).not.toMatch(/Invented Person|No concerns|CLEAR/);
  });

  it("goes with the person: unreadable, the service is asked to delete, the bytes follow; before that it is in their file", async () => {
    await connect("BACKGROUND_CHECK", "GOOD");
    const job = await openJob();
    const { id, candidateId } = await add(job.id);
    await run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", id, { by: "SERVICE", ...CONSENT }));
    const row = await tenant.hrServiceRequest.findFirstOrThrow({ where: { applicationId: id } });
    await run(() => requests.stepHrService(HR(), "BACKGROUND_CHECK", row.id, "refresh", { version: row.version }));
    const [all, partly] = [await run(() => candidates.exportHrCandidate(HR(), candidateId)), await run(() => candidates.exportHrCandidate(REC(), candidateId))];
    expect(JSON.stringify(all)).toContain('"result":"CLEAR"');
    expect(JSON.stringify(partly)).not.toContain('"result"');
    expect(JSON.stringify(partly)).toContain("checksLeftOut");
    wire.calls = [];
    await run(() => candidates.eraseHrCandidate(HR(), candidateId));
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => [c.action, c.payload])).toEqual([["CANCEL", null]]);
    const after = await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id: row.id }, omit: { noteEnc: false } });
    expect(after).toMatchObject({ title: "Erased", result: null, consentOn: null, externalId: null, noteEnc: null, openKey: null });
    const file = await tenant.hrServiceFile.findFirstOrThrow({ where: { requestId: row.id }, omit: { nameEnc: false, dataKeyEnc: false, storageKey: false, sha256: false } });
    expect(file).toMatchObject({ nameEnc: null, dataKeyEnc: null, sha256: null });
    expect(file.storageKey).not.toBeNull();
    expect(await run(() => sweepHrServiceFiles())).toBeGreaterThan(0);
    expect((await tenant.hrServiceFile.findUniqueOrThrow({ where: { id: file.id }, omit: { storageKey: false } })).storageKey).toBeNull();
  });
});

describe("a signature", () => {
  const seen = async (id: string) => ({ seen: (await tenant.hrOffer.findUniqueOrThrow({ where: { id } })).seen });
  async function sentOffer() {
    const job = await openJob();
    const { id: applicationId } = await add(job.id);
    const terms = {
      letterName: "Invented Person", designation: "Backend engineer", gradeId: null, joiningDate: day(30), siteId: null, managerId: who.manager, employmentType: "FULL_TIME", contractEndsOn: null, expiresOn: day(7),
      pay: { currency: "INR", lines: [{ label: "Basic", amount: 1_200_000, basic: true }] }, letter: HR_DEFAULT_OFFER_LETTER
    };
    const { id } = await run(() => offers.createHrOffer(HR(), applicationId, terms));
    await run(async () => offers.submitHrOffer(HR(), id, await seen(id)));
    expect((await run(() => requests.getHrServicePanel(HR(), "E_SIGNATURE", id))).can.start).toBe(false);
    await run(async () => sending.sendHrOffer(HR(), id, await seen(id)));
    return id;
  }

  it("sends the letter of this version, brings the signed one back, and leaves the answer to a person", async () => {
    await connect("E_SIGNATURE", "GOOD");
    const id = await sentOffer();
    const item = only(await run(() => requests.startHrService(HR(), "E_SIGNATURE", id, { by: "SERVICE" })));
    const payload = wire.calls[0]!.payload as { kind: string; letter: { bytes: Buffer } };
    expect([payload.kind, payload.letter.bytes.subarray(0, 5).toString()]).toEqual(["E_SIGNATURE", "%PDF-"]);
    const { version } = await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id: item.id } });
    await run(() => requests.stepHrService(HR(), "E_SIGNATURE", item.id, "refresh", { version }));
    expect(only(await run(() => requests.getHrServicePanel(HR(), "E_SIGNATURE", id)))).toMatchObject({ status: "DONE", file: { name: "test-signed-letter.pdf" } });
    expect((await tenant.hrOffer.findUniqueOrThrow({ where: { id } })).status).toBe("SENT");
  });

  it("is stopped when the offer is taken back; by hand, the signed letter ends it", async () => {
    await connect("E_SIGNATURE", "LATER");
    const first = await sentOffer();
    await run(() => requests.startHrService(HR(), "E_SIGNATURE", first, { by: "SERVICE" }));
    await run(async () => sending.withdrawHrOffer(HR(), first, { ...(await seen(first)), note: "", emailCandidate: false }));
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => c.action)).toEqual(["SEND", "CANCEL"]);
    expect(await tenant.hrServiceRequest.findFirstOrThrow({ where: { offerId: first } })).toMatchObject({ status: "CANCELLED" });

    const second = await sentOffer();
    const item = only(await run(() => requests.startHrService(HR(), "E_SIGNATURE", second, { by: "HAND", title: "On paper", openedOn: day(0) })));
    const signed = only(await run(() => requests.uploadHrServiceFile(HR(), "E_SIGNATURE", item.id, { version: String(item.version) }, upload())));
    expect(signed).toMatchObject({ status: "DONE", file: { name: "report.pdf" } });
  });

  it("only the signed letter of the version they accepted is filed with the person, and never one of the test connection", async () => {
    const signedByHand = async (offerId: string) => {
      const item = only(await run(() => requests.startHrService(HR(), "E_SIGNATURE", offerId, { by: "HAND", title: "On paper", openedOn: day(0) })));
      await run(() => requests.uploadHrServiceFile(HR(), "E_SIGNATURE", item.id, { version: String(item.version) }, upload()));
      return item.id;
    };
    const filedOf = async (requestId: string) => (await tenant.hrServiceFile.findFirstOrThrow({ where: { requestId } })).filedDocumentId;
    const id = await sentOffer();
    const first = await signedByHand(id);
    await run(async () => offers.reviseHrOffer(HR(), id, await seen(id)));
    await run(async () => offers.submitHrOffer(HR(), id, await seen(id)));
    await run(async () => sending.sendHrOffer(HR(), id, await seen(id)));
    await run(async () => answers.recordHrOfferAnswer(HR(), id, { ...(await seen(id)), answer: "ACCEPTED", declineReason: null, how: "On paper" }));
    await run(() => fileHrOfferLetter(id));
    expect((await tenant.hrOffer.findUniqueOrThrow({ where: { id } })).letterFiledAt).not.toBeNull();
    expect(await run(() => fileSignedHrLetters())).toBe(0);
    expect(await filedOf(first)).toBeNull();
    const second = await signedByHand(id);
    await tenant.hrServiceRequest.update({ where: { id: second }, data: { provider: "TEST" } });
    expect(await run(() => fileSignedHrLetters())).toBe(0);
    await tenant.hrServiceRequest.update({ where: { id: second }, data: { provider: "MANUAL" } });
    // Somebody who holds the pre-joiner and then wants the offer, as filing the accepted letter does, is not in the way of it.
    const { preJoinerId } = await tenant.hrOffer.findUniqueOrThrow({ where: { id } });
    let filing: Promise<number> | undefined;
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrPreJoiner\` WHERE id = ${preJoinerId} FOR UPDATE`;
      filing = run(() => fileSignedHrLetters());
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await tx.$queryRaw`SELECT id FROM \`HrOffer\` WHERE id = ${id} FOR UPDATE NOWAIT`;
    }, { timeout: 15_000 });
    expect(await filing).toBe(1);
    expect(await filedOf(second)).not.toBeNull();
    expect(await filedOf(first)).toBeNull();
  });

  it("signed without a file says so and can be uploaded; a scanner that is down is tried again, a refused file is not", async () => {
    await connect("E_SIGNATURE", "GOOD");
    const start = async () => only(await run(async () => requests.startHrService(HR(), "E_SIGNATURE", await sentOffer(), { by: "SERVICE" }))).id;
    const refresh = async (id: string) => {
      const { version } = await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id } });
      return only(await run(() => requests.stepHrService(HR(), "E_SIGNATURE", id, "refresh", { version })));
    };
    wire.state = { status: "DONE" };
    expect(await refresh(await start())).toMatchObject({ status: "DONE", file: null, error: "FILE_MISSING", can: { upload: true } });
    wire.state = null;
    const second = await start();
    scan.fail = new AppError(503, "The scanner is down.");
    expect(await refresh(second)).toMatchObject({ status: "OPEN", file: null });
    scan.fail = null;
    await tenant.hrServiceTask.updateMany({ where: { requestId: second, status: "WAITING" }, data: { runAfter: new Date(0) } });
    await run(() => runHrServiceTasks({ requestId: second }));
    expect(await tenant.hrServiceRequest.findUniqueOrThrow({ where: { id: second } })).toMatchObject({ status: "DONE", errorCode: null });
    wire.state = { status: "DONE", file: { bytes: Buffer.from("MZ"), fileName: "letter.exe" } };
    expect(await refresh(await start())).toMatchObject({ status: "DONE", file: null, error: "FILE_REFUSED", can: { upload: true } });
  });
});

const lostAnswer = () => new HrServiceFailure("NO_ANSWER", "MAYBE", true);
const dueNow = (requestId: string) => tenant.hrServiceTask.updateMany({ where: { requestId, status: "WAITING" }, data: { runAfter: new Date(0) } });
const rowOf = (id: string) => tenant.hrServiceRequest.findUniqueOrThrow({ where: { id }, omit: { noteEnc: false } });
const takeBackOf = (requestId: string) => tenant.hrServiceTask.findFirstOrThrow({ where: { requestId, action: { in: ["CANCEL", "CLOSE"] } }, orderBy: { createdAt: "desc" } });
const settings = () => run(() => connections.getHrServiceSetup(HR()));
const step = async (kind: HrServiceKind, id: string, which: Parameters<typeof requests.stepHrService>[3]) => only(await run(async () => requests.stepHrService(HR(), kind, id, which, { version: (await rowOf(id)).version })));
async function startedCheck(answer = "LATER") {
  await connect("BACKGROUND_CHECK", answer);
  const job = await openJob();
  const application = await add(job.id);
  const item = only(await run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", application.id, { by: "SERVICE", ...CONSENT })));
  return { job, application, id: item.id };
}
async function startedPosting() {
  await connect("JOB_BOARD", "LATER");
  const job = await openJob();
  const item = only(await run(() => requests.startHrService(HR(), "JOB_BOARD", job.id, { by: "SERVICE" })));
  return { job, id: item.id };
}

describe("taking back what may have arrived", () => {
  beforeEach(async () => { await tenant.hrServiceEvent.deleteMany({ where: { deliveryKey: { startsWith: "left:" } } }); await tenant.hrServiceTask.deleteMany({}); });

  it("after a lost answer the service cancels by the key of the first call", async () => {
    Object.assign(wire, { fail: [lostAnswer()], repeatSafe: false });
    const { id } = await startedCheck();
    expect(await rowOf(id)).toMatchObject({ status: "FAILED", errorCode: "UNCLEAR", externalId: null, maybeSent: true });
    expect(await step("BACKGROUND_CHECK", id, "cancel")).toMatchObject({ status: "CANCELLED" });
    expect(wire.calls.map((c) => [c.action, c.externalId, c.sentKey])).toEqual([["REQUEST", null, undefined], ["CANCEL", null, `${id}:REQUEST`]]);
    expect(await rowOf(id)).toMatchObject({ maybeSent: false });
    expect((await settings()).left).toEqual([]);
  });

  it.each(["erase", "withdraw"])("Try again after a lost answer may leave two there: %s asks for both", async (end) => {
    Object.assign(wire, { fail: [lostAnswer()], repeatSafe: false });
    const { application, id } = await startedCheck();
    expect(await step("BACKGROUND_CHECK", id, "again")).toMatchObject({ status: "OPEN" });
    const { externalId, maybeSent } = await rowOf(id);
    expect([externalId, maybeSent]).toEqual([expect.stringMatching(/^TEST-/), true]);
    expect(wire.calls.map((c) => c.onceKey)).toEqual([`${id}:REQUEST`, `${id}:REQUEST`]);
    wire.calls = [];
    if (end === "erase") await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    else await step("BACKGROUND_CHECK", id, "withdrawn");
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => [c.action, c.externalId, c.sentKey])).toEqual([["CANCEL", externalId, undefined], ["CANCEL", null, `${id}:REQUEST`]]);
    expect(wire.calls[0]!.onceKey).not.toBe(wire.calls[1]!.onceKey);
    expect(await rowOf(id)).toMatchObject({ externalId: null, maybeSent: false });
    expect((await settings()).left).toEqual([]);
  });

  it("the same at a service that can't find it by key: the known one is cancelled, the other one stays on the list", async () => {
    Object.assign(wire, { fail: [lostAnswer()], repeatSafe: false, cancelsByKey: false });
    const { application, id } = await startedCheck();
    await step("BACKGROUND_CHECK", id, "again");
    const { externalId } = await rowOf(id);
    Object.assign(wire, { calls: [], fail: [lostAnswer()] });
    await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    await run(() => runHrServiceTasks());
    expect((await settings()).left).toMatchObject([{ state: "TRYING", reference: externalId, maybeAnother: true }]);
    await dueNow(id);
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => c.externalId)).toEqual([externalId, externalId]);
    expect(await rowOf(id)).toMatchObject({ externalId: null, maybeSent: true });
    expect((await settings()).left).toMatchObject([{ state: "LEFT", code: "NOT_KNOWN", reference: null, ourReference: `${id}:REQUEST`, maybeAnother: false }]);
    expect(out.notices.map((n) => n.userId)).toContain(who.setup);
  });

  it("a posting sent twice comes down, and the unknown one stays on the list; a change of it settles nothing", async () => {
    Object.assign(wire, { fail: [lostAnswer()], repeatSafe: false, cancelsByKey: false });
    const { id } = await startedPosting();
    await step("JOB_BOARD", id, "again");
    await tenant.hrServiceTask.create({ data: { requestId: id, kind: "JOB_BOARD", action: "UPDATE", onceKey: randomUUID(), runAfter: new Date(0) } });
    await run(() => runHrServiceTasks());
    expect(await rowOf(id)).toMatchObject({ status: "OPEN", maybeSent: true });
    expect(await step("JOB_BOARD", id, "close")).toMatchObject({ status: "DONE" });
    expect((await settings()).left).toMatchObject([{ kind: "JOB_BOARD", code: "NOT_KNOWN", reference: null }]);
  });

  it("a service that knows the key did it once, so nothing is unclear after Try again", async () => {
    const { id } = await startedCheck();
    await tenant.hrServiceRequest.update({ where: { id }, data: { status: "FAILED", externalId: null, maybeSent: true } });
    expect(await step("BACKGROUND_CHECK", id, "again")).toMatchObject({ status: "OPEN" });
    expect(await rowOf(id)).toMatchObject({ maybeSent: false });
  });

  it("over already when the lost answer is noticed: it is taken back all the same", async () => {
    await connect("BACKGROUND_CHECK", "LATER");
    const { id: applicationId } = await add((await openJob()).id);
    Object.assign(wire, { fail: [lostAnswer()], during: () => tenant.hrServiceRequest.updateMany({ where: { applicationId }, data: { status: "CANCELLED", openKey: null } }) });
    await run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", applicationId, { by: "SERVICE", ...CONSENT }));
    await run(() => runHrServiceTasks());
    const row = await tenant.hrServiceRequest.findFirstOrThrow({ where: { applicationId } });
    expect(wire.calls.map((c) => [c.action, c.sentKey])).toEqual([["REQUEST", undefined], ["CANCEL", `${row.id}:REQUEST`]]);
    expect(row).toMatchObject({ status: "CANCELLED", maybeSent: false });
  });

  it("a runner that died, at a service that cannot find it by key: HR is told, and it stays on the list until a person has done it", async () => {
    Object.assign(wire, { fail: [new HrServiceFailure("BUSY", "NO", true)], repeatSafe: false, cancelsByKey: false });
    const { id } = await startedCheck();
    await tenant.hrServiceTask.updateMany({ where: { requestId: id }, data: { status: "RUNNING", lockedUntil: new Date(0) } });
    await run(() => runHrServiceTasks());
    out.notices = [];
    expect(await step("BACKGROUND_CHECK", id, "cancel")).toMatchObject({ status: "CANCELLED" });
    expect(wire.calls.map((c) => c.action)).toEqual(["REQUEST"]);
    const [left] = (await settings()).left;
    expect(left).toMatchObject({ kind: "BACKGROUND_CHECK", state: "LEFT", code: "NOT_KNOWN", reference: null, ourReference: `${id}:REQUEST` });
    const told = out.notices.filter((n) => n.title.startsWith("Delete it at the service by hand"));
    expect(told.map((n) => n.userId)).toContain(who.setup);
    expect(JSON.stringify([told, left])).not.toMatch(/Invented Person|@integration/);
    expect((await run(() => connections.finishHrServiceLeftover(HR(), left!.id))).left).toEqual([]);
    expect(await code(run(() => connections.finishHrServiceLeftover(HR(), left!.id)))).toBe("HR_SERVICE_STATE");
    expect(await tenant.auditLog.count({ where: { action: "hr.service_removed_by_hand", entityId: id, actorId: who.hr } })).toBe(1);
  });

  it("marking as done leaves the reference of the service out of the audit log", async () => {
    const { application, id } = await startedCheck();
    const { externalId } = await rowOf(id);
    wire.fail = [new HrServiceFailure("REFUSED", "NO", false)];
    await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    await run(() => runHrServiceTasks());
    gate.on = false;
    const [left] = (await run(() => connections.getHrServiceLeft())).left;
    expect(left).toMatchObject({ reference: externalId });
    expect((await run(() => connections.finishHrServiceLeftover(HR(), left!.id))).left).toEqual([]);
    const rows = await tenant.auditLog.findMany({ where: { action: "hr.service_removed_by_hand", entityId: id } });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(externalId);
  });

  it("new keys of the same account ask on; of another one, what is there is followed by hand and never asked for with them", async () => {
    const waiting = await startedCheck();
    const open = await startedCheck();
    wire.fail = [lostAnswer()];
    await run(() => candidates.eraseHrCandidate(HR(), waiting.application.candidateId));
    await run(() => runHrServiceTasks());
    expect(await code(connect("BACKGROUND_CHECK", "LATER", { key: "invented-key-456", sameAccount: undefined }))).toBe("HR_SERVICE_SAME_ACCOUNT");
    // The same key again is no question.
    expect(await code(connect("BACKGROUND_CHECK", "LATER", { sameAccount: undefined }))).toBe("allowed");
    wire.calls = [];
    await connect("BACKGROUND_CHECK", "LATER", { key: "invented-key-456", sameAccount: false });
    await dueNow(waiting.id);
    await run(() => runHrServiceTasks());
    expect((await settings()).left).toMatchObject([{ state: "LEFT", code: "DISCONNECTED", service: expect.stringContaining("the account used before") }]);
    expect(await step("BACKGROUND_CHECK", open.id, "cancel")).toMatchObject({ byHand: true, status: "CANCELLED" });
    expect((await settings()).left).toHaveLength(2);
    // Saved once more, and still nothing of the old account is asked for.
    await connect("BACKGROUND_CHECK", "GOOD", { key: "invented-key-456" });
    await run(() => runHrServiceTasks());
    expect(wire.calls).toEqual([]);
    expect((await startedCheck()).id).not.toBe(open.id);
  });

  it("while the module is off, a call that got lost or never left does not hold up what takes the item back", async () => {
    const { application, id } = await startedCheck();
    const lost = await startedCheck();
    const task = (requestId: string, more: object) => tenant.hrServiceTask.create({ data: { requestId, kind: "BACKGROUND_CHECK", action: "FETCH", onceKey: randomUUID(), runAfter: new Date(0), createdAt: new Date(1000), ...more } });
    await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    await task(id, {});
    await step("BACKGROUND_CHECK", lost.id, "cancel");
    await tenant.hrServiceTask.updateMany({ where: { requestId: lost.id, action: "CANCEL" }, data: { status: "WAITING", doneAt: null, externalId: "EXT-LOST", runAfter: new Date(0) } });
    await task(lost.id, { status: "RUNNING", lockedUntil: new Date(0), attempts: 1 });
    wire.calls = [];
    gate.on = false;
    await run(() => worker.runHrServicesMinute());
    expect(wire.calls.map((c) => c.action).sort()).toEqual(["CANCEL", "CANCEL"]);
    expect((await takeBackOf(id)).status).toBe("DONE");
    expect((await takeBackOf(lost.id)).status).toBe("DONE");
  });

  it("nothing is asked when it never left", async () => {
    wire.fail = [new HrServiceFailure("BUSY", "NO", true)];
    const { id } = await startedCheck();
    await step("BACKGROUND_CHECK", id, "cancel");
    expect(wire.calls.map((c) => c.action)).toEqual(["REQUEST"]);
    expect((await takeBackOf(id)).status).toBe("DONE");
  });

  it("cancelled while it was leaving: no id and no link are written down, and the service is asked to take it back", async () => {
    await connect("BACKGROUND_CHECK", "LATER");
    const { id: applicationId } = await add((await openJob()).id);
    wire.during = async () => {
      const row = await tenant.hrServiceRequest.findFirstOrThrow({ where: { applicationId } });
      await requests.stepHrService(HR(), "BACKGROUND_CHECK", row.id, "cancel", { version: row.version });
    };
    wire.receipt = { externalId: "EXT-LATE", url: "https://checks.example.com/late" };
    await run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", applicationId, { by: "SERVICE", ...CONSENT }));
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => [c.action, c.externalId])).toEqual([["REQUEST", null], ["CANCEL", "EXT-LATE"]]);
    expect(await tenant.hrServiceRequest.findFirstOrThrow({ where: { applicationId } })).toMatchObject({ status: "CANCELLED", externalId: null, url: null });
  });

  it("an id or a link that is not one is refused, not cut", async () => {
    wire.receipt = { externalId: "x".repeat(192) };
    Object.assign(wire, { repeatSafe: false });
    const { id } = await startedCheck();
    expect(await rowOf(id)).toMatchObject({ status: "FAILED", errorCode: "UNCLEAR", externalId: null, maybeSent: true });
    wire.receipt = { externalId: "EXT-OK", url: "javascript:alert(1)" };
    const posting = await startedPosting();
    expect(await rowOf(posting.id)).toMatchObject({ status: "OPEN", externalId: "EXT-OK", url: null });
  });

  it("an erasure is tried for days, then HR is told once; nothing of it is lost in the nightly clean-up", async () => {
    const { application, id } = await startedCheck();
    const { externalId } = await rowOf(id);
    out.notices = [];
    wire.fail = Array.from({ length: 11 }, lostAnswer);
    await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    expect(await rowOf(id)).toMatchObject({ title: "Erased", externalId: null, url: null });
    const gaps: number[] = [];
    for (let turn = 0; turn < 11; turn += 1) {
      await dueNow(id);
      const from = Date.now();
      await run(() => runHrServiceTasks());
      const task = await takeBackOf(id);
      if (task.status === "WAITING") gaps.push(Math.round((task.runAfter.getTime() - from) / 60_000));
      if (turn === 5) expect(out.notices).toEqual([]);
    }
    expect(gaps).toEqual([1, 5, 15, 60, 180, 480, 1440, 1440, 2880, 2880]);
    expect((await takeBackOf(id)).status).toBe("FAILED");
    expect(out.notices.filter((n) => n.userId === who.setup)).toHaveLength(1);
    await tenant.hrServiceTask.updateMany({ where: { requestId: id }, data: { doneAt: new Date(0) } });
    await run(() => worker.runHrServicesNight());
    expect((await settings()).left).toMatchObject([{ state: "LEFT", reference: externalId, tries: 11 }]);
  });

  it("one that could not be cancelled is asked for again, by its id, when the person is erased later", async () => {
    const { application, id } = await startedCheck();
    const { externalId } = await rowOf(id);
    wire.fail = [new HrServiceFailure("REFUSED", "NO", false)];
    await step("BACKGROUND_CHECK", id, "cancel");
    await run(() => runHrServiceTasks());
    expect((await settings()).left).toMatchObject([{ state: "LEFT", reference: externalId }]);
    Object.assign(wire, { calls: [], fail: [new HrServiceFailure("REFUSED", "NO", false)] });
    await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => [c.action, c.externalId])).toEqual([["CANCEL", externalId]]);
    expect((await settings()).left).toMatchObject([{ state: "LEFT", reference: externalId }]);
  });

  it("disconnecting is refused while something is still to be deleted, and leaves it to a person who says so; connecting again asks again", async () => {
    const { application, id } = await startedCheck();
    wire.fail = [lostAnswer()];
    await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    await run(() => runHrServiceTasks());
    const version = async () => (await tenant.hrServiceConnection.findUniqueOrThrow({ where: { id: "BACKGROUND_CHECK" } })).version;
    expect((await settings()).left).toMatchObject([{ state: "TRYING", tries: 1 }]);
    expect(await code(run(async () => connections.disconnectHrService(HR(), "BACKGROUND_CHECK", { version: await version() })))).toBe("HR_SERVICE_STILL_TO_DELETE");
    const after = await run(async () => connections.disconnectHrService(HR(), "BACKGROUND_CHECK", { version: await version(), leaveBehind: true }));
    expect(after.left).toMatchObject([{ state: "LEFT", code: "DISCONNECTED" }]);
    wire.calls = [];
    await connect("BACKGROUND_CHECK", "LATER");
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => c.action)).toEqual(["CANCEL"]);
    expect((await settings()).left).toEqual([]);
    expect((await takeBackOf(id)).externalId).toBeNull();
  });

  it("goes on while the module is off; nothing else does", async () => {
    const { application, id } = await startedCheck();
    const other = await startedCheck();
    await tenant.hrServiceTask.create({ data: { requestId: other.id, kind: "BACKGROUND_CHECK", action: "FETCH", onceKey: randomUUID(), runAfter: new Date(0) } });
    wire.calls = [];
    await run(() => candidates.eraseHrCandidate(HR(), application.candidateId));
    gate.on = false;
    await run(() => worker.runHrServicesMinute());
    expect(wire.calls.map((c) => c.action)).toEqual(["CANCEL"]);
    expect((await takeBackOf(id)).status).toBe("DONE");
    expect(await tenant.hrServiceTask.count({ where: { requestId: other.id, action: "FETCH", status: "WAITING" } })).toBe(1);
  });

  it("no call is started after the time of a workspace is over", async () => {
    const { id } = await startedCheck();
    await tenant.hrServiceTask.create({ data: { requestId: id, kind: "BACKGROUND_CHECK", action: "FETCH", onceKey: randomUUID(), runAfter: new Date(0) } });
    expect(await run(() => runHrServiceTasks({ until: new Date(0) }))).toBe(0);
    expect(await run(() => runHrServiceTasks({ until: new Date(Date.now() + 5000) }))).toBe(1);
  });
});

describe("a check that must not go on", () => {
  const REASON = async () => (await run(() => hiringSettings.getHrHiringSettings())).rejectionReasons.find((r) => !r.archived)!.id;

  it("stops when the application is rejected or withdrawn, and can't be sent again", async () => {
    for (const end of ["reject", "withdraw"] as const) {
      const { application, id } = await startedCheck();
      const { stageId: fromStageId } = await tenant.hrApplication.findUniqueOrThrow({ where: { id: application.id } });
      if (end === "reject") await run(async () => applications.rejectHrApplication(HR(), application.id, { fromStageId, reasonId: await REASON(), note: "", emailCandidate: false }));
      else await run(() => applications.withdrawHrApplication(HR(), application.id, { fromStageId }));
      await run(() => runHrServiceTasks());
      expect(await rowOf(id), end).toMatchObject({ status: "CANCELLED", externalId: null });
      expect(wire.calls.at(-1)!.action, end).toBe("CANCEL");
    }
  });

  it("is not sent when the person was rejected while it waited", async () => {
    wire.fail = [new HrServiceFailure("BUSY", "NO", true)];
    const { application, id } = await startedCheck();
    await tenant.hrApplication.update({ where: { id: application.id }, data: { status: "REJECTED" } });
    await dueNow(id);
    await run(() => runHrServiceTasks());
    expect(wire.calls).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ status: "FAILED", errorCode: "NOT_POSSIBLE" });
    expect(await code(step("BACKGROUND_CHECK", id, "again"))).toBe("HR_SERVICE_STATE");
  });

  it("is not recorded by hand for somebody who was rejected a moment before", async () => {
    const { id } = await add((await openJob()).id);
    const real = prismaTransaction.current;
    prismaTransaction.current = async () => { await tenant.hrApplication.update({ where: { id }, data: { status: "REJECTED" } }); };
    try {
      expect(await code(run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", id, CHECK_BY_HAND)))).toBe("HR_SERVICE_STATE");
    } finally {
      prismaTransaction.current = real;
    }
    expect(await tenant.hrServiceRequest.count({ where: { applicationId: id } })).toBe(0);
  });

  it("consent withdrawn: result, note and report go, the service deletes, the dates stay", async () => {
    const { application, id } = await startedCheck("GOOD");
    await step("BACKGROUND_CHECK", id, "refresh");
    expect(await rowOf(id)).toMatchObject({ status: "DONE", result: "CLEAR" });
    wire.calls = [];
    const item = await step("BACKGROUND_CHECK", id, "withdrawn");
    expect(item).toMatchObject({ status: "CANCELLED", result: null, note: null, file: null, consent: { on: day(-1), withdrawnOn: day(0) }, can: { withdrawn: false, again: false, upload: false, finish: false } });
    expect(wire.calls.map((c) => c.action)).toEqual(["CANCEL"]);
    expect(await tenant.hrServiceFile.count({ where: { requestId: id, shreddedAt: null } })).toBe(0);
    expect(JSON.stringify(await run(() => candidates.exportHrCandidate(HR(), application.candidateId)))).toContain("withdrawnOn");
    expect(await tenant.auditLog.count({ where: { action: "hr.service_withdrawn", entityId: id } })).toBe(1);
  });
});

describe("what a board sends", () => {
  const applicant = (n: number, resume?: { bytes: Buffer; fileName: string }) => ({ id: `app-${n}`, name: `Invented Applicant`, email: `board-${n}-${RUN}@integration.test`, ...(resume ? { resume } : {}) });
  const fetchNow = async (id: string) => {
    await tenant.hrServiceTask.create({ data: { requestId: id, kind: "JOB_BOARD", action: "FETCH", onceKey: randomUUID(), runAfter: new Date(0) } });
    await run(() => runHrServiceTasks({ requestId: id }));
  };
  const placedAt = (jobId: string) => tenant.hrApplication.findMany({ where: { jobId }, orderBy: { sentName: "asc" } });
  const notice = async (privacyNotice: string) => {
    const { version: _version, ...now } = await run(() => hiringSettings.getHrHiringSettings());
    await tenant.hrHiringSettings.deleteMany({});
    await tenant.hrHiringSettings.create({ data: { ...now, id: "default", version: 1, updatedById: who.hr, careers: { ...now.careers, enabled: false, privacyNotice } } as never });
  };

  it("each person gets the privacy notice once, and it is on record", async () => {
    const { job, id } = await startedPosting();
    Object.assign(wire, { test: false, state: { status: "OPEN", applications: [applicant(1)] } });
    out.mailOk = false;
    await fetchNow(id);
    const [first] = await placedAt(job.id);
    expect(first).toMatchObject({ source: "JOB_BOARD", noticeSentAt: null });
    out.mailOk = true;
    out.mails = [];
    await Promise.all([1, 2, 3].map(() => run(() => sendHrFirstContacts())));
    await fetchNow(id);
    expect(out.mails.map((m) => [m.templateKey, m.to])).toEqual([["hr.candidate_board", `board-1-${RUN}@integration.test`]]);
    expect(out.mails[0]!.vars!.privacyNotice).toContain("We use the details");
    expect((await placedAt(job.id))[0]!.noticeSentAt).not.toBeNull();
    expect((await tenant.hrApplicationEvent.findMany({ where: { applicationId: first!.id }, orderBy: { at: "asc" } })).map((e) => e.kind)).toEqual(["APPLIED", "EMAIL_FAILED", "EMAILED"]);
  });

  it("nobody made up by the test connection is written to", async () => {
    const { job, id } = await startedPosting();
    wire.state = { status: "OPEN", applications: [applicant(2)] };
    await fetchNow(id);
    expect(await placedAt(job.id)).toMatchObject([{ noticeDueAt: null }]);
    await run(() => sendHrFirstContacts());
    expect(out.mails).toEqual([]);
  });

  it("without a written notice people are held back, and come in once it is written", async () => {
    const { job, id } = await startedPosting();
    Object.assign(wire, { test: false, state: { status: "OPEN", applications: [applicant(3)] } });
    await notice("");
    try {
      await fetchNow(id);
      expect(await placedAt(job.id)).toEqual([]);
      expect(await rowOf(id)).toMatchObject({ errorCode: "NOTICE_MISSING" });
      expect((await settings()).noticeMissing).toBe(true);
    } finally {
      await notice(HR_DEFAULT_PRIVACY_NOTICE);
    }
    await fetchNow(id);
    expect(await placedAt(job.id)).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ errorCode: null });
  });

  it("a scanner that is down only delays the person; a file that is refused is said on the application", async () => {
    const { job, id } = await startedPosting();
    const resume = { bytes: PDF, fileName: "cv.pdf" };
    wire.state = { status: "OPEN", applications: [applicant(4, resume), applicant(5, { bytes: Buffer.from("MZ not a document"), fileName: "cv.exe" })] };
    scan.fail = new AppError(503, "The scanner is down.");
    await fetchNow(id);
    const [refused, ...others] = await placedAt(job.id);
    expect(others).toEqual([]);
    expect(refused).toMatchObject({ resumeRefused: true });
    expect(await run(() => applications.getHrApplication(HR(), refused!.id))).toMatchObject({ resume: null, resumeRefused: true });
    expect(await rowOf(id)).toMatchObject({ errorCode: "RESUME_LATER" });
    scan.fail = null;
    await fetchNow(id);
    expect(await placedAt(job.id)).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ errorCode: "RESUME_LATER" });
    await tenant.hrServiceEvent.updateMany({ where: { requestId: id, action: "APPLICATION", outcome: "FAILED" }, data: { at: new Date(Date.now() - 11 * 60_000) } });
    await fetchNow(id);
    const all = await placedAt(job.id);
    expect(all).toHaveLength(2);
    expect(await tenant.hrCandidateFile.count({ where: { applicationId: { in: all.map((a) => a.id) } } })).toBe(1);
    expect(await rowOf(id)).toMatchObject({ errorCode: null });
  });

  it("one answer brings in a hundred people at most; the rest comes with the next", async () => {
    const { job, id } = await startedPosting();
    wire.state = { status: "OPEN", applications: Array.from({ length: 103 }, (_, n) => applicant(1000 + n)) };
    await fetchNow(id);
    expect(await placedAt(job.id)).toHaveLength(100);
    expect(await rowOf(id)).toMatchObject({ errorCode: "TOO_MANY" });
    await fetchNow(id);
    expect(await placedAt(job.id)).toHaveLength(103);
    expect(await rowOf(id)).toMatchObject({ errorCode: null });
    await tenant.hrServiceEvent.createMany({ data: Array.from({ length: 500 }, () => ({ kind: "JOB_BOARD", direction: "IN", action: "APPLICATION", outcome: "OK" })) });
    wire.state = { status: "OPEN", applications: [applicant(2000)] };
    await fetchNow(id);
    expect(await placedAt(job.id)).toHaveLength(103);
    expect(await rowOf(id)).toMatchObject({ errorCode: "TOO_MANY" });
    await tenant.hrServiceEvent.deleteMany({ where: { requestId: null, action: "APPLICATION" } });
  });

  it("comes down when its last day has passed", async () => {
    const { job, id } = await startedPosting();
    await tenant.hrJob.update({ where: { id: job.id }, data: { closesOn: new Date(day(-1)) } });
    await run(() => worker.runHrServicesHour());
    await run(() => worker.runHrServicesHour());
    await run(() => runHrServiceTasks());
    expect(wire.calls.map((c) => c.action)).toEqual(["PUBLISH", "CLOSE"]);
    expect(await rowOf(id)).toMatchObject({ status: "DONE", url: null });
  });
});

describe("the key and the address of a service", () => {
  it("a stored key does not go to a new address", async () => {
    await connect("JOB_BOARD", "LATER");
    const { version } = await tenant.hrServiceConnection.findUniqueOrThrow({ where: { id: "JOB_BOARD" } });
    const to = (key: string) => run(() => connections.connectHrService(HR(), "JOB_BOARD", { version, provider: "TEST", values: { key, answer: "LATER", address: "http://127.0.0.1:9/" }, sameAccount: true }));
    expect(await code(to(""))).toBe("HR_SERVICE_INVALID");
    expect((await to("invented-key-456")).setup.kinds[0]!.connection).toMatchObject({ values: { address: "http://127.0.0.1:9/" } });
  });
});

describe("a message of the service", () => {
  const signed = (secret: string, id: string, externalId: string) => {
    const raw = Buffer.from(JSON.stringify({ externalId }));
    const ts = String(Math.floor(Date.now() / 1000));
    return { headers: { "x-service-timestamp": ts, "x-service-id": id, "x-service-signature": `v1=${signHrServiceMessage(secret, ts, id, raw)}` }, raw };
  };

  it("is taken once, only with this workspace's key for this kind, and only makes us ask", async () => {
    const { version } = (await tenant.hrServiceConnection.findUnique({ where: { id: "BACKGROUND_CHECK" } })) ?? (await connect("BACKGROUND_CHECK", "GOOD").then(() => tenant.hrServiceConnection.findUniqueOrThrow({ where: { id: "BACKGROUND_CHECK" } })));
    const secret = (await run(() => connections.renewHrServiceSecret(HR(), "BACKGROUND_CHECK", { version }))).webhookSecret!;
    const job = await openJob();
    const { id } = await add(job.id);
    await run(() => requests.startHrService(HR(), "BACKGROUND_CHECK", id, { by: "SERVICE", ...CONSENT }));
    const row = await tenant.hrServiceRequest.findFirstOrThrow({ where: { applicationId: id } });
    const good = signed(secret, `delivery-${RUN}`, row.externalId!);
    // Another workspace's key, or this one's key at another kind.
    expect(await code(run(() => takeHrServiceMessage("BACKGROUND_CHECK", signed("other-workspace-key", `delivery-x-${RUN}`, row.externalId!))))).toBe("HR_SERVICE_NOT_FOUND");
    expect(await code(run(() => takeHrServiceMessage("E_SIGNATURE", good)))).toBe("HR_SERVICE_NOT_FOUND");
    gate.on = false;
    expect(await code(run(() => takeHrServiceMessage("BACKGROUND_CHECK", good)))).toBe("HR_SERVICE_NOT_FOUND");
    gate.on = true;
    expect(await tenant.hrServiceTask.count({ where: { requestId: row.id, action: "FETCH" } })).toBe(0);
    const twice = await Promise.all([1, 2, 3].map(() => run(() => takeHrServiceMessage("BACKGROUND_CHECK", good))));
    expect(twice.filter((x) => x !== null)).toEqual([row.id]);
    expect(await tenant.hrServiceTask.count({ where: { requestId: row.id, action: "FETCH" } })).toBe(1);
    // Something we never sent: taken calmly, and nothing happens.
    expect(await run(() => takeHrServiceMessage("BACKGROUND_CHECK", signed(secret, `delivery-y-${RUN}`, "TEST-unknown")))).toBeNull();
    const log = JSON.stringify(await run(() => connections.getHrServiceLog("BACKGROUND_CHECK")));
    expect(log).toContain('"REFUSED"');
    expect(log).not.toMatch(/Invented Person|@integration/);
  });
});
