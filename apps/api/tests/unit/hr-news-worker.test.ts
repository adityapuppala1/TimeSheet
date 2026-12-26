/** The hourly round of announcements, surveys and training: what runs with the modules off, and that one failure stops nothing else. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const work = vi.hoisted(() => ({ on: true, announcements: vi.fn(), surveys: vi.fn(), training: vi.fn(), settle: vi.fn(), sweep: vi.fn() }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ isHrmsModuleOn: async () => work.on }));
vi.mock("../../src/services/hr-announcements/sending.js", () => ({ runHrAnnouncements: work.announcements }));
vi.mock("../../src/services/hr-surveys/sending.js", () => ({ runHrSurveys: work.surveys }));
vi.mock("../../src/services/hr-surveys/settle.js", () => ({ settleClosedHrSurveys: work.settle }));
vi.mock("../../src/services/hr-training/sending.js", () => ({ runHrTraining: work.training, sweepShreddedCertificates: work.sweep }));
vi.mock("../../src/services/job-claim.service.js", () => ({ runOncePerTick: vi.fn() }));
vi.mock("../../src/workers/run-for-every-org.js", () => ({ runForEveryOrg: vi.fn() }));

const { runHrNewsForOrg } = await import("../../src/workers/hr-news.worker.js");
const sending = [work.announcements, work.surveys, work.training];

beforeEach(() => {
  vi.clearAllMocks();
  work.on = true;
  for (const fn of sending) fn.mockResolvedValue(0);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("one org's round", () => {
  it("settles closed surveys and removes shredded certificates also while the modules are off", async () => {
    work.on = false;
    await runHrNewsForOrg();
    expect(work.settle).toHaveBeenCalledTimes(1);
    expect(work.sweep).toHaveBeenCalledTimes(1);
    for (const fn of sending) expect(fn).not.toHaveBeenCalled();
  });
  it("goes on after a part that fails", async () => {
    work.settle.mockRejectedValueOnce(new Error("busy"));
    work.announcements.mockRejectedValueOnce(new Error("busy"));
    await runHrNewsForOrg();
    for (const fn of [work.sweep, ...sending]) expect(fn).toHaveBeenCalledTimes(1);
  });
});
