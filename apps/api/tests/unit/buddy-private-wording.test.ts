/**
 * Words Private chat never uses, also in a denial (docs/superpowers/plans/2026-12-29-buddy-chat-private.md, section 1), and a place in the Help manual for every
 * "not protected" line and open risk of section 11. The specifications under docs/superpowers name the words to forbid them, so they are not read.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HELP_ARTICLES } from "@timesheet/shared";

const at = (rel: string) => fileURLToPath(new URL(`../../../../${rel}`, import.meta.url));
const read = (rel: string) => readFileSync(at(rel), "utf8").replace(/\r\n/g, "\n");
const filesUnder = (dir: string): string[] =>
  existsSync(at(dir)) ? readdirSync(at(dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(`${dir}/${e.name}`) : [`${dir}/${e.name}`])) : [];

/** Forbidden wherever they stand. */
const NEVER = [/secure chat/i, /nobody can read/i, /completely private/i, /end[- ]to[- ]end[- ]encrypt/i];
/** Ordinary words elsewhere ("an end-to-end test"): forbidden where Private chat is spoken of. */
const NOT_HERE = [/end[- ]to[- ]end/i, /unbreakable/i];
const found = (text: string, words: RegExp[]) => words.filter((word) => word.test(text)).map(String);

const textOf = (a: (typeof HELP_ARTICLES)[number]) => [a.title, a.where, a.when, ...a.steps, a.notes ?? "", ...a.keywords].join("\n");
const privateArticles = HELP_ARTICLES.filter((a) => a.id.startsWith("buddy-private-"));

describe("the words Private chat never uses", () => {
  it("no help article has them", () => {
    expect(privateArticles.length).toBeGreaterThan(0);
    for (const a of HELP_ARTICLES) expect(found(textOf(a), [...NEVER, ...NOT_HERE]), a.id).toEqual([]);
    for (const a of privateArticles) expect(found(textOf(a), [/can't be read/i, /cannot be read/i]), a.id).toEqual([]);
  });

  it("no file of the web app's private folders has them", () => {
    const files = [...filesUnder("apps/web/src/components/buddy/private"), ...filesUnder("apps/web/src/lib/buddy/private")];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(found(read(file), [...NEVER, ...NOT_HERE, /can(no|')t be read/i]), file).toEqual([]);
  });

  it("no document has them", () => {
    const files = [...filesUnder("docs").filter((f) => f.endsWith(".md") && !f.startsWith("docs/superpowers/")), "README.md", "CHANGELOG.md"];
    for (const file of files) {
      const text = read(file);
      expect(found(text, NEVER), file).toEqual([]);
      for (const section of text.split(/^(?=#{1,6} )/m)) {
        if (/private chat/i.test(section)) expect(found(section, NOT_HERE), `${file}: ${section.split("\n")[0]}`).toEqual([]);
      }
    }
  });
});

/** Section 11 of the plan, "Who" of each row of the table and the number of each open risk, and the words of the manual that tell a person about it. */
const ROWS: Record<string, string[]> = {
  "Outsider on the network": ["can see that you use TimeSphere"],
  "Outsider with a stolen password": ["Somebody who can sign in as you"],
  "Removed or stolen device": ["A device that is unlocked or taken", "if somebody has it open and signed in"],
  "Workspace administrator": ["Who set up Private chat", "Anyone who can use your device while it is unlocked and signed in"],
  "Somebody who reads the database or a backup": ["Who writes with whom"],
  "Somebody who can change the database": ["Messages can go missing", "could deceive two people who never compared"],
  "**Malicious server, or a changed release**": ["A server that delivers a changed app"],
  "Script fault, bad package or browser extension in the app": ["Something bad in your browser", "also while Private chat is closed"]
};
const RISKS: Record<number, string[]> = {
  1: ["could send hidden instructions"],
  2: ["A fault in the library", "no protection against future quantum computers"],
  3: ["Old data in the browser's files", "Removing a device destroys the server's half, except in old backups"],
  4: ["Until you compare security numbers with a person, a server that cheats could read that chat"],
  5: ["numbers that are not sealed"],
  6: ["Somebody who has those files and also both halves of the key"],
  7: ["A browser put back to an earlier state", "A fault in the browser's storage"],
  8: ["not been tried on a real phone or a real Safari"],
  9: ["after an unblock", "fill up a device of yours"],
  10: ["can stop or remove messages"]
};

describe("every risk of the plan that concerns people is in the manual", () => {
  const plan = read("docs/superpowers/plans/2026-12-29-buddy-chat-private.md");
  const section = plan.slice(plan.indexOf("\n# 11. "), plan.indexOf("\n# 12. "));
  const manual = privateArticles.filter((a) => !a.roles).map(textOf).join("\n");

  it("covers each row of the table and each numbered risk, and no others", () => {
    const rows = [...section.matchAll(/^\| (.+?) \|/gm)].map((m) => m[1]).filter((who) => who !== "Who" && !who.startsWith("-"));
    const risks = [...section.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    expect(rows).toEqual(Object.keys(ROWS));
    expect(risks).toEqual(Object.keys(RISKS).map(Number));
  });

  it.each([...Object.entries(ROWS), ...Object.entries(RISKS)])("%s", (_who, sentences) => {
    for (const sentence of sentences) expect(manual).toContain(sentence);
  });
});
