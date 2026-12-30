/** Opens, with the server's own keys, the two things of Private chat that the server seals: its half of each storage key, and the reports. Started by run.mjs in the folder of the API. */
import { writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { controlPrisma } from "../../../../api/src/config/control-prisma.js";
import { tenantContext } from "../../../../api/src/config/tenant-context.js";
import { copyItem, DETAILS, NOTE, reportCipher } from "../../../../api/src/services/buddy/reports/texts.js";
import { getWorkspaceKey } from "../../../../api/src/services/buddy/workspace-key.js";
import { BuddyKey, openPrivateShare } from "../../../../api/src/utils/buddy-crypto.js";
import { mysqlAdapter } from "../../../../api/src/utils/prisma-adapter.js";
import { at } from "./evidence.ts";

const client = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL!) });
const org = await controlPrisma.organization.findUniqueOrThrow({ where: { slug: "default" } });
await tenantContext.run({ orgId: org.id, orgSlug: org.slug, client } as never, async () => {
  const workspaceKey = await getWorkspaceKey(org.id);
  const devices = await client.buddyPrivateDevice.findMany({ where: { shareEnc: { not: null } } });
  const shares = devices.map((one) => ({ device: one.id, hex: BuddyKey.bytesOf(openPrivateShare(one.shareEnc!, { orgId: org.id, userId: one.userId, deviceId: one.id }, workspaceKey)).toString("hex") }));
  const reports = (await client.buddyReport.findMany({ include: { copies: true } })).flatMap((report) => {
    const cipher = reportCipher({ orgId: org.id, workspaceKey }, report);
    return [
      { column: "BuddyReport.detailsEnc", text: cipher.open(report.detailsEnc, DETAILS) },
      { column: "BuddyReport.noteEnc", text: report.noteEnc && cipher.open(report.noteEnc, NOTE) },
      ...report.copies.map((copy) => ({ column: "BuddyReportCopy.bodyEnc", text: copy.bodyEnc && cipher.open(copy.bodyEnc, copyItem(copy.n)) }))
    ];
  });
  writeFileSync(at("unsealed.json"), JSON.stringify({ shares, reports }));
});
process.exit(0);
