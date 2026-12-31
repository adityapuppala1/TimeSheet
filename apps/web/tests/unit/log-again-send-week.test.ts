/** "Log again" keeps everything the returned entry said; "Send N entries" goes on past a failure and names it. */
import { describe, expect, it } from "vitest";
import { againEntry, againValues } from "../../src/lib/log-again";
import { entriesWord, sendEach } from "../../src/lib/send-week";

describe("log again", () => {
  it("fills in project, module, activity, ticket, times and text", () => {
    const entry = { projectId: "p", moduleId: "m", submoduleId: null, ticket: { id: "t", key: "A-1", title: "x" }, activityType: "Testing", taskDescription: "<p>Did it</p>", notes: null, workDate: "2026-12-28T00:00:00.000Z", startTime: "10:00", endTime: "12:00" };
    expect(againValues(entry as never)).toEqual({ projectId: "p", moduleId: "m", submoduleId: "", ticketId: "t", activityType: "Testing", taskDescription: "<p>Did it</p>", notes: "", workDate: "2026-12-28", startTime: "10:00", endTime: "12:00" });
    expect(againEntry(null)).toBeUndefined();
  });
});

describe("sending the week", () => {
  it("sends one after the other and says what was not sent", async () => {
    const asked: string[] = [];
    const result = await sendEach(
      ["Mon", "Tue", "Wed"],
      async (day) => {
        asked.push(day);
        if (day === "Tue") throw Object.assign(new Error("no"), { response: { data: { message: "Say why this day was missed" } } });
      },
      (day) => day
    );
    expect(asked).toEqual(["Mon", "Tue", "Wed"]);
    expect(result).toEqual({ sent: 2, failed: ["Tue: Say why this day was missed"] });
    expect([entriesWord(1), entriesWord(3)]).toEqual(["1 entry", "3 entries"]);
  });
});
