/**
 * DEV ONLY — demo data for the Celebrations page (/app/celebrations), so the cards can be seen
 * without waiting for a real birthday. Never run against production: it refuses NODE_ENV=production
 * and any database that is not on this machine.
 *
 *   cd apps/api
 *   npx tsx scripts/seed-celebrations-demo.ts            # seed (or re-seed: idempotent)
 *   npx tsx scripts/seed-celebrations-demo.ts --remove   # soft-delete the "(Demo)" people again
 *
 * What it writes, into DATABASE_URL (the `default` tenant on a dev box), relative to TODAY:
 *   - Four sample accounts that already exist in the dev seed (manager@ / employee@timesheet.local,
 *     alice@ / shared@demo.test) get a birthday and a join date. Their job title is filled only
 *     when they have none.
 *   - Fifteen clearly fake people, "<name> (Demo)" (four spread over the month, eleven making two busy
 *     days: 8 people on today+6 and 3 on today+9, for the calendar's avatar stack), at @celebrations-demo.invalid (a reserved TLD, so
 *     no mail can ever reach anyone), with an unusable random password. The tag goes AFTER the
 *     name because the stored note greets the first word of it ("Happy birthday, Priya").
 *   - The stored notes of everyone it touches are cleared, so they are written again from the
 *     current names and dates on the next page load.
 *   Dates cover today, this week and the next 30 days, with 1-, 5- and 10+-year anniversaries.
 *
 * NO MAIL. It writes with a plain Prisma client: no route, no notification, no welcome email.
 * Celebrations never email anyone anyway (the wishes notification is in-app only).
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { mysqlAdapter } from "../src/utils/prisma-adapter.js";

const DEMO_DOMAIN = "celebrations-demo.invalid";
const DAY_MS = 86_400_000;

function refuseUnlessDev(url: string | undefined): string {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run: NODE_ENV=production. This script is for a dev database only.");
  if (!url) throw new Error("DATABASE_URL is not set.");
  const parsed = new URL(url);
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname)) {
    throw new Error(`Refusing to run: DATABASE_URL points at ${parsed.hostname}, not this machine.`);
  }
  return parsed.pathname.replace(/^\//, "");
}

/** Today in the server's zone (TZ), as the app counts it. */
function todayKey(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TZ || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** A date `offset` days from today, moved back `yearsAgo` years: "the day this occasion falls on". */
function occasion(today: string, offset: number, yearsAgo: number): Date {
  const d = new Date(new Date(`${today}T00:00:00Z`).getTime() + offset * DAY_MS);
  d.setUTCFullYear(d.getUTCFullYear() - yearsAgo);
  return d;
}

interface Person {
  email: string;
  name: string;
  designation: string;
  /** Birthday: days from today, and an age the page never shows. */
  birthday: [offset: number, yearsAgo: number];
  /** Join date: days from today, and the years of service it makes. */
  joined: [offset: number, years: number];
  /** GitHub login, demo people only, so the card's @handle can be seen (admins only see it). */
  github?: string;
}

/** Existing dev-seed accounts. Never the real people on the box. */
const EXISTING: Person[] = [
  { email: "employee@timesheet.local", name: "Dev Patel", designation: "Software Engineer", birthday: [0, 32], joined: [11, 5] },
  { email: "manager@timesheet.local", name: "Mira Kapoor", designation: "Engineering Manager", birthday: [19, 41], joined: [1, 10] },
  { email: "alice@demo.test", name: "Alice Defaultonly", designation: "Product Designer", birthday: [23, 33], joined: [-2, 1] },
  { email: "shared@demo.test", name: "Sam at Default Org", designation: "Customer Success Lead", birthday: [27, 36], joined: [8, 3] }
];

/** New, plainly fake people. */
const DEMO: Person[] = [
  { email: `priya.sharma@${DEMO_DOMAIN}`, name: "Priya Sharma (Demo)", github: "tsdemo-priya", designation: "Senior QA Engineer", birthday: [14, 36], joined: [0, 5] },
  { email: `rahul.verma@${DEMO_DOMAIN}`, name: "Rahul Verma (Demo)", designation: "Backend Engineer", birthday: [2, 35], joined: [27, 8] },
  { email: `ananya.iyer@${DEMO_DOMAIN}`, name: "Ananya Iyer (Demo)", designation: "Frontend Engineer", birthday: [3, 30], joined: [20, 1] },
  { email: `karthik.rao@${DEMO_DOMAIN}`, name: "Karthik Rao (Demo)", github: "tsdemo-karthik", designation: "Principal Architect", birthday: [25, 38], joined: [12, 12] }
];

/** Busy days, for the Calendar's avatar stack and day list: 8 people on one day (5 birthdays, 3 anniversaries)
 *  and 3 on another. Each person's other occasion is parked months out, so it never lands on a busy day. */
const BUSY_A = 6;
const BUSY_B = 9;
const busy = (n: number, name: string, designation: string, birthday: Person["birthday"], joined: Person["joined"]): Person => ({
  email: `${name.split(" ")[0].toLowerCase()}.${n}@${DEMO_DOMAIN}`,
  name: `${name} (Demo)`,
  designation,
  birthday,
  joined
});
DEMO.push(
  busy(1, "Meera Nair", "Data Analyst", [BUSY_A, 29], [150, 2]),
  busy(2, "Arjun Menon", "DevOps Engineer", [BUSY_A, 34], [160, 4]),
  busy(3, "Sana Khan", "UX Researcher", [BUSY_A, 27], [170, 1]),
  busy(4, "Vikram Singh", "Sales Manager", [BUSY_A, 40], [180, 7]),
  busy(5, "Ishita Bose", "HR Business Partner", [BUSY_A, 31], [190, 3]),
  busy(6, "Rohan Das", "Support Engineer", [200, 28], [BUSY_A, 5]),
  busy(7, "Neha Joshi", "Finance Controller", [210, 37], [BUSY_A, 10]),
  busy(8, "Tarun Gill", "Security Analyst", [220, 33], [BUSY_A, 2]),
  busy(9, "Lakshmi Pillai", "Product Manager", [BUSY_B, 35], [230, 6]),
  busy(10, "Omar Siddiqui", "Mobile Engineer", [BUSY_B, 30], [240, 1]),
  busy(11, "Zoya Mehta", "Technical Writer", [250, 26], [BUSY_B, 5])
);

async function main() {
  const dbName = refuseUnlessDev(process.env.DATABASE_URL);
  const remove = process.argv.includes("--remove");
  // Prisma 7 connects through a driver adapter, as config/prisma.ts does.
  const prisma = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL!) });
  try {
    if (remove) {
      const r = await prisma.user.updateMany({ where: { email: { endsWith: `@${DEMO_DOMAIN}` }, deletedAt: null }, data: { deletedAt: new Date(), status: "INACTIVE" } });
      console.log(`[${dbName}] soft-deleted ${r.count} demo people. The dates on the existing sample accounts are left as they are.`);
      return;
    }

    const today = todayKey();
    console.log(`[${dbName}] seeding celebrations demo data around ${today}`);
    const employee = await prisma.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });

    for (const p of EXISTING) {
      const row = await prisma.user.findUnique({ where: { email: p.email }, select: { id: true, designation: true, deletedAt: true } });
      if (!row || row.deletedAt) {
        console.log(`  skip ${p.email} (not in this database)`);
        continue;
      }
      await prisma.user.update({
        where: { id: row.id },
        data: {
          dateOfBirth: occasion(today, ...p.birthday),
          joinDate: occasion(today, ...p.joined),
          celebrationsOptOut: false,
          ...(row.designation ? {} : { designation: p.designation })
        }
      });
      console.log(`  updated ${p.name}`);
    }

    for (const p of DEMO) {
      const dates = { dateOfBirth: occasion(today, ...p.birthday), joinDate: occasion(today, ...p.joined), designation: p.designation, githubUsername: p.github ?? null, celebrationsOptOut: false };
      const existing = await prisma.user.findUnique({ where: { email: p.email }, select: { id: true } });
      if (existing) {
        await prisma.user.update({ where: { id: existing.id }, data: { ...dates, name: p.name, status: "ACTIVE", deletedAt: null } });
        console.log(`  refreshed ${p.name}`);
        continue;
      }
      await prisma.user.create({
        data: {
          ...dates,
          name: p.name,
          email: p.email,
          roleId: employee.id,
          status: "ACTIVE",
          // Nobody knows this password, so the account cannot be signed in to.
          passwordHash: await bcrypt.hash(randomBytes(24).toString("hex"), 10),
          mustChangePassword: true,
          onboardingCompletedAt: new Date(),
          userRoles: { create: { roleId: employee.id } }
        }
      });
      console.log(`  created ${p.name}`);
    }
    // Fresh notes for everyone touched: a note is written once per occasion and kept, so one
    // stored under an earlier name or date would otherwise stay.
    const touched = await prisma.user.findMany({ where: { email: { in: [...EXISTING, ...DEMO].map((p) => p.email) } }, select: { id: true } });
    const cleared = await prisma.celebrationMessage.deleteMany({ where: { userId: { in: touched.map((u) => u.id) } } });
    console.log(`  cleared ${cleared.count} stored notes`);
    console.log("Done. Open /app/celebrations (Attendance & Leave on, Birthdays & anniversaries on).");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
