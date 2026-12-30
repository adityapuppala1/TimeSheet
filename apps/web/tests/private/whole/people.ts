/** Makes the people of cast.ts on the database of run.mjs, copies of the demo employee, and the planted ones. */
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { PrismaClient } from "@prisma/client";
import { mysqlAdapter } from "../../../../api/src/utils/prisma-adapter.js";
import { cast, PLANTED, TURNS } from "./cast.ts";
import { newMark } from "./evidence.ts";

const { DATABASE_URL = "", CONTROL_DATABASE_URL = "" } = process.env;
if (!DATABASE_URL.endsWith(":34390/whole_tenant")) throw new Error("Only for the database of run.mjs.");
const prisma = new PrismaClient({ adapter: mysqlAdapter(DATABASE_URL) });
const { passwordHash, roleId, timezone, onboardingCompletedAt, emailVerifiedAt } = await prisma.user.findUniqueOrThrow({ where: { email: "employee@timesheet.local" } });
const people = [...TURNS.flatMap((turn) => Object.values(cast(turn))), { name: `Planted ${newMark("plant: a name", "PLANT")}`, email: PLANTED }];
for (const [n, { name, email }] of people.entries())
  await prisma.user.create({ data: { name, email, phoneNumber: `+121255501${String(n + 10)}`, passwordHash, roleId, status: "ACTIVE", timezone, onboardingCompletedAt, emailVerifiedAt } });
await prisma.$disconnect();
// Bytes in a table of their own, in both databases: squeezed, and as UTF-16 in the middle of noise.
for (const [where, url] of [["tenant", DATABASE_URL], ["control", CONTROL_DATABASE_URL]]) {
  const db = new PrismaClient({ adapter: mysqlAdapter(url) });
  await db.$executeRawUnsafe("CREATE TABLE whole_plant (id INT PRIMARY KEY, held LONGBLOB)");
  await db.$executeRawUnsafe("INSERT INTO whole_plant VALUES (1, ?), (2, ?)", gzipSync(newMark(`plant: ${where}, gzip in a binary column`, "PLANT")), Buffer.concat([randomBytes(101), Buffer.from(newMark(`plant: ${where}, UTF-16 in a binary column`, "PLANT"), "utf16le"), randomBytes(99)]));
  await db.$disconnect();
}
process.exit(0);
