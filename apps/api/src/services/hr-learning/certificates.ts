/** The certificate of a course: a row with the names of that day. The PDF is drawn each time it is opened; nothing is stored. */
import type { HrLearningCertificate } from "@prisma/client";
import PDFDocument from "pdfkit";
import type { HrLearningCertificateRow } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { BOLD, BRAND, createPdfKit, DOCUMENT_GEOMETRY, INK, MUTED, REGULAR } from "../pdf-kit.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { isHrPdfText } from "../hr-offers/terms.js";
import { dayOf } from "../hr-training/core.js";
import { assertLearner, assertLearningWriter, auditLearning, learningNotFound, learningState, type HrLearningActor } from "./core.js";
import { pdfTurn } from "../../utils/pdf-turn.js";

export const certificateRow = (c: HrLearningCertificate): HrLearningCertificateRow => ({ id: c.id, number: c.number, courseTitle: c.courseTitle, issuedOn: dayOf(c.issuedOn)!, expiresOn: dayOf(c.expiresOn) });

const kit = createPdfKit(DOCUMENT_GEOMETRY);
const longDay = (day: Date) => day.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function renderLearningCertificate(c: Pick<HrLearningCertificate, "number" | "personName" | "courseTitle" | "issuedOn" | "expiresOn">, company: string, opts: { compress?: boolean } = {}): Promise<Buffer> {
  // The fonts every PDF reader has hold no other alphabet. An empty place where the name belongs would be worse than this answer.
  const bad = ([["name", c.personName], ["course title", c.courseTitle]] as const).find(([, text]) => !isHrPdfText(text));
  if (bad) throw learningState(`The file can only show letters of the Latin alphabet, and the ${bad[0]} has others. The certificate itself is valid: its number is ${c.number}.`);
  return pdfTurn(() => new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, bufferPages: true, compress: opts.compress ?? true, info: { Title: `Certificate ${c.number}`, Author: isHrPdfText(company) ? company : "TimeSphere" } });
    const chunks: Buffer[] = [];
    doc.on("data", (b: Buffer) => chunks.push(b));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const line = (text: string, font: string, size: number, color: string, gap: number) => {
      doc.font(font).fontSize(size).fillColor(color).text(text, DOCUMENT_GEOMETRY.left, doc.y, { width: kit.width, align: "center" });
      doc.moveDown(gap);
    };
    doc.y = 200;
    line("Certificate", BOLD, 30, BRAND, 1.2);
    line("This is to confirm that", REGULAR, 12, MUTED, 0.8);
    line(c.personName, BOLD, 22, INK, 0.8);
    line("has completed the course", REGULAR, 12, MUTED, 0.8);
    line(c.courseTitle, BOLD, 18, INK, 1.5);
    line(`Completed on ${longDay(c.issuedOn)}`, REGULAR, 12, INK, 0.3);
    line(c.expiresOn === null ? "Valid without an end date" : `Valid until ${longDay(c.expiresOn)}`, REGULAR, 12, INK, 0);
    kit.decoratePages(doc, { watermark: false, headerText: isHrPdfText(company) ? company : undefined, footer: () => [{ left: `Certificate ${c.number}`, right: "Made by TimeSphere" }] });
    doc.end();
  }));
}

const fileOf = async (c: HrLearningCertificate) => ({ bytes: await renderLearningCertificate(c, await hrCompanyName()), name: `Certificate ${c.number}.pdf` });
export async function openMyLearningCertificate(actor: HrLearningActor, id: string): Promise<{ bytes: Buffer; name: string }> {
  await assertLearner(actor.id);
  const row = await prisma.hrLearningCertificate.findFirst({ where: { id, userId: actor.id } });
  if (!row) throw learningNotFound();
  return fileOf(row);
}
export async function openLearningCertificate(actor: HrLearningActor, id: string): Promise<{ bytes: Buffer; name: string }> {
  assertLearningWriter(actor);
  const row = await prisma.hrLearningCertificate.findUnique({ where: { id } });
  if (!row) throw learningNotFound();
  await auditLearning(prisma, actor, "certificate_opened", "HrLearningCertificate", id, { subjectUserId: row.userId });
  return fileOf(row);
}
