// The phone design's rows of a wide table, and the columns of the payroll preview they are built from.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { filterWords } from "../../src/components/benefits/ChoicesTab";
import { PhoneRows, type PhoneColumn } from "../../src/components/phone/money/PhoneRows";
import { previewColumns } from "../../src/lib/payroll";

interface Row { id: string; name: string; net: string }
const column = (head: string, lead = false): PhoneColumn<Row> => ({ head, lead, cell: (r) => `${head}:${r.net}` });
const rows: Row[] = [{ id: "1", name: "Asha", net: "100" }];
const draw = (columns: PhoneColumn<Row>[], all = false) =>
  renderToStaticMarkup(createElement(PhoneRows<Row>, { label: "People", columns, rows, keyOf: (r: Row) => r.id, all }));

describe("PhoneRows", () => {
  const wide = [column("Person"), column("Gross"), column("Deductions"), column("Net", true), column("Paid")];
  it("keeps every column of a row, the main figure in sight", () => {
    const html = draw(wide);
    for (const c of wide) expect(html).toContain(`${c.head}:100`);
    expect(html.indexOf("Net:100")).toBeLessThan(html.indexOf("Gross:100"));
    expect(html).toContain("Compare columns");
  });
  it("keeps a pinned column, such as the state of a record, in sight beside the main figure", () => {
    const html = draw([...wide, { ...column("State"), pin: true }]);
    expect(html.indexOf("State:100")).toBeLessThan(html.indexOf("<details"));
    expect(html.indexOf("Paid:100")).toBeGreaterThan(html.indexOf("<details"));
  });
  it("folds nothing of rows with fields to fill in", () => {
    const html = draw(wide, true);
    expect(html).not.toContain("<details");
    expect(html).not.toContain("Compare columns");
  });
});

describe("the line that folds the filters of the benefit choices", () => {
  const plans = [{ id: "p1", name: "Family cover" }];
  it("says which filters are on", () => {
    expect(filterWords({ status: "SUBMITTED", planId: "p1", q: " Asha " }, plans)).toBe("Filters: To decide, Family cover, Asha");
    expect(filterWords({ status: "", planId: "", q: "" }, plans)).toBe("Filters");
  });
});

describe("previewColumns", () => {
  it("adds the optional columns only when asked", () => {
    const heads = (on: boolean) => previewColumns({ late: on, lateMarks: on, workHours: on }).map(([h]) => h);
    expect(heads(false)).not.toContain("Late");
    expect(heads(true)).toEqual(expect.arrayContaining(["Late", "Late-mark unpaid", "Overtime h", "Short h", "Loss of pay", "Payable"]));
  });
});
