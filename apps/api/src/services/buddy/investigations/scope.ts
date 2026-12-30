/**
 * The sealed texts of a request, and the seal of what was approved.
 *
 * WHAT WAS APPROVED CAN'T GROW. The scope (asker, chats, first and last moment, days of access, and who is involved) is written down once and sealed with the
 * request's own key. Each decision seals the hash of that text with the person and the time. Every opening compares all of it with the rows
 * (`problemWith`): a row that was changed since, by whatever means, opens nothing.
 *
 * THE HASH SAYS NOTHING. The asker and the approvers get it before anybody may know whether a chat was found. So the scope has a random part;
 * without that somebody could try chat numbers until the hash fits.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { BUDDY_INVESTIGATION_LIMITS } from "@timesheet/shared";
import { BuddyKey, investigationMark, openInvestigationKey, openInvestigationText, sealInvestigationKey, sealInvestigationText } from "../../../utils/buddy-crypto.js";
import type { KeyHolder } from "../keys.js";
import { blob } from "../tx.js";
import { isWrongKeys } from "../workspace-key.js";

export const DAY_MS = 86_400_000;

export const INVESTIGATION = {
  id: true,
  askedById: true,
  state: true,
  wrappedKey: true,
  detailsEnc: true,
  scopeEnc: true,
  scopeHash: true,
  fromAt: true,
  toAt: true,
  days: true,
  entries: true,
  entriesMark: true,
  createdAt: true,
  lapsesAt: true,
  askedBehind: true,
  approvedAt: true,
  accessEndsAt: true,
  endedAt: true,
  endedById: true,
  closingEnc: true,
  chats: { orderBy: { position: "asc" }, select: { position: true, kind: true, result: true, chatId: true, namedEnc: true } },
  approvals: { orderBy: [{ at: "asc" }, { approverId: "asc" }], select: { approverId: true, decision: true, sealEnc: true, noteEnc: true, approverSince: true, chosenById: true, chosenBehind: true, confirmedById: true, confirmedBehind: true, behind: true, at: true } }
} as const satisfies Prisma.BuddyInvestigationSelect;
export type InvestigationRow = Prisma.BuddyInvestigationGetPayload<{ select: typeof INVESTIGATION }>;

export interface InvestigationCipher {
  seal: (text: string, item: string) => Uint8Array<ArrayBuffer>;
  /** null when there is none, or it does not open. */
  open: (stored: Uint8Array | null, item: string) => string | null;
  mark: (text: string) => string;
}
function cipher(key: BuddyKey, orgId: string, investigationId: string): InvestigationCipher {
  const ref = { orgId, investigationId };
  return {
    seal: (text, item) => blob(sealInvestigationText(text, ref, item, key)),
    open: (stored, item) => {
      if (stored === null) return null;
      try {
        return openInvestigationText(stored, ref, item, key);
      } catch (error) {
        if (isWrongKeys(error)) return null;
        throw error;
      }
    },
    mark: (text) => investigationMark(key, text)
  };
}
export function newInvestigationCipher({ orgId, workspaceKey }: KeyHolder, investigationId: string): { wrappedKey: string; cipher: InvestigationCipher } {
  const key = BuddyKey.random();
  return { wrappedKey: sealInvestigationKey(key, { orgId, investigationId }, workspaceKey), cipher: cipher(key, orgId, investigationId) };
}
export const investigationCipher = ({ orgId, workspaceKey }: KeyHolder, row: { id: string; wrappedKey: string }): InvestigationCipher => cipher(openInvestigationKey(row.wrappedKey, { orgId, investigationId: row.id }, workspaceKey), orgId, row.id);

export const DETAILS = "details";
export const SCOPE = "scope";
export const CLOSING = "closing";
export const namedItem = (position: number): string => `chat.${position}`;
const sealItem = (approverId: string): string => `approval.${approverId}`;
export const noteItem = (approverId: string): string => `note.${approverId}`;

export interface Details {
  title: string;
  reason: string;
  /** The days as they were asked for. The moments follow from them and the server's time zone then. */
  from: string;
  to: string;
}
export function readDetails(text: string | null): Details {
  return text === null ? { title: "", reason: "", from: "", to: "" } : (JSON.parse(text) as Details);
}
/** A chat as it was named. */
export interface Named {
  personIds: string[];
  /** Of a group. */
  name: string | null;
}
export const readNamed = (text: string | null): Named => (text === null ? { personIds: [], name: null } : (JSON.parse(text) as Named));

/* ---------- The scope ---------- */

type Scoped = Pick<InvestigationRow, "id" | "askedById" | "fromAt" | "toAt" | "days" | "createdAt" | "lapsesAt"> & { chats: readonly Pick<InvestigationRow["chats"][number], "position" | "kind" | "result" | "chatId">[] };
/** Always the same text for the same rows. `peopleHash`: of the sealed list of who is involved, which can be long. */
function scopeText(row: Scoped, salt: string, peopleHash: string): string {
  return JSON.stringify([2, salt, peopleHash, row.id, row.askedById, row.createdAt.getTime(), row.lapsesAt.getTime(), row.fromAt.getTime(), row.toAt.getTime(), row.days, row.chats.map((c) => [c.position, c.kind, c.result, c.chatId])]);
}
const hashOf = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
/** NAMED in the request, or a MEMBER of a chat that fitted it when it was made. */
export interface InvolvedPerson {
  userId: string;
  how: "NAMED" | "MEMBER";
}
const PEOPLE = "people";
const peopleText = (people: readonly { userId: string; how: string }[]): string => JSON.stringify(people.map((p) => [p.userId, p.how]).sort(([a], [b]) => (a < b ? -1 : 1)));
export function sealScope(row: Scoped, people: readonly InvolvedPerson[], words: InvestigationCipher): { scopeEnc: Uint8Array<ArrayBuffer>; scopeHash: string; peopleEnc: Uint8Array<ArrayBuffer> } {
  const list = peopleText(people);
  const text = scopeText(row, randomBytes(24).toString("hex"), hashOf(list));
  return { scopeEnc: words.seal(text, SCOPE), scopeHash: hashOf(text), peopleEnc: words.seal(list, PEOPLE) };
}
/** The rows are still what was sealed. */
export function isScopeWhole(row: InvestigationRow, words: InvestigationCipher): boolean {
  const text = words.open(row.scopeEnc, SCOPE);
  if (text === null || hashOf(text) !== row.scopeHash) return false;
  const [, salt, peopleHash] = (JSON.parse(text) as unknown[]).map(String);
  return scopeText(row, salt, peopleHash) === text;
}
/** The list of who is involved, as it was sealed, when it is the one the scope was sealed with. After `isScopeWhole`. */
export function sealedPeople(row: InvestigationRow, peopleEnc: Uint8Array, words: InvestigationCipher): InvolvedPerson[] | null {
  const [scope, list] = [words.open(row.scopeEnc, SCOPE), words.open(peopleEnc, PEOPLE)];
  if (scope === null || list === null || (JSON.parse(scope) as unknown[])[2] !== hashOf(list)) return null;
  return (JSON.parse(list) as [string, InvolvedPerson["how"]][]).map(([userId, how]) => ({ userId, how }));
}

interface Decided {
  approverId: string;
  decision: string;
  at: Date;
}
const decisionText = (hash: string, d: Decided): string => JSON.stringify([1, hash, d.approverId, d.decision, d.at.getTime()]);
export const sealDecision = (words: InvestigationCipher, hash: string, d: Decided): Uint8Array<ArrayBuffer> => words.seal(decisionText(hash, d), sealItem(d.approverId));
export const isDecisionWhole = (row: InvestigationRow, words: InvestigationCipher, d: InvestigationRow["approvals"][number]): boolean => words.open(d.sealEnc, sealItem(d.approverId)) === decisionText(row.scopeHash, d);

/** Do the approvals, and the time that follows from them, still stand as they were given? */
export function isApprovalWhole(row: InvestigationRow, words: InvestigationCipher): boolean {
  const { approvals, approvedAt, accessEndsAt } = row;
  if (approvedAt === null || accessEndsAt === null) return false;
  const given = approvals.filter((a) => a.decision === "APPROVED" && a.approverId !== row.askedById && isDecisionWhole(row, words, a));
  if (given.length !== approvals.length || new Set(given.map((a) => a.approverId)).size < BUDDY_INVESTIGATION_LIMITS.approvals) return false;
  // Access began with the last of them.
  return approvedAt.getTime() === Math.max(...given.map((a) => a.at.getTime())) && accessEndsAt.getTime() === approvedAt.getTime() + row.days * DAY_MS;
}
