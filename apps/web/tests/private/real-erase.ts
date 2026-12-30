/** Erases what Buddy Chat has of a person, as the HR erase does it, on the database of real.mjs. Started by real.spec.ts, with the id of the person. */
import { PrismaClient } from "@prisma/client";
import { mysqlAdapter } from "../../../api/src/utils/prisma-adapter.js";
import { eraseBuddyTx } from "../../../api/src/services/buddy/subject-record.js";

const { DATABASE_URL = "" } = process.env;
if (!DATABASE_URL.endsWith(":34190/real_tenant")) throw new Error("Only for the database of real.mjs.");
const prisma = new PrismaClient({ adapter: mysqlAdapter(DATABASE_URL) });
await prisma.$transaction((tx) => eraseBuddyTx(tx, process.argv[2], new Date()));
await prisma.$disconnect();
process.exit(0);
