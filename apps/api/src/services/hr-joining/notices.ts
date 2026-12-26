/** Who hears about joining (programme phase 5 D12, D13, D19, D20), after the commit and best effort. In-app only: a name and no detail. */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { dispatchInAppToMany } from "../notify.service.js";

async function quietly(what: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(`[hr-joining] ${what} failed: ${errorCodeOf(error)}`);
  }
}

async function tellHr(joiner: { id: string; name: string }, title: string, body: string): Promise<void> {
  const userIds = (await loadHrDigestRecipients()).map((p) => p.id);
  await dispatchInAppToMany({ userIds, category: "hr.joining_update", title, body: `${joiner.name} ${body}`, link: `/app/people/onboarding/${joiner.id}` });
}
export const tellHrOfQuestion = (joiner: { id: string; name: string }) => quietly("the notice of a question", () => tellHr(joiner, "A joiner asked a question", "asked something on their joining page."));
export const tellHrCannotJoin = (joiner: { id: string; name: string }) =>
  quietly("the notice that somebody cannot join", () => tellHr(joiner, "Somebody says they cannot join", "told us on their joining page that they cannot join. Talk to them, then withdraw them if that is right."));
export const tellHrDetailsGivenUp = (joiner: { id: string; name: string }) =>
  quietly("the notice of details that were not sent", () => tellHr(joiner, "Details could not be sent for approval", "gave bank, tax or identity details before joining, and they could not be sent for approval. Ask them to enter these in My HR profile."));

async function tellPerson(userId: string, title: string, body: string, link: string): Promise<void> {
  const active = await prisma.user.count({ where: { id: userId, ...HR_ORG_PERSON_WHERE } });
  if (active > 0) await dispatchInAppToMany({ userIds: [userId], category: "hr.joining_update", title, body, link });
}
export const tellDetailsNotApproved = (userId: string) =>
  quietly("the notice of details", () => tellPerson(userId, "Please enter your details again", "The details you gave before joining were not approved. Enter them in My HR profile.", "/app/profile/hr"));
export const tellLetterReady = (userId: string) => quietly("the notice of a letter", () => tellPerson(userId, "A letter is ready for you", "HR issued a letter to you. You find it with your documents.", "/app/profile/hr"));
