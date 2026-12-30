/**
 * HRMS phase 8 Task 7: a static guard over the HRMS web files (D17). Primitives and theme tokens only:
 * no `size-*` utility (it does not reach this project's stylesheet), no raw white/black, no fixed gray scale and no hex
 * colour inside a className; and the browser clock is read only where it is allow-listed below.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..", "src");

function files(): string[] {
  const out: string[] = [];
  const add = (dir: string, keep: (name: string) => boolean) => {
    for (const name of readdirSync(join(SRC, dir))) if (keep(name)) out.push(join(SRC, dir, name));
  };
  add("components/people", (n) => n.endsWith(".tsx") || n.endsWith(".ts"));
  add("pages", (n) => /^(People.*|Hiring.*|MyHrProfile)\.tsx$/.test(n));
  add("components/hiring", (n) => n.endsWith(".tsx"));
  add("lib", (n) => /^hr-.*\.ts$/.test(n));
  out.push(join(SRC, "components/attendance/Probation.tsx"), join(SRC, "components/attendance/ProbationReviewsDialog.tsx"));
  return out;
}

/** `new Date()` allow-list: file name -> why. Each is a display label, never a decision. */
const CLOCK_ALLOWED: Record<string, string> = {
  "HrNumberingSettings.tsx": "the joining year in the employee code preview; the server takes the real code at conversion",
  "PeopleHeadcountPlan.tsx": "the year the plan opens on; the server answers for whichever year is shown",
  "HrApprovalCard.tsx": "the 'Expires in n days' label; the server decides the expiry",
  "HrPolicyLibrary.tsx": "the 'Waiting n days' label on a policy card; the server decides who is pending",
  "HrPolicyPeople.tsx": "the 'Waiting n days' label on a pending row; the server decides who is pending",
  "HrExitDetail.tsx": "the fill of the decorative notice-period bar (aria-hidden); nothing is decided from it",
  "HrIdentityStrip.tsx": "the tenure wording (3 years 2 months) in the identity strip (person page and My profile); nothing is decided from it"
};

// Phase 4: display only. The server holds every date rule.
Object.assign(CLOCK_ALLOWED, {
  "hr-interviews.ts": "the weekday or date on a board badge and the words today or tomorrow beside an expiry; nothing is decided from it",
  "HiringOfferForm.tsx": "today's date in the letter preview; the server writes the real letter date on submission"
});

// Phase 7: display and form defaults only. The server holds every date rule.
Object.assign(CLOCK_ALLOWED, {
  "hr-support.ts": "the words today or tomorrow in the reply-by column, and today as the latest date a form offers; nothing is decided from it"
});

// Training: form defaults only. The server holds every date rule.
Object.assign(CLOCK_ALLOWED, {
  "hr-training.ts": "today as the first value and the latest date a form offers; the server decides what is due, late or ended"
});

// Salary: form defaults only. The server holds every date rule.
Object.assign(CLOCK_ALLOWED, {
  "hr-salary.ts": "this month as the first value and today as the latest day a form offers; the server decides which months can be worked out or recorded"
});

const RULES: Array<[string, RegExp]> = [
  ["size-* utility", /\bsize-\d/],
  ["bg/text/border white or black", /\b(bg|text|border)-(white|black)\b/],
  ["fixed gray scale", /\b(bg|text|border)-(gray|slate|zinc|neutral|stone)-\d{2,3}\b/],
  ["hand-rolled empty box (use EmptyState)", /border-dashed/],
  ["'Not now' (the dismiss verb is 'Cancel')", /^\s*Not now\s*$|"Not now"/],
  ["'Retry' (the recovery verb is 'Try again')", /^\s*Retry\s*$/],
  ["hex colour in a className", /className=(?:"[^"]*|\{`[^`]*)#[0-9a-fA-F]{3,8}\b/]
];

describe("HRMS UI consistency (D17)", () => {
  const all = files();
  it("scans a real set of files", () => {
    expect(all.length).toBeGreaterThan(40);
  });
  for (const [label, re] of RULES) {
    it(`no ${label}`, () => {
      const hits = all.flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((line, i) => (re.test(line) ? [`${relative(SRC, f)}:${i + 1}: ${line.trim().slice(0, 90)}`] : [])));
      expect(hits).toEqual([]);
    });
  }
  it("reads the browser clock only where allow-listed", () => {
    const hits = all.flatMap((f) => {
      const base = f.split(/[\\/]/).pop() ?? "";
      if (base in CLOCK_ALLOWED) return [];
      return readFileSync(f, "utf8").split("\n").flatMap((line, i) => (/new Date\(\)|Date\.now\(\)/.test(line) ? [`${relative(SRC, f)}:${i + 1}`] : []));
    });
    expect(hits).toEqual([]);
  });
});
