/**
 * HRMS phase 6: Download my data as a PDF (plan 6 D12). It renders the SAME HrSubjectExport the JSON is, section by section in
 * the same order (hr-export.test.ts reads the section titles back out of the rendered file), so the two never drift. A4, the
 * house style (pdf-kit.ts), the TimeSphere watermark, "Page n of N".
 *
 * A section with up to four keys is one table (a row per record); a wider one is a Field / Value table per record. Days are
 * written "d MMM yyyy" and times "d MMM yyyy, HH:mm UTC". Nothing here reads the database or the clock.
 */
import PDFDocument from "pdfkit";
import type { HrExportSection, HrSubjectExport } from "@timesheet/shared";
import { BOLD, DOCUMENT_GEOMETRY, INK, createPdfKit } from "../pdf-kit.js";
import { pdfTurn } from "../../utils/pdf-turn.js";

const kit = createPdfKit(DOCUMENT_GEOMETRY);
const NARROW = 4;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

/** Labels for the keys people meet most; anything else is its camelCase split into words. */
const KEY_LABELS: Record<string, string> = {
  workEmail: "Work email",
  employeeCode: "Employee code",
  joinDate: "Joined",
  lastWorkingDate: "Last working day",
  dateOfBirth: "Date of birth",
  panLast4: "PAN",
  uanLast4: "UAN",
  esiLast4: "ESI number",
  aadhaarLast4: "Aadhaar",
  bankAccountLast4: "Bank account",
  bankIfsc: "IFSC",
  accountHolderName: "Account holder",
  previousWorkEmail: "Previous work email",
  workEmailChangedAt: "Work email changed",
  noticePeriodDays: "Notice period (days)",
  fieldLabel: "Field",
  beforeMasked: "Before",
  afterMasked: "After",
  createdAt: "Created",
  updatedAt: "Updated",
  decidedAt: "Decided",
  acknowledgedAt: "Accepted",
  ipAddress: "IP address",
  anchorDate: "Anchor day",
  templateName: "Checklist",
  dueDate: "Due",
  doneAt: "Done",
  submittedOn: "Submitted",
  policyLastDay: "Notice ends",
  proposedLastDay: "Proposed last day",
  rehireEligible: "Eligible for rehire",
  fnfStatus: "Full and final settlement",
  checkpointDays: "Checkpoint (days)",
  confirmedOn: "Confirmed",
  endDate: "Ends",
  lockedOn: "Locked on",
  lockedBy: "Locked by",
  lopDays: "Loss of pay days",
  wfhDays: "Work from home days"
};

export function hrExportKeyLabel(key: string): string {
  const known = KEY_LABELS[key];
  if (known) return known;
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function cellText(v: string | number | boolean | null): string {
  if (v === null) return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return String(v);
  const day = DAY.exec(v);
  if (day) return `${Number(day[3])} ${MONTHS[Number(day[2]) - 1]} ${day[1]}`;
  const time = TIME.exec(v);
  if (time) return `${Number(time[3])} ${MONTHS[Number(time[2]) - 1]} ${time[1]}, ${time[4]}:${time[5]} UTC`;
  return v;
}

function drawSection(doc: PDFKit.PDFDocument, s: HrExportSection): void {
  kit.sectionHeading(doc, s.title);
  if (s.note) kit.paragraph(doc, s.note);
  if (s.rows.length === 0) return;
  const keys = Object.keys(s.rows[0]);
  if (keys.length <= NARROW) {
    kit.table(
      doc,
      keys.map(hrExportKeyLabel),
      s.rows.map((r) => keys.map((k) => cellText(r[k] ?? null))),
      keys.map(() => 1 / keys.length)
    );
    return;
  }
  for (const row of s.rows) {
    kit.table(
      doc,
      ["Field", "Value"],
      Object.entries(row).map(([k, v]) => [hrExportKeyLabel(k), cellText(v)]),
      [0.35, 0.65]
    );
    doc.moveDown(0.4);
  }
}

/** The PDF of `data`. `compress: false` only for tests that read the text back. */
export function renderHrExportPdf(data: HrSubjectExport, opts: { compress?: boolean } = {}): Promise<Buffer> {
  return pdfTurn(() => new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, bufferPages: true, compress: opts.compress ?? true, info: { Title: "HR record", Author: "TimeSphere" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const title = data.edition === "hr" ? "HR record" : "My HR data";
    doc.font(BOLD).fontSize(18).fillColor(INK).text(title, DOCUMENT_GEOMETRY.left, DOCUMENT_GEOMETRY.top, { width: kit.width });
    doc.moveDown(0.3);
    for (const s of data.sections) drawSection(doc, s);
    kit.decoratePages(doc, { headerText: title, footer: (page, total) => [{ left: "TimeSphere · Confidential", right: `Page ${page} of ${total}` }] });
    doc.end();
  }));
}
