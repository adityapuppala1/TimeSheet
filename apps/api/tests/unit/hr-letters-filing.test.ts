/** Filing staff letters every hour (programme phase 5 D19): letters that can never be filed hold up no other. In-memory workspace. */
import { beforeEach, expect, it, vi } from "vitest";
import { ctx, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: vi.fn(), dispatchInAppToMany: vi.fn(), dispatchNotification: vi.fn() }));

const { fileWaitingHrStaffLetters } = await import("../../src/services/hr-letters/filing.js");

beforeEach(setUpHiringWorld);

it("a newer letter has its turn although fifty older ones keep failing", async () => {
  const letter = (n: number) => ({ id: `l-${n}`, code: `LTR-${n}`, version: 1, kind: "APPOINTMENT", status: "ISSUED", documentId: null, erasedAt: null, preJoinerId: null, userId: "asha", issuedById: "hana", issuedAt: new Date(Date.UTC(2026, 11, 1, 0, n)) });
  ctx.world.hrDocumentType.length = 0;
  for (let n = 1; n <= 50; n++) ctx.world.hrLetter.push(letter(n));
  // No type to file them under: every one fails.
  expect(await run(fileWaitingHrStaffLetters)).toBe(0);
  ctx.world.hrLetter.push(letter(51));
  const newest = () => ctx.world.hrLetter.find((l) => l.id === "l-51")!;
  vi.setSystemTime(Date.now() + 3_600_000);
  await run(fileWaitingHrStaffLetters);
  expect(newest().filingTriedAt).toEqual(new Date());
  // One of the old ones made room, and is the first of the next hour.
  const missed = ctx.world.hrLetter.filter((l) => l.filingTriedAt.getTime() < Date.now());
  expect(missed).toHaveLength(1);
  vi.setSystemTime(Date.now() + 3_600_000);
  await run(fileWaitingHrStaffLetters);
  expect(missed[0].filingTriedAt).toEqual(new Date());
});
