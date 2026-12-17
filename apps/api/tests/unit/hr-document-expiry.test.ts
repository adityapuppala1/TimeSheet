/**
 * HRMS phase 3b (plan 3b Task 3; D9, D10, D11; Review Focus 1 and 3): services/hr-documents/
 * document-expiry.ts against the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL
 * tenant context. The HRMS status is mocked with a mutable switch; dispatchNotification is replaced by a
 * recorder (and sendMail mocked too): the dev box sends REAL email.
 *
 * "Today" is the SERVER zone's day (todayKeyFor(now, null, serverTimezone)), the same day the 3a upload
 * stamps into a file name. Invented people and types only.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, roleId, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ docsOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", () => {
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: true, documents: gate.docsOn, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: 100
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => status()),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "documents") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const sent = vi.hoisted(() => ({
  notices: [] as Array<Record<string, any>>,
  failFor: null as string | null,
  /** Gap fix D2 follow-up: the bell row is written, then the dispatch fails (a later step threw). */
  bellThenFailFor: null as string | null,
  onBell: null as ((n: Record<string, any>) => void) | null
}));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      if (sent.failFor === n.userId) throw Object.assign(new Error(`smtp down for ${n.userId}@example.test`), { code: "ECONNREFUSED" });
      if (sent.bellThenFailFor === n.userId) {
        sent.onBell?.(n);
        throw Object.assign(new Error("settings read failed"), { code: "ETIMEDOUT" });
      }
      sent.notices.push(n);
    })
  };
});

const expiry = await import("../../src/services/hr-documents/document-expiry.js");
const notify = await import("../../src/services/notify.service.js");
const { TEMPLATE_KEYS, TEMPLATE_VARIABLES, TEMPLATE_DESCRIPTIONS, TEMPLATE_DEFAULTS, sampleVariables } = await import("../../src/services/template-store.service.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0d";
const T_PASSPORT = "b1000000-0000-4000-8000-000000000001";
const T_VISA = "b1000000-0000-4000-8000-000000000002";
const T_MEDICAL = "b1000000-0000-4000-8000-000000000003";
const TYPE_NAMES = ["Test passport", "Test visa", "Test fitness certificate"];

const PERSON_TITLE = "Some of your HR documents expire soon";
const PERSON_BODY = "Open My HR profile > Documents to see which ones and upload new copies.";
const HR_TITLE = "Some HR documents expire soon";
const HR_BODY = "Open People > HR documents > Expiring to see which ones.";

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
/** HR with the documents key (the seeded HR role). */
const HAL = () => actor("hal", permissionsOf("HR"));
/** HR without hr:documents:sensitive. */
const HUGO = () => actor("hugo", ["hr:view", "hr:manage"]);
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const NOW = new Date();
const dayMs = 86_400_000;
const today = (now: Date = NOW) => todayKeyFor(now, null, serverTimezone);
/** today (server zone) + n days, as YYYY-MM-DD. */
const plus = (n: number, now: Date = NOW) => new Date(Date.parse(`${today(now)}T00:00:00.000Z`) + n * dayMs).toISOString().slice(0, 10);
const at = (day: string) => new Date(`${day}T00:00:00.000Z`);

function addType(id: string, name: string, category: string) {
  world.hrDocumentType.push({
    id,
    code: null,
    name,
    category,
    description: null,
    uploadNotice: null,
    employeeCanUpload: true,
    requiresVerification: true,
    hasExpiry: true,
    maskedCopyOnly: false,
    sensitive: false,
    retentionYearsAfterExit: 8,
    sortOrder: 0,
    archivedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z")
  });
}

/** A metadata-only row expiring `days` from today (server zone). */
function addDoc(days: number | null, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  world.hrDocument.push({
    id,
    userId: "asha",
    preJoinerId: null,
    typeId: T_PASSPORT,
    fileName: `doc-${world.hrDocument.length + 1}.pdf`,
    mime: "application/pdf",
    sizeBytes: 10,
    sha256: "0".repeat(64),
    storageKey: "not-a-real-key",
    dataKeyEnc: "not-a-real-wrapped-key",
    status: "VERIFIED",
    rejectReason: null,
    expiresOn: days === null ? null : at(plus(days)),
    expiryRemindedDays: null,
    expiryReminderAttempts: 0,
    uploadedById: "asha",
    decidedById: null,
    decidedAt: null,
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, world.hrDocument.length)),
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    ...over
  });
  return id;
}

const doc = (id: string) => world.hrDocument.find((d) => d.id === id)!;
const to = (userId: string) => sent.notices.filter((n) => n.userId === userId);
const sweep = (now: Date = NOW) => run(() => expiry.runHrDocumentExpiryReminders(now));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

beforeEach(() => {
  gate.docsOn = true;
  sent.notices = [];
  sent.failFor = null;
  sent.bellThenFailFor = null;
  sent.onBell = null;
  world = emptyHrWorld();
  seedHrRoles(world);
  // A role with hr:view and hr:manage but not hr:documents:sensitive.
  world.role.push({ id: roleId("HR_LITE"), name: "HR_LITE" });
  for (const key of ["hr:view", "hr:manage"]) world.rolePermission.push({ roleId: roleId("HR_LITE"), permissionId: `perm-${key}` });
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  addHrUser(world, { id: "ben", role: "EMPLOYEE", name: "Ben Test" });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hugo", role: "HR_LITE", name: "Hugo Test" });
  // HR by a HELD role (the active one is EMPLOYEE): still a recipient.
  addHrUser(world, { id: "hera", role: "EMPLOYEE", held: ["HR"], name: "Hera Test" });
  // An inactive HR user: never a recipient.
  addHrUser(world, { id: "hank", role: "HR", status: "INACTIVE" });
  addType(T_PASSPORT, TYPE_NAMES[0], "IDENTITY");
  addType(T_VISA, TYPE_NAMES[1], "OTHER");
  addType(T_MEDICAL, TYPE_NAMES[2], "MEDICAL");
  ({ client, calls } = hrWorldClient(world));
  logged = [];
  vi.restoreAllMocks();
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

describe("runHrDocumentExpiryReminders", () => {
  it("sends the 30-day stage once: a second run the same day and a run the next day claim nothing", async () => {
    const id = addDoc(30);
    expect(await sweep()).toEqual({ claimed: 1, personNotices: 1, hrNotices: 3 });
    expect(doc(id).expiryRemindedDays).toBe(30);
    expect(to("asha")).toHaveLength(1);
    // HR: the seeded HR role, HR by a held role, HR without the documents key (not a MEDICAL document).
    expect(sent.notices.filter((n) => n.title === HR_TITLE).map((n) => n.userId).sort()).toEqual(["hal", "hera", "hugo"]);
    expect(await sweep()).toEqual({ claimed: 0, personNotices: 0, hrNotices: 0 });
    expect(await sweep(new Date(NOW.getTime() + dayMs))).toEqual({ claimed: 0, personNotices: 0, hrNotices: 0 });
    expect(sent.notices).toHaveLength(4);
  });

  it("a document first seen at 5 days left gets only the 7-day stage; an expired one gets nothing", async () => {
    const five = addDoc(5);
    const expired = addDoc(-1, { typeId: T_VISA });
    const afterThirty = addDoc(3, { userId: "ben", uploadedById: "ben", expiryRemindedDays: 30 });
    const afterSeven = addDoc(3, { userId: "ben", uploadedById: "ben", typeId: T_VISA, expiryRemindedDays: 7 });
    const res = await sweep();
    expect(res.claimed).toBe(2);
    expect(doc(five).expiryRemindedDays).toBe(7);
    expect(doc(afterThirty).expiryRemindedDays).toBe(7);
    expect(doc(afterSeven).expiryRemindedDays).toBe(7);
    expect(doc(expired).expiryRemindedDays).toBeNull();
    // A later run, the next day: everything already at its stage.
    expect((await sweep(new Date(NOW.getTime() + dayMs))).claimed).toBe(0);
  });

  it("a renewed passport silences the old one: no claim, no notice, absent from the Expiring view (Review Focus 1)", async () => {
    const old = addDoc(20);
    const renewed = addDoc(3650, { status: "PENDING" });
    expect(await sweep()).toEqual({ claimed: 0, personNotices: 0, hrNotices: 0 });
    expect(doc(old).expiryRemindedDays).toBeNull();
    expect(sent.notices).toEqual([]);
    const view = await run(() => expiry.listExpiringHrDocuments(HAL(), { within: "90" }));
    expect(view.items.map((i) => i.id)).not.toContain(old);
    expect(view.items.map((i) => i.id)).not.toContain(renewed);
    // A renewal that was REJECTED or deleted renews nothing: the old one is reminded again.
    doc(renewed).status = "REJECTED";
    expect((await sweep()).claimed).toBe(1);
  });

  it("deleted, purged, REJECTED, owner-less (policy file) and deactivated-owner documents are never reminded", async () => {
    const ids = [
      addDoc(10, { deletedAt: new Date(), deletedById: "asha" }),
      addDoc(10, { typeId: T_VISA, purgedAt: new Date(), purgedById: "hal" }),
      addDoc(10, { userId: "ben", uploadedById: "ben", status: "REJECTED" }),
      addDoc(10, { userId: null, uploadedById: "hal", status: "NOT_REQUIRED" }),
      addDoc(10, { userId: "gone", uploadedById: "gone" }),
      addDoc(10, { userId: "bot", uploadedById: "bot" })
    ];
    expect(await sweep()).toEqual({ claimed: 0, personNotices: 0, hrNotices: 0 });
    for (const id of ids) expect(doc(id).expiryRemindedDays).toBeNull();
    expect(sent.notices).toEqual([]);
  });

  it("one person notice per subject per run, however many documents; fixed copy with no type, date or count", async () => {
    const days = [25, 6, 2];
    addDoc(days[0]);
    addDoc(days[1], { typeId: T_VISA });
    addDoc(days[2], { typeId: T_MEDICAL });
    addDoc(15, { userId: "ben", uploadedById: "ben" });
    const res = await sweep();
    expect(res).toEqual({ claimed: 4, personNotices: 2, hrNotices: 3 });
    const [asha] = to("asha");
    expect(to("asha")).toHaveLength(1);
    expect(asha).toMatchObject({ category: "hr.document_expiring", title: PERSON_TITLE, body: PERSON_BODY, link: "/app/profile/hr?tab=documents", metadata: {} });
    expect(asha.email.templateKey).toBe("hr.document_expiring");
    expect(asha.email.vars).toEqual({ name: "Asha Test", subject: PERSON_TITLE, message: PERSON_BODY });
    expect(asha.email.fallback.subject).toBe(PERSON_TITLE);
    expect(asha.email.fallback.html).toMatch(/href="[^"]*\/app\/profile\/hr"/);
    const [hal] = to("hal");
    expect(hal).toMatchObject({ category: "hr.document_expiring", title: HR_TITLE, body: HR_BODY, link: "/app/people/documents?view=expiring", metadata: {} });
    expect(hal.email.vars).toEqual({ name: "Hal Test", subject: HR_TITLE, message: HR_BODY });
    expect(hal.email.fallback.html).toMatch(/href="[^"]*\/app\/people\/documents"/);
    // Nothing a notice carries names a type, a date, a document or a count.
    const everything = JSON.stringify(sent.notices);
    for (const leak of [...TYPE_NAMES, "MEDICAL", "IDENTITY", ...days.map((d) => plus(d)), plus(15), ...world.hrDocument.map((d) => d.id)]) {
      expect(everything).not.toContain(leak);
    }
    for (const n of sent.notices) expect(`${n.title} ${n.body}`).not.toMatch(/\d/);
  });

  it("HR without hr:documents:sensitive is not told about a MEDICAL document and gets no notice when it was the only one; HR with the key is told (Review Focus 3)", async () => {
    addDoc(10, { typeId: T_MEDICAL });
    expect(await sweep()).toEqual({ claimed: 1, personNotices: 1, hrNotices: 2 });
    expect(to("asha").map((n) => n.title)).toEqual([PERSON_TITLE]);
    expect(to("hal").map((n) => n.title)).toEqual([HR_TITLE]);
    expect(to("hera").map((n) => n.title)).toEqual([HR_TITLE]);
    expect(to("hugo")).toEqual([]);
    // The next run with a non-medical document too: hugo is told, about what he may see.
    sent.notices = [];
    addDoc(10, { userId: "ben", uploadedById: "ben" });
    expect(await sweep()).toEqual({ claimed: 1, personNotices: 1, hrNotices: 3 });
    expect(to("hugo").map((n) => n.title)).toEqual([HR_TITLE]);
    // Inactive HR is never a recipient.
    expect(to("hank")).toEqual([]);
  });

  it("a recipient holding hr:documents:sensitive only through a HELD role is told about a MEDICAL document", async () => {
    world.role.push({ id: roleId("SENS_ONLY"), name: "SENS_ONLY" });
    world.rolePermission.push({ roleId: roleId("SENS_ONLY"), permissionId: "perm-hr:documents:sensitive" });
    // Can see and act through the primary role (no documents key), holds the key through a held role.
    addHrUser(world, { id: "hedy", role: "HR_LITE", held: ["SENS_ONLY"], name: "Hedy Test" });
    addDoc(10, { typeId: T_MEDICAL });
    await sweep();
    expect(to("hedy").map((n) => n.title)).toEqual([HR_TITLE]);
    expect(to("hugo")).toEqual([]);
  });

  it("hr:manage without hr:view gets no digest: a recipient must be able to see AND act", async () => {
    world.role.push({ id: roleId("MANAGE_ONLY"), name: "MANAGE_ONLY" });
    world.rolePermission.push({ roleId: roleId("MANAGE_ONLY"), permissionId: "perm-hr:manage" });
    addHrUser(world, { id: "milo", role: "MANAGE_ONLY", name: "Milo Test" });
    addDoc(10);
    expect((await sweep()).hrNotices).toBe(3);
    expect(to("milo")).toEqual([]);
  });

  it("a document deleted between the read and the claim is not reminded (the claim re-checks it is on file)", async () => {
    const id = addDoc(10);
    const real = client.hrDocument.updateMany;
    client.hrDocument.updateMany = async (args: unknown) => {
      // The person deletes it after the sweep read its candidates, before the claim.
      Object.assign(doc(id), { deletedAt: new Date(), deletedById: "asha" });
      return real(args);
    };
    expect(await sweep()).toEqual({ claimed: 0, personNotices: 0, hrNotices: 0 });
    expect(doc(id).expiryRemindedDays).toBeNull();
    expect(sent.notices).toEqual([]);
  });

  it("documents switched off: the sweep claims nothing and sends nothing", async () => {
    const id = addDoc(10);
    gate.docsOn = false;
    expect(await sweep()).toEqual({ claimed: 0, personNotices: 0, hrNotices: 0 });
    expect(doc(id).expiryRemindedDays).toBeNull();
    expect(sent.notices).toEqual([]);
    // No read beyond the status.
    expect(calls).toEqual([]);
  });

  it("two concurrent sweeps claim each document once", async () => {
    const ids = [addDoc(20), addDoc(5, { typeId: T_VISA }), addDoc(12, { userId: "ben", uploadedById: "ben" })];
    const [a, b] = await Promise.all([sweep(), sweep()]);
    expect(a.claimed + b.claimed).toBe(3);
    expect(ids.map((id) => doc(id).expiryRemindedDays)).toEqual([30, 7, 30]);
    // Every claim notified exactly one run's notices: each person at most once per run that claimed for them.
    expect(to("asha").length).toBeGreaterThanOrEqual(1);
    expect(to("asha").length).toBeLessThanOrEqual(2);
    expect(to("ben")).toHaveLength(1);
  });

  it("a failed notice is logged by code only and never stops the sweep", async () => {
    addDoc(10);
    addDoc(10, { userId: "ben", uploadedById: "ben" });
    sent.failFor = "asha";
    const res = await sweep();
    expect(res).toEqual({ claimed: 2, personNotices: 1, hrNotices: 3 });
    expect(to("ben")).toHaveLength(1);
    const all = logged.join("\n");
    expect(all).toContain("ECONNREFUSED");
    for (const leak of ["asha@example.test", "smtp down", "Asha Test", ...TYPE_NAMES]) expect(all).not.toContain(leak);
  });
});

describe("the sweep is paged, not capped (gap fix D4)", () => {
  it("claims every due document past the first page of 1000 in one run, each once, with one notice per person", async () => {
    // 1001 due documents on one day for Asha (same expiry, so the keyset's id tie-break carries the page boundary), plus Ben's.
    for (let i = 0; i < 1001; i++) addDoc(20, { typeId: [T_PASSPORT, T_VISA][i % 2], fileName: `bulk-${i}.pdf` });
    // Same person and type with the same date: neither supersedes the other (equal dates leave both).
    const bens = addDoc(25, { userId: "ben", uploadedById: "ben" });
    const res = await sweep();
    expect(res.claimed).toBe(1002);
    expect(res.personNotices).toBe(2);
    expect(world.hrDocument.every((d) => d.expiryRemindedDays === 30)).toBe(true);
    expect(doc(bens).expiryRemindedDays).toBe(30);
    expect(to("asha")).toHaveLength(1);
    expect((await sweep()).claimed).toBe(0);
  });
});

describe("a failed person notice gives its claim back, a bounded number of times (gap fix D2)", () => {
  it("the claim is released and retried on the next run; the retry tells the person once and HR is not told twice", async () => {
    const id = addDoc(10);
    sent.failFor = "asha";
    expect(await sweep()).toEqual({ claimed: 1, personNotices: 0, hrNotices: 3 });
    // Released for the next run: the stage is due again, one failed attempt recorded.
    expect([doc(id).expiryRemindedDays, doc(id).expiryReminderAttempts]).toEqual([null, 1]);
    expect(logged.join("\n")).toContain("will be retried");
    sent.failFor = null;
    sent.notices = [];
    // The retry: the person is told once; HR, already told on the first run, is not told again.
    expect(await sweep(new Date(NOW.getTime() + dayMs))).toEqual({ claimed: 1, personNotices: 1, hrNotices: 0 });
    expect([doc(id).expiryRemindedDays, doc(id).expiryReminderAttempts]).toEqual([30, 0]);
    expect(to("asha")).toHaveLength(1);
    // A success is never sent again.
    expect(await sweep(new Date(NOW.getTime() + 2 * dayMs))).toEqual({ claimed: 0, personNotices: 0, hrNotices: 0 });
  });

  it("after HR_DOCUMENT_EXPIRY_SEND_ATTEMPTS failed sends the stage is given up (kept claimed), and the next stage starts afresh", async () => {
    expect(expiry.HR_DOCUMENT_EXPIRY_SEND_ATTEMPTS).toBe(3);
    // 20 days left: every run below stays in the 30-day stage.
    const id = addDoc(20);
    sent.failFor = "asha";
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect((await sweep(new Date(NOW.getTime() + (attempt - 1) * dayMs))).claimed).toBe(1);
    }
    // The third failure keeps the claim (no endless retries) and clears the counter for the next stage.
    expect([doc(id).expiryRemindedDays, doc(id).expiryReminderAttempts]).toEqual([30, 0]);
    expect(logged.join("\n")).toContain("given up");
    expect((await sweep(new Date(NOW.getTime() + 3 * dayMs))).claimed).toBe(0);
    expect(to("asha")).toEqual([]);
    // The 7-day stage (5 days left now) is claimed afresh and, sent, is never repeated.
    sent.failFor = null;
    doc(id).expiresOn = at(plus(5));
    expect(await sweep()).toEqual({ claimed: 1, personNotices: 1, hrNotices: 3 });
    expect([doc(id).expiryRemindedDays, doc(id).expiryReminderAttempts]).toEqual([7, 0]);
  });

  it("a failure after the bell row was written: the retry does not add a second bell row, and the claim is settled", async () => {
    const id = addDoc(10);
    let bellAt = NOW;
    sent.onBell = (n) => world.notification.push({ id: `bell-${world.notification.length}`, userId: n.userId, title: n.title, body: n.body, category: n.category, link: n.link, readAt: null, createdAt: bellAt });
    sent.bellThenFailFor = "asha";
    expect((await sweep()).personNotices).toBe(0);
    expect([doc(id).expiryRemindedDays, doc(id).expiryReminderAttempts]).toEqual([null, 1]);
    expect(world.notification.filter((b) => b.userId === "asha")).toHaveLength(1);
    // The retry finds the bell row this reminder already left and does not dispatch again.
    sent.bellThenFailFor = null;
    bellAt = new Date(NOW.getTime() + dayMs);
    expect(await sweep(new Date(NOW.getTime() + dayMs))).toEqual({ claimed: 1, personNotices: 0, hrNotices: 0 });
    expect(to("asha")).toEqual([]);
    expect(world.notification.filter((b) => b.userId === "asha")).toHaveLength(1);
    expect([doc(id).expiryRemindedDays, doc(id).expiryReminderAttempts]).toEqual([30, 0]);
    // An older reminder's bell row (before this claim's first attempt) does not count: the person is told.
    world.hrDocument.splice(world.hrDocument.indexOf(doc(id)), 1);
    const later = addDoc(25, { typeId: T_VISA });
    Object.assign(doc(later), { expiryRemindedDays: null, expiryReminderAttempts: 1 });
    expect((await sweep(new Date(NOW.getTime() + 9 * dayMs))).personNotices).toBe(1);
    expect(to("asha")).toHaveLength(1);
  });

  it("only the failed person's documents are released; a release never overwrites a claim another sweep made meanwhile", async () => {
    const mine = addDoc(10);
    const bens = addDoc(10, { userId: "ben", uploadedById: "ben" });
    sent.failFor = "asha";
    await sweep();
    expect([doc(mine).expiryRemindedDays, doc(bens).expiryRemindedDays]).toEqual([null, 30]);
    // A release is conditional on the claim it gives back: a row another run re-claimed (stage 7) is left alone.
    sent.failFor = "asha";
    const other = addDoc(4, { typeId: T_VISA });
    const original = client.hrDocument.updateMany;
    client.hrDocument.updateMany = async (args: Record<string, any>) => {
      const result = await original(args);
      // Right after this run claims `other`, another sweep re-claims it at a different stage and attempt count.
      if (args.data?.expiryRemindedDays === 7 && JSON.stringify(args.where).includes(other)) Object.assign(doc(other), { expiryReminderAttempts: 2 });
      return result;
    };
    await sweep();
    client.hrDocument.updateMany = original;
    expect([doc(other).expiryRemindedDays, doc(other).expiryReminderAttempts]).toEqual([7, 2]);
    // Every log line names no person, type or address.
    const all = logged.join("\n");
    for (const leak of ["asha", "Asha Test", "smtp down", ...TYPE_NAMES]) expect(all).not.toContain(leak);
  });
});

describe("listExpiringHrDocuments", () => {
  it("listExpiringHrDocuments: within 30/60/90, expired included (after the coming ones), ordered by date, hidden MEDICAL absent for a viewer without the key, truncated beyond 500", async () => {
    const expired = addDoc(-3);
    const ten = addDoc(10, { typeId: T_VISA });
    const fortyFive = addDoc(45, { userId: "ben", uploadedById: "ben" });
    const eighty = addDoc(80, { userId: "ben", uploadedById: "ben", typeId: T_VISA });
    addDoc(120, { userId: "hal", uploadedById: "hal" });
    const medical = addDoc(12, { typeId: T_MEDICAL });
    addDoc(5, { deletedAt: new Date(), deletedById: "asha", typeId: T_VISA, fileName: "deleted.pdf" });
    addDoc(5, { userId: "gone", uploadedById: "gone" });

    const d30 = await run(() => expiry.listExpiringHrDocuments(HAL(), {}));
    expect(d30.within).toBe(30);
    expect(d30.truncated).toBe(false);
    expect(d30.items.map((i) => i.id)).toEqual([ten, medical, expired]);
    expect(d30.items[2]).toMatchObject({ expiryState: "expired", daysLeft: -3, expiresOn: plus(-3), subject: { id: "asha", name: "Asha Test" } });
    expect(d30.items[0]).toMatchObject({ expiryState: "soon", daysLeft: 10 });
    expect((await run(() => expiry.listExpiringHrDocuments(HAL(), { within: "60" }))).items.map((i) => i.id)).toEqual([ten, medical, fortyFive, expired]);
    expect((await run(() => expiry.listExpiringHrDocuments(HAL(), { within: "90" }))).items.map((i) => i.id)).toEqual([ten, medical, fortyFive, eighty, expired]);

    // Without the documents key the MEDICAL one is not there at all (not locked: absent).
    const hugo = await run(() => expiry.listExpiringHrDocuments(HUGO(), { within: "30" }));
    expect(hugo.items.map((i) => i.id)).toEqual([ten, expired]);
    expect(JSON.stringify(hugo)).not.toContain(medical);

    // Beyond 500: the first 500 by date, and truncated.
    world.hrDocument.splice(0);
    for (let i = 0; i < 501; i++) addDoc(7, { userId: i % 2 ? "asha" : "ben", uploadedById: i % 2 ? "asha" : "ben" });
    const big = await run(() => expiry.listExpiringHrDocuments(HAL(), {}));
    expect(big.items).toHaveLength(500);
    expect(big.truncated).toBe(true);
    world.hrDocument.pop();
    const exact = await run(() => expiry.listExpiringHrDocuments(HAL(), {}));
    expect(exact.items).toHaveLength(500);
    expect(exact.truncated).toBe(false);
  });

  it("coming documents are served first (nearest first), then expired ones (most recently expired first): long-expired documents never push a due one out of the cap", async () => {
    // Today expires today: coming, not expired (0 days left).
    const dueToday = addDoc(0, { userId: "ben", uploadedById: "ben", typeId: T_VISA });
    const due = addDoc(20, { userId: "ben", uploadedById: "ben" });
    const lately = addDoc(-2, { userId: "hal", uploadedById: "hal" });
    const longAgo = addDoc(-300, { typeId: T_VISA });
    const small = await run(() => expiry.listExpiringHrDocuments(HAL(), {}));
    expect(small.items.map((i) => i.id)).toEqual([dueToday, due, lately, longAgo]);
    expect(small.items.map((i) => i.expiryState)).toEqual(["soon", "soon", "expired", "expired"]);
    expect(small.truncated).toBe(false);

    // More than the cap of long-expired copies (one person and type, all on its latest date): the due ones still come first.
    for (let i = 0; i < 501; i++) addDoc(-200);
    const big = await run(() => expiry.listExpiringHrDocuments(HAL(), {}));
    expect(big.items).toHaveLength(500);
    expect(big.items.slice(0, 3).map((i) => i.id)).toEqual([dueToday, due, lately]);
    expect(big.truncated).toBe(true);
  });

  it("superseded copies and leavers' expired documents never use up the list's cap: the one due document is listed", async () => {
    // More than the 500 cap of each, all sorting BEFORE the due document.
    for (let i = 0; i < 520; i++) addDoc(-400 + i, { userId: "gone", uploadedById: "gone" });
    for (let i = 0; i < 520; i++) addDoc(-400 + i);
    addDoc(3650, { status: "PENDING" });
    const due = addDoc(25, { userId: "ben", uploadedById: "ben" });
    const view = await run(() => expiry.listExpiringHrDocuments(HAL(), {}));
    expect(view.items.map((i) => i.id)).toEqual([due]);
    expect(view.truncated).toBe(false);
  });

  it("listExpiringHrDocuments works with documents switched off and refuses a caller without hr:view", async () => {
    const id = addDoc(10);
    gate.docsOn = false;
    const view = await run(() => expiry.listExpiringHrDocuments(HAL(), { within: "30" }));
    expect(view.items.map((i) => i.id)).toEqual([id]);
    // Module off: still readable, but no action that needs the module.
    expect(view.items[0].can.requestPurge).toBe(false);
    for (const who of [actor("asha", permissionsOf("EMPLOYEE")), actor("adam", permissionsOf("ADMIN"))]) {
      const error = await refusedWith(run(() => expiry.listExpiringHrDocuments(who, {})));
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe("HR_DOCUMENT_QUEUE_FORBIDDEN");
    }
    // Strict query: an unknown key or another window is refused with a fixed message.
    await expect(run(() => expiry.listExpiringHrDocuments(HAL(), { within: "45" }))).rejects.toThrow();
    await expect(run(() => expiry.listExpiringHrDocuments(HAL(), { within: "30", typeId: T_MEDICAL }))).rejects.toThrow();
  });
});

describe("the hr.document_expiring category", () => {
  it("hr.document_expiring is BCC-exempt by prefix, uses the leave-requested toggle and has a template-store entry with the four vars; hr.policy_published is in-app only", () => {
    expect(notify.skipsAuditBcc("hr.document_expiring")).toBe(true);
    expect(notify.emailPreferenceKey("hr.document_expiring")).toBe("emailLeaveRequested");
    expect(TEMPLATE_KEYS).toContain("hr.document_expiring");
    expect(TEMPLATE_VARIABLES["hr.document_expiring"]).toEqual(["name", "subject", "message", "appUrl"]);
    expect(TEMPLATE_DESCRIPTIONS["hr.document_expiring"]).toBe(
      "HR documents: a person or HR is told some documents expire soon. Never a type, a date or a count."
    );
    expect(TEMPLATE_DEFAULTS["hr.document_expiring"].subject).toBe("{{subject}}");
    const sample = sampleVariables("hr.document_expiring");
    expect(Object.keys(sample).sort()).toEqual(["appUrl", "message", "name", "subject"]);
    for (const leak of TYPE_NAMES) expect(JSON.stringify(sample)).not.toContain(leak);

    expect(notify.skipsAuditBcc("hr.policy_published")).toBe(true);
    expect(notify.emailPreferenceKey("hr.policy_published")).toBeNull();
    expect(TEMPLATE_KEYS).not.toContain("hr.policy_published");
  });
});
