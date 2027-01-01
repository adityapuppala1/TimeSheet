/** The hourly round of announcements, surveys and training: what runs with the modules off, and that one failure stops nothing else. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const work = vi.hoisted(() => ({ on: true, announcements: vi.fn(), surveys: vi.fn(), training: vi.fn(), settle: vi.fn(), sweep: vi.fn(), benefits: vi.fn(), benefitSweep: vi.fn(), proofSweep: vi.fn(), hashtags: vi.fn() }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ isHrmsModuleOn: async () => work.on }));
vi.mock("../../src/services/hr-announcements/sending.js", () => ({ runHrAnnouncements: work.announcements }));
vi.mock("../../src/services/hr-surveys/sending.js", () => ({ runHrSurveys: work.surveys }));
vi.mock("../../src/services/hr-surveys/settle.js", () => ({ settleClosedHrSurveys: work.settle }));
vi.mock("../../src/services/hr-training/sending.js", () => ({ runHrTraining: work.training, sweepShreddedCertificates: work.sweep }));
vi.mock("../../src/services/hr-benefits/sending.js", () => ({ runHrBenefits: work.benefits, sweepShreddedBenefitFiles: work.benefitSweep }));
vi.mock("../../src/services/hr-salary/tax-files.js", () => ({ sweepShreddedSalaryProofs: work.proofSweep }));
vi.mock("../../src/services/hr-media/text.js", async (original) => ({ ...(await original<object>()), fillTextTags: work.hashtags }));
vi.mock("../../src/services/job-claim.service.js", () => ({ runOncePerTick: vi.fn() }));
vi.mock("../../src/workers/run-for-every-org.js", () => ({ runForEveryOrg: vi.fn() }));

const { runHrNewsForOrg } = await import("../../src/workers/hr-news.worker.js");
const sending = [work.announcements, work.surveys, work.training, work.benefits];

beforeEach(() => {
  vi.clearAllMocks();
  work.on = true;
  for (const fn of sending) fn.mockResolvedValue(0);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("one org's round", () => {
  it("settles closed surveys and removes shredded files also while the modules are off, and leaves every cover alone then", async () => {
    work.on = false;
    await runHrNewsForOrg();
    expect(work.settle).toHaveBeenCalledTimes(1);
    for (const fn of [work.sweep, work.benefitSweep, work.proofSweep]) expect(fn).toHaveBeenCalledTimes(1);
    for (const fn of sending) expect(fn).not.toHaveBeenCalled();
  });
  it("goes on after a part that fails", async () => {
    work.settle.mockRejectedValueOnce(new Error("busy"));
    work.announcements.mockRejectedValueOnce(new Error("busy"));
    await runHrNewsForOrg();
    for (const fn of [work.sweep, work.benefitSweep, work.proofSweep, ...sending]) expect(fn).toHaveBeenCalledTimes(1);
  });
});
