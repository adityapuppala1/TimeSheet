/**
 * Every email an HRMS service sends must be a template an administrator can see, and the analytics must count it.
 *
 * Read from the source, not from a list: the log keeps the notification CATEGORY for one kind of send and the template key for the
 * other, so a new sender that uses a category of its own would be counted nowhere without any error.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const { TEMPLATE_KEYS, TEMPLATE_DEFAULTS, sampleVariables, applyVars } = await import("../../src/services/template-store.service.js");
const { resolveLogTemplate } = await import("../../src/services/email-analytics.service.js");

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return entry === "generated" ? [] : sources(full);
    return full.endsWith(".ts") ? [readFileSync(full, "utf8")] : [];
  });

const all = sources(join(process.cwd(), "src"));
const HRMS = /^(hr|leave|roster|attendance)\./;

/** Every HRMS key written as a string next to `templateKey`, in a key type, or in the candidate and joiner tables. */
const sentKeys = new Set(
  all.flatMap((text) => [...text.matchAll(/(?:templateKey:|TEMPLATE_KEY =|LINK:|REMINDER:|AGAIN:|ANSWER:|BANK_CHANGED:)\s*"((?:hr|leave|roster|attendance)\.[a-z_]+)"/g)].map((m) => m[1]))
);
const listed = TEMPLATE_KEYS.filter((key) => HRMS.test(key));

describe("HRMS emails are all in Email templates", () => {
  it("lists every key the code sends", () => {
    expect(sentKeys.size).toBeGreaterThan(10);
    expect([...sentKeys].filter((key) => !TEMPLATE_KEYS.includes(key))).toEqual([]);
  });

  it("counts every listed key under the name the email log uses", () => {
    expect(listed.filter((key) => !resolveLogTemplate(key).cards.includes(key))).toEqual([]);
  });

  it("renders every body in the shared layout, with a subject, a preview line and dark-mode colours", () => {
    for (const key of listed) {
      const vars = { ...sampleVariables(key), appUrl: "https://timesphere.local" };
      const html = applyVars(TEMPLATE_DEFAULTS[key].html, vars);
      expect(applyVars(TEMPLATE_DEFAULTS[key].subject, vars, "subject").trim(), key).not.toBe("");
      expect(html, key).toContain("prefers-color-scheme: dark");
      expect(html, key).toContain("<h1");
      expect(html, key).toContain("display:none");
    }
  });
});
