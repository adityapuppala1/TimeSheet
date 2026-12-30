/** Two more people for real-report.spec.ts: those of real.spec.ts end with one of them erased. Copies of the demo employee, on the database of real.mjs. */
import { PrismaClient } from "@prisma/client";
import { mysqlAdapter } from "../../../api/src/utils/prisma-adapter.js";

const { DATABASE_URL = "" } = process.env;
if (!DATABASE_URL.endsWith(":34190/real_tenant")) throw new Error("Only for the database of real.mjs.");
const prisma = new PrismaClient({ adapter: mysqlAdapter(DATABASE_URL) });
const { passwordHash, roleId, timezone, onboardingCompletedAt, emailVerifiedAt } = await prisma.user.findUniqueOrThrow({ where: { email: "employee@timesheet.local" } });
for (const [name, email, phoneNumber] of [["Asha Rao", "asha@timesheet.local", "+12125550111"], ["Ben Thomas", "ben@timesheet.local", "+12125550112"]])
  await prisma.user.create({ data: { name, email, phoneNumber, passwordHash, roleId, status: "ACTIVE", timezone, onboardingCompletedAt, emailVerifiedAt } });
// The menu shows it, so it would be in the pictures.
await prisma.project.updateMany({ data: { name: "Website" } });
await prisma.$disconnect();
process.exit(0);
