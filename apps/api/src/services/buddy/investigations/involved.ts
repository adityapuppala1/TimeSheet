/**
 * Are the people a request involves still those it was sealed with? Apart from scope.ts because it asks who was erased: the settings of Buddy Chat read that file,
 * AI reads the settings, and nothing AI reads may reach the records of people who left (hr-documents-ai-boundary.test.ts). Only deciding and reading use this.
 */
import { isHrUserErased } from "../../hr-erased.js";
import type { BuddyDb } from "../tx.js";
import { sealedPeople, type InvestigationCipher, type InvestigationRow } from "./scope.js";

/** Everybody who is involved still is, and nobody else. After `isScopeWhole`. Only a person who was erased since may be missing. */
export async function arePeopleWhole(db: BuddyDb, row: InvestigationRow, words: InvestigationCipher): Promise<boolean> {
  const { peopleEnc } = await db.buddyInvestigation.findUniqueOrThrow({ where: { id: row.id }, select: { peopleEnc: true } });
  const sealed = sealedPeople(row, peopleEnc, words);
  if (sealed === null) return false;
  const there = new Map((await db.buddyInvestigationPerson.findMany({ where: { investigationId: row.id }, select: { userId: true, how: true } })).map((p) => [p.userId, p.how]));
  const before = new Map<string, string>(sealed.map((p) => [p.userId, p.how]));
  if ([...there].some(([userId, how]) => before.get(userId) !== how)) return false;
  for (const userId of before.keys()) if (!there.has(userId) && !(await isHrUserErased(db, userId))) return false;
  return true;
}
