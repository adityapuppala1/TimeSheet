/**
 * The timesheet.rejected email said "Open the entry, apply the fix, and resubmit", but a rejected entry can't be edited or sent again.
 * New workspaces get the corrected text from the seed; existing ones from migration 20270411100000, which replaces the body ONLY where
 * it is still the untouched default. This pins the seed, the compiled copy and the migration together.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SEED_TEMPLATES } from "../../prisma/email-templates-seed.js";
import { templates } from "../../src/services/mail-templates.js";

const sql = readFileSync(fileURLToPath(new URL("../../prisma/migrations/20270411100000_timesheet_rejected_email_log_again/migration.sql", import.meta.url)), "utf8");
const seed = SEED_TEMPLATES["timesheet.rejected"].bodyHtml;
const compiled = templates.timesheetRejected({ name: "Dev Patel", date: "2026-12-28", project: "Apollo", reviewer: "Mira", reason: "Wrong project", entryId: "e-1" });

const NEW_TEXT = "The entry stays as a record of the decision and cannot be changed. Log the hours again with the fix: the new entry goes to your reviewer.";
/** What stood in the seed from the first version on, made from the new body: the text and the button are all that changed. */
const original = seed
  .replace(NEW_TEXT, "Open the entry, apply the fix, and resubmit. It'll re-enter the approval queue immediately.")
  .replaceAll("See the entry", "Fix and resubmit")
  .replaceAll("/app/history?entry={{entryId}}", "/app/history");

describe("timesheet.rejected says what to do", () => {
  it("both copies: log the hours again, with a button that opens the entry", () => {
    for (const html of [seed, compiled]) {
      expect(html).toContain(NEW_TEXT);
      expect(html).toContain("See the entry");
      expect(html).not.toMatch(/resubmit/i);
    }
    expect(seed).toContain('href="{{appUrl}}/app/history?entry={{entryId}}"');
    expect(compiled).toContain("/app/history?entry=e-1");
  });

  it("the migration writes exactly the seed's body, and only over the original default", () => {
    expect(sql).toContain(`\`bodyHtml\` = '${seed.replaceAll("'", "''")}',`);
    expect(original).not.toContain("entryId");
    expect(sql).toContain(`SHA2(\`bodyHtml\`, 256) = '${createHash("sha256").update(original, "utf8").digest("hex")}'`);
    expect(sql).toMatch(/WHERE `key` = 'timesheet.rejected'/);
    expect(sql).toContain("'entryId'");
  });
});
