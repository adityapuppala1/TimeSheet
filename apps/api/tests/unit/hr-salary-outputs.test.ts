/** Payslips, files and the journal, without a database. Every expected amount is worked out by hand here. The formats are made up. */
import { hrSalaryFileFormatSchema, hrSalaryJournalGroups, type HrSalaryAccounts, type HrSalaryFileFormatValues, type HrSalaryTotals } from "@timesheet/shared";
import { describe, expect, it, vi } from "vitest";
import type { MonthInput, MonthResult } from "../../src/services/salary-tax/engine/index.js";
import type { PaidPerson } from "../../src/services/hr-salary/outputs.js";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: {} }));
const { assertSums, checkList, formatted, journalRows, personRows } = await import("../../src/services/hr-salary/file-rows.js");
const { journalOf } = await import("../../src/services/hr-salary/journal.js");
const { payslipParts, renderPayslip, rupeesShown } = await import("../../src/services/hr-salary/payslip-pdf.js");
const { fileOfScope, formatProblem } = await import("../../src/services/salary-tax/file-formats.js");

const lines = (all: Record<string, bigint>) => Object.entries(all).map(([code, amount]) => ({ code, label: code, amount }));
type Given = { earnings?: Record<string, bigint>; expenses?: Record<string, bigint>; deductions?: Record<string, bigint>; employerCosts?: Record<string, bigint> } & Partial<Omit<MonthResult, "earnings" | "expenses" | "deductions" | "employerCosts">>;
const result = ({ earnings = {}, expenses = {}, deductions = {}, employerCosts = {}, ...rest }: Given): MonthResult =>
  ({ returned: [], loans: [], explanation: [], owed: 0n, rounding: 0n, netPay: 0n, gross: 0n, taxable: 0n, wages: { socialSecurity: 0n, payment: 0n, wholeMonth: 0n }, ...rest, earnings: lines(earnings), expenses: lines(expenses), deductions: lines(deductions), employerCosts: lines(employerCosts) }) as unknown as MonthResult;
const person = (userId: string, r: MonthResult, input: Partial<MonthInput> = {}): PaidPerson => ({ userId, result: r, paidTo: { bank: null, ifsc: null }, input: { month: "2026-10", unpaid: [], afterLeaving: false, providentFund: { memberFrom: "2020-01-01" }, state: { state: "IN-KA" }, ...input } as unknown as MonthInput });
const about = (name: string, over = {}) => ({ name, code: "E1", uan: null, esi: null, pan: null, account: null, ifsc: null, bank: null, holder: null, ...over });
const totals = (byCode: Record<string, string>, netPay = "0.00") => ({ netPay, byCode: Object.entries(byCode).map(([code, amount]) => ({ code, label: code, amount })) }) as unknown as HrSalaryTotals;
const message = (fn: () => unknown): string => {
  try {
    fn();
    return "allowed";
  } catch (e) {
    return (e as Error).message;
  }
};
const accounts = (over: Partial<HrSalaryAccounts> = {}) => ({ ...Object.fromEntries(Object.keys(hrSalaryJournalGroups).map((g) => [g, `A-${g}`])), ...over }) as HrSalaryAccounts;

/** 30,000 + 1,000 + 500.50 - 1,800 - 200 - 1,500 - 2,000 = 26,000.50, rounded up by 0.50. */
const RICH = result({
  earnings: { "PAY:BASIC": 3_000_000n, "ONCE:prize": 100_000n },
  expenses: { "EXPENSE:e1": 50_050n },
  deductions: { PF_EMPLOYEE: 180_000n, PROFESSIONAL_TAX: 20_000n, INCOME_TAX: 150_000n, "LOAN:l1": 200_000n },
  employerCosts: { PF_EMPLOYER_FUND: 55_000n, PF_PENSION: 125_000n, PF_INSURANCE: 7_500n, PF_ADMIN: 7_500n },
  loans: [{ id: "l1", instalment: 200_000n, interest: 15_000n }] as never,
  rounding: 50n,
  netPay: 2_600_100n,
  gross: 3_100_000n
});
/** 100 less 30 for April, and 120 to take: 50 is owed and nothing is paid. */
const POOR = result({ earnings: { "PAY:BASIC": 10_000n, "ARREARS_2026-04:BASIC": -3_000n }, deductions: { PF_EMPLOYEE: 12_000n }, owed: 5_000n });

describe("the journal", () => {
  it("books every line once, loans apart from their interest, and both sides come to 33,451.00", () => {
    const made = journalOf("2026-10", [RICH], accounts());
    expect(Object.fromEntries(made.map((l) => [l.group, [l.debit, l.credit]]))).toEqual({
      PAY: [3_000_000n, 0n],
      ONCE: [100_000n, 0n],
      EXPENSES: [50_050n, 0n],
      EMPLOYER_PF: [195_000n, 0n],
      ROUNDING: [50n, 0n],
      PF_PAYABLE: [0n, 375_000n],
      PROFESSIONAL_TAX_PAYABLE: [0n, 20_000n],
      INCOME_TAX_PAYABLE: [0n, 150_000n],
      LOANS: [0n, 185_000n],
      LOAN_INTEREST: [0n, 15_000n],
      NET_PAY: [0n, 2_600_100n]
    });
    expect([made.reduce((t, l) => t + l.debit, 0n), made.reduce((t, l) => t + l.credit, 0n)]).toEqual([3_345_100n, 3_345_100n]);
    expect(made[0]).toMatchObject({ day: "2026-10-31", account: "A-PAY", text: "Agreed pay, October 2026" });
  });
  it("books what a settlement pays and takes on its own accounts", () => {
    // 900 + 100 + 50 + 2,000 - 250 = 2,800.
    const settled = result({ earnings: { "PAY:BASIC": 90_000n, LEAVE_ENCASHMENT_FREE: 6_000n, LEAVE_ENCASHMENT_TAXED: 4_000n, NOTICE_PAY: 5_000n, GRATUITY_FREE: 150_000n, GRATUITY_TAXED: 50_000n }, deductions: { NOTICE_SHORT: 25_000n }, netPay: 280_000n });
    expect(Object.fromEntries(journalOf("2026-10", [settled], accounts()).map((l) => [l.group, [l.debit, l.credit]]))).toEqual({ PAY: [90_000n, 0n], LEAVE_ENCASHMENT: [10_000n, 0n], NOTICE_PAY: [5_000n, 0n], GRATUITY: [200_000n, 0n], NOTICE_SHORT: [0n, 25_000n], NET_PAY: [0n, 280_000n] });
    expect(message(() => journalOf("2026-10", [settled], accounts({ GRATUITY: "" })))).toBe("The set-up has no account for: Gratuity.");
  });
  it("puts an amount below zero on the other side, and what is owed on the debit side", () => {
    expect(Object.fromEntries(journalOf("2026-10", [POOR], accounts()).map((l) => [l.group, [l.debit, l.credit]]))).toEqual({ PAY: [10_000n, 0n], ARREARS: [0n, 3_000n], OWED: [5_000n, 0n], PF_PAYABLE: [0n, 12_000n] });
  });
  it("books what is taken back of owed pay against the owed pay, so that account clears; other recoveries stay apart", () => {
    // November: 200 of pay, the 50 owed since October and an advance of 30 are taken.
    const later = result({ earnings: { "PAY:BASIC": 20_000n }, deductions: { "OWED_BACK:i1": 5_000n, "RECOVERY:i2": 3_000n }, netPay: 12_000n });
    const own = Object.fromEntries(journalOf("2026-11", [later], accounts()).map((l) => [l.group, [l.account, l.debit, l.credit]]));
    expect(own).toMatchObject({ OWED_BACK: ["A-OWED_BACK", 0n, 5_000n], RECOVERIES: ["A-RECOVERIES", 0n, 3_000n] });
    const older = Object.fromEntries(Object.entries(accounts()).filter(([group]) => group !== "OWED_BACK"));
    for (const without of [accounts({ OWED_BACK: "" }), older as HrSalaryAccounts]) {
      const both = [...journalOf("2026-10", [POOR], without), ...journalOf("2026-11", [later], without)].filter((l) => l.account === "A-OWED");
      expect(both.reduce((t, l) => t + l.debit - l.credit, 0n)).toBe(0n);
      expect(both).toHaveLength(2);
    }
    expect(message(() => journalOf("2026-11", [later], accounts({ OWED_BACK: "", OWED: "" })))).toBe("The set-up has no account for: Owed by people, taken back from a later pay.");
  });
  it("refuses a line it can't book, a missing account and sides that differ by one paisa", () => {
    expect(message(() => journalOf("2026-10", [result({ earnings: { "NEW_THING:x": 1n }, netPay: 1n })], accounts()))).toBe("The journal doesn't know how to book a line of this month (NEW_THING).");
    expect(message(() => journalOf("2026-10", [RICH], accounts({ LOANS: "", NET_PAY: "" })))).toBe("The set-up has no account for: Loans, instalments; Net pay to pay.");
    // An account nobody needs may be missing.
    expect(message(() => journalOf("2026-10", [RICH], accounts({ OWED: "" })))).toBe("allowed");
    expect(message(() => journalOf("2026-10", [{ ...RICH, netPay: 2_600_101n }], accounts()))).toContain("are not equal");
  });
});

describe("the rows of a file", () => {
  const stateIn = (_: string, month: string) => (month === "2026-04" ? "IN-TN" : "?");
  it("has a member with nothing to pay, a row for each corrected month, and unpaid half days", () => {
    const people = [
      person("b", result({ deductions: { PF_EMPLOYEE: 100n, "PF_EMPLOYEE_2026-04": -40n }, employerCosts: { PF_ADMIN: 7n }, gross: 900n, wages: { socialSecurity: 800n } as never }), { unpaid: [{ day: "2026-10-01", part: "FULL" }, { day: "2026-10-02", part: "FIRST" }] as never }),
      person("a", result({}))
    ];
    const rows = personRows("PF", people, new Map([["a", about("Asha")], ["b", about("Bela", { uan: "100000000001" })]]), stateIn);
    expect(rows).toMatchObject([
      { NAME: "Asha", FOR_MONTH: "2026-10", PF_OWN: 0n, UNPAID_DAYS: "0" },
      { NAME: "Bela", UAN: "100000000001", FOR_MONTH: "2026-10", PF_OWN: 100n, PF_ADMIN: 7n, GROSS: 900n, WAGES: 800n, UNPAID_DAYS: "1.5" },
      { NAME: "Bela", FOR_MONTH: "2026-04", PF_OWN: -40n, PF_ADMIN: 0n, GROSS: null, WAGES: null, UNPAID_DAYS: null }
    ]);
    const good = { PF_EMPLOYEE: "1.00", "PF_EMPLOYEE_2026-04": "-0.40", PF_ADMIN: "0.07" };
    expect(message(() => assertSums("PF", rows, totals(good)))).toBe("allowed");
    for (const bad of [{ ...good, PF_EMPLOYEE: "1.01" }, { ...good, PF_ADMIN: "0.08" }, { ...good, PF_PENSION: "0.01" }]) expect(message(() => assertSums("PF", rows, totals(bad)))).toContain("not what was approved");
  });
  it("takes the state of a corrected month from that month, and lists nobody for the bank who gets nothing", () => {
    const p = person("a", result({ deductions: { PROFESSIONAL_TAX: 20_000n, "PROFESSIONAL_TAX_2026-04": 500n }, netPay: 100n }));
    const who = new Map([["a", about("Asha", { account: "****0001" })], ["b", about("Bela")]]);
    expect(personRows("PROFESSIONAL_TAX", [p], who, stateIn).map((r) => [r.STATE, r.PROFESSIONAL_TAX])).toEqual([["IN-KA", 20_000n], ["IN-TN", 500n]]);
    const bank = personRows("BANK", [p, person("b", result({}))], who, stateIn);
    expect(bank).toEqual([{ EMPLOYEE_CODE: "E1", NAME: "Asha", FOR_MONTH: "2026-10", BANK_ACCOUNT: "****0001", BANK_IFSC: null, BANK_NAME: null, ACCOUNT_HOLDER: null, NET_PAY: 100n }]);
    expect(message(() => assertSums("BANK", bank, totals({}, "1.01")))).toContain("not what was approved");
  });
  it("a journal whose sides differ is refused also here", () => {
    const row = { group: "PAY" as const, day: "2026-10-31", account: "1", text: "t", debit: 5n, credit: 0n };
    expect(message(() => assertSums("JOURNAL", journalRows("2026-10", [row]), totals({})))).toContain("not what was approved");
  });
});

describe("the list for checking", () => {
  it("names whoever has no account or number, with what the bank list can't pay, and marks them", () => {
    const rows = [{ NAME: "Asha", EMPLOYEE_CODE: "E1", BANK_ACCOUNT: "****0001", UAN: "****7", NET_PAY: 5_000n }, { NAME: "Bela", EMPLOYEE_CODE: "E2", NET_PAY: 1_000n }, { NAME: "Cid", EMPLOYEE_CODE: "E3", NET_PAY: 250n }];
    const bank = checkList("BANK", rows, []).split("\r\n");
    expect(bank[0]).toContain("No bank account is recorded for 2 people: Bela E2, Cid E3. This list can't pay them 12.50 in all.");
    expect(bank.slice(2, 5)).toEqual(["E1,Asha,,****0001,,,50.00", "E2,Bela,,NO ACCOUNT RECORDED,,,10.00", "E3,Cid,,NO ACCOUNT RECORDED,,,2.50"]);
    const pf = checkList("PF", rows.slice(0, 2), []);
    expect(pf).toContain("No provident fund number (UAN) is recorded for 1 person: Bela E2.");
    expect(pf.match(/NO NUMBER RECORDED/g)).toHaveLength(2);
    expect(checkList("BANK", rows.slice(0, 1), [])).not.toMatch(/recorded/i);
  });
  it("says what it is in its first line, ends with the sums, and turns a formula in a name into text", () => {
    const text = checkList("BANK", [{ NAME: "=HYPERLINK(\"http://x\")", EMPLOYEE_CODE: "@1", BANK_ACCOUNT: "****0001", NET_PAY: -250n }, { NAME: "Bela, B", EMPLOYEE_CODE: "E2", BANK_ACCOUNT: "****0002", NET_PAY: 1_000n }], ["Not checked by a payroll professional."]);
    const [first, head, one, two, sums, end] = text.split("\r\n");
    expect(first).toMatch(/^\uFEFF"?For checking by a person\. This is not an official format: don't upload it\."?,"?Not checked by a payroll professional\."?$/);
    expect(head).toBe("Employee code,Name,Account holder,Bank account,IFSC,Bank,Net pay");
    expect(one).toBe("'@1,\"'=HYPERLINK(\"\"http://x\"\")\",,****0001,,,-2.50");
    expect(two).toBe('E2,"Bela, B",,****0002,,,10.00');
    expect(sums).toBe("Total,,,,,,7.50");
    expect(end).toBe("");
  });
});

const column = (field: HrSalaryFileFormatValues["columns"][number]["field"], over: object = {}) => ({ header: field ?? "", field, text: "", style: null, mayBeEmpty: false, ...over });
const format = (over: object = {}): HrSalaryFileFormatValues =>
  hrSalaryFileFormatSchema.parse({ name: "Made up", file: "BANK", extension: "txt", separator: "|", headerRow: false, byteOrderMark: false, lineEnd: "LF", columns: [column(null, { text: "N" }), column("ACCOUNT_HOLDER"), column("BANK_ACCOUNT"), column("NET_PAY", { style: "0.00" }), column("FOR_MONTH", { style: "MMYYYY" })], ...over });
const ROW = { NAME: "Asha", ACCOUNT_HOLDER: "Asha A", BANK_ACCOUNT: "00011122233", NET_PAY: 2_600_100n, FOR_MONTH: "2026-10" };

describe("a file in an approved format", () => {
  it("holds exactly what the format says and nothing else", () => {
    expect(formatted(format(), [ROW])).toBe("N|Asha A|00011122233|26001.00|102026\n");
    expect(formatted(format({ separator: ",", headerRow: true, byteOrderMark: true, lineEnd: "CRLF", extension: "csv", columns: [column("ACCOUNT_HOLDER"), column("NET_PAY", { style: "0", header: "Amount" })] }), [{ ...ROW, ACCOUNT_HOLDER: "A, B" }])).toBe('\uFEFFACCOUNT_HOLDER,Amount\r\n"A, B",26001\r\n');
    const day = (style: string) => formatted(format({ file: "JOURNAL", columns: [column("JOURNAL_DAY", { style })] }), [{ JOURNAL_DAY: "2026-10-31" }]);
    expect(["YYYY-MM-DD", "DD/MM/YYYY", "DD-MM-YYYY"].map(day)).toEqual(["2026-10-31\n", "31/10/2026\n", "31-10-2026\n"]);
  });
  it("takes the wages of the fund from the month's own result, and refuses a month that was approved before they were kept", () => {
    const p = (fundWages?: object) => person("a", result({ deductions: { PF_EMPLOYEE: 100n, "PF_EMPLOYEE_2026-04": 5n }, fundWages } as never));
    const rows = (one: PaidPerson) => personRows("PF", [one], new Map([["a", about("Asha")]]), () => "IN-KA");
    const wages = format({ file: "PF", columns: [column("PF_WAGES_PENSION", { style: "0.00", mayBeEmpty: true }), column("PF_OWN", { style: "0.00" })] });
    // A corrected month's wages are in that month's own file.
    expect(formatted(wages, rows(p({ own: 9n, employer: 8n, pension: 700n, insurance: 6n })))).toBe("7.00|1.00\n|0.05\n");
    expect(message(() => formatted(wages, rows(p())))).toContain("approved before the wages for provident fund, pension and insurance were kept apart");
    // The list for checking and every other format go on without them.
    expect(checkList("PF", rows(p()), [])).toContain(",2026-10,0,0.00,0.00,,,,,1.00,");
    expect(formatted(format({ file: "PF", columns: [column("PF_OWN", { style: "0.00" })] }), rows(p()))).toBe("1.00\n0.05\n");
  });
  it("rounds nothing, breaks no column, leaves no gap without saying who, and neutralises a formula", () => {
    const rupee = format({ columns: [column("NET_PAY", { style: "0" })] });
    expect(message(() => formatted(rupee, [{ NET_PAY: 101n }]))).toContain("Nothing is rounded here");
    expect(message(() => formatted(format(), [{ ...ROW, ACCOUNT_HOLDER: "A|B" }]))).toContain("stands between two fields");
    expect(message(() => formatted(format(), [{ ...ROW, BANK_ACCOUNT: null }, { ...ROW, NAME: "Bela", BANK_ACCOUNT: "" }]))).toBe("The format needs something that is not recorded. Bank account: Asha, Bela.");
    expect(formatted(format({ columns: [column("BANK_ACCOUNT", { mayBeEmpty: true }), column("NET_PAY", { style: "0.00" })] }), [{ ...ROW, BANK_ACCOUNT: null }])).toBe("|26001.00\n");
    expect(formatted(format(), [{ ...ROW, ACCOUNT_HOLDER: "=1+1" }])).toContain("|'=1+1|");
    // A line end in a name would make a second row.
    expect(formatted(format(), [{ ...ROW, ACCOUNT_HOLDER: "A\r\nN" }]).split("\n")).toHaveLength(2);
  });
  it("is split again before it is given out: a name can't take a part of the separator, and a quote can't open a field", () => {
    const wide = (over: object = {}) => format({ separator: "||", columns: [column("ACCOUNT_HOLDER"), column("BANK_ACCOUNT"), column("NET_PAY", { style: "0.00" })], ...over });
    expect(formatted(wide(), [ROW])).toBe("Asha A||00011122233||26001.00\n");
    // "Asha|" and "||" read back as "Asha" and "|0001...".
    expect(message(() => formatted(wide(), [ROW, { ...ROW, NAME: "Bela", ACCOUNT_HOLDER: "Asha|" }]))).toContain("Row 2 (Bela) can't be written in this format");
    const quoted = [{ ...ROW, ACCOUNT_HOLDER: 'Asha "A' }];
    expect(message(() => formatted(format({ separator: ";", extension: "csv" }), quoted))).toContain("holds a double quote");
    expect(formatted(format({ separator: ";", extension: "txt" }), quoted)).toContain('Asha "A;');
    expect(formatted(format({ separator: ",", extension: "csv", columns: [column("ACCOUNT_HOLDER"), column("NET_PAY", { style: "0" })] }), quoted)).toBe('"Asha ""A",26001\n');
  });
  it("writes the approved texts and headers as they were approved, and a name that begins like a formula as text", () => {
    const own = (separator: string) => format({ separator, headerRow: true, columns: [column(null, { text: "-", header: "@N" }), column(null, { text: "=X", header: "+H" }), column("ACCOUNT_HOLDER", { header: "-" }), column("NET_PAY", { style: "0", header: " A " })] });
    const rows = [{ ...ROW, ACCOUNT_HOLDER: "-1+1" }];
    expect(formatted(own("|"), rows)).toBe("@N|+H|-| A \n-|=X|'-1+1|26001\n");
    expect(formatted(own(","), rows)).toBe("@N,+H,-, A \n-,=X,'-1+1,26001\n");
    const text = (t: string, over: object = {}) => formatProblem("IN/BANK", format({ columns: [column(null, { text: t }), column("NET_PAY", { style: "0", header: "H" })], ...over }));
    expect([text("-"), text('a "b"'), text("a,b", { separator: "," })]).toEqual([null, null, null]);
    expect(text("a\nb")).toContain("columns.0: a line end");
    expect(text("a|b")).toContain("stands between two fields");
    expect(text('"', { extension: "csv", separator: ";" })).toContain("a double quote");
    expect(formatProblem("IN/BANK", format({ headerRow: true, columns: [column("NET_PAY", { style: "0", header: "a|b" })] }))).toContain("stands between two fields");
  });
  it("can ask for ASCII only, and names the row that has something else", () => {
    const plain = format({ ascii: true });
    expect(formatted(plain, [ROW])).toBe(formatted(format(), [ROW]));
    expect(message(() => formatted(plain, [ROW, { ...ROW, NAME: "Zoë", ACCOUNT_HOLDER: "Zoë" }]))).toContain("Row 2 (Zoë) has a letter or a sign");
    expect(formatted(format(), [{ ...ROW, ACCOUNT_HOLDER: "Zoë" }])).toContain("Zoë");
    expect(formatProblem("IN/BANK", plain)).toBeNull();
    for (const over of [{ byteOrderMark: true }, { separator: "§" }, { columns: [column(null, { text: "é" }), column("NET_PAY", { style: "0" })] }]) expect(formatProblem("IN/BANK", format({ ascii: true, ...over })), JSON.stringify(over)).toMatch(/ASCII/);
  });
  it("can only be entered for its own file, with a style where one is needed and the figure that is compared", () => {
    expect(["IN/PF", "IN/ESI", "IN/TAX", "IN/BANK", "IN/BANK-ABCD", "IN/JOURNAL", "IN-KA"].map(fileOfScope)).toEqual(["PF", "ESI", "INCOME_TAX", "BANK", "BANK", "JOURNAL", "PROFESSIONAL_TAX"]);
    expect(formatProblem("IN/BANK-ABCD", format())).toBeNull();
    expect(formatProblem("IN/PF", format())).toContain("belongs to another file");
    expect(formatProblem("IN/BANK", format({ columns: [column("BANK_ACCOUNT")] }))).toContain("has no NET_PAY");
    expect(formatProblem("IN/BANK", format({ columns: [column("NET_PAY")] }))).toContain("needs one of these styles: 0.00, 0");
    expect(formatProblem("IN/BANK", format({ columns: [column("NET_PAY", { style: "0" }), column("PAN")] }))).toContain("has no PAN");
    expect(formatProblem("IN/BANK", format({ columns: [column("NET_PAY", { style: "0", text: "x" })] }))).toContain("not both");
    for (const separator of ["1", "a", ".", '"', "\n"]) expect(formatProblem("IN/BANK", format({ separator })), separator).toContain("can't stand between two fields");
  });
});

describe("a payslip", () => {
  const figures = { earnings: [{ code: "PAY:BASIC", label: "Basic", amount: "30000.00" }], expenses: [], returned: [], deductions: [{ code: "PF_EMPLOYEE", label: "Provident fund", amount: "1800.00" }], employerCosts: [], gross: "30000.00", deductionsTotal: "1800.00", rounding: "0.00", owed: "0.00", owedReason: null, netPay: "28200.00", employerCostsTotal: "0.00", taxNotTaken: "0.00" } as never;
  const slip = { company: "Example Mills", month: "2026-10", number: "2026-10-ABCDEF0123", person: { name: "Asha Example", employeeCode: "E1", jobTitle: null }, approvedOn: "2026-11-02", paidOn: null, notChecked: "Not checked by a payroll professional", approvalEnded: null, figures, correctedIn: ["2026-11"], settlement: null };
  it("writes rupees the Indian way", () => {
    expect(["0.00", "999.90", "1000.00", "100000.00", "12345678.05", "-250000.00"].map(rupeesShown)).toEqual(["Rs 0.00", "Rs 999.90", "Rs 1,000.00", "Rs 1,00,000.00", "Rs 1,23,45,678.05", "-Rs 2,50,000.00"]);
  });
  it("says that nobody checked it, that the month was corrected later, and shows no empty table", () => {
    const parts = payslipParts(slip);
    expect(parts.warnings).toEqual(["Not checked by a payroll professional"]);
    expect(parts.facts).toContainEqual(["Paid on", "Not recorded yet"]);
    expect(parts.notes.join(" ")).toContain("The difference is in the payslip of November 2026. This payslip stays as it was approved.");
    expect(parts.tables.map((t) => t.title)).not.toContain("Also paid out, not pay");
    expect(parts.tables.find((t) => t.title === "Net pay")).toEqual({ title: "Net pay", rows: [], total: [["Net pay", "Rs 28,200.00"]] });
    expect(payslipParts({ ...slip, notChecked: null, correctedIn: [] }).warnings).toEqual([]);
  });
  it("of a final settlement shows both payments with their days, and leaves out one with nothing to pay", () => {
    const payments = [{ part: "WAGES" as const, amount: "28200.00", dueOn: "2026-10-19", paidOn: "2026-10-16" }, { part: "GRATUITY" as const, amount: "0.00", dueOn: "2026-11-14", paidOn: null }];
    const parts = payslipParts({ ...slip, settlement: { lastDay: "2026-10-15", payments } });
    expect(parts.facts).toContainEqual(["Last working day", "15 October 2026"]);
    expect(parts.facts.map(([name]) => name)).not.toContain("Paid on");
    expect(parts.tables.find((t) => t.title === "Paid in two parts")?.rows).toEqual([["Wages and everything but gratuity. Due by 19 October 2026. Paid on 16 October 2026.", "Rs 28,200.00"]]);
    expect(payslipParts(slip).tables.map((t) => t.title)).not.toContain("Paid in two parts");
  });
  it("explains expenses only where there are some", () => {
    const note = "Expenses that were repaid and contributions that were returned are not pay.";
    expect(payslipParts(slip).notes).not.toContain(note);
    expect(payslipParts({ ...slip, figures: { ...(figures as object), expenses: [{ code: "EXPENSE:1", label: "Taxi", amount: "100.00" }] } as never }).notes).toContain(note);
  });
  it("never leaves a heading at the foot of a page without its table, however long the payslip is", async () => {
    const texts = (page: string) => page.split("TJ").slice(0, -1).map((chunk) => [...chunk.slice(chunk.lastIndexOf("[") + 1, chunk.lastIndexOf("]")).matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1]!, "hex").toString("latin1")).join(""));
    let pages = 0;
    for (let n = 0; n < 60; n++) {
      const earnings = Array.from({ length: n }, (_, i) => ({ code: `PAY:${i}`, label: `Pay line ${i}`, amount: "10.00" }));
      const long = { ...slip, approvalEnded: "The approval of the payroll professional has ended.", figures: { ...(figures as object), earnings, employerCosts: [{ code: "X", label: "Provident fund", amount: "5.00" }], owed: "5.00" } as never };
      const titles = payslipParts(long).tables.map((t) => t.title);
      for (const page of (await renderPayslip(long, { compress: false })).toString("latin1").split("endstream")) {
        const shown = texts(page);
        if (shown.length > 0) pages += 1;
        for (const title of titles) {
          const at = shown.lastIndexOf(title);
          // The table's first line of its own follows on the same page.
          if (at >= 0) expect(shown.slice(at + 1).some((t) => t.includes("Rs ")), `${n} lines: ${title}`).toBe(true);
        }
      }
    }
    expect(pages).toBeGreaterThan(60);
  });
  it("is a PDF, and refuses a name its letters can't show instead of leaving a gap", async () => {
    expect((await renderPayslip(slip)).subarray(0, 5).toString()).toBe("%PDF-");
    expect(message(() => void renderPayslip({ ...slip, person: { ...slip.person, name: "आशा" } }))).toContain("letters of the Latin alphabet");
  });
});
