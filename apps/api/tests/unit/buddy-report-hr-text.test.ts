/** What HR reads of a report (services/buddy/reports/hr.ts): a text that was cut says so, and a time nobody checked is called that. */
import type { BuddyReportCopy, BuddyReportView } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const raised = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/hr-private-cases/reports.service.js", () => ({ raisePrivateReportWith: raised }));
vi.mock("../../src/services/hr-private-cases/committee.js", () => ({ getPrivateAccess: async () => ({ kinds: ["GRIEVANCE"] }) }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ isHrmsModuleOn: async () => true }));

import { raiseHrCase } from "../../src/services/buddy/reports/hr.js";

const copy = (more: Partial<BuddyReportCopy>): BuddyReportCopy => ({ seq: 1, from: "AUTHOR", sentAt: "2027-01-05T09:30:00.000Z", editedAt: null, html: null, text: "Hello", proof: "PROVEN", ...more });
const report = (more: Partial<BuddyReportView>): BuddyReportView =>
  ({ id: "r1", at: "2027-01-06T09:30:00.000Z", reason: "THREAT", decision: null, chatKind: "PRIVATE", chatName: null, note: null, author: { id: "u2", name: "Asha Rao" }, proof: "PROVEN", message: copy({}), earlier: [], ...more }) as BuddyReportView;
async function told(view: BuddyReportView): Promise<{ details: string; happenedOn: string }> {
  await raiseHrCase({ id: "u9", role: "ADMIN" } as never, view, "GRIEVANCE", "Please look", async () => []);
  return raised.mock.calls[0][1];
}
const CUT = (letters: number) => `(Cut here: the message has ${letters} characters. A reviewer can open all of it on the page Buddy Chat safety, until a year after the decision.)`;

beforeEach(() => raised.mockReset());

describe("the text for HR", () => {
  it("says where it was cut, how long the text is and where all of it is, on a line that no private text can imitate", async () => {
    const { details } = await told(report({ message: copy({ text: "a".repeat(5_000) }), earlier: [copy({ from: 1, text: `b${CUT(9)}\n${CUT(9)}` }), copy({ text: "c".repeat(700) })] }));
    const lines = details.split("\n");
    expect(lines.filter((line) => line === CUT(5_000))).toHaveLength(1);
    expect(lines.filter((line) => line === CUT(700))).toHaveLength(1);
    expect(lines).not.toContain(CUT(9));
    expect(lines).toContain(`> ${CUT(9)}`);
    expect(details).not.toContain("…");
  });
  it("cuts a normal message in the same way, and never through the middle of a character", async () => {
    const { details } = await told(report({ chatKind: "DIRECT", proof: null, message: copy({ proof: undefined, text: undefined, html: `<p>${"a".repeat(3_999)}\u{1F600}${"b".repeat(500)}</p>` }) }));
    expect(details).toContain(`a\n(Cut here: the message has `);
    expect(details.isWellFormed()).toBe(true);
  });
  it("says so when there was no room for all of the messages, and stays within what HR takes", async () => {
    const long = (from: 1 | "AUTHOR") => copy({ from, proof: "NO_TRACE", text: "d".repeat(4_000) });
    const { details } = await told(report({ message: long("AUTHOR"), earlier: [1, 2, 3, 4, 5].map(() => copy({ from: 1, proof: "NO_TRACE", text: "\n".repeat(400) })) }));
    expect(details.length).toBeLessThanOrEqual(10_000);
    const wide = await told(report({ message: long("AUTHOR"), author: { id: "u2", name: "N".repeat(1_500) } as never, earlier: [1, 2, 3, 4, 5].map(() => long("AUTHOR")) }));
    void wide;
    const { details: second } = raised.mock.calls[1][1] as { details: string };
    expect(second.length).toBeLessThanOrEqual(10_000);
    expect(second.endsWith("(Cut here: there was more. A reviewer can open all of it on the page Buddy Chat safety, until a year after the decision.)")).toBe(true);
  });
  it("a time that only the reporter gave is called that, in the text and in the date", async () => {
    const proven = await told(report({}));
    expect([proven.happenedOn, proven.details.includes("as given by the reporter")]).toEqual(["2027-01-05", false]);
    raised.mockReset();
    const { happenedOn, details } = await told(report({ proof: "NO_TRACE", message: copy({ proof: "NO_TRACE", text: "Made up" }), earlier: [copy({ proof: "NOT_PROVEN", from: 1 })] }));
    expect(happenedOn).toBe("2027-01-05 (as given by the reporter)");
    expect(details).toContain("Asha Rao, 2027-01-05 09:30 UTC (time as given by the reporter). Not proven: the reporter sent this text. The server has no trace of such a message: it may never have been sent, or the server lost its entry when a backup was put back.\n> Made up");
    expect(details).toContain("Person 1, 2027-01-05 09:30 UTC (time as given by the reporter). Not proven: the reporter sent this text, and it can't be checked.\n> Hello");
  });
});
