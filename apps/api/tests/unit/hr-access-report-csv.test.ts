/**
 * HRMS phase 8, Task 2 (plan 8 D6): the data access log's CSV file, a pure builder.
 *
 * Pinned: the column order; a UTF-8 BOM and CRLF line ends; UTC ISO 8601 times; the Whose text for each subject kind; and
 * every cell through csvCell, so a name that starts with "=", "+", "-" or "@" (a spreadsheet formula) is neutralised in EVERY
 * column, Whose included. Invented data only.
 */
import { describe, expect, it } from "vitest";
import type { HrAccessLogRow } from "@timesheet/shared";
import { HR_ACCESS_LOG_CSV_COLUMNS, buildHrAccessLogCsv, hrAccessLogWhoseText } from "../../src/services/hr-access-report/access-report-csv.js";

const BOM = "﻿";
const row = (over: Partial<HrAccessLogRow> = {}): HrAccessLogRow => ({
  key: "k1",
  at: "2026-12-10T04:35:00.000Z",
  actor: { userId: "u-1", name: "Meera Test" },
  category: "REVEAL",
  label: "Revealed a profile field",
  subject: { kind: "person", userId: "u-2", name: "Asha Test", linkable: true },
  detail: "PAN",
  sensitive: false,
  ownData: false,
  ip: "203.0.113.7",
  device: "Chrome on Windows 10/11",
  ...over
});
const lines = (csv: string) => csv.replace(BOM, "").split("\r\n");

describe("buildHrAccessLogCsv", () => {
  it("starts with a BOM, uses CRLF, and has the D6 columns in order", () => {
    const csv = buildHrAccessLogCsv([row()]);
    expect(csv.startsWith(BOM)).toBe(true);
    expect(csv.replace(/\r\n/g, "")).not.toContain("\n");
    expect(csv.endsWith("\r\n")).toBe(true);
    // Gap fix A1 adds "Device" last.
    expect([...HR_ACCESS_LOG_CSV_COLUMNS]).toEqual(["When (UTC)", "Who", "What", "Whose data", "Rows", "Detail", "IP address", "Device"]);
    expect(lines(csv)[0]).toBe("When (UTC),Who,What,Whose data,Rows,Detail,IP address,Device");
    expect(lines(csv)[1]).toBe("2026-12-10T04:35:00.000Z,Meera Test,Revealed a profile field,Asha Test,,PAN,203.0.113.7,Chrome on Windows 10/11");
  });

  it("writes each subject kind as plain text, the row count for a workspace file, and 'Not recorded' for a missing IP or device", () => {
    const csv = buildHrAccessLogCsv([
      row({ subject: { kind: "workspace", rows: 42 }, label: "Downloaded a payroll file with bank and PAN", sensitive: true, detail: "November 2026 · Keka · version 1", ip: null, device: null }),
      row({ subject: { kind: "candidate", name: "Ravi Candidate" }, detail: null }),
      row({ subject: { kind: "candidate", name: "Former candidate" } }),
      row({ subject: { kind: "none" }, category: "LOG", label: "Looked at this log", detail: "1 Dec 2026 to 14 Dec 2026" }),
      row({ ownData: true })
    ]);
    const body = lines(csv).slice(1, -1);
    expect(body[0]).toBe("2026-12-10T04:35:00.000Z,Meera Test,Downloaded a payroll file with bank and PAN,Whole workspace,42,November 2026 · Keka · version 1,Not recorded,Not recorded");
    expect(body[1]).toBe("2026-12-10T04:35:00.000Z,Meera Test,Revealed a profile field,Candidate: Ravi Candidate,,,203.0.113.7,Chrome on Windows 10/11");
    expect(body[2]).toContain(",Former candidate,");
    expect(body[3]).toBe("2026-12-10T04:35:00.000Z,Meera Test,Looked at this log,,,1 Dec 2026 to 14 Dec 2026,203.0.113.7,Chrome on Windows 10/11");
    expect(body[4]).toContain(",Asha Test (their own data),");
  });

  it("an empty log is the header alone", () => {
    expect(buildHrAccessLogCsv([])).toBe(`${BOM}When (UTC),Who,What,Whose data,Rows,Detail,IP address,Device\r\n`);
  });

  it("neutralises a formula in every column, the Whose column included, and quotes commas", () => {
    const csv = buildHrAccessLogCsv([
      row({ actor: { userId: null, name: "=HYPERLINK(\"http://x\",\"click\")" }, subject: { kind: "person", userId: "u-2", name: "+SUM(A1)", linkable: true }, detail: "@cmd", ip: "-1+1", device: "=cmd" }),
      row({ subject: { kind: "candidate", name: "=1+2" } }),
      row({ subject: { kind: "person", userId: "u-3", name: "Test, Asha", linkable: true } })
    ]);
    const body = lines(csv).slice(1, -1);
    expect(body[0]).toBe(`2026-12-10T04:35:00.000Z,"'=HYPERLINK(""http://x"",""click"")",Revealed a profile field,'+SUM(A1),,'@cmd,'-1+1,'=cmd`);
    // "Candidate: =1+2" starts with C, so it is safe as written; a bare formula never starts a cell.
    expect(body[1]).toContain(",Candidate: =1+2,");
    expect(body[2]).toContain(',"Test, Asha",');
    for (const line of body) for (const cell of line.split(",")) expect(cell, line).not.toMatch(/^[=+@]/);
  });

  it("writes times in UTC whatever the input offset", () => {
    expect(lines(buildHrAccessLogCsv([row({ at: "2026-12-10T10:05:00.000+05:30" })]))[1].startsWith("2026-12-10T04:35:00.000Z,")).toBe(true);
  });
});

describe("hrAccessLogWhoseText", () => {
  it("is the plain text the CSV writes for each subject", () => {
    expect(hrAccessLogWhoseText({ kind: "person", userId: "u", name: "Asha Test", linkable: true }, false)).toBe("Asha Test");
    expect(hrAccessLogWhoseText({ kind: "person", userId: "u", name: "Asha Test", linkable: true }, true)).toBe("Asha Test (their own data)");
    expect(hrAccessLogWhoseText({ kind: "candidate", name: "Ravi Candidate" }, false)).toBe("Candidate: Ravi Candidate");
    expect(hrAccessLogWhoseText({ kind: "candidate", name: "Former candidate" }, false)).toBe("Former candidate");
    expect(hrAccessLogWhoseText({ kind: "workspace", rows: 3 }, false)).toBe("Whole workspace");
    expect(hrAccessLogWhoseText({ kind: "none" }, false)).toBe("");
  });
});
