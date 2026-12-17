/**
 * HRMS phase 5, Task 4: the daily probation review reminders (services/hr-probation/review-reminders.ts and
 * workers/hr-probation-review.worker.ts; plan 5 D2, D11, D12; Review Focus 3), against the in-memory tenant of
 * tests/helpers/hr-change-world.ts, through the REAL tenant context.
 *
 * The People (HR) status and settings, the plan and the attendance settings (the probation switch) are mocked with
 * mutable switches; dispatchNotification is a recorder and the mailer is mocked too: the dev box sends REAL email.
 * "Today" is the SERVER zone's day; every date here is relative to it. Invented people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, probationOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", () => {
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: gate.coreOn, documents: false, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => status()),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ probationReviewCheckpoints: [30, 60, 90] }))
  };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: vi.fn(async () => true) }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...real, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: gate.probationOn, probationMonths: 3, probationReminderDays: 14 })) };
});
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const sent = vi.hoisted(() => ({ notices: [] as Array<Record<string, any>>, fail: false }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return { ...real, dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      if (sent.fail) throw Object.assign(new Error("SMTP down"), { code: "ECONNREFUSED" });
      sent.notices.push(n);
    }) };
});
// The real HR digest recipients, replaceable per test (its own cap is 200, so only a stub can pass the run's cap alone).
vi.mock("../../src/services/hr-recipients.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-recipients.js")>();
  return { ...real, loadHrDigestRecipients: vi.fn(real.loadHrDigestRecipients) };
});

const reminders = await import("../../src/services/hr-probation/review-reminders.js");
const worker = await import("../../src/workers/hr-probation-review.worker.js");
const { hrProbationDayLabel } = await import("../../src/services/hr-probation/review-rules.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "6c8f2e3a-4d5b-4e6f-8a0b-2c3d4e5f6a70";
const NOW = new Date("2027-04-26T12:00:00Z");
const DAY_MS = 86_400_000;

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let logged: string[];

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const TODAY = todayKeyFor(NOW, null, serverTimezone);
const plus = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);
const remind = (now: Date = NOW) => run(() => reminders.runHrProbationReviewReminders(now));
const rowsOf = (userId: string) => world.hrProbationReview.filter((r) => r.userId === userId);

function onProbation(id: string, name: string, joinedDaysAgo: number, endsInDays: number, managerId: string | null) {
  return addHrUser(world, { id, role: "EMPLOYEE", name, managerId, joinDate: day(plus(-joinedDaysAgo)), probationEndDate: day(plus(endsInDays)), probationConfirmedAt: null });
}

beforeEach(() => {
  gate.coreOn = true;
  gate.probationOn = true;
  sent.notices = [];
  sent.fail = false;
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "gone", role: "MANAGER", name: "Gone Test", status: "INACTIVE" });
  ({ client, calls } = hrWorldClient(world));
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runHrProbationReviewReminders (D12; Review Focus 3)", () => {
  it("the first run claims each open or overdue review once and notifies the manager; the second run sends nothing (Review Focus 3)", async () => {
    // Day 85 of 89: the 30-day review is missed, the 60-day overdue, the final open.
    onProbation("asha", "Asha Test", 85, 4, "ravi");
    expect(await remind()).toEqual({ claimed: 2, notices: 2 });
    expect(rowsOf("asha").map((r) => [r.checkpointDays, r.status, r.final, r.remindedAt]).sort()).toEqual([
      [60, "PENDING", false, NOW],
      [89, "PENDING", true, NOW]
    ]);
    expect(rowsOf("asha").find((r) => r.checkpointDays === 60)!.dueOn).toEqual(day(plus(-25)));
    expect(sent.notices.map((n) => [n.userId, n.title])).toEqual([
      ["ravi", "Asha Test's 60-day review is due"],
      ["ravi", "Asha Test's final review is due"]
    ]);
    expect(sent.notices[0]).toMatchObject({
      category: "hr.probation_reminder",
      body: `Asha Test's 60-day review is due by ${hrProbationDayLabel(plus(-25))}. Write it from My team.`,
      link: "/app/team#probation-reviews",
      email: { templateKey: "hr.probation", fallback: { subject: "Asha Test's 60-day review is due" } }
    });
    expect(sent.notices[0].email.fallback.html).toContain("/app/team");

    sent.notices = [];
    expect(await remind()).toEqual({ claimed: 0, notices: 0 });
    // Days later, still overdue: never reminded again.
    expect(await remind(new Date(NOW.getTime() + 3 * DAY_MS))).toEqual({ claimed: 0, notices: 0 });
    expect(sent.notices).toEqual([]);
    expect(rowsOf("asha")).toHaveLength(2);
  });

  it("a person with no active manager: the reminder goes to the hr:manage + hr:view holders", async () => {
    // Meera: no manager; Nina: a deactivated manager. Day 60 of 65: the 30-day review overdue, the final open.
    onProbation("meera", "Meera Test", 60, 5, null);
    onProbation("nina", "Nina Test", 60, 5, "gone");
    // Hera is HR and on probation herself, with no manager: never told about her own review.
    addHrUser(world, { id: "hera", role: "HR", name: "Hera Test", managerId: null, joinDate: day(plus(-60)), probationEndDate: day(plus(5)), probationConfirmedAt: null });
    expect(await remind()).toEqual({ claimed: 6, notices: 2 * 3 + 2 * 3 + 2 * 2 });
    const meera = sent.notices.filter((n) => n.title.startsWith("Meera Test's"));
    expect(meera.map((n) => n.userId).sort()).toEqual(["hal", "hal", "hana", "hana", "hera", "hera"]);
    expect(meera[0]).toMatchObject({
      body: `Meera Test's 30-day review is due by ${hrProbationDayLabel(plus(-30))}. Write it from Attendance > Organisation > Probation.`,
      link: "/app/attendance/org?view=probation"
    });
    expect(sent.notices.filter((n) => n.title.startsWith("Nina Test's"))).toHaveLength(6);
    expect(sent.notices.filter((n) => n.title.startsWith("Hera Test's")).map((n) => n.userId).sort()).toEqual(["hal", "hal", "hana", "hana"]);
    expect(sent.notices.some((n) => n.userId === "gone")).toBe(false);
  });

  it("missed, upcoming and submitted reviews are never claimed or reminded", async () => {
    onProbation("asha", "Asha Test", 85, 4, "ravi"); // 30 missed
    onProbation("pia", "Pia Test", 10, 80, "ravi"); // all upcoming
    world.hrProbationReview.push({ id: "done-60", userId: "asha", checkpointDays: 60, dueOn: day(plus(-25)), final: false, status: "SUBMITTED", reviewerId: "ravi", rating: 3, recommendation: "CONFIRM", strengths: null, improvements: null, remindedAt: null, submittedAt: NOW, createdAt: NOW, updatedAt: NOW });
    // Confirmed and deactivated people are not read at all.
    onProbation("cara", "Cara Test", 85, 4, "ravi").probationConfirmedAt = NOW;
    onProbation("dev", "Dev Test", 85, 4, "ravi").status = "INACTIVE";
    expect(await remind()).toEqual({ claimed: 1, notices: 1 });
    expect(sent.notices.map((n) => n.title)).toEqual(["Asha Test's final review is due"]);
    expect(world.hrProbationReview.map((r) => [r.userId, r.checkpointDays, r.status]).sort()).toEqual([
      ["asha", 60, "SUBMITTED"],
      ["asha", 89, "PENDING"]
    ]);
  });

  it("a P2002 on the claim (another run) sends nothing; one failing person is logged by id and code and the rest continue", async () => {
    onProbation("asha", "Asha Test", 85, 4, "ravi");
    onProbation("omar", "Omar Test", 85, 4, "ravi");
    onProbation("zed", "Zed Test", 85, 4, "ravi");
    const realCreate = client.hrProbationReview.create;
    client.hrProbationReview.create = async (args: any) => {
      // Another replica claims Asha's final review between this run's read and its insert.
      if (args.data.userId === "asha" && args.data.checkpointDays === 89) {
        world.hrProbationReview.push({ id: "other-run", userId: "asha", checkpointDays: 89, dueOn: day(plus(4)), final: true, status: "PENDING", reviewerId: null, rating: null, recommendation: null, strengths: null, improvements: null, remindedAt: NOW, submittedAt: null, createdAt: NOW, updatedAt: NOW });
      }
      if (args.data.userId === "omar") throw Object.assign(new Error("Omar Test's row could not be written"), { code: "P1001" });
      return realCreate(args);
    };
    expect(await remind()).toEqual({ claimed: 3, notices: 3 });
    expect(sent.notices.map((n) => n.title)).toEqual(["Asha Test's 60-day review is due", "Zed Test's 60-day review is due", "Zed Test's final review is due"]);
    const failures = logged.filter((l) => l.includes("[hr-probation-review]"));
    expect(failures).toEqual(["[hr-probation-review] reminding for person omar failed: P1001"]);
    expect(logged.join("\n")).not.toContain("Omar Test");
  });

  it("People (HR) core or probation off: no read, no claim, no notice", async () => {
    onProbation("asha", "Asha Test", 85, 4, "ravi");
    for (const off of [() => (gate.coreOn = false), () => (gate.probationOn = false)]) {
      gate.coreOn = true;
      gate.probationOn = true;
      off();
      calls.length = 0;
      expect(await remind()).toEqual({ claimed: 0, notices: 0 });
      expect(calls.filter((c) => c.startsWith("user.") || c.startsWith("hrProbationReview."))).toEqual([]);
    }
    expect(world.hrProbationReview).toEqual([]);
    expect(sent.notices).toEqual([]);
  });

  it("at most 500 notices per org per run", async () => {
    // 260 people with two due reviews each: 520 reminders, 500 today and 20 tomorrow.
    for (let i = 0; i < 260; i += 1) onProbation(`p${String(i).padStart(3, "0")}`, `Person ${i} Test`, 85, 4, "ravi");
    expect(await remind()).toEqual({ claimed: 500, notices: 500 });
    expect(world.hrProbationReview).toHaveLength(500);
    expect(await remind(new Date(NOW.getTime() + DAY_MS))).toEqual({ claimed: 20, notices: 20 });
    expect(await remind(new Date(NOW.getTime() + 2 * DAY_MS))).toEqual({ claimed: 0, notices: 0 });
  });

  it("the cap counts dispatch attempts: failed sends still use it up (review NIT2)", async () => {
    sent.fail = true;
    for (let i = 0; i < 260; i += 1) onProbation(`p${String(i).padStart(3, "0")}`, `Person ${i} Test`, 85, 4, "ravi");
    // 520 due, every send fails: still 500 claims (500 attempts) today, the other 20 tomorrow; no success counted.
    expect(await remind()).toEqual({ claimed: 500, notices: 0 });
    expect(world.hrProbationReview).toHaveLength(500);
    expect(await remind(new Date(NOW.getTime() + DAY_MS))).toEqual({ claimed: 20, notices: 0 });
    expect(logged.filter((l) => l.includes("failed: ECONNREFUSED"))).toHaveLength(520);
  });

  it("a run's first claim goes through even when its recipients alone pass the cap; the next claim waits (review NIT2)", async () => {
    // Meera has no manager, and her HR fallback set is 503 people: more than the 500 cap on its own.
    const recipients = await import("../../src/services/hr-recipients.js");
    const many = Array.from({ length: 503 }, (_, i) => ({ id: `hr${String(i).padStart(3, "0")}`, name: `HR ${i} Test` }));
    vi.mocked(recipients.loadHrDigestRecipients).mockResolvedValueOnce(many).mockResolvedValueOnce(many);
    onProbation("meera", "Meera Test", 60, 5, null); // the 30-day review overdue, the final open
    expect(await remind()).toEqual({ claimed: 1, notices: 503 });
    expect(rowsOf("meera").map((r) => r.checkpointDays)).toEqual([30]);
    // The next day's run lets its first claim through again: the final review.
    expect(await remind(new Date(NOW.getTime() + DAY_MS))).toEqual({ claimed: 1, notices: 503 });
    expect(rowsOf("meera").map((r) => r.checkpointDays).sort((a, b) => a - b)).toEqual([30, 65]);
  });

  it("people are read once and review rows once, however many people (no N+1)", async () => {
    for (let i = 0; i < 20; i += 1) onProbation(`p${i}`, `Person ${i} Test`, 10, 80, "ravi");
    await remind();
    expect(calls.filter((c) => c === "user.findMany")).toHaveLength(2); // the people, then their managers
    expect(calls.filter((c) => c === "hrProbationReview.findMany")).toHaveLength(1);
  });
});

describe("the worker (C11)", () => {
  it("runs one org and logs its slug and counts only", async () => {
    onProbation("asha", "Asha Test", 85, 4, "ravi");
    expect(await run(() => worker.runHrProbationReviewRemindersForOrg(NOW))).toEqual({ claimed: 2, notices: 2 });
    expect(logged).toEqual(["[hr-probation-review] test-org: 2 review(s) due, 2 notice(s)."]);
    expect(typeof worker.startHrProbationReviewWorker).toBe("function");
  });
});
