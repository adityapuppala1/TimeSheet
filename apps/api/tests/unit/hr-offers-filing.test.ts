/**
 * Programme phase 4 D26, D30: accepted letters that cannot be filed. In-memory workspace; no letter here can be opened, so every attempt
 * fails before a file is written. Filing itself is in tests/integration/hr-interviews-offers.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addRecruiters, as, ctx, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";
import { applicationRow, DAY, daysAgo, jobRow } from "../helpers/hr-hiring-jobs.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
const inApp = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: vi.fn(), dispatchInAppToMany: inApp, dispatchNotification: vi.fn() }));

const { fileWaitingHrLetters } = await import("../../src/services/hr-offers/filing.js");
const { hrHeldByOffer } = await import("../../src/services/hr-offers/erase.js");
const { eraseHrCandidate, runHrCandidateRetention } = await import("../../src/services/hr-hiring/candidates.service.js");
const { prisma } = await import("../../src/config/prisma.js");

let job = "";
let n = 0;
/** An accepted offer whose joiner has joined and whose letter is not filed. */
function unfiled(answeredAt: Date): { id: string; candidateId: string } {
  const app = applicationRow(job, `Invented ${++n}`, { status: "HIRED" });
  const id = `offer-${String(n).padStart(3, "0")}`;
  ctx.world.hrPreJoiner.push({ id: `pj-${n}`, name: "Invented", status: "JOINED", erasedAt: null, createdAt: answeredAt });
  ctx.world.hrOffer.push({ id, code: `OFR-${n}`, applicationId: app.id, candidateId: app.candidateId, jobId: job, departmentId: "dep-eng", positionId: null, openKey: null, status: "ACCEPTED", version: 1, seen: 1, expiresOn: answeredAt, answeredAt, preJoinerId: `pj-${n}`, letterFiledAt: null, erasedAt: null, recordedHow: null, tokenHash: null, preparedById: "rhea", createdAt: answeredAt, updatedAt: answeredAt });
  ctx.world.hrOfferVersion.push({ id: `v-${n}`, offerId: id, version: 1, letterName: "Invented", designation: "Engineer", payEnc: null, letterEnc: null, submittedAt: answeredAt, submittedById: "rhea", createdAt: answeredAt });
  return { id, candidateId: app.candidateId };
}
const held = (candidateId: string) => run(async () => (await hrHeldByOffer(prisma, [candidateId])).has(candidateId));

beforeEach(() => {
  vi.resetAllMocks();
  setUpHiringWorld();
  addRecruiters();
  n = 0;
  job = jobRow({ status: "CLOSED", closedAt: daysAgo(400) });
});

describe("letters that cannot be filed", () => {
  it("do not keep newer ones from their turn", async () => {
    for (let i = 0; i < 50; i++) unfiled(daysAgo(3));
    const newer = unfiled(daysAgo(2));
    const tried = vi.spyOn(ctx.client.hrOffer, "findFirst");
    const attempts = () => tried.mock.calls.filter(([q]) => (q as { where: { id: string } }).where.id === newer.id).length;
    await run(() => fileWaitingHrLetters(new Date()));
    expect(attempts()).toBe(0);
    await run(() => fileWaitingHrLetters(new Date()));
    expect(attempts()).toBe(1);
  });

  it("are told to HR once, after a day, with the offer's number and no name", async () => {
    const { id } = unfiled(new Date());
    const hours = (h: number) => run(() => fileWaitingHrLetters(new Date(Date.now() + h * 3_600_000)));
    await hours(1);
    expect(inApp).not.toHaveBeenCalled();
    await hours(25);
    await hours(26);
    expect(inApp).toHaveBeenCalledTimes(1);
    const [notice] = inApp.mock.calls[0] as [{ userIds: string[]; title: string }];
    expect(notice.userIds).toEqual(expect.arrayContaining(["hana", "hal"]));
    expect(JSON.stringify(notice)).not.toContain("Invented");
    expect(ctx.world.hrOfferEvent.filter((e) => e.offerId === id).map((e) => e.kind)).toEqual(["LETTER_NOT_FILED"]);
  });

  it("hold the person from the daily erase until 30 days after HR was told, and never from an erase by hand", async () => {
    const late = unfiled(daysAgo(300));
    expect(await held(late.candidateId)).toBe(true);
    ctx.world.hrOfferEvent.push({ id: "e-1", offerId: late.id, kind: "LETTER_NOT_FILED", at: new Date(Date.now() - 29 * DAY), byId: null, version: 1 });
    expect(await held(late.candidateId)).toBe(true);
    ctx.world.hrOfferEvent[0].at = new Date(Date.now() - 31 * DAY);
    expect(await held(late.candidateId)).toBe(false);
    expect(await run(() => runHrCandidateRetention())).toEqual({ erased: 1, failed: 0 });

    const now = unfiled(daysAgo(2));
    await run(() => eraseHrCandidate(as("hana"), now.candidateId));
    expect(ctx.world.hrOffer.find((o) => o.id === now.id)!.erasedAt).toBeInstanceOf(Date);
    const tried = vi.spyOn(ctx.client.hrOffer, "findFirst");
    await run(() => fileWaitingHrLetters());
    expect(tried).not.toHaveBeenCalled();
  });
});
