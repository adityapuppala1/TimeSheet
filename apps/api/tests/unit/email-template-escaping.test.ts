/**
 * A stored email template escapes every value it substitutes.
 *
 * THE DEFECT (security review 2026-12, finding 1): `applyVars` filled a stored template verbatim, and
 * the seed and migrations insert those rows ENABLED, so the stored row is the path that actually
 * sends. The newer senders (absence alert, payroll lock, late-mark decision, leave lapse, punch-out,
 * unexplained day) passed names and free-text reasons raw, so a person named `<a href=…>` became a
 * live link in a manager's or administrator's inbox.
 *
 * THE FIX: `renderEmailTemplate` escapes every variable in the body (attribute-safe, line breaks kept
 * as `<br />`), except the pre-built `…Html` variables in `TRUSTED_HTML_VARIABLES`; the subject is a
 * header, so it is not HTML-escaped but every line break is flattened. Senders now pass plain text.
 *
 * Each case renders the SEEDED row through `renderEmailTemplate` itself, with the database read
 * faked. No mail is sent: nothing here reaches mail.service.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
vi.mock("../../src/config/prisma.js", () => ({ prisma: { emailTemplate: { findUnique: (...a: unknown[]) => findUnique(...a) } } }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(() => Promise.reject(new Error("no mail in this test"))) }));

const { renderEmailTemplate, TEMPLATE_DEFAULTS, TRUSTED_HTML_VARIABLES, TEMPLATE_VARIABLES } = await import("../../src/services/template-store.service.js");
const { SEED_TEMPLATES } = await import("../../prisma/email-templates-seed.js");
const { hrCandidateEmail, summaryListHtml, unexplainedDigestRows } = await import("../../src/services/mail-templates.js");

const EVIL_NAME = '<a href="https://evil">x</a>';
const EVIL_REASON = "Payroll fix <script>alert(1)</script>";
const FALLBACK = { subject: "fallback", html: "<p>fallback</p>" };

/** Render `key` exactly as a send does when its seeded row exists and is enabled. */
async function renderSeeded(key: string, vars: Record<string, string | number>) {
  const seed = SEED_TEMPLATES[key];
  expect(seed, `${key} is seeded`).toBeDefined();
  findUnique.mockResolvedValueOnce({ key, subject: seed.subject, bodyHtml: seed.bodyHtml, enabled: true });
  return renderEmailTemplate(key, { appUrl: "https://acme.timesphere.local", ...vars }, FALLBACK);
}

function expectNoLiveMarkup(html: string) {
  expect(html).not.toContain('<a href="https://evil"');
  expect(html).not.toContain("<script>");
}

beforeEach(() => findUnique.mockReset());

describe("the seeded templates escape untrusted values", () => {
  it("absence alert: the person's name", async () => {
    const out = await renderSeeded("attendance.absence_score", { name: "Mira", personName: EVIL_NAME, bandLabel: "Review" });
    expect(out.html).not.toBe(FALLBACK.html);
    expectNoLiveMarkup(out.html);
    expect(out.html).toContain("&lt;a href=&quot;https://evil&quot;&gt;x&lt;/a&gt;");
  });

  it("payroll lock: the actor, the reason and the recipient", async () => {
    const out = await renderSeeded("attendance.payroll_lock", { name: EVIL_NAME, month: "November 2026", action: "unlocked", actor: EVIL_NAME, reason: EVIL_REASON });
    expectNoLiveMarkup(out.html);
    expect(out.html).toContain("Payroll fix &lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("late-mark decision: who decided and the note", async () => {
    const out = await renderSeeded("attendance.late_mark_decided", {
      name: "Aanya", month: "December 2026", decision: "confirmed", decidedBy: EVIL_NAME, daysText: "0.5 day", note: EVIL_REASON
    });
    expectNoLiveMarkup(out.html);
    expect(out.html).toContain("&lt;script&gt;");
  });

  it("leave.requested (a template that predates the review): the employee's name", async () => {
    const out = await renderSeeded("leave.requested", { approverName: "Mira", employeeName: EVIL_NAME, leaveType: "Casual leave", dates: "1 Dec", days: 1 });
    expectNoLiveMarkup(out.html);
    expect(out.html).toContain("<strong>&lt;a href=&quot;https://evil&quot;&gt;x&lt;/a&gt;</strong>");
  });

  it("escapes an ordinary name exactly once — `Tom & Jerry`, never `&amp;amp;`", async () => {
    const out = await renderSeeded("leave.requested", { approverName: "Mira", employeeName: "Tom & Jerry", leaveType: "Casual leave", dates: "1 Dec", days: 1 });
    expect(out.html).toContain("<strong>Tom &amp; Jerry</strong>");
    expect(out.html).not.toContain("&amp;amp;");
    // The subject is a header, not HTML: no entity for the reader to see in their inbox list.
    expect(out.subject).toBe("Tom & Jerry requested 1 day(s) of Casual leave");
  });

  it("keeps a URL working and attribute-safe inside href", async () => {
    const out = await renderSeeded("leave.requested", { approverName: "Mira", employeeName: "Tom", leaveType: "Casual", dates: "1 Dec", days: 1, appUrl: 'https://acme.local/?a=1&b=2"onmouseover="x' });
    expect(out.html).toContain('href="https://acme.local/?a=1&amp;b=2&quot;onmouseover=&quot;x/app/attendance"');
    expect(out.html).not.toContain('"onmouseover="');
  });
});

describe("the subject cannot carry a header", () => {
  it("flattens every line break a value brings", async () => {
    const out = await renderSeeded("attendance.absence_score", { name: "Mira", personName: "Eve\r\nBcc: victim@example.com", bandLabel: "Review" });
    expect(out.subject).not.toMatch(/[\r\n]/);
    expect(out.subject).toBe("Eve Bcc: victim@example.com reached the Review absence band");
    // In the body the same break is a visible line break, and nothing more.
    expect(out.html).toContain("Eve<br />Bcc: victim@example.com");
  });
});

describe("the pre-built HTML variables still render as HTML", () => {
  it("rowsHtml in the unexplained-days digest", async () => {
    const rowsHtml = unexplainedDigestRows([{ name: "Tom & <b>Jerry</b>", days: 2 }]);
    const out = await renderSeeded("attendance.unexplained_digest", { name: "Mira", totalDays: 2, peopleCount: 1, windowDays: 14, rowsHtml });
    expect(out.html).toContain(rowsHtml);
    // The sender escaped the name inside it once; the template did not escape it again.
    expect(out.html).toContain("Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;");
    expect(out.html).not.toContain("&amp;amp;");
  });

  it("summaryHtml in the AI weekly summary, beside a plain name that is escaped", async () => {
    const summaryHtml = summaryListHtml(["Attendance rose to 94%."]);
    const out = await renderSeeded("attendance.ai_weekly_summary", { name: EVIL_NAME, weekLabel: "30 Nov to 6 Dec", summaryHtml, sourceText: "Written by AI." });
    expect(out.html).toContain(summaryHtml);
    expect(out.html).toContain("<li");
    expectNoLiveMarkup(out.html);
  });

  it("the trusted set is exactly the registry's `…Html` variables, nothing else", () => {
    const htmlNamed = new Set(Object.values(TEMPLATE_VARIABLES).flat().filter((name) => name.endsWith("Html")));
    expect([...TRUSTED_HTML_VARIABLES].sort()).toEqual([...htmlNamed].sort());
  });
});

describe("the emails to candidates, whose names strangers type on the careers page", () => {
  const EVIL = "<img/src=x> & Co";
  const vars = { name: EVIL, jobTitle: EVIL, companyName: EVIL, privacyNotice: EVIL, subject: EVIL, message: EVIL, hiringContact: EVIL };
  const KEYS = ["hr.candidate_received", "hr.candidate_referred", "hr.candidate_board", "hr.candidate_rejected", "hr.candidate_message"] as const;

  it.each(KEYS)("%s: escaped once, as compiled and as stored", async (key) => {
    const compiled = hrCandidateEmail(key, vars);
    // Not seeded: a row exists once an administrator saves the default from the Email templates screen.
    findUnique.mockResolvedValueOnce({ key, subject: TEMPLATE_DEFAULTS[key].subject, bodyHtml: TEMPLATE_DEFAULTS[key].html, enabled: true });
    const stored = await renderEmailTemplate(key, vars, FALLBACK);
    for (const html of [compiled.html, stored.html]) {
      expect(html).not.toContain("<img");
      expect(html).toContain("Hi &lt;img/src=x&gt;");
      expect(html).toContain("&lt;img/src=x&gt; &amp; Co");
      expect(html).not.toContain("&amp;lt;");
      expect(html).not.toContain("&amp;amp;");
    }
  });

  it("a name with a space keeps its first word only, still escaped", () => {
    expect(hrCandidateEmail("hr.candidate_received", { ...vars, name: "<img src=x>" }).html).toContain("Hi &lt;img</h1>");
  });

  it("the referral says whom to tell, and nothing it cannot keep", () => {
    const { html } = hrCandidateEmail("hr.candidate_referred", { ...vars, name: "Priya", companyName: "Acme", hiringContact: "jobs@example.com" });
    expect(html).toContain("tell the person who referred you, or contact jobs@example.com, and we will delete");
  });
});

describe("no stored row", () => {
  it("returns the compiled fallback untouched", async () => {
    findUnique.mockResolvedValueOnce(null);
    expect(await renderEmailTemplate("attendance.absence_score", { personName: EVIL_NAME }, FALLBACK)).toEqual(FALLBACK);
  });
});
