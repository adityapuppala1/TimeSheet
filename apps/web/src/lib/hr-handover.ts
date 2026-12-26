/** Pure rules of the handover list: what was changed on screen, and what can be saved or handed over. */
import { HR_HANDOVER_APPLY_MAX, HR_HANDOVER_SAVE_MAX, type HrHandoverRow, type HrHandoverSaveInput } from "@timesheet/shared";

export interface HandoverEdit {
  newOwnerId: string | null;
  note: string;
}
export type HandoverEdits = Record<string, HandoverEdit>;

export const rowKey = (row: Pick<HrHandoverRow, "kind" | "itemId">) => `${row.kind}:${row.itemId}`;
export const editOf = (row: HrHandoverRow, edits: HandoverEdits): HandoverEdit => edits[rowKey(row)] ?? { newOwnerId: row.newOwner?.id ?? null, note: row.note };

export function changedRows(rows: readonly HrHandoverRow[], edits: HandoverEdits): HrHandoverSaveInput["items"] {
  return rows
    .filter((row) => {
      const edit = edits[rowKey(row)];
      return edit !== undefined && row.can.plan && (edit.newOwnerId !== (row.newOwner?.id ?? null) || edit.note.trim() !== row.note);
    })
    .map((row) => ({ kind: row.kind, itemId: row.itemId, seen: row.seen, ...editOf(row, edits) }));
}

export const chunks = <T>(items: readonly T[], size = HR_HANDOVER_SAVE_MAX): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/**
 * A line can be ticked as soon as it has a new owner on screen, saved or not: Hand over saves first. The server says
 * `can.apply` only for a saved line, so asking it alone would leave a fresh choice with a dead checkbox.
 */
export function canTick(row: HrHandoverRow, edits: HandoverEdits, mayApply: boolean): boolean {
  return mayApply && (row.state === "OPEN" || row.state === "PLANNED") && row.why === null && Boolean(editOf(row, edits).newOwnerId);
}

/** The chosen lines that have somebody to go to, as the server holds them now. */
export function applyItems(rows: readonly HrHandoverRow[], chosen: ReadonlySet<string>) {
  return rows
    .filter((row) => chosen.has(rowKey(row)) && row.can.apply && row.newOwner !== null && row.seen > 0)
    .slice(0, HR_HANDOVER_APPLY_MAX)
    .map((row) => ({ kind: row.kind, itemId: row.itemId, seen: row.seen }));
}

export const HIDDEN_TITLE: Record<HrHandoverRow["kind"], string> = {
  TICKET: "A ticket in a project you cannot open",
  PROJECT: "A project you cannot open",
  REPORT: "Somebody you cannot open",
  APPROVAL: "A request you cannot open"
};
