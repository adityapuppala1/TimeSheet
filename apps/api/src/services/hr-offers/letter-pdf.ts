/** An offer letter as a PDF (programme phase 4 D19), made each time from the frozen version: nothing is stored until it is accepted. */
import PDFDocument from "pdfkit";
import { formatHrPay, hrPayTotal, type HrLetterPart, type HrOfferPay } from "@timesheet/shared";
import { createPdfKit, DOCUMENT_GEOMETRY, INK, REGULAR } from "../pdf-kit.js";
import { isHrPdfText } from "./terms.js";
import { pdfTurn } from "../../utils/pdf-turn.js";

const kit = createPdfKit(DOCUMENT_GEOMETRY);

const tidy = (text: string) => text.replaceAll("\r\n", "\n").replaceAll("\t", "    ");

/** The text between the pay tables, in order. null: a pay table. */
function blocksOf(parts: readonly HrLetterPart[]): (string | null)[] {
  const blocks: (string | null)[] = [];
  for (const part of parts) {
    const last = blocks.at(-1);
    if (part.kind === "PAY_TABLE") blocks.push(null);
    else if (typeof last === "string") blocks[blocks.length - 1] = last + tidy(part.text);
    else blocks.push(tidy(part.text));
  }
  return blocks;
}

function drawPay(doc: PDFKit.PDFDocument, pay: HrOfferPay): void {
  const rows = pay.lines.map((l) => [l.label, formatHrPay(l.amount, pay.currency)]);
  kit.table(doc, ["Pay for the year", "Amount"], [...rows, ["Total", formatHrPay(hrPayTotal(pay), pay.currency)]], [0.65, 0.35], { alignRight: [1] });
  doc.moveDown(0.8);
}

/** Lines between empty ones; the spaces that indent a line stay. */
function paragraphsOf(block: string): string[] {
  const paragraphs: string[][] = [[]];
  for (const line of block.split("\n")) {
    if (line.trim() === "") paragraphs.push([]);
    else paragraphs.at(-1)!.push(line);
  }
  return paragraphs.filter((lines) => lines.length > 0).map((lines) => lines.join("\n"));
}

/** `what`: another kind of letter in the same form, for example a staff letter, which may hold no pay. `compress: false` only for tests that
 *  read the text back. */
export function renderHrOfferLetter(letter: { company: string; code: string; parts: readonly HrLetterPart[]; pay: HrOfferPay | null; what?: string }, opts: { compress?: boolean } = {}): Promise<Buffer> {
  const title = letter.what ?? "Offer letter";
  return pdfTurn(() => new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, bufferPages: true, compress: opts.compress ?? true, info: { Title: `${title} ${letter.code}`, Author: letter.company } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.y = DOCUMENT_GEOMETRY.top + 12;
    for (const block of blocksOf(letter.parts)) {
      if (block === null) {
        if (letter.pay) drawPay(doc, letter.pay);
      } else {
        // One paragraph at a time, so that a page break falls between lines and not on top of the footer.
        for (const paragraph of paragraphsOf(block)) {
          kit.breakIfNeeded(doc);
          doc.font(REGULAR).fontSize(10.5).fillColor(INK).text(paragraph, DOCUMENT_GEOMETRY.left, doc.y, { width: kit.width, lineGap: 2.5 });
          doc.moveDown(0.7);
        }
      }
    }
    kit.decoratePages(doc, { watermark: false, headerText: isHrPdfText(letter.company) ? letter.company : undefined, footer: (page, total) => [{ left: `${letter.what ?? "Offer"} ${letter.code}`, right: `Page ${page} of ${total}` }] });
    doc.end();
  }));
}

export const hrOfferLetterFileName = (code: string) => `Offer letter ${code}.pdf`;
