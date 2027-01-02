/** "Scan a receipt": POST /expenses/read-file, a receipt read before there is a claim. No database, no model, invented data only. */
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ module: true, ai: true, employee: true, virus: false, sent: [] as string[], scanned: 0 }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    assertHrmsModuleEnabled: async () => {
      if (!world.module) throw new AppError(403, "Off", { code: "HRMS_MODULE_OFF" });
    }
  };
});
vi.mock("../../src/services/people-visibility.service.js", async (importOriginal) => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    ...(await importOriginal<object>()),
    assertEmployeeById: async () => {
      if (!world.employee) throw new AppError(403, "Forbidden");
    }
  };
});
vi.mock("../../src/services/virus-scan.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    assertUploadIsClean: async () => {
      world.scanned++;
      if (world.virus) throw new AppError(422, "This file failed the virus scan.", { code: "VIRUS_FOUND" });
    }
  };
});
vi.mock("../../src/services/hr-organisation/ai-features.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hrSupportAiOn: async () => ({ policyAnswers: false, caseCategory: false, caseReply: false, receiptFill: world.ai })
}));
vi.mock("../../src/services/hr-expenses/settings.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getHrExpenseSettings: async () => ({ categories: [{ id: "travel", health: false }, { id: "medical", health: true }] }),
  hrExpenseCategoryOf: (settings: { categories: Array<{ id: string }> }, id: string) => settings.categories.find((c) => c.id === id)
}));
const FILL = { merchant: "Made Up Cafe", date: "2027-01-02", amount: "420.00", currency: "INR", unclear: [] };
vi.mock("../../src/services/ai.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readHrReceiptFields: async (_lines: unknown, images: Array<{ base64: string }>) => {
    world.sent.push(...images.map((i) => i.base64));
    return FILL;
  }
}));

const { readHrScannedReceipt } = await import("../../src/services/hr-expenses/receipt-ai.js");
const actor = { id: "u-1" } as never;
const photo = await sharp({ create: { width: 40, height: 60, channels: 3, background: "#fff" } }).jpeg().toBuffer();
const scan = (categoryId: string | null, originalName = "r.jpg", buffer = photo) => readHrScannedReceipt(actor, { categoryId }, { buffer, originalName });
const refusal = async (work: Promise<unknown>) => {
  const error = (await work.then(() => null, (e: unknown) => e)) as { statusCode?: number; code?: string } | null;
  return [error?.statusCode, error?.code];
};

beforeEach(() => {
  Object.assign(world, { module: true, ai: true, employee: true, virus: false, sent: [], scanned: 0 });
});

describe("a receipt scanned before there is a claim", () => {
  it("is scanned for viruses, read and answered as read: nothing is converted", async () => {
    expect(await scan("travel")).toEqual(FILL);
    expect([world.scanned, world.sent.length]).toEqual([1, 1]);
  });

  it("needs a category, and an unknown one counts as one that can show health details", async () => {
    expect(await refusal(scan(null))).toEqual([422, "HR_EXPENSE_INVALID"]);
    expect(await refusal(scan("medical"))).toEqual([409, "HR_AI_NOT_FOR_THIS"]);
    expect(await refusal(scan("gone"))).toEqual([409, "HR_AI_NOT_FOR_THIS"]);
    expect(world.sent).toEqual([]);
  });

  it("is refused with the module off, for who may not start a claim, with AI off and with a virus: no model sees it", async () => {
    world.module = false;
    expect(await refusal(scan("travel"))).toEqual([403, "HRMS_MODULE_OFF"]);
    Object.assign(world, { module: true, employee: false });
    expect((await refusal(scan("travel")))[0]).toBe(403);
    Object.assign(world, { employee: true, ai: false });
    expect(await refusal(scan("travel"))).toEqual([403, "HR_AI_OFF"]);
    Object.assign(world, { ai: true, virus: true });
    expect(await refusal(scan("travel"))).toEqual([422, "VIRUS_FOUND"]);
    expect(world.sent).toEqual([]);
  });

  it("an iPhone HEIC photo is refused in words, by its content and not its name", async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(40)]);
    await expect(scan("travel", "IMG_0001.HEIC", heic)).rejects.toThrow("Upload a PDF, PNG, JPEG or WebP file.");
  });
});
