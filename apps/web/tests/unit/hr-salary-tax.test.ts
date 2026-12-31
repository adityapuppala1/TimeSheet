// @vitest-environment jsdom
/** "My tax", the desk where proofs are checked, and the set-up's two days. Made-up data; what may be done comes from the server. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_SALARY_NOT_CHECKED, HR_SALARY_TAX_CONFIRMED_TEXT, HR_SALARY_TAX_CHANGE_WAITS, HR_SALARY_TAX_FIGURES_OFF, HR_SALARY_TAX_LEAVING, HR_SALARY_TAX_NO_ADVICE, isPageOpen, matchAccessPage } from "@timesheet/shared";
import { SetupEntryForm } from "../../src/components/salary/SetupEntryForm";
import { isVisible, nav } from "../../src/components/Sidebar";
import { entryLines } from "../../src/lib/hr-salary";
import { amountSent, taxYearName } from "../../src/lib/hr-salary-tax";
import { MyTaxPage } from "../../src/pages/MyTax";
import { PeopleTaxDeclarationPage } from "../../src/pages/PeopleTaxDeclaration";
import { PeopleTaxDeclarationsPage } from "../../src/pages/PeopleTaxDeclarations";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const put = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: (...a: unknown[]) => post(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  URL.createObjectURL = vi.fn(() => "blob:shown");
  URL.revokeObjectURL = vi.fn();
  for (const call of [get, put, post]) call.mockReset();
  localStorage.clear();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "EMPLOYEE", permissions: [] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function mount(node: ReactElement, route = "/a", at = "/a") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  return { router };
}
const flush = async (ms = 5) => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};
const text = () => document.body.textContent ?? "";
const refuse = (status: number, code: string, message = "This was not found.") => Object.assign(new Error(code), { isAxiosError: true, response: { status, data: { code, message } } });
const STATUS = { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } };
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    const all: Record<string, unknown> = { "/hr/status": STATUS, ...routes };
    if (!(url in all)) throw refuse(404, "HR_SALARY_NOT_FOUND");
    if (all[url] instanceof Error) throw all[url];
    return { data: all[url] };
  });
const buttons = () => [...document.querySelectorAll("button")];
const named = (label: string) => buttons().find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
const press = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
};
const click = async (label: string) => {
  expect(named(label), label).toBeTruthy();
  await press(named(label));
  await flush();
};
const inDialog = async (label: string) => {
  await press([...document.querySelectorAll("[role=dialog] button, [role=alertdialog] button")].find((b) => b.textContent?.trim() === label));
  await flush();
};
const twice = async (label: string) => {
  const found = named(label)!;
  await act(async () => {
    found.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    found.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
};
/** A control by the words of its label. */
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((l) => l.textContent?.replace(/\*/g, "").replace(/\(required\)/i, "").trim().startsWith(label));
  expect(found, label).toBeTruthy();
  return (found!.htmlFor ? document.getElementById(found!.htmlFor) : found!.querySelector("input")) as HTMLInputElement;
};
const set = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  await flush();
};
const choose = async (input: HTMLInputElement, file: File) => {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await flush();
};
const options = (label: string) => [...field(label).querySelectorAll("option")].map((o) => o.textContent);

const PROOF = { id: "p1", name: "receipt.pdf", mime: "application/pdf", sizeBytes: 2048, addedAt: "2027-05-02T00:00:00.000Z" };
const claim = (over: object = {}) => ({ id: "c1", state: "WAITING", reason: "", confirmedBy: null, decidedAt: null, waits: null, proofs: [], code: "PENSION", label: "Pension saving", declared: "150000.00", accepted: null, note: "", landlord: null, confirmedOnly: false, ...over });
const RENT = claim({ id: "c2", code: "HOUSE_RENT", label: "House rent", declared: "240000.00", confirmedOnly: true, landlord: { name: "Lata Owner", pan: null, address: "4 Sample Road" }, proofs: [PROOF] });
const employer = (over: object = {}) => ({ id: "e1", state: "WAITING", reason: "", confirmedBy: null, decidedAt: null, waits: null, proofs: [], employer: "Old Works", from: "2027-04-01", to: "2027-06-30", taxable: "300000.00", professionalTax: "600.00", taxDeducted: "5000.00", changeRefused: null, ...over });
const side = (allowed: boolean, limit: string | null = null) => ({ allowed, limit });
const OFFERS = [
  { code: "PENSION", label: "Pension saving", confirmedOnly: false, regimes: { NEW: null, OLD: side(true, "150000.00") } },
  { code: "HOUSE_RENT", label: "House rent", confirmedOnly: true, regimes: { NEW: null, OLD: side(true) } },
  { code: "EMPLOYER_PENSION", label: "Employer pension", confirmedOnly: false, regimes: { NEW: side(true), OLD: side(true) } }
];
const PAGE = {
  year: "2027-04", seen: 3, lastDay: "2028-01-15", provenFrom: "2028-01", regime: "OLD", chosenOn: "2027-04-20", claims: [claim()], previous: [] as unknown[], previousLeaving: [] as unknown[],
  notChecked: HR_SALARY_NOT_CHECKED, years: ["2027-04"], open: true, closedReason: null, regimes: ["NEW", "OLD"], offers: OFFERS,
  figures: { months: 2, upTo: "2027-05", taxDeducted: "12500.00", yearTax: "75000.00" }, figuresHidden: null
};
const openPage = async (over: object = {}) => {
  serve({ "/hr/salary/me/tax": { ...PAGE, ...over } });
  mount(createElement(MyTaxPage));
  await flush();
};

describe("My tax", () => {
  it("says what is not checked, the last day, from when only accepted claims count and when a change counts", async () => {
    await openPage();
    for (const words of [HR_SALARY_NOT_CHECKED, "Tax year 2027-28", "Last day for changes: 15 Jan 2028.", "From the salary of January 2028", "A change counts from the next salary run.", "₹12,500", "₹75,000", "₹1,50,000", "upload only what proves", "it counts up to ₹1,50,000"]) expect(text().toLowerCase()).toContain(words.toLowerCase());
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/hr/status", "/hr/salary/me/tax"]);
    expect(localStorage.length).toBe(0);
  });

  it("names the last day it is open for this person, beyond everybody's", async () => {
    await openPage({ openUntil: "2028-02-20" });
    for (const words of ["Last day for changes: 20 Feb 2028.", "You can change it until 20 Feb 2028."]) expect(text()).toContain(words);
    expect(text()).not.toContain("15 Jan 2028");
  });

  it("says a refused line is not accepted, not that nothing was", async () => {
    await openPage({ claims: [claim({ state: "REFUSED", accepted: "0.00", reason: "No." }), claim({ id: "c2", state: "WAITING", accepted: "0.00", decidedAt: "2027-05-03T00:00:00.000Z", label: "Insurance" })] });
    expect(text()).toContain("DecisionNot accepted");
    expect(text()).toContain("Before, until decided againNot accepted");
    expect(text()).not.toMatch(/₹0(?![\d,])/);
  });

  it("shows why it is closed, who sets the missing days, and offers no change", async () => {
    await openPage({ open: false, lastDay: null, provenFrom: null, closedReason: "Your company has not opened tax declarations.", claims: [claim({ proofs: [PROOF] })] });
    for (const words of ["Your company has not opened tax declarations.", "Somebody named under Salary set-up"]) expect(text()).toContain(words);
    for (const label of ["Change Pension saving", "Add a claim", "Add an earlier employer", "Save choice", "Show the comparison"]) expect(named(label), label).toBeUndefined();
    expect(document.querySelector("input[type=file]")).toBeNull();
    expect((document.querySelector("fieldset") as HTMLFieldSetElement).disabled).toBe(true);
    expect(named("View proof 1 of Pension saving, receipt.pdf")).toBeTruthy();
  });

  it("says plainly that the rules are missing and who adds them", async () => {
    await openPage({ regimes: [], offers: [], claims: [] });
    for (const words of ["The tax rules for this year are not approved yet.", "No claim can be declared", "The owner of the platform enters and approves the legal rules."]) expect(text()).toContain(words);
    expect(named("Add a claim")).toBeUndefined();
  });

  it("saves a choice of regime once for a double click, and keeps the focus on the button", async () => {
    await openPage();
    expect([...document.querySelectorAll("input[type=radio]")].map((r) => r.parentElement!.textContent)).toEqual(["New regime", "Old regime"]);
    put.mockResolvedValue({ data: { ...PAGE, seen: 4, regime: "NEW" } });
    await press(document.querySelectorAll("input[type=radio]")[0]);
    named("Save choice")!.focus();
    await twice("Save choice");
    expect(put.mock.calls).toEqual([["/hr/salary/me/tax/choice", { year: "2027-04", seen: 3, regime: "NEW" }]]);
    expect(document.activeElement).toBe(named("Save choice"));
    expect(text()).toContain("Your choice is saved.");
    expect(text()).toContain("New regime, chosen on 20 Apr 2027.");
  });

  it("shows the server's sentence, and offers to load again when somebody else changed it", async () => {
    await openPage();
    put.mockRejectedValue(refuse(409, "HR_SALARY_CHANGED", "This changed meanwhile. Load it again."));
    await click("Save choice");
    expect(text()).toContain("This changed meanwhile. Load it again.");
    get.mockClear();
    await click("Load the latest");
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/hr/salary/me/tax"]);
    expect(text()).not.toContain("This changed meanwhile.");
  });

  it("hides figures and comparison while results are not opened to employees, and stays usable", async () => {
    await openPage({ figures: null, figuresHidden: HR_SALARY_TAX_FIGURES_OFF });
    expect(text()).toContain(HR_SALARY_TAX_FIGURES_OFF);
    expect(named("Show the comparison")).toBeUndefined();
    expect(named("Save choice")).toBeTruthy();
    expect(named("Add a claim")).toBeTruthy();
    expect(get.mock.calls.map((c) => c[0])).not.toContain("/hr/salary/me/tax/compare");
  });

  it("closes the comparison with a change of year, so coming back does not ask and record again", async () => {
    const years = ["2027-04", "2026-04"];
    get.mockImplementation(async (url: string, config?: { params?: { year?: string } }) => {
      if (url === "/hr/status") return { data: STATUS };
      if (url.endsWith("/compare")) return { data: { notChecked: HR_SALARY_NOT_CHECKED, noAdvice: HR_SALARY_TAX_NO_ADVICE, basis: [], sides: [] } };
      return { data: { ...PAGE, years, year: config?.params?.year ?? years[0] } };
    });
    mount(createElement(MyTaxPage));
    await flush();
    await click("Show the comparison");
    await set(field("Tax year"), "2026-04");
    await set(field("Tax year"), "2027-04");
    expect(named("Show the comparison")).toBeTruthy();
    expect(get.mock.calls.filter((c) => String(c[0]).endsWith("/compare"))).toHaveLength(1);
  });

  it("compares only when asked, both sides alike, with the sums and no recommendation", async () => {
    const compare = {
      year: "2027-04", notChecked: HR_SALARY_NOT_CHECKED, noAdvice: HR_SALARY_TAX_NO_ADVICE, basis: ["Your agreed pay for every month left.", "Not in it: unpaid days."],
      sides: [{ regime: "NEW", problem: null, steps: [{ code: "TAX_INCOME", label: "Income taxed", amount: "900000.00", how: "Salary less deductions." }, { code: "TAX_FOR_YEAR", label: "Tax for the year", amount: "40000.00", how: "By slabs, with cess." }], tax: "40000.00" }, { regime: "OLD", problem: "HR has no date of birth of you.", steps: [], tax: null }]
    };
    serve({ "/hr/salary/me/tax": PAGE, "/hr/salary/me/tax/compare": compare });
    mount(createElement(MyTaxPage));
    await flush();
    expect(get.mock.calls.map((c) => c[0])).not.toContain("/hr/salary/me/tax/compare");
    await click("Show the comparison");
    for (const words of [HR_SALARY_TAX_NO_ADVICE, "Your agreed pay for every month left.", "Not in it: unpaid days.", "Salary less deductions.", "₹9,00,000", "₹40,000", "HR has no date of birth of you."]) expect(text()).toContain(words);
    const sides = [...document.querySelectorAll('section[aria-label$="regime"]')];
    expect(sides.map((s) => s.getAttribute("aria-label"))).toEqual(["New regime", "Old regime"]);
    expect(sides[0].className).toBe(sides[1].className);
    expect(sides[0].textContent?.match(/Tax for the year/g)).toHaveLength(1);
    expect(sides[0].textContent).toContain("By slabs, with cess.");
    expect(sides.map((s) => s.textContent).join()).not.toMatch(/better|lower|save|recommend|cheaper/i);
  });

  it("offers only the claims the rules name for the regime, and adds one beside the unchanged ones", async () => {
    await openPage({ regime: "NEW", claims: [claim()] });
    await click("Add a claim");
    // The stored claim is not offered again here: the new regime does not name it.
    expect(options("What you claim")).toEqual(["Choose…", "Employer pension"]);
    await set(field("What you claim"), "EMPLOYER_PENSION");
    await set(field("Amount for the whole tax year"), "1,20,000");
    put.mockResolvedValue({ data: PAGE });
    await twice("Save claim");
    expect(put.mock.calls).toEqual([["/hr/salary/me/tax/declaration", { year: "2027-04", seen: 3, previous: [], claims: [{ id: "c1", code: "PENSION", amount: "150000.00", note: "", landlord: null }, { id: null, code: "EMPLOYER_PENSION", amount: "120000.00", note: "", landlord: null }] }]]);
  });

  it("asks for the landlord of house rent, says it needs a confirmed amount, and refuses an amount of nothing", async () => {
    await openPage({ claims: [] });
    await click("Add a claim");
    await set(field("What you claim"), "HOUSE_RENT");
    expect(text()).toContain(HR_SALARY_TAX_CONFIRMED_TEXT);
    await set(field("Amount for the whole tax year"), "0");
    await click("Save claim");
    expect(text()).toContain("Enter an amount above zero.");
    expect(text()).toContain("Name the landlord.");
    expect(put).not.toHaveBeenCalled();
    await set(field("Amount for the whole tax year"), "240000");
    await set(field("Name of the landlord"), "Lata Owner");
    await set(field("Address of the home"), "4 Sample Road");
    put.mockRejectedValue(refuse(409, "HR_SALARY_STATE", "The last day for changes was 15 January 2028."));
    await click("Save claim");
    expect((put.mock.calls[0][1] as { claims: unknown[] }).claims).toEqual([{ id: null, code: "HOUSE_RENT", amount: "240000.00", note: "", landlord: { name: "Lata Owner", pan: null, address: "4 Sample Road" } }]);
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("The last day for changes was 15 January 2028.");
  });

  it("enters an earlier employer", async () => {
    await openPage({ claims: [] });
    await click("Add an earlier employer");
    await set(field("Employer"), "Old Works");
    await set(field("First day there"), "2027-04-01");
    await set(field("Last day there"), "2027-06-30");
    await set(field("Taxable salary there"), "3,00,000");
    put.mockResolvedValue({ data: PAGE });
    await click("Save employer");
    expect((put.mock.calls[0][1] as { previous: unknown[] }).previous).toEqual([{ id: null, employer: "Old Works", from: "2027-04-01", to: "2027-06-30", taxable: "300000.00", professionalTax: "0.00", taxDeducted: "0.00" }]);
  });

  it("shows each state with its reason, and takes proofs only where the server would", async () => {
    await openPage({
      claims: [claim({ id: "a", state: "ACCEPTED", accepted: "150000.00", decidedAt: "2027-06-01T00:00:00.000Z", proofs: [PROOF] }), claim({ id: "b", label: "Insurance", code: "INS", state: "PARTLY", accepted: "1000.00", reason: "One receipt is missing.", decidedAt: "2027-06-01T00:00:00.000Z", proofs: [{ ...PROOF, id: "p2" }] }), { ...RENT, confirmedBy: "C. A. Sample", state: "REFUSED", reason: "No agreement.", decidedAt: "2027-06-01T00:00:00.000Z" }],
      previous: [employer()]
    });
    for (const words of ["Accepted in part", "Refused", "Not checked yet", "One receipt is missing.", "Why it was refused: No agreement.", "Amount confirmed by C. A. Sample.", HR_SALARY_TAX_CONFIRMED_TEXT]) expect(text()).toContain(words);
    expect(document.querySelectorAll("input[type=file]")).toHaveLength(3);
    expect(buttons().filter((b) => b.textContent === "Remove")).toHaveLength(0);
  });

  it("sends a proof under a neutral name, once, and refuses a wrong kind of file itself", async () => {
    await openPage();
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    await choose(input, new File(["x"], "scan.exe"));
    expect(text()).toContain("Upload a PDF, PNG, JPEG or WebP file.");
    expect(post).not.toHaveBeenCalled();
    let answer!: (v: unknown) => void;
    post.mockReturnValue(new Promise((r) => { answer = r; }));
    await choose(input, new File(["x"], "diagnosis of Meera.pdf"));
    await choose(input, new File(["x"], "diagnosis of Meera.pdf"));
    expect(text()).toContain("checking the file for viruses");
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0] as [string, FormData];
    expect([url, [...body.keys()], JSON.parse(body.get("data") as string), (body.get("file") as File).name]).toEqual(["/hr/salary/me/tax/proofs", ["data", "file"], { year: "2027-04", seen: 3, itemId: "c1" }, "proof.pdf"]);
    await act(async () => { answer({ data: { ...PAGE, seen: 4, claims: [claim({ proofs: [PROOF] })] } }); });
    await flush();
    expect(text()).toContain("receipt.pdf");
  });

  it("opens a file only when asked, once, and forgets it on closing", async () => {
    serve({ "/hr/salary/me/tax": { ...PAGE, claims: [claim({ proofs: [PROOF] })] }, "/hr/salary/me/tax/proofs/p1": new Blob(["x"]) });
    mount(createElement(MyTaxPage));
    await flush();
    const asked = () => get.mock.calls.filter((c) => c[0] === "/hr/salary/me/tax/proofs/p1").length;
    expect(asked()).toBe(0);
    await twice("View proof 1 of Pension saving, receipt.pdf");
    expect(asked()).toBe(1);
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe("blob:shown#navpanes=0&view=FitH");
    await click("Close proof 1 of Pension saving, receipt.pdf");
    expect(document.querySelector("iframe")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:shown");
  });

  it("removes a file and withdraws a line after asking, and keeps the focus in the list", async () => {
    await openPage({ claims: [claim({ proofs: [PROOF] })] });
    post.mockResolvedValue({ data: { ...PAGE, seen: 4 } });
    await click("Remove proof 1 of Pension saving, receipt.pdf");
    await inDialog("Remove");
    expect(post.mock.calls).toEqual([["/hr/salary/me/tax/proofs/p1/remove", { seen: 3 }]]);
    await flush(20);
    expect(document.activeElement?.textContent).toContain("Claims");
    put.mockResolvedValue({ data: { ...PAGE, seen: 5, claims: [] } });
    await click("Withdraw Pension saving");
    await inDialog("Withdraw");
    expect(put.mock.calls).toEqual([["/hr/salary/me/tax/declaration", { year: "2027-04", seen: 4, claims: [], previous: [] }]]);
    expect(text()).toContain("You have declared nothing.");
  });

  it("shows why a line waits, in the server's words", async () => {
    const waits = "HR didn't accept all of something of the same kind in this tax year, so this counts only once HR has accepted it.";
    const high = "The tax and professional tax deducted there are unusually high for the salary there, so they count only once HR has accepted them.";
    await openPage({ claims: [claim({ waits })], previous: [employer({ waits: high })] });
    expect(text()).toContain(waits);
    expect(text()).toContain(high);
  });

  const decided = claim({ state: "ACCEPTED", accepted: "150000.00", decidedAt: "2027-06-01T00:00:00.000Z", proofs: [PROOF] });

  it("asks before a checked claim becomes a new line, then shows the new one and asks for its proof", async () => {
    await openPage({ claims: [decided] });
    await click("Change Pension saving");
    expect(text()).toContain("This line has been checked.");
    await set(field("Amount for the whole tax year"), "160000");
    await click("Save claim");
    for (const words of ["Save this as a new line?", "stays on record with its decision", "upload its proof again"]) expect(text()).toContain(words);
    expect(put).not.toHaveBeenCalled();
    await press([...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent === "Cancel"));
    await flush();
    expect(put).not.toHaveBeenCalled();
    expect(field("Amount for the whole tax year").value).toBe("160000");
    put.mockResolvedValue({ data: { ...PAGE, seen: 4, claims: [claim({ id: "c9", declared: "160000.00" })] } });
    await click("Save claim");
    await inDialog("Save as a new line");
    await flush(20);
    expect((put.mock.calls[0][1] as { claims: unknown[] }).claims).toEqual([{ id: "c1", code: "PENSION", amount: "160000.00", note: "", landlord: null }]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(text()).toContain("This is a new line. Add its proof again.");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Pension saving");
    post.mockResolvedValue({ data: PAGE });
    await choose(document.querySelector("input[type=file]") as HTMLInputElement, new File(["x"], "a.pdf"));
    expect(JSON.parse((post.mock.calls[0][1] as FormData).get("data") as string)).toMatchObject({ itemId: "c9" });
  });

  it("changes a note, or a line nobody checked, in place without asking", async () => {
    await openPage({ claims: [decided] });
    await click("Change Pension saving");
    await set(field("Note for whoever checks"), "Same amount");
    put.mockResolvedValue({ data: PAGE });
    await click("Save claim");
    expect(put).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain("Save this as a new line?");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    put.mockClear();
    await openPage({ claims: [claim()] });
    await click("Change Pension saving");
    await set(field("Amount for the whole tax year"), "120000");
    await click("Save claim");
    expect(put).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain("This is a new line.");
  });

  it("asks before a checked earlier employer becomes a new line", async () => {
    await openPage({ claims: [], previous: [employer({ state: "ACCEPTED", decidedAt: "2027-06-01T00:00:00.000Z" })] });
    await click("Change Old Works");
    await set(field("Income tax taken there"), "6000");
    await click("Save employer");
    expect(text()).toContain("Save this as a new line?");
    expect(put).not.toHaveBeenCalled();
  });

  it("shows the server's sentence for tax above the salary there, and for too many comparisons", async () => {
    await openPage({ claims: [], previous: [employer()] });
    const high = "The tax and professional tax deducted by an earlier employer can't be more than the salary there.";
    put.mockRejectedValue(refuse(422, "HR_SALARY_INVALID", high));
    await click("Change Old Works");
    await set(field("Income tax taken there"), "400000");
    await click("Save employer");
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(high);
    act(() => root?.unmount());
    document.body.innerHTML = "";
    const many = "Too many comparisons in a minute. Wait a moment, then try again.";
    serve({ "/hr/salary/me/tax": PAGE, "/hr/salary/me/tax/compare": refuse(429, "HR_SUPPORT_RATE_LIMITED", many) });
    mount(createElement(MyTaxPage));
    await flush();
    await click("Show the comparison");
    expect(text()).toContain(many);
  });

  it("keeps a claim accepted when it is only lowered to what HR accepted, and asks for no proof", async () => {
    await openPage({ claims: [{ ...decided, state: "PARTLY", accepted: "100000.00" }] });
    await click("Change Pension saving");
    expect(text()).toContain("if you only lower the amount to ₹1,00,000 or less");
    await set(field("Amount for the whole tax year"), "100000");
    await click("Save claim");
    expect(text()).toContain("that stays accepted, with the lower amount. No new proof is needed.");
    expect(text()).not.toContain("upload its proof again");
    put.mockResolvedValue({ data: { ...PAGE, seen: 4, claims: [claim({ id: "c9", state: "ACCEPTED", declared: "100000.00", accepted: "100000.00", decidedAt: "2027-06-01T00:00:00.000Z" })] } });
    await inDialog("Save as a new line");
    await flush(20);
    for (const words of ["Saved as a new line. It stays accepted.", "so no new proof is needed"]) expect(text()).toContain(words);
    expect(text()).not.toContain("Add its proof again.");
    expect(document.querySelector("input[type=file]")).toBeNull();
  });

  it("says a new proof is needed above what was accepted, and always for house rent", async () => {
    await openPage({ claims: [{ ...decided, state: "PARTLY", accepted: "100000.00" }, { ...RENT, state: "ACCEPTED", accepted: "96000.00", decidedAt: "2027-06-01T00:00:00.000Z" }] });
    await click("Change Pension saving");
    await set(field("Amount for the whole tax year"), "100001");
    await click("Save claim");
    expect(text()).toContain("upload its proof again");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await openPage({ claims: [{ ...RENT, state: "ACCEPTED", accepted: "96000.00", decidedAt: "2027-06-01T00:00:00.000Z" }] });
    await click("Change House rent");
    expect(text()).toContain("it becomes a new line and needs its proof again.");
    await set(field("Amount for the whole tax year"), "90000");
    await click("Save claim");
    expect(text()).toContain("upload its proof again");
  });

  const checked = { state: "ACCEPTED", decidedAt: "2027-06-01T00:00:00.000Z", proofs: [PROOF] };
  const leaving = (over: object = {}) => ({ ...employer({ ...checked, waits: HR_SALARY_TAX_LEAVING }), replacedBy: null, ...over });
  const next = employer({ id: "e2", taxable: "200000.00", waits: HR_SALARY_TAX_CHANGE_WAITS });

  it("asks before taking out a checked earlier employer, and says it counts until HR decides", async () => {
    await openPage({ claims: [], previous: [employer(checked)] });
    await click("Withdraw Old Works");
    for (const words of ["Take this employer out?", "counts until HR has decided about taking it out"]) expect(text()).toContain(words);
    put.mockResolvedValue({ data: { ...PAGE, seen: 4, claims: [], previousLeaving: [leaving()] } });
    await inDialog("Ask to take it out");
    expect((put.mock.calls[0][1] as { previous: unknown[] }).previous).toEqual([]);
    for (const words of ["Asked. It counts until HR has decided.", "To be taken out or replaced", "Counts until HR decides", HR_SALARY_TAX_LEAVING, "Nothing takes its place."]) expect(text()).toContain(words);
    expect(text()).not.toContain("No earlier employer entered.");
    expect(named("Change Old Works")).toBeUndefined();
  });

  it("shows a replacement beside what it replaces, and takes the wish back without sending the replacement", async () => {
    await openPage({ claims: [], previous: [next], previousLeaving: [leaving({ replacedBy: "e2" })] });
    const pair = document.querySelector('ul[aria-label="To be taken out or replaced"] > li')!;
    for (const words of [HR_SALARY_TAX_LEAVING, HR_SALARY_TAX_CHANGE_WAITS, "Your change, waiting for HR", "₹3,00,000", "₹2,00,000"]) expect(pair.textContent).toContain(words);
    expect(document.querySelector('ul[aria-label="Your earlier employers"]')).toBeNull();
    put.mockResolvedValue({ data: { ...PAGE, seen: 4, claims: [], previous: [employer(checked)] } });
    await click("Keep these figures of Old Works");
    expect(put).not.toHaveBeenCalled();
    await inDialog("Keep these figures");
    expect((put.mock.calls[0][1] as { previous: unknown[] }).previous).toEqual([{ id: "e1", employer: "Old Works", from: "2027-04-01", to: "2027-06-30", taxable: "300000.00", professionalTax: "600.00", taxDeducted: "5000.00" }]);
    expect(text()).not.toContain("To be taken out or replaced");
  });

  it("takes a removal back at once, and shows why HR refused the last change", async () => {
    await openPage({ claims: [], previousLeaving: [leaving()], previous: [employer({ id: "e3", employer: "Other Works", ...checked, changeRefused: "The statement says otherwise." })] });
    expect(text()).toContain("HR didn't accept the last change: The statement says otherwise.");
    put.mockResolvedValue({ data: PAGE });
    await click("Keep these figures of Old Works");
    expect((put.mock.calls[0][1] as { previous: Array<{ id: string }> }).previous.map((p) => p.id)).toEqual(["e3", "e1"]);
  });

  it("lets an earlier employer start in the March before the tax year", async () => {
    await openPage({ claims: [] });
    await click("Add an earlier employer");
    expect(field("First day there").getAttribute("min")).toBe("2027-03-01");
    expect(text()).toContain("begins on 1 March where the tax follows the day of payment");
  });

  it("says what an External account gets", async () => {
    serve({ "/hr/salary/me/tax": refuse(409, "NOT_AN_EMPLOYEE") });
    mount(createElement(MyTaxPage));
    await flush();
    expect(text()).toContain("A tax page is for employees");
  });
});

const ACCESS = { prepare: false, approve: false, setup: false, view: false, proofs: true, tax: false, own: false, notChecked: HR_SALARY_NOT_CHECKED };
const PERSON = { id: "u2", name: "Asha Sample", avatarUrl: null, active: true };
const VIEW = { notChecked: HR_SALARY_NOT_CHECKED, year: "2027-04", seen: 7, lastDay: "2028-01-15", provenFrom: "2028-01", regime: "OLD", chosenOn: null, claims: [claim({ proofs: [PROOF] }), RENT, claim({ id: "c3", label: "Insurance", code: "INS" })], previous: [employer({ proofs: [PROOF] })], previousLeaving: [] as unknown[], id: "d1", person: PERSON, openUntil: null, submittedAt: "2027-05-02T00:00:00.000Z", can: { decide: true }, closedReason: null };
const LIST = { year: "2027-04", years: ["2027-04", "2025-04"], lastDay: "2028-01-15", provenFrom: "2028-01", items: [{ id: "d1", person: PERSON, employeeCode: "E-7", waiting: 3, waitingWithProof: 2, changeWaits: false, countsUnchecked: false, submittedAt: "2027-05-02T00:00:00.000Z" }], total: 1, page: 1 };
const openView = async (over: object = {}) => {
  serve({ "/hr/salary/access": ACCESS, "/hr/salary/declarations/d1": { ...VIEW, ...over } });
  mount(createElement(PeopleTaxDeclarationPage), "/app/people/salary/declarations/:id", "/app/people/salary/declarations/d1");
  await flush();
};
const decided = () => post.mock.calls.map((c) => c[1]);

describe("checking proofs", () => {
  it("is not there without the right, and asks for no declaration", async () => {
    serve({ "/hr/salary/access": { ...ACCESS, proofs: false, prepare: true, approve: true } });
    mount(createElement(PeopleTaxDeclarationsPage));
    await flush();
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/hr/status", "/hr/salary/access"]);
    expect(text()).not.toContain("Tax declarations");
  });

  it("lists who waits with the last day, filters on request, and shows no pay", async () => {
    serve({ "/hr/salary/access": ACCESS, "/hr/salary/declarations": LIST });
    mount(createElement(PeopleTaxDeclarationsPage));
    await flush();
    for (const words of [HR_SALARY_NOT_CHECKED, "Asha Sample", "E-7", "3 not checked, 2 of them with a proof.", "Last day for changes: 15 Jan 2028.", "Your own declaration isn't listed", "is recorded"]) expect(text()).toContain(words);
    expect(text()).not.toContain("₹");
    await set(document.querySelector("input[type=search]")!, "ash");
    const asked = () => get.mock.calls.filter((c) => c[0] === "/hr/salary/declarations").map((c) => (c[1] as { params: object }).params);
    expect(asked()).toEqual([{ page: "1" }]);
    await click("Search");
    await press(document.querySelector("input[type=checkbox]"));
    await flush();
    await set(field("Tax year"), "2025-04");
    expect(asked().at(-1)).toEqual({ page: "1", q: "ash", all: "1", year: "2025-04" });
    // Exactly the years the server names: none is guessed.
    expect(options("Tax year")).toEqual(["2027-28", "2025-26"]);
    expect(text()).not.toContain("Counts, not checked yet");
  });

  it("says the days are not set, and then opens nobody's declaration", async () => {
    serve({ "/hr/salary/access": ACCESS, "/hr/salary/declarations": { ...LIST, lastDay: null, provenFrom: null, items: [], total: 0 } });
    mount(createElement(PeopleTaxDeclarationsPage));
    await flush();
    expect(text()).toContain("Somebody named under Salary set-up");
    expect(named("Open for somebody")).toBeUndefined();
  });

  it("opens one person's declaration until a day", async () => {
    serve({ "/hr/salary/access": ACCESS, "/hr/salary/declarations": LIST, "/hr/salary/people": { items: [{ id: "u2", name: "Asha Sample", employeeCode: "E-7", jobTitle: null }], total: 1, page: 1 } });
    const { router } = mount(createElement(PeopleTaxDeclarationsPage));
    await flush();
    await click("Open for somebody");
    await click("Open");
    expect(text()).toContain("Choose a person.");
    await set(document.querySelector("[role=dialog] input[type=search]")!, "ash");
    await flush(60);
    await press(buttons().find((b) => b.textContent?.startsWith("Asha Sample")));
    await flush();
    await set(field("Open until"), "2028-03-01");
    post.mockResolvedValue({ data: VIEW });
    await twice("Open");
    expect(post.mock.calls).toEqual([["/hr/salary/declarations/open", { userId: "u2", year: "2027-04", until: "2028-03-01" }]]);
    expect(router.state.location.pathname).toBe("/app/people/salary/declarations/d1");
  });

  it("says in words that something counts that nobody has checked", async () => {
    serve({ "/hr/salary/access": ACCESS, "/hr/salary/declarations": { ...LIST, items: [{ ...LIST.items[0], countsUnchecked: true }] } });
    mount(createElement(PeopleTaxDeclarationsPage));
    await flush();
    expect(text()).toContain("Counts, not checked yet");
  });

  it("takes the notice from the declaration, and shows why a line waits", async () => {
    await openView({ notChecked: "Said with this declaration.", claims: [claim({ waits: "Said why it waits." })] });
    expect(text()).toContain("Said with this declaration.");
    expect(text()).not.toContain(HR_SALARY_NOT_CHECKED);
    expect(text()).toContain("Said why it waits.");
  });

  it("says what the checker sees and becomes, and offers only what a line can take", async () => {
    await openView();
    for (const words of ["not their pay", "Every opening is recorded.", "you can't approve the salary run it counts in", "health or family details", HR_SALARY_NOT_CHECKED, "Without a proof it can only be refused."]) expect(text()).toContain(words);
    const offered = buttons().map((b) => b.getAttribute("aria-label")).filter((l) => l && /^(Accept|Refuse|Enter)/.test(l));
    expect(offered).toEqual(["Accept Pension saving", "Accept in part: Pension saving", "Refuse Pension saving", "Enter confirmed amount of House rent", "Refuse House rent", "Refuse Insurance", "Accept Old Works", "Refuse Old Works"]);
  });

  it("accepts with one request for a double click and keeps the focus", async () => {
    await openView();
    post.mockResolvedValue({ data: { ...VIEW, seen: 8, claims: [claim({ state: "ACCEPTED", accepted: "150000.00", proofs: [PROOF] })] } });
    named("Accept Pension saving")!.focus();
    await twice("Accept Pension saving");
    expect(decided()).toEqual([{ decision: "ACCEPT", seen: 7, itemId: "c1" }]);
    expect(document.activeElement).toBe(named("Accept Pension saving"));
    expect(text()).toContain("Decision saved.");
  });

  it("needs an amount and a reason to accept in part, a reason to refuse, and a name to confirm", async () => {
    await openView();
    post.mockResolvedValue({ data: VIEW });
    await click("Accept in part: Pension saving");
    await click("Save");
    expect(text()).toContain("Say why less counts.");
    await set(field("Amount that counts"), "1,00,000");
    await set(field("Why less counts"), "One receipt only.");
    await click("Save");
    await click("Refuse House rent");
    await inDialog("Refuse");
    expect(text()).toContain("Write a few words.");
    await set(document.querySelector("[role=dialog] textarea")!, "No agreement.");
    await inDialog("Refuse");
    await click("Enter confirmed amount of House rent");
    await set(field("Amount that counts"), "96000");
    await click("Save");
    expect(text()).toContain("Name the payroll professional");
    await set(field("Payroll professional who confirmed it"), "C. A. Sample");
    await click("Save");
    expect(decided()).toEqual([
      { decision: "PART", seen: 7, itemId: "c1", amount: "100000.00", reason: "One receipt only." },
      { decision: "REFUSE", seen: 7, itemId: "c2", reason: "No agreement." },
      { decision: "CONFIRM", seen: 7, itemId: "c2", amount: "96000.00", confirmedBy: "C. A. Sample", reason: "" }
    ]);
  });

  it("shows the server's sentence and loads again, and offers nothing once it is closed", async () => {
    await openView();
    post.mockRejectedValue(refuse(403, "HR_SALARY_OWN", "Nobody checks their own declaration. Another person has to do it."));
    get.mockClear();
    await click("Accept Old Works");
    expect(text()).toContain("Nobody checks their own declaration.");
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/hr/salary/declarations/d1"]);
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await openView({ can: { decide: false }, closedReason: "The last salary of this tax year is approved." });
    expect(text()).toContain("The last salary of this tax year is approved.");
    expect(buttons().filter((b) => /^(Accept|Refuse|Enter)/.test(b.getAttribute("aria-label") ?? ""))).toHaveLength(0);
  });

  const gone = { ...employer({ state: "ACCEPTED", decidedAt: "2027-06-01T00:00:00.000Z", waits: HR_SALARY_TAX_LEAVING }), replacedBy: null };

  it("accepts or refuses the removal of a checked employer, without a proof", async () => {
    await openView({ claims: [], previous: [], previousLeaving: [gone] });
    expect(text()).toContain("you can't approve a salary run of this tax year with this person");
    expect(text()).not.toContain("Without a proof");
    post.mockResolvedValue({ data: { ...VIEW, previousLeaving: [gone] } });
    await click("Accept taking it out: Old Works");
    await click("Refuse taking out Old Works");
    expect(text()).toContain("The line stays and counts.");
    await set(document.querySelector("[role=dialog] textarea")!, "You worked there.");
    await inDialog("Refuse");
    expect(decided()).toEqual([{ decision: "ACCEPT", seen: 7, itemId: "e1" }, { decision: "REFUSE", seen: 7, itemId: "e1", reason: "You worked there." }]);
  });

  it("keeps the focus in the list when a refused change takes its line away", async () => {
    await openView({ claims: [], previous: [employer({ id: "e2", proofs: [PROOF], waits: HR_SALARY_TAX_CHANGE_WAITS })], previousLeaving: [{ ...gone, replacedBy: "e2" }] });
    post.mockResolvedValue({ data: { ...VIEW, claims: [], previous: [employer({ state: "ACCEPTED" })], previousLeaving: [] } });
    named("Refuse Old Works")!.focus();
    await click("Refuse Old Works");
    await set(document.querySelector("[role=dialog] textarea")!, "The checked figures hold.");
    await inDialog("Refuse");
    await flush(20);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain("Earlier employer");
  });

  it("decides only about the new line of a replacement", async () => {
    await openView({ claims: [], previous: [employer({ id: "e2", proofs: [PROOF], waits: HR_SALARY_TAX_CHANGE_WAITS })], previousLeaving: [{ ...gone, replacedBy: "e2" }] });
    expect(text()).toContain("Accepting them replaces these.");
    expect(buttons().map((b) => b.getAttribute("aria-label")).filter((l) => l && /^(Accept|Refuse)/.test(l))).toEqual(["Accept Old Works", "Refuse Old Works"]);
    await click("Refuse Old Works");
    expect(text()).toContain("The new figures are removed and the checked ones stay.");
  });

  it("marks in the list who asks to change an earlier employer", async () => {
    serve({ "/hr/salary/access": ACCESS, "/hr/salary/declarations": { ...LIST, items: [{ ...LIST.items[0], changeWaits: true }] } });
    mount(createElement(PeopleTaxDeclarationsPage));
    await flush();
    expect(text()).toContain("Asks to change an earlier employer");
  });

  it("opens a proof through the desk's own address", async () => {
    serve({ "/hr/salary/access": ACCESS, "/hr/salary/declarations/d1": VIEW, "/hr/salary/declarations/d1/proofs/p1": new Blob(["x"]) });
    mount(createElement(PeopleTaxDeclarationPage), "/app/people/salary/declarations/:id", "/app/people/salary/declarations/d1");
    await flush();
    await click("View proof 1 of Pension saving, receipt.pdf");
    expect(get.mock.calls.map((c) => c[0])).toContain("/hr/salary/declarations/d1/proofs/p1");
  });
});

describe("menus, links and the set-up", () => {
  it("has each entry only when the server says so, and the notices' links are pages of the two features", () => {
    for (const [to, section, key] of [["/app/my-tax", "My space", "salaryTax"], ["/app/people/salary/declarations", "People", "salaryProofs"]] as const) {
      const item = nav.find((n) => n.to === to)!;
      const seen = (on?: boolean) => isVisible(item, { role: "EMPLOYEE", permissions: [] }, undefined, false, false, false, { entitled: true, enabled: true, [key]: on });
      expect([item.section, seen(), seen(true)]).toEqual([section, false, true]);
    }
    expect(matchAccessPage("/app/my-tax")?.owners).toEqual(["salary.mine"]);
    expect(matchAccessPage("/app/people/salary/declarations/d1")?.owners).toEqual(["salary.declarations"]);
    expect(isPageOpen("/app/people/salary/declarations", new Map([["salary.runs", null]]), "EMPLOYEE")).toBe(true);
  });

  it("chooses the two days from lists, never 29 February, and suggests none", async () => {
    const saved = vi.fn();
    mount(createElement(SetupEntryForm, { seed: { kind: "POLICY", policy: "TAX_DECLARATIONS" }, month: "2027-04", payLines: [], saving: false, problem: null, onClose: () => undefined, onSave: saved }));
    await flush();
    expect([field("Month of the last day").value, field("Day").value, field("Only accepted claims count").value]).toEqual(["", "", ""]);
    await set(field("Month of the last day"), "02");
    expect(options("Day").at(-1)).toBe("28");
    await set(field("Month of the last day"), "01");
    await set(field("Day"), "15");
    await set(field("Only accepted claims count"), "01");
    await click("Send for approval");
    expect(saved).toHaveBeenCalledWith({ kind: "POLICY", policy: "TAX_DECLARATIONS", fromMonth: "2027-04", values: { lastChangeDay: "01-15", provenFrom: "01" } });
    expect(text()).toContain("Your company chooses the day; no law sets it.");
  });

  it("reads the entry and the amounts in words", () => {
    expect(entryLines({ kind: "POLICY", subject: "TAX_DECLARATIONS", values: { lastChangeDay: "01-15", provenFrom: "01" } } as never)).toEqual(["Changes until 15 January; only accepted claims count from January"]);
    expect([taxYearName("2027-04"), taxYearName("2099-04"), amountSent("₹1,50,000.5"), amountSent("abc")]).toEqual(["2027-28", "2099-00", "150000.50", "abc"]);
  });
});
