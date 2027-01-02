/** "Read from receipt" (programme phase 7 D30): one receipt of one's own claim, while it can be edited, or one scanned before any claim. Stores nothing. */
import { hrReceiptReadFileSchema, hrReceiptReadSchema, type HrReceiptFill } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { HR_RECEIPT_FILE_ENTITY } from "../hr-documents/document-store.js";
import { hrSupportAiOn } from "../hr-organisation/ai-features.js";
import { assertEmployeeById } from "../people-visibility.service.js";
import { fillFromReceipt } from "../hr-support-ai/index.js";
import { checkHrSupportFile, readHrSupportFile, STORED_HR_SUPPORT_FILE, type HrSupportUpload } from "../hr-support/files.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { claimInvalid, claimNotFound, claimState, isEditable, loadOwnClaim } from "./access.js";
import { getHrExpenseSettings, hrExpenseCategoryOf } from "./settings.js";

async function assertEditableOwn(actor: HrHiringActor, id: string): Promise<void> {
  const row = await loadOwnClaim(actor, id);
  await assertHrmsModuleEnabled("expenses");
  if (!isEditable(row.status)) throw claimState("This claim has been sent, so it cannot be changed.");
}

/** A category this workspace does not know is treated as one that can show health details. */
const isHealth = async (categoryId: string | null) => categoryId !== null && (hrExpenseCategoryOf(await getHrExpenseSettings(), categoryId)?.health ?? true);

/** A receipt that is on the claim already. */
export async function readHrReceipt(actor: HrHiringActor, id: string, body: unknown): Promise<HrReceiptFill> {
  const { lineId, receiptId } = hrReceiptReadSchema.parse(body);
  await assertEditableOwn(actor, id);
  const [line, file] = await Promise.all([
    prisma.hrExpenseLine.findUnique({ where: { claimId_lineId: { claimId: id, lineId } }, select: { categoryId: true } }),
    prisma.hrExpenseReceipt.findFirst({ where: { id: receiptId, claimId: id, lineId, shreddedAt: null }, select: STORED_HR_SUPPORT_FILE })
  ]);
  const opened = line && file && (await hrSupportAiOn()).receiptFill ? await readHrSupportFile(file, HR_RECEIPT_FILE_ENTITY) : null;
  if (!line || !file) throw claimNotFound();
  // Without the switch nothing was opened, and the helper refuses.
  return fillFromReceipt(opened ?? { bytes: Buffer.alloc(0), mime: "" }, await isHealth(line.categoryId), actor.id);
}

/** A file the browser holds, before its line exists. Checked and scanned as for storing, then forgotten. */
export async function readHrReceiptUpload(actor: HrHiringActor, id: string, body: unknown, upload: HrSupportUpload): Promise<HrReceiptFill> {
  const { categoryId } = hrReceiptReadFileSchema.parse(body);
  await assertEditableOwn(actor, id);
  return readOnce(await isHealth(categoryId), actor.id, upload);
}

/**
 * "Scan a receipt": read before there is any claim, so a scan that is given up leaves nothing behind. Who may read is who may start a
 * claim. The category has to be named first: without one nobody can say that the receipt shows no health details.
 */
export async function readHrScannedReceipt(actor: HrHiringActor, body: unknown, upload: HrSupportUpload): Promise<HrReceiptFill> {
  const { categoryId } = hrReceiptReadFileSchema.parse(body);
  await assertHrmsModuleEnabled("expenses");
  await assertEmployeeById(actor.id);
  if (categoryId === null) throw claimInvalid("Choose a category first, then AI can read the receipt.");
  return readOnce(await isHealth(categoryId), actor.id, upload);
}

/** Checked and scanned as for storing, read, then wiped. */
async function readOnce(health: boolean, userId: string, upload: HrSupportUpload): Promise<HrReceiptFill> {
  const { bytes, mime } = await checkHrSupportFile(upload);
  try {
    return await fillFromReceipt({ bytes, mime }, health, userId);
  } finally {
    bytes.fill(0);
  }
}
