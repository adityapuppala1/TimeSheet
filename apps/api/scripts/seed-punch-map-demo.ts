/**
 * DEV ONLY — demo data for Attendance → Team → Map, so the map has something to show. Never run
 * against production: it refuses NODE_ENV=production and any database that is not on this machine.
 *
 *   cd apps/api
 *   npx tsx scripts/seed-punch-map-demo.ts            # seed (or re-seed: idempotent)
 *   npx tsx scripts/seed-punch-map-demo.ts --remove   # delete everything it wrote
 *
 * What it writes, into DATABASE_URL (the `default` tenant on a dev box), for TODAY:
 *   - Two work sites, "Head Office (Demo)" and "Riverside Studio (Demo)" (Bengaluru), upserted by name.
 *   - A punch-in today for up to eight demo people — the Celebrations demo people (@celebrations-demo
 *     .invalid) and the dev-seed accounts — at a mix of inside / near the edge / outside / far away /
 *     no location. Each is tagged externalRef = "punch-map-demo". A person who ALREADY has a real
 *     punch today is skipped, never overwritten.
 *   - The fake @celebrations-demo.invalid people get a home site; real dev accounts are not changed.
 * --remove deletes the tagged punches, clears the home site it set, and deletes the two demo sites.
 *
 * NO MAIL, NO AUDIT. A plain Prisma client: no route, no notification.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { mysqlAdapter } from "../src/utils/prisma-adapter.js";
import { haversineM } from "../src/services/attendance-site.service.js";

const TAG = "punch-map-demo";
const DEMO_DOMAIN = "celebrations-demo.invalid";
const DEV_EMAILS = ["employee@timesheet.local", "manager@timesheet.local", "alice@demo.test", "shared@demo.test"];
const SITES = [
  { name: "Head Office (Demo)", latitude: 12.975_8, longitude: 77.605_0, radiusM: 150 },
  { name: "Riverside Studio (Demo)", latitude: 12.935_2, longitude: 77.624_5, radiusM: 100 }
];

function refuseUnlessDev(url: string | undefined): void {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run: NODE_ENV=production. This script is for a dev database only.");
  if (!url) throw new Error("DATABASE_URL is not set.");
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) throw new Error(`Refusing to run: DATABASE_URL points at ${host}, not this machine.`);
}

function todayKey(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TZ || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** A point `m` metres from (lat, lng) on compass bearing `deg`. */
function offset(lat: number, lng: number, m: number, deg: number) {
  const b = (deg * Math.PI) / 180;
  const dLat = (m * Math.cos(b)) / 111_195;
  const dLng = (m * Math.sin(b)) / (111_195 * Math.cos((lat * Math.PI) / 180));
  return { lat: Number((lat + dLat).toFixed(6)), lng: Number((lng + dLng).toFixed(6)) };
}

/** [site index, metres from its centre, bearing, accuracy] or null for "no location". */
const PLAN: Array<[number, number, number, number] | null> = [
  [0, 40, 30, 12], // inside Head Office
  [1, 60, 200, 18], // inside Riverside
  [0, 185, 110, 20], // near: 35 m past the edge
  [1, 210, 320, 150], // near: 110 m past, but ±150 m fix
  [0, 470, 250, 15], // outside: 320 m past
  [1, 2_500, 80, 25], // outside, 2.4 km past
  [0, 38_000, 15, 30], // far outlier, ~38 km
  null // no location
];

async function main() {
  refuseUnlessDev(process.env.DATABASE_URL);
  const remove = process.argv.includes("--remove");
  const prisma = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL!) });
  try {
    const siteNames = SITES.map((s) => s.name);
    if (remove) {
      const r = await prisma.attendanceRecord.deleteMany({ where: { externalRef: TAG } });
      const sites = await prisma.attendanceSite.findMany({ where: { name: { in: siteNames } }, select: { id: true } });
      const u = await prisma.user.updateMany({ where: { siteId: { in: sites.map((s) => s.id) } }, data: { siteId: null } });
      const s = await prisma.attendanceSite.deleteMany({ where: { name: { in: siteNames } } });
      console.log(`Removed ${r.count} demo punches, ${s.count} demo sites, cleared ${u.count} home sites.`);
      return;
    }

    const sites = [];
    for (const s of SITES) sites.push(await prisma.attendanceSite.upsert({ where: { name: s.name }, update: { ...s, enabled: true }, create: { ...s, enabled: true } }));

    const people = await prisma.user.findMany({
      where: { deletedAt: null, OR: [{ email: { endsWith: `@${DEMO_DOMAIN}` } }, { email: { in: DEV_EMAILS } }] },
      select: { id: true, email: true, name: true },
      orderBy: { email: "asc" },
      take: PLAN.length
    });
    const today = todayKey();
    const workDate = new Date(`${today}T00:00:00Z`);
    let written = 0;
    for (const [i, p] of people.entries()) {
      const plan = PLAN[i];
      const existing = await prisma.attendanceRecord.findUnique({ where: { userId_workDate: { userId: p.id, workDate } }, select: { externalRef: true } });
      if (existing && existing.externalRef !== TAG) {
        console.log(`  skip ${p.email}: already has a real punch today`);
        continue;
      }
      const site = plan ? sites[plan[0]] : null;
      const point = plan && site ? offset(Number(site.latitude), Number(site.longitude), plan[1], plan[2]) : null;
      const inside = point && site ? haversineM(point, { lat: Number(site.latitude), lng: Number(site.longitude) }) <= site.radiusM : false;
      const data = {
        punchInAt: new Date(`${today}T0${3 + (i % 4)}:${String(10 + i * 6).padStart(2, "0")}:00Z`),
        source: "WEB" as const,
        lat: point?.lat ?? null,
        lng: point?.lng ?? null,
        accuracyM: plan ? plan[3] : null,
        siteLabel: point ? (inside ? `At ${site!.name}` : "Outside work sites") : null,
        externalRef: TAG,
        voidedAt: null
      };
      await prisma.attendanceRecord.upsert({ where: { userId_workDate: { userId: p.id, workDate } }, update: data, create: { userId: p.id, workDate, ...data } });
      if (p.email.endsWith(`@${DEMO_DOMAIN}`)) await prisma.user.update({ where: { id: p.id }, data: { siteId: sites[i % 2].id } });
      written += 1;
      console.log(`  ${p.name}: ${plan ? `${plan[1]} m from ${site!.name}` : "no location"}`);
    }
    console.log(`Seeded ${sites.length} demo sites and ${written} demo punches for ${today}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
