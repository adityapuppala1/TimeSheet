/**
 * Where the notices about a resignation lead the manager: to My team while it waits to be accepted there, and to the exit's own work page
 * (clearance and handover) once it is accepted. That page opens for an accepted or completed exit only, so a withdrawn one leads to My team.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => vi.fn(async (_notice: { userId: string; link: string; email?: { fallback: { html: string } } }) => undefined));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: sent }));
vi.mock("../../src/services/hr-recipients.js", () => ({ loadHrDigestRecipients: async () => [{ id: "hr-1", name: "Hana" }] }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    hrExit: { findUnique: async () => ({ id: "exit-1", userId: "leaver-1", proposedLastDay: new Date("2027-01-31"), lastWorkingDate: new Date("2027-01-31") }) },
    user: {
      findUnique: async () => ({ id: "leaver-1", name: "Lee", managerId: "manager-1", status: "ACTIVE", deletedAt: null }),
      findFirst: async () => ({ id: "manager-1", name: "Mira" })
    }
  }
}));

const { noticeHrExit } = await import("../../src/services/hr-offboarding/exit-notices.js");

const noticeTo = (userId: string) => sent.mock.calls.map(([notice]) => notice).find((notice) => notice.userId === userId);

beforeEach(() => sent.mockClear());

describe("where a notice about an exit leads", () => {
  it.each(["accepted", "last_day_changed"] as const)("%s: the manager's bell and mail open the exit's work page", async (event) => {
    await noticeHrExit(event, "exit-1", null);
    expect(noticeTo("manager-1")?.link).toBe("/app/exit-work/exit-1");
    expect(noticeTo("manager-1")?.email?.fallback.html).toContain("/app/exit-work/exit-1\"");
  });

  it("completed: the manager's bell opens it too, and there is still no mail", async () => {
    await noticeHrExit("completed", "exit-1", null);
    expect(noticeTo("manager-1")).toMatchObject({ link: "/app/exit-work/exit-1" });
    expect(noticeTo("manager-1")).not.toHaveProperty("email");
  });

  it.each(["submitted", "withdrawn", "rescinded"] as const)("%s: the manager goes to My team, where no work page exists", async (event) => {
    await noticeHrExit(event, "exit-1", null);
    expect(noticeTo("manager-1")?.link).toBe("/app/team");
    expect(noticeTo("manager-1")?.email?.fallback.html).toContain("/app/team\"");
  });

  it("the leaver and HR keep their own pages", async () => {
    await noticeHrExit("accepted", "exit-1", null);
    expect(noticeTo("leaver-1")?.link).toBe("/app/profile");
    expect(noticeTo("hr-1")?.link).toBe("/app/people/exits/exit-1");
  });
});
