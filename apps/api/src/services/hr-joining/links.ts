/**
 * The joiner's private link and the mails that carry one (programme phase 5 D5, D6). A link holds 256 random bits, of which only the
 * SHA-256 is stored, so each mail carries a link of its own; older links go on working, at most ten at a time.
 *
 * MAILS. What has to be sent is written on HrJoinerPortal.mailsDue in the transaction that causes it, and sent after the commit. A run
 * claims it under the joiner's lock for a quarter of an hour, so two replicas send one mail; one that did not leave is tried again by the
 * hourly worker, ten times. A link whose mail did not leave is deleted: nobody has it. After HR ended the access (accessEndedAt) nothing is
 * queued or sent, until HR sends a new link themselves.
 *
 * LOCKS: HrPreJoiner first, always (D3).
 */
import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { HR_JOINING_TOKEN_PATTERN } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { hrLetterDay } from "../hr-offers/terms.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { lockHrPreJoiner, type HrPreJoinerRow } from "../hr-pre-joiners/pre-joiner-lock.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { isSubModuleAllowed } from "../module-access.service.js";
import { hrJoinerEmail, type HrJoinerEmailKey } from "../mail-templates.js";
import { dispatchTransactional } from "../notify.service.js";
import { tenantBaseUrl } from "../workspace-directory.service.js";
import { hrPersonMail } from "./person-mail.js";
import { getHrJoiningSettings, hrJoinerRulesOf, hrJoiningTypeOf, type HrJoiningSettings } from "./settings.js";

type Tx = Prisma.TransactionClient;
export type HrJoinerMail = "LINK" | "REMINDER" | "AGAIN" | "ANSWER" | "BANK_CHANGED";
const TEMPLATE: Record<HrJoinerMail, HrJoinerEmailKey> = { LINK: "hr.joiner_link", REMINDER: "hr.joiner_reminder", AGAIN: "hr.joiner_again", ANSWER: "hr.joiner_answer", BANK_CHANGED: "hr.joiner_bank_changed" };

const DAY_MS = 86_400_000;
const LIVE_LINKS_MAX = 10;
const CLAIM_MS = 15 * 60_000;
export const HR_JOINER_MAIL_ATTEMPTS = 10;
const LOG = "[hr-joining]";

export const hrJoiningTokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const hrJoiningLinkDead = () =>
  new AppError(404, "This link does not work any more. Open the newest email from us. If you have joined already, sign in with your work account.", { code: "HR_JOINING_LINK" });

const liveWhere = (preJoinerId: string): Prisma.HrJoinerLinkWhereInput => ({ preJoinerId, endedAt: null, expiresOn: { gte: hrToday() } });
export const endHrJoinerLinksTx = (tx: Tx, preJoinerId: string, exceptId?: string) =>
  tx.hrJoinerLink.updateMany({ where: { preJoinerId, endedAt: null, ...(exceptId === undefined ? {} : { id: { not: exceptId } }) }, data: { endedAt: new Date() } });

/** Onboarding is on, and the plan still has the page the joiner's answers go to. */
const joinersOn = async () => (await isHrmsModuleOn("onboarding")) && (await isSubModuleAllowed("onboarding.joiners"));

/* ---------- Reading a token ---------- */

/** What an unlocked read may answer, and what the lock asks again. */
export async function hrJoinerOfToken(token: unknown): Promise<string> {
  const hash = typeof token === "string" && HR_JOINING_TOKEN_PATTERN.test(token) ? hrJoiningTokenHash(token) : null;
  const link = hash === null ? null : await prisma.hrJoinerLink.findUnique({ where: { tokenHash: hash }, select: { preJoinerId: true } });
  if (hash === null || link === null) throw hrJoiningLinkDead();
  const [on, settings] = await Promise.all([joinersOn(), getHrJoiningSettings()]);
  if (!on || !settings.portalEnabled || !(await isLiveTx(prisma, link.preJoinerId, hash))) throw hrJoiningLinkDead();
  return link.preJoinerId;
}

async function isLiveTx(db: Tx, preJoinerId: string, hash: string): Promise<boolean> {
  const [links, joiners] = await Promise.all([db.hrJoinerLink.count({ where: { ...liveWhere(preJoinerId), tokenHash: hash } }), db.hrPreJoiner.count({ where: { id: preJoinerId, status: "ACCEPTED", erasedAt: null } })]);
  return links > 0 && joiners > 0;
}

/** Locks the joiner and asks again whether the link still holds: a conversion, a withdrawal or a new link that came first ends it. */
export async function holdHrJoinerByToken(tx: Tx, preJoinerId: string, token: unknown): Promise<HrPreJoinerRow> {
  const joiner = await lockHrPreJoiner(tx, preJoinerId, "update");
  if (!(await isLiveTx(tx, preJoinerId, hrJoiningTokenHash(String(token))))) throw hrJoiningLinkDead();
  return joiner;
}

/** The last day of the links that work, or null. */
export async function lastHrJoinerLinkDay(db: Tx, preJoinerId: string): Promise<Date | null> {
  return (await db.hrJoinerLink.aggregate({ where: liveWhere(preJoinerId), _max: { expiresOn: true } }))._max.expiresOn;
}

/* ---------- The rules a joiner was given ---------- */

/** The joiner's row FOR UPDATE is held. The first call copies the rules; a changed employment type copies them again. */
export async function ensureHrJoinerPortalTx(tx: Tx, joiner: Pick<HrPreJoinerRow, "id" | "employmentType">, settings: HrJoiningSettings) {
  const portal = await tx.hrJoinerPortal.findUnique({ where: { preJoinerId: joiner.id } });
  const employmentType = hrJoiningTypeOf(joiner.employmentType);
  if (portal?.employmentType === employmentType) return portal;
  const copy = { employmentType, rules: hrJoinerRulesOf(settings, employmentType) as unknown as Prisma.InputJsonValue };
  return tx.hrJoinerPortal.upsert({ where: { preJoinerId: joiner.id }, create: { preJoinerId: joiner.id, ...copy }, update: copy });
}

/* ---------- Mails ---------- */

export const queueHrJoinerMailTx = async (tx: Tx, preJoinerId: string, mail: HrJoinerMail): Promise<void> => {
  const portal = await tx.hrJoinerPortal.findUnique({ where: { preJoinerId }, select: { mailsDue: true, accessEndedAt: true } });
  if (!portal || portal.accessEndedAt !== null) return;
  const due = [...new Set([...((portal.mailsDue as HrJoinerMail[] | null) ?? []), mail])];
  await tx.hrJoinerPortal.update({ where: { preJoinerId }, data: { mailsDue: due, mailDueAt: new Date(), mailAttempts: 0 }, select: { preJoinerId: true } });
};

interface Outgoing {
  preJoinerId: string;
  mail: HrJoinerMail;
  to: string;
  link: { id: string; token: string; expiresOn: Date } | null;
  name: string;
  joiningDate: Date;
}

/** A new link: a first one and a reminder start a new period, any other keeps the last day of the present one. */
async function newLinkTx(tx: Tx, preJoinerId: string, mail: HrJoinerMail, linkDays: number, byId: string | null) {
  const period = new Date(hrToday().getTime() + linkDays * DAY_MS);
  const present = mail === "LINK" || mail === "REMINDER" ? null : await lastHrJoinerLinkDay(tx, preJoinerId);
  const token = randomBytes(32).toString("base64url");
  const expiresOn = present ?? period;
  const { id } = await tx.hrJoinerLink.create({ data: { preJoinerId, tokenHash: hrJoiningTokenHash(token), expiresOn, reason: mail, createdById: byId }, select: { id: true } });
  const live = await tx.hrJoinerLink.findMany({ where: liveWhere(preJoinerId), orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true }, skip: LIVE_LINKS_MAX });
  if (live.length > 0) await tx.hrJoinerLink.updateMany({ where: { id: { in: live.map((l) => l.id) } }, data: { endedAt: new Date() } });
  return { id, token, expiresOn };
}

/** Never logged; `sensitive` keeps the body out of the mail log and the super admin's copy. */
async function deliver({ preJoinerId, mail, to, link, name, joiningDate }: Outgoing): Promise<boolean> {
  const vars: Record<string, string> = { name, companyName: await hrCompanyName() };
  if (link) Object.assign(vars, { lastDay: hrLetterDay(link.expiresOn), joiningLink: `${tenantBaseUrl()}/joining#${link.token}`, joiningDate: hrLetterDay(joiningDate) });
  const key = TEMPLATE[mail];
  try {
    return (await dispatchTransactional({ to, templateKey: key, vars, fallback: hrJoinerEmail(key, vars), skipBcc: true, sensitive: true, metadata: hrPersonMail(preJoinerId) })).ok;
  } catch (error) {
    console.error(`${LOG} a joiner's email failed: ${errorCodeOf(error)}`);
    return false;
  }
}

async function settle(preJoinerId: string, sent: { out: Outgoing; ok: boolean }[], attempts: number): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrPreJoiner\` WHERE id = ${preJoinerId} FOR UPDATE`;
    const gone = sent.filter((s) => !s.ok).flatMap((s) => s.out.link?.id ?? []);
    const left = sent.filter((s) => s.ok).flatMap((s) => s.out.link?.id ?? []);
    if (gone.length > 0) await tx.hrJoinerLink.deleteMany({ where: { id: { in: gone } } });
    if (left.length > 0) await tx.hrJoinerLink.updateMany({ where: { id: { in: left } }, data: { mailedAt: new Date() } });
    const portal = await tx.hrJoinerPortal.findUnique({ where: { preJoinerId }, select: { mailsDue: true, mailAttempts: true } });
    if (!portal) return;
    const done = new Set(sent.filter((s) => s.ok).map((s) => s.out.mail));
    const due = ((portal.mailsDue as HrJoinerMail[] | null) ?? []).filter((m) => !done.has(m));
    // Something queued while these were on their way has its own count and time.
    const over = due.length === 0 || (portal.mailAttempts === attempts && attempts >= HR_JOINER_MAIL_ATTEMPTS);
    await tx.hrJoinerPortal.update({ where: { preJoinerId }, data: over ? { mailsDue: [], mailDueAt: null } : { mailsDue: due }, select: { preJoinerId: true } });
  });
}

/** Sends what is due for one joiner. Never throws; the number of mails that left. */
export async function sendDueHrJoinerMails(preJoinerId: string): Promise<number> {
  try {
    const on = await joinersOn();
    const claimed = await hrOrgTransaction(async (tx) => {
      const joiner = await lockHrPreJoiner(tx, preJoinerId, "update");
      const portal = await tx.hrJoinerPortal.findUnique({ where: { preJoinerId } });
      const due = (portal?.mailsDue as HrJoinerMail[] | null) ?? [];
      const now = new Date();
      if (!portal || due.length === 0 || portal.mailDueAt === null || portal.mailDueAt > now) return null;
      const settings = await getHrJoiningSettings(tx);
      const { personalEmail } = await tx.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: { personalEmail: true } });
      if (joiner.status !== "ACCEPTED" || joiner.erasedAt !== null || personalEmail === null || portal.accessEndedAt !== null || !on || !settings.portalEnabled) {
        await tx.hrJoinerPortal.update({ where: { preJoinerId }, data: { mailsDue: [], mailDueAt: null }, select: { preJoinerId: true } });
        return null;
      }
      const attempts = portal.mailAttempts + 1;
      await tx.hrJoinerPortal.update({ where: { preJoinerId }, data: { mailDueAt: new Date(now.getTime() + CLAIM_MS), mailAttempts: attempts }, select: { preJoinerId: true } });
      const outgoing: Outgoing[] = [];
      for (const mail of due) {
        const link = mail === "BANK_CHANGED" ? null : await newLinkTx(tx, preJoinerId, mail, settings.linkDays, null);
        outgoing.push({ preJoinerId, mail, to: personalEmail, link, name: joiner.name, joiningDate: joiner.plannedJoinDate });
      }
      return { outgoing, attempts };
    });
    if (claimed === null) return 0;
    const sent: { out: Outgoing; ok: boolean }[] = [];
    for (const out of claimed.outgoing) sent.push({ out, ok: await deliver(out) });
    await settle(preJoinerId, sent, claimed.attempts);
    return sent.filter((s) => s.ok).length;
  } catch (error) {
    console.error(`${LOG} the emails of joiner ${preJoinerId} are still due: ${errorCodeOf(error)}`);
    return 0;
  }
}

export const sendHrJoinerMailsSoon = (preJoinerId: string): void => {
  runInBackground(sendDueHrJoinerMails(preJoinerId), "hr-joining");
};

/** In the transaction that made or accepted a joiner (D5). Whether a mail is due: the caller sends it after the commit. */
export async function queueFirstHrJoinerLinkTx(tx: Tx, preJoinerId: string): Promise<boolean> {
  const settings = await getHrJoiningSettings(tx);
  if (!settings.portalEnabled || !settings.sendAfterOffer || !hrKeyRingConfigured()) return false;
  const joiner = await tx.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: { id: true, employmentType: true, personalEmail: true } });
  if (joiner.personalEmail === null) return false;
  await ensureHrJoinerPortalTx(tx, joiner, settings);
  await queueHrJoinerMailTx(tx, preJoinerId, "LINK");
  return true;
}

/** After an accepted offer is committed. */
export async function sendFirstHrJoinerLink(offerId: string): Promise<void> {
  const offer = await prisma.hrOffer.findUnique({ where: { id: offerId }, select: { preJoinerId: true } });
  if (offer?.preJoinerId) await sendDueHrJoinerMails(offer.preJoinerId);
}

/* ---------- Sent by HR now ---------- */

/** true: it left. The links before it end only then, so a failed sending changes nothing. */
export async function mailHrJoinerLinkNow(preJoinerId: string, endOthers: boolean, byId: string, inTx: (tx: Tx, joiner: HrPreJoinerRow) => Promise<{ email: string; settings: HrJoiningSettings }>): Promise<boolean> {
  const out = await hrOrgTransaction(async (tx): Promise<Outgoing> => {
    const joiner = await lockHrPreJoiner(tx, preJoinerId, "update");
    const { email, settings } = await inTx(tx, joiner);
    await ensureHrJoinerPortalTx(tx, joiner, settings);
    return { preJoinerId, mail: "LINK", to: email, link: await newLinkTx(tx, preJoinerId, "LINK", settings.linkDays, byId), name: joiner.name, joiningDate: joiner.plannedJoinDate };
  });
  const ok = await deliver(out);
  await hrOrgTransaction(async (tx) => {
    await lockHrPreJoiner(tx, preJoinerId, "update");
    if (!ok) {
      await tx.hrJoinerLink.deleteMany({ where: { id: out.link!.id } });
      return;
    }
    await tx.hrJoinerLink.updateMany({ where: { id: out.link!.id }, data: { mailedAt: new Date() } });
    // HR's own new link opens the page again, unless somebody ended the access while it was on its way.
    const live = await tx.hrJoinerLink.count({ where: { id: out.link!.id, endedAt: null } });
    if (live > 0) await tx.hrJoinerPortal.updateMany({ where: { preJoinerId }, data: { accessEndedAt: null } });
    if (endOthers) await endHrJoinerLinksTx(tx, preJoinerId, out.link!.id);
    // A first link that was still waiting to be sent is this one.
    const portal = await tx.hrJoinerPortal.findUnique({ where: { preJoinerId }, select: { mailsDue: true } });
    const due = ((portal?.mailsDue as HrJoinerMail[] | null) ?? []).filter((m) => m !== "LINK");
    await tx.hrJoinerPortal.updateMany({ where: { preJoinerId }, data: { mailsDue: due, ...(due.length === 0 ? { mailDueAt: null } : {}) } });
  });
  return ok;
}
