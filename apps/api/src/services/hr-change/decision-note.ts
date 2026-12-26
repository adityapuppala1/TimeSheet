/**
 * The note of a decision, where it is kept (follow-up of programme phase 8 D16). For the kinds about pay it is sealed with the HR key ring in
 * decisionNoteEnc, bound to the workspace, the request and the field, and decisionNote stays NULL. Every other kind keeps it in decisionNote,
 * and so does a pay request decided before the column existed: those are still read.
 */
import { HR_SEALED_NOTE_KINDS, type HrChangeKind } from "@timesheet/shared";
import { requireTenantContext } from "../../config/tenant-context.js";
import { decryptHrField, encryptHrField, getHrKeyRing } from "../../utils/hr-crypto.js";

const aad = (id: string) => ({ orgId: requireTenantContext().orgId, entity: "HrChangeRequest", id, field: "decisionNote" });
/** Shown for a sealed note whose key is gone. One such note must not take the whole list down. */
export const HR_NOTE_UNREADABLE = "This note can't be read right now.";

/** The two columns for a new note; null clears nothing, it is "no note". Without a key it throws: a note about pay is never stored readable. */
export function decisionNoteColumns(kind: HrChangeKind, requestId: string, note: string | null): { decisionNote: string | null; decisionNoteEnc?: string } {
  if (note === null || !HR_SEALED_NOTE_KINDS.includes(kind)) return { decisionNote: note };
  return { decisionNote: null, decisionNoteEnc: encryptHrField(note, aad(requestId), getHrKeyRing()) };
}

export function readDecisionNote(row: { id: string; decisionNote: string | null; decisionNoteEnc?: string | null }): string | null {
  if (!row.decisionNoteEnc) return row.decisionNote;
  try {
    return decryptHrField(row.decisionNoteEnc, aad(row.id), getHrKeyRing());
  } catch {
    // The id only: the cause is not ours to repeat.
    console.error(`[hr-change] the sealed note of request ${row.id} cannot be opened`);
    return HR_NOTE_UNREADABLE;
  }
}
