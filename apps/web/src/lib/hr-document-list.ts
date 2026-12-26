/**
 * Pure rules for showing a person's HR documents: grouping, the summary line, what can still be added.
 * Nothing here decides a right: actions come from the server's `can` (lib/hr-document-actions.ts).
 */
import {
  HR_COMPANY_POLICY_TYPE_CODE,
  HR_DOCUMENT_CATEGORY_LABELS,
  permissions,
  type HrDocumentCategory,
  type HrDocumentTypeView,
  type HrDocumentView
} from "@timesheet/shared";
import { formatDocumentSize } from "./hr-documents";

/** Group order: what a new starter hands over first, the managed and catch-all groups last. */
export const HR_DOCUMENT_CATEGORY_ORDER: readonly HrDocumentCategory[] = ["IDENTITY", "ADDRESS", "EDUCATION", "EMPLOYMENT", "MEDICAL", "POLICY_ACK", "OTHER"];

/** Items by category in the fixed order; empty groups are left out and each group keeps the list's own order. */
export function groupByCategory<T>(items: readonly T[], categoryOf: (item: T) => HrDocumentCategory): Array<{ category: HrDocumentCategory; label: string; items: T[] }> {
  return HR_DOCUMENT_CATEGORY_ORDER.map((category) => ({
    category,
    label: HR_DOCUMENT_CATEGORY_LABELS[category],
    items: items.filter((item) => categoryOf(item) === category)
  })).filter((g) => g.items.length > 0);
}

export const documentName = (doc: Pick<HrDocumentView, "type" | "label">): string => (doc.label ? `${doc.type.name}: ${doc.label}` : doc.type.name);

/** Types this viewer may try to upload; the server is the backstop. */
export function uploadableTypes(types: readonly HrDocumentTypeView[], mode: "self" | "hr", held: readonly string[]): HrDocumentTypeView[] {
  // Policy files belong to the policy library: HR is never offered the seeded COMPANY_POLICY (nor any POLICY_ACK type), which the server would refuse.
  const live = types.filter((t) => !t.archived && t.category !== "POLICY_ACK" && t.code !== HR_COMPANY_POLICY_TYPE_CODE);
  if (mode === "self") return live.filter((t) => t.employeeCanUpload);
  const sensitive = held.includes(permissions.HR_DOCUMENTS_SENSITIVE);
  return live.filter((t) => sensitive || !t.restricted);
}

const liveTypeIds = (docs: readonly HrDocumentView[]) => docs.filter((d) => !d.deleted).map((d) => d.type.id);

/** `addable`: what an upload may still create (a one-per-person type on file is left out). `missing`: the ones the person could
 *  upload themself and has nothing on file for (letters the system files are never "not uploaded yet"). */
export function typesStillOpen(types: readonly HrDocumentTypeView[], docs: readonly HrDocumentView[]) {
  const onFile = new Set(liveTypeIds(docs));
  const addable = types.filter((t) => t.allowSeveral || !onFile.has(t.id));
  return { addable, missing: addable.filter((t) => t.employeeCanUpload && !onFile.has(t.id)) };
}

/** One-per-person types that hold more than one live document (older data, or the switch turned off). Nothing is deleted. */
export function doubledTypes(types: readonly HrDocumentTypeView[], docs: readonly HrDocumentView[]): Array<{ name: string; count: number }> {
  const ids = liveTypeIds(docs);
  return types
    .filter((t) => !t.allowSeveral && t.category !== "POLICY_ACK")
    .map((t) => ({ name: t.name, count: ids.filter((id) => id === t.id).length }))
    .filter((t) => t.count > 1);
}

export function documentsSummary(docs: readonly HrDocumentView[], missing: number): string {
  const live = docs.filter((d) => !d.deleted);
  const of = (status: HrDocumentView["status"]) => live.filter((d) => d.status === status).length;
  const part = (count: number, text: string) => (count > 0 ? `${count} ${text}` : null);
  return [
    `${live.length} ${live.length === 1 ? "document" : "documents"}`,
    part(of("VERIFIED"), "verified"),
    part(of("PENDING"), "waiting for HR"),
    part(of("REJECTED"), "not accepted"),
    part(missing, "not uploaded yet")
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "Compressed 3.4 MB → 556 KB", or null when nothing was saved (or the size before is unknown). */
export function compressionNote(doc: { sizeBytes: number; originalSizeBytes: number | null }): string | null {
  if (doc.originalSizeBytes === null || doc.originalSizeBytes <= doc.sizeBytes) return null;
  return `Compressed ${formatDocumentSize(doc.originalSizeBytes)} → ${formatDocumentSize(doc.sizeBytes)}`;
}

/** When the type list does not hold the document's type (archived since, say): its rules as the document view knows them. */
export function typeRulesOf(doc: HrDocumentView, types: readonly HrDocumentTypeView[]): HrDocumentTypeView {
  return (
    types.find((t) => t.id === doc.type.id) ??
    ({
      id: doc.type.id,
      name: doc.type.name,
      category: doc.type.category,
      restricted: doc.type.restricted,
      maskedCopyOnly: doc.type.maskedCopyOnly,
      hasExpiry: doc.expiresOn !== null,
      requiresVerification: doc.status !== "NOT_REQUIRED",
      employeeCanUpload: true
    } as HrDocumentTypeView)
  );
}
