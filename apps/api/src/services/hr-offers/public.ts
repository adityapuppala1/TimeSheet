/**
 * What the holder of an offer's link reads and answers (programme phase 4 D24, D25). A token that is malformed, unknown, replaced,
 * revised, withdrawn, expired or erased is one and the same 404; whether the job or the module is still on does not matter: an offer
 * that was sent is a promise. The last day counts to its end in the workspace's day, looked at again under the lock.
 */
import {
  HR_OFFER_READ_DAYS,
  HR_OFFER_TOKEN_PATTERN,
  hrPublicOfferAcceptSchema,
  hrPublicOfferDeclineSchema,
  hrSameLetterName,
  type HrPublicOffer
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { getHrHiringSettings, readHrHiringSettingsTx, type HrHiringSettings } from "../hr-hiring/settings.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrOfferVersionOf, lockHrOffer, lockHrOfferParties, type HrOfferRecord } from "./access.js";
import { acceptHrOfferTx, afterHrAnswer, declineHrOfferTx, type HrAnswerable, type HrAnswerer } from "./answers.js";
import { hrOfferLetterFileName, renderHrOfferLetter } from "./letter-pdf.js";
import { openHrOfferVersion } from "./secrets.js";
import { hrOfferTokenHash } from "./sending.js";
import { dayOfDate } from "./terms.js";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export const hrOfferLinkDead = () => new AppError(404, "This link does not work any more. Ask the person who sent it to you for a new one.", { code: "HR_OFFER_LINK" });
const alreadyAnswered = () => new AppError(409, "This offer was answered already. Reload the page to see the answer.", { code: "HR_OFFER_ANSWERED" });
const wrongName = () => new AppError(422, "Type your name exactly as it is in the letter.", { code: "HR_OFFER_NAME" });

type State = HrPublicOffer["state"];

/** null: the link shows nothing. */
function stateOf(offer: Pick<HrOfferRecord, "status" | "expiresOn" | "answeredAt" | "erasedAt">, now: Date): State | null {
  if (offer.erasedAt !== null) return null;
  if (offer.status === "SENT") return offer.expiresOn >= hrToday() ? "OPEN" : null;
  if (offer.status !== "ACCEPTED" && offer.status !== "DECLINED") return null;
  return offer.answeredAt !== null && offer.answeredAt.getTime() + HR_OFFER_READ_DAYS * HR_DAY_MS > now.getTime() ? offer.status : null;
}

async function offerOf(token: unknown): Promise<{ offer: HrOfferRecord; state: State }> {
  const offer = typeof token === "string" && HR_OFFER_TOKEN_PATTERN.test(token) ? await prisma.hrOffer.findUnique({ where: { tokenHash: hrOfferTokenHash(token) } }) : null;
  const state = offer && stateOf(offer, new Date());
  if (!offer || !state) throw hrOfferLinkDead();
  return { offer, state };
}

/** The frozen version, and nothing that was changed since. */
async function letterOf(offer: HrOfferRecord) {
  const version = await hrOfferVersionOf(prisma, offer);
  const stored = await openHrOfferVersion(version.id);
  if (!stored?.letter.parts) throw hrOfferLinkDead();
  return { version, parts: stored.letter.parts, pay: stored.pay };
}

async function viewOf(offer: HrOfferRecord, state: State): Promise<HrPublicOffer> {
  const [{ version, parts, pay }, company, { careers }] = await Promise.all([letterOf(offer), hrCompanyName(), getHrHiringSettings()]);
  return {
    company,
    accent: careers.accent || null,
    state,
    code: offer.code,
    letterName: version.letterName,
    designation: version.designation,
    joiningDate: dayOfDate(version.joiningDate),
    expiresOn: dayOfDate(offer.expiresOn),
    extended: offer.expiresOn > version.expiresOn,
    parts,
    pay,
    answeredAt: offer.answeredAt?.toISOString() ?? null
  };
}

/** The first reading is noted: that the link was opened, not by whom. */
async function noteOpened(offer: HrOfferRecord, tokenHash: string): Promise<void> {
  const now = new Date();
  await hrOrgTransaction(async (tx) => {
    const { count } = await tx.hrOffer.updateMany({ where: { id: offer.id, status: "SENT", tokenHash, openedAt: null }, data: { openedAt: now } });
    if (count > 0) await tx.hrOfferEvent.create({ data: { offerId: offer.id, kind: "OPENED", at: now, byId: null, version: offer.version }, select: { id: true } });
  });
}

export async function readHrPublicOffer(token: unknown): Promise<HrPublicOffer> {
  const { offer, state } = await offerOf(token);
  const view = await viewOf(offer, state);
  if (state === "OPEN" && offer.openedAt === null) await noteOpened(offer, hrOfferTokenHash(String(token)));
  return view;
}

export async function readHrPublicOfferLetter(token: unknown): Promise<{ bytes: Buffer; fileName: string }> {
  const { offer } = await offerOf(token);
  const [{ parts, pay }, company] = await Promise.all([letterOf(offer), hrCompanyName()]);
  return { bytes: await renderHrOfferLetter({ company, code: offer.code, parts, pay }), fileName: hrOfferLetterFileName(offer.code) };
}

/* ---------- Answering ---------- */

const candidate = (ipHash: string): HrAnswerer => ({ byId: null, provenance: { actorType: "SYSTEM", actorLabel: "The candidate" }, ipHash, how: null });

/** Runs `write` once. The same answer again is a success that writes nothing; the other one is 409. */
async function answer(token: unknown, wanted: "ACCEPTED" | "DECLINED", write: (tx: Tx, locked: HrAnswerable, settings: HrHiringSettings) => Promise<void>): Promise<HrPublicOffer> {
  const { offer: found } = await offerOf(token);
  const tokenHash = hrOfferTokenHash(String(token));
  const wrote = await hrOrgTransaction(async (tx) => {
    const settings = await readHrHiringSettingsTx(tx);
    const parties = await lockHrOfferParties(tx, found);
    const offer = await lockHrOffer(tx, found.id);
    // Replaced, revised, withdrawn or past its day since it was read.
    const same = (await tx.hrOffer.count({ where: { id: found.id, tokenHash } })) > 0;
    const state = offer && same ? stateOf(offer, new Date()) : null;
    if (!offer || !parties || state === null) throw hrOfferLinkDead();
    if (state !== "OPEN") {
      if (state === wanted) return false;
      throw alreadyAnswered();
    }
    if (parties.application.status !== "ACTIVE" || parties.application.erasedAt !== null) throw hrOfferLinkDead();
    await write(tx, { offer, ...parties }, settings);
    return true;
  });
  if (wrote) afterHrAnswer(found.id, wanted, null);
  const { offer, state } = await offerOf(token);
  return viewOf(offer, state);
}

export async function acceptHrPublicOffer(token: unknown, body: unknown, ipHash: string): Promise<HrPublicOffer> {
  const { offer: found } = await offerOf(token);
  const { name } = hrPublicOfferAcceptSchema.parse(body);
  if (!hrSameLetterName(name, (await hrOfferVersionOf(prisma, found)).letterName)) throw wrongName();
  // A frozen version never changes, and a token belongs to one version: the name checked here is the name accepted below.
  return answer(token, "ACCEPTED", (tx, locked, settings) => acceptHrOfferTx(tx, locked, settings, candidate(ipHash), new Date()));
}

export async function declineHrPublicOffer(token: unknown, body: unknown, ipHash: string): Promise<HrPublicOffer> {
  await offerOf(token);
  const input = hrPublicOfferDeclineSchema.parse(body);
  return answer(token, "DECLINED", (tx, locked) => declineHrOfferTx(tx, locked, input, candidate(ipHash), new Date()));
}
