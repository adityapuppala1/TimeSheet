/**
 * DEV ONLY — demo departments, managers and home sites for Attendance → Team filters, so the filter
 * bar, group headers and sorts have something to show. Refuses NODE_ENV=production and any database
 * that is not on this machine.
 *
 *   cd apps/api
 *   npx tsx scripts/seed-team-filters-demo.ts            # seed (idempotent; re-running changes nothing)
 *   npx tsx scripts/seed-team-filters-demo.ts --remove   # put back exactly what was there before
 *
 * What it changes, in DATABASE_URL (the `default` tenant on a dev box): ONLY the fake Celebrations
 * demo people (@celebrations-demo.invalid). Each gets a department, a manager (one of the dev
 * MANAGER accounts, when they exist) and a home site (the punch-map demo sites, when they exist).
 * Real accounts are never edited. Before the first change it saves every touched person's previous
 * department / managerId / siteId to ~/.timesphere-team-filters-demo.json; --remove restores them
 * from that file and deletes it.
 *
 * NO MAIL, NO AUDIT. A plain Prisma client: no route, no notification.
 */
import "dotenv/config";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { mysqlAdapter } from "../src/utils/prisma-adapter.js";

const DEMO_DOMAIN = "celebrations-demo.invalid";
const BACKUP = join(homedir(), ".timesphere-team-filters-demo.json");
const DEPARTMENTS = ["Engineering", "Sales", "Design", "Operations", null] as const;
const MANAGER_EMAILS = ["manager@timesheet.local", "shared@demo.test"];
const SITE_NAMES = ["Head Office (Demo)", "Riverside Studio (Demo)"];

function refuseUnlessDev(url: string | undefined): void {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run: NODE_ENV=production. This script is for a dev database only.");
  if (!url) throw new Error("DATABASE_URL is not set.");
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) throw new Error(`Refusing to run: DATABASE_URL points at ${host}, not this machine.`);
}

type Backup = Record<string, { department: string | null; managerId: string | null; siteId: string | null }>;

async function main() {
  refuseUnlessDev(process.env.DATABASE_URL);
  const prisma = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL!) } as never);
  try {
    if (process.argv.includes("--remove")) {
      if (!existsSync(BACKUP)) {
        console.log("Nothing to remove: no backup file at", BACKUP);
        return;
      }
      const backup = JSON.parse(readFileSync(BACKUP, "utf8")) as Backup;
      for (const [id, prev] of Object.entries(backup)) {
        // The site may have been deleted since the backup (seed-punch-map-demo --remove deletes its demo sites);
        // the FK is ON DELETE SET NULL, so a missing site restores as null instead of failing the whole undo.
        const siteGone = prev.siteId && !(await prisma.attendanceSite.findUnique({ where: { id: prev.siteId }, select: { id: true } }));
        await prisma.user.updateMany({ where: { id }, data: siteGone ? { ...prev, siteId: null } : prev });
      }
      rmSync(BACKUP);
      console.log(`Restored ${Object.keys(backup).length} demo people and removed ${BACKUP}.`);
      return;
    }

    const people = await prisma.user.findMany({
      where: { email: { endsWith: `@${DEMO_DOMAIN}` }, deletedAt: null },
      select: { id: true, email: true, department: true, managerId: true, siteId: true },
      orderBy: { email: "asc" }
    });
    if (people.length === 0) {
      console.log(`No @${DEMO_DOMAIN} people found. Run scripts/seed-celebrations-demo.ts first.`);
      return;
    }
    const managers = await prisma.user.findMany({ where: { email: { in: MANAGER_EMAILS }, deletedAt: null }, select: { id: true, email: true } });
    const sites = await prisma.attendanceSite.findMany({ where: { name: { in: SITE_NAMES } }, select: { id: true, name: true }, orderBy: { name: "asc" } });

    // Save the "before" once: a re-run must not overwrite it with already-seeded values.
    if (!existsSync(BACKUP)) {
      const backup: Backup = {};
      for (const p of people) backup[p.id] = { department: p.department, managerId: p.managerId, siteId: p.siteId };
      writeFileSync(BACKUP, JSON.stringify(backup, null, 2));
    }

    // Deterministic by position, so a re-run writes the same values. Some people are left without a
    // manager or site on purpose: the "No manager" / "No site" buckets need members.
    let i = 0;
    for (const p of people) {
      const department = DEPARTMENTS[i % DEPARTMENTS.length];
      const managerId = managers.length && i % 4 !== 3 ? managers[i % managers.length].id : null;
      const siteId = sites.length && i % 5 !== 4 ? sites[i % sites.length].id : null;
      await prisma.user.update({ where: { id: p.id }, data: { department, managerId, siteId } });
      i += 1;
    }
    console.log(`Seeded ${people.length} demo people (managers: ${managers.map((m) => m.email).join(", ") || "none"}; sites: ${sites.map((s) => s.name).join(", ") || "none"}).`);
    console.log(`Undo: npx tsx scripts/seed-team-filters-demo.ts --remove  (backup: ${BACKUP})`);
  } finally {
    await prisma.$disconnect();
  }
}

await main();
