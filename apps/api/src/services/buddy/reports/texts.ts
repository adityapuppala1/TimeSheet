/** The sealed texts of a report, each bound to the report and to its place in it. */
import { BUDDY_REPORT_LIMITS, buddyReportReasons, type BuddyReportProof, type BuddyReportReason } from "@timesheet/shared";
import { BuddyKey, openFileKey, openReportKey, openReportText, sealFileKey, sealReportKey, sealReportText } from "../../../utils/buddy-crypto.js";
import type { KeyHolder } from "../keys.js";
import { blob } from "../tx.js";
import { isWrongKeys } from "../workspace-key.js";

export interface ReportCipher {
  seal: (text: string, item: string) => Uint8Array<ArrayBuffer>;
  /** null when there is none, or it does not open. */
  open: (stored: Uint8Array | null, item: string) => string | null;
  /** The key of a copied file, wrapped and opened. `fileId`: fileCopy(place). */
  sealFile: (key: BuddyKey, fileId: string) => string;
  openFile: (wrapped: string, fileId: string) => BuddyKey;
}
function cipher(key: BuddyKey, orgId: string, reportId: string): ReportCipher {
  const ref = { orgId, reportId };
  return {
    seal: (text, item) => blob(sealReportText(text, ref, item, key)),
    open: (stored, item) => {
      if (stored === null) return null;
      try {
        return openReportText(stored, ref, item, key);
      } catch (error) {
        if (isWrongKeys(error)) return null;
        throw error;
      }
    },
    sealFile: (fileKey, fileId) => sealFileKey(fileKey, { ...ref, fileId }, key),
    openFile: (wrapped, fileId) => openFileKey(wrapped, { ...ref, fileId }, key)
  };
}
export function newReportCipher({ orgId, workspaceKey }: KeyHolder, reportId: string): { wrappedKey: string; cipher: ReportCipher } {
  const key = BuddyKey.random();
  return { wrappedKey: sealReportKey(key, { orgId, reportId }, workspaceKey), cipher: cipher(key, orgId, reportId) };
}
export const reportCipher = ({ orgId, workspaceKey }: KeyHolder, report: { id: string; wrappedKey: string }): ReportCipher => cipher(openReportKey(report.wrappedKey, { orgId, reportId: report.id }, workspaceKey), orgId, report.id);

export const DETAILS = "details";
export const NOTE = "note";
export const copyItem = (n: number): string => `copy.${n}`;
/** A file of the reported message, by its place. */
export const fileCopy = (place: number): string => `file.${place}`;
/** Of an event: a new one has no number before it is stored, so it is its time and kind. */
export const eventItem = (what: string, at: Date): string => `event.${what}.${at.getTime()}`;

/** 0 the reported message, 1 to 5 the ones before it, and this one: the text as it was removed. */
export const AS_REMOVED = 9;
export const isEarlier = (n: number): boolean => n >= 1 && n <= BUDDY_REPORT_LIMITS.earlier;

export interface ReportDetails {
  reason: BuddyReportReason;
  /** Of a group. */
  chatName: string | null;
  /** Only of a private report: whose message it is, once more. */
  authorId: string | null;
}
export function readDetails(text: string | null): ReportDetails {
  const none: ReportDetails = { reason: "OTHER", chatName: null, authorId: null };
  if (text === null) return none;
  const held = JSON.parse(text) as Partial<ReportDetails>;
  return { reason: buddyReportReasons.find((r) => r === held.reason) ?? none.reason, chatName: held.chatName ?? null, authorId: held.authorId ?? null };
}

/** A copy of a private message: the text exactly as it was sent, never as HTML. What the server found out about it is sealed with it: nobody who can only write into the tables makes a proof of
 *  something that had none, or hangs a proven text on another person. */
export interface PrivateCopy {
  text: string;
  proof: BuddyReportProof;
  /** By the person who was reported. Otherwise the reporter wrote it. */
  byAuthor: boolean;
}
export const writePrivateCopy = (copy: PrivateCopy): string => JSON.stringify(copy);
/** null: its writer was erased, or it does not open. */
export const readPrivateCopy = (opened: string | null): PrivateCopy | null => (opened === null ? null : (JSON.parse(opened) as PrivateCopy));
