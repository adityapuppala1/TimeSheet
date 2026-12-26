/** Who hears about equipment (programme phase 5 D26, D28), after the commit and best effort. Its type and number only. */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { hrPersonMail } from "../hr-joining/person-mail.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { hrJoinerEmail, templates } from "../mail-templates.js";
import { dispatchNotification, dispatchTransactional } from "../notify.service.js";

const LOG = "[hr-assets]";

async function named(assetId: string): Promise<string> {
  const asset = await prisma.hrAsset.findUniqueOrThrow({ where: { id: assetId }, select: { code: true, typeId: true } });
  const type = await prisma.hrAssetType.findUnique({ where: { id: asset.typeId }, select: { name: true } });
  return `${type?.name ?? "Equipment"} ${asset.code}`;
}

async function send(userIds: readonly (string | null)[], title: string, body: string, link: string): Promise<void> {
  const ids = [...new Set(userIds.filter((id): id is string => id !== null))];
  const people = await prisma.user.findMany({ where: { id: { in: ids }, ...HR_ORG_PERSON_WHERE }, select: { id: true, name: true } });
  for (const person of people) {
    const vars = { name: person.name, subject: title, message: body };
    await dispatchNotification({ userId: person.id, category: "hr.asset", title, body, link, email: { templateKey: "hr.asset", vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path: link }) } } });
  }
}

async function quietly(what: string, id: string, work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error) {
    console.error(`${LOG} ${what} ${id} failed: ${errorCodeOf(error)}`);
    return false;
  }
}

const MINE = "/app/my-assets";

export const tellHrAssetIssued = (userId: string, assetIds: readonly string[]) =>
  quietly("the notice of issued asset", assetIds[0], async () => {
    const what = assetIds.length === 1 ? await named(assetIds[0]) : `${assetIds.length} items`;
    await send([userId], "Equipment was issued to you", `${what} was issued to you. Open My assets to confirm that you have it.`.replace("items was", "items were"), MINE);
  });

/** The one reminder after three days (D26), for all of it together. */
export const remindHrAssetConfirm = (userId: string, assetIds: readonly string[]) =>
  quietly("the confirmation reminder of asset", assetIds[0], async () => {
    const what = assetIds.length === 1 ? await named(assetIds[0]) : `the ${assetIds.length} items issued to you`;
    await send([userId], "Please confirm your equipment", `Open My assets to confirm that you have ${what}, or say what is not right.`, MINE);
  });

/** To whoever issued it, else to HR. What is wrong stands on the asset's page. */
export const tellHrAssetProblem = (assetId: string, issuedById: string | null) =>
  quietly("the problem notice of asset", assetId, async () => {
    const issuer = issuedById === null ? 0 : await prisma.user.count({ where: { id: issuedById, ...HR_ORG_PERSON_WHERE } });
    const to = issuer > 0 ? [issuedById] : (await loadHrDigestRecipients()).map((p) => p.id);
    await send(to, "Somebody reported a problem with equipment", `Open ${await named(assetId)} to see what is not right.`, `/app/people/assets/${assetId}`);
  });

export const askHrAssetBack = (userId: string, assetId: string) =>
  quietly("the return notice of asset", assetId, async () => send([userId], "Please return equipment", `Please return ${await named(assetId)}, or tell HR if you have already done so.`, MINE));

/** To the personal address of somebody who has left. */
export const askHrAssetBackByEmail = (person: { id: string; name: string; email: string }, assetId: string) =>
  quietly("the return email of asset", assetId, async () => {
    const vars = { name: person.name, companyName: await hrCompanyName(), asset: await named(assetId) };
    const result = await dispatchTransactional({ to: person.email, templateKey: "hr.asset_return", vars, fallback: hrJoinerEmail("hr.asset_return", vars), skipBcc: true, metadata: hrPersonMail(person.id) });
    if (!result.ok && result.status !== "QUEUED") throw new Error("not sent");
  });
