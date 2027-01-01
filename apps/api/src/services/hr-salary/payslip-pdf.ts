/** Pure: the payslip of one person and one approved month as a PDF. Every figure comes in as text and nothing is worked out here. */
import PDFDocument from "pdfkit";
import { HR_SALARY_SETTLEMENT_PART_LABELS, type HrSalaryLine, type HrSalaryResultView, type HrSalarySettlementPart } from "@timesheet/shared";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { BOLD, BRAND, createPdfKit, DANGER, DOCUMENT_GEOMETRY, INK, MUTED, REGULAR } from "../pdf-kit.js";
import { isHrPdfText } from "../hr-offers/terms.js";
import { dayInWords, salaryState } from "./core.js";
import { pdfTurn } from "../../utils/pdf-turn.js";

export interface Payslip {
  company: string;
  month: string;
  number: string;
  person: { name: string; employeeCode: string | null; jobTitle: string | null };
  approvedOn: string;
  paidOn: string | null;
  notChecked: string | null;
  approvalEnded: string | null;
  figures: NonNullable<HrSalaryResultView["figures"]>;
  /** Later months that hold a correction of this one. */
  correctedIn: readonly string[];
  /** Of a final settlement: its two payments. null: a month. */
  settlement: { lastDay: string; payments: ReadonlyArray<{ part: HrSalarySettlementPart; amount: string; dueOn: string; paidOn: string | null }> } | null;
}
const titleOf = (p: Payslip) => `${p.settlement === null ? "Payslip for" : "Final settlement,"} ${payrollMonthLabel(p.month)}`;
const paidText = (day: string | null) => (day === null ? "Not recorded yet" : dayInWords(day));
const paidSentence = (day: string | null) => (day === null ? "The payment is not recorded yet." : `Paid on ${dayInWords(day)}.`);
/** Each payment in one line: what, how much is in its own column, by when, and when it was made. */
const paymentRows = ({ payments }: NonNullable<Payslip["settlement"]>) =>
  payments.filter((x) => !isZero(x.amount)).map((x) => [`${HR_SALARY_SETTLEMENT_PART_LABELS[x.part]}. Due by ${dayInWords(x.dueOn)}. ${paidSentence(x.paidOn)}`, rupeesShown(x.amount)]);

/** "Rs 1,00,000.00": the fonts of a PDF have no rupee sign. */
export function rupeesShown(amount: string): string {
  const [, minus, whole, paise] = /^(-?)(\d+)\.(\d{2})$/.exec(amount)!;
  // The last three digits, and the rest in twos.
  const groups = [whole.slice(-3)];
  for (let rest = whole.slice(0, -3); rest !== ""; rest = rest.slice(0, -2)) groups.unshift(rest.slice(-2));
  return `${minus}Rs ${groups.join(",")}.${paise}`;
}

const kit = createPdfKit(DOCUMENT_GEOMETRY);
/**
 * A heading never stands alone at the foot of a page: it goes with its table, or with the first rows of a long one. The table begins a new
 * page by itself when the head of it has no room, and the heading would stay behind.
 */
const [HEADING, TABLE_HEAD, ROW, KEPT_ROWS] = [44, 80, 34, 3];
const keepTogether = (doc: PDFKit.PDFDocument, rows: number) => kit.breakIfNeeded(doc, Math.min(DOCUMENT_GEOMETRY.pageBreakY - HEADING - TABLE_HEAD, DOCUMENT_GEOMETRY.contentBottom - HEADING - (Math.min(rows, KEPT_ROWS) + 1) * ROW));
const isZero = (amount: string) => /^-?0\.00$/.test(amount);
const above = (label: string, amount: string): string[][] => (isZero(amount) ? [] : [[label, rupeesShown(amount)]]);

/** Every text the payslip shows, in the order it shows them: a test reads the same list. */
export function payslipParts(p: Payslip) {
  const f = p.figures;
  const rows = (lines: readonly HrSalaryLine[]) => lines.map((l) => [l.label, rupeesShown(l.amount)]);
  const facts = [
    ["Name", p.person.name],
    ...(p.person.employeeCode === null ? [] : [["Employee code", p.person.employeeCode]]),
    ...(p.person.jobTitle === null ? [] : [["Job title", p.person.jobTitle]]),
    ["Month", payrollMonthLabel(p.month)],
    ...(p.settlement === null ? [] : [["Last working day", dayInWords(p.settlement.lastDay)]]),
    ["Approved on", dayInWords(p.approvedOn)],
    ...(p.settlement === null ? [["Paid on", paidText(p.paidOn)]] : []),
    ["Payslip number", p.number]
  ];
  const notes = [
    ...(f.owedReason === null ? [] : [f.owedReason]),
    ...(isZero(f.taxNotTaken) ? [] : [`Income tax of ${rupeesShown(f.taxNotTaken)} did not fit in this month's pay.`]),
    ...(p.correctedIn.length === 0 ? [] : [`This month was corrected later. The difference is in the payslip of ${p.correctedIn.map(payrollMonthLabel).join(", ")}. This payslip stays as it was approved.`]),
    ...(f.expenses.length + f.returned.length === 0 ? [] : ["Expenses that were repaid and contributions that were returned are not pay."])
  ];
  return {
    warnings: [p.notChecked, p.approvalEnded].filter((t) => t !== null),
    facts,
    tables: [
      { title: "Earnings", rows: rows(f.earnings), total: [["Gross pay", rupeesShown(f.gross)]] },
      { title: "Also paid out, not pay", rows: [...rows(f.expenses), ...rows(f.returned)], total: [] },
      { title: "Deductions", rows: rows(f.deductions), total: [["All deductions", rupeesShown(f.deductionsTotal)]] },
      { title: "Net pay", rows: [...above("Rounding", f.rounding), ...above("You still owe", f.owed)], total: [["Net pay", rupeesShown(f.netPay)]] },
      { title: "Paid in two parts", rows: p.settlement === null ? [] : paymentRows(p.settlement), total: [] },
      { title: "Paid by the employer on top, not taken from you", rows: rows(f.employerCosts), total: [["All employer's shares", rupeesShown(f.employerCostsTotal)]] }
    ].filter((t) => t.rows.length + t.total.length > 0),
    notes
  };
}

/** The fonts every PDF reader has hold no other alphabet. A gap where a name belongs would be worse than this answer. */
function assertShown(p: Payslip, parts: ReturnType<typeof payslipParts>): void {
  if (!isHrPdfText(p.person.name)) throw salaryState("The file can only show letters of the Latin alphabet, and the name has others. The figures are in the app.");
  const bad = [...parts.tables.flatMap((t) => t.rows.map((r) => r[0])), ...parts.facts.map((r) => r[1]), ...parts.notes].some((t) => !isHrPdfText(t));
  if (bad) throw salaryState("The file can only show letters of the Latin alphabet, and the name of a line of pay has others. The figures are in the app.");
}

export function renderPayslip(p: Payslip, opts: { compress?: boolean } = {}): Promise<Buffer> {
  const parts = payslipParts(p);
  assertShown(p, parts);
  const company = isHrPdfText(p.company) ? p.company : "";
  return pdfTurn(() => new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, bufferPages: true, compress: opts.compress ?? true, info: { Title: `Payslip ${p.number}`, Author: company || "TimeSphere" } });
    const chunks: Buffer[] = [];
    doc.on("data", (b: Buffer) => chunks.push(b));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const line = (text: string, font: string, size: number, color: string) => doc.font(font).fontSize(size).fillColor(color).text(text, DOCUMENT_GEOMETRY.left, doc.y, { width: kit.width });
    doc.y = 60;
    if (company !== "") line(company, REGULAR, 12, MUTED);
    line(titleOf(p), BOLD, 20, BRAND);
    doc.moveDown(0.5);
    for (const text of parts.warnings) line(text, BOLD, 11, DANGER);
    doc.moveDown(0.5);
    kit.table(doc, ["About", ""], parts.facts, [0.4, 0.6]);
    for (const t of parts.tables) {
      keepTogether(doc, t.rows.length + t.total.length);
      kit.sectionHeading(doc, t.title);
      kit.table(doc, ["", "Amount"], [...t.rows, ...t.total], [0.7, 0.3], { alignRight: [1] });
    }
    doc.moveDown(0.8);
    for (const text of parts.notes) {
      kit.breakIfNeeded(doc);
      line(text, REGULAR, 9, INK);
      doc.moveDown(0.3);
    }
    kit.decoratePages(doc, { watermark: false, headerText: company || undefined, footer: (page, total) => [{ left: `Payslip ${p.number}`, right: `${p.notChecked ?? "Made by TimeSphere"}  Page ${page} of ${total}` }] });
    doc.end();
  }));
}
