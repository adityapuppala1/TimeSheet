/** Programme phase 9 D16: a scheduled report whose hour does not exist on the day the clock changes goes out in the next hour, once. */
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ row: {} as Record<string, unknown>, mails: 0 }));
vi.mock("../../src/config/env.js", async (importOriginal) => ({ ...(await importOriginal<object>()), serverTimezone: "America/New_York" }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    reportSubscription: {
      findMany: async () => [state.row],
      updateMany: async ({ data }: { data: object }) => {
        Object.assign(state.row, data);
        return { count: 1 };
      }
    },
    user: { findMany: async () => [{ id: "ana" }] }
  }
}));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ isHrmsModuleOn: async () => true }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchTransactional: async () => {
    state.mails += 1;
    return { ok: true, status: "SENT" };
  }
}));
vi.mock("../../src/services/hr-insights/readers.js", () => ({
  loadInsightReaders: async () => new Map([["ana", { id: "ana", name: "Ana", email: "ana@corp.example" }]]),
  deliveryCheck: () => ({ mayOpen: async () => true, mayRead: async () => true })
}));
const { sendDueHrReports } = await import("../../src/services/hr-insights/delivery-sender.js");

beforeEach(() => {
  state.mails = 0;
  state.row = { id: "r1", createdById: "ana", cadence: "WEEKLY", dayOfWeek: 0, dayOfMonth: null, lastSentAt: null, updatedAt: new Date(0), filters: { report: "HEADCOUNT", filters: {}, personIds: ["ana"], hour: 2 } };
});

it("goes out in the next hour, once", async () => {
  // Sunday 14 March 2027 in New York: after 1:59 comes 3:00.
  const due = [];
  for (const at of ["06:05", "07:05", "08:05"]) due.push(await sendDueHrReports(new Date(`2027-03-14T${at}:00Z`)));
  expect(due).toEqual([0, 1, 0]);
  expect(state.mails).toBe(1);
});

it("goes out in its own hour on every other day", async () => {
  // Sunday 21 March 2027: 2:05 is there again.
  expect(await sendDueHrReports(new Date("2027-03-21T06:05:00Z"))).toBe(1);
  expect(await sendDueHrReports(new Date("2027-03-21T07:05:00Z"))).toBe(0);
  expect(state.mails).toBe(1);
});
