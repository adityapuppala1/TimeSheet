/**
 * What the payroll engine must never do: read a clock, a database or the network, count money with floating point, hold a rate, or let the
 * example rules into the app. The app comes in through its one door, and the researched drafts have one reader.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as engine from "../../src/services/salary-tax/engine/index.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
const ENGINE = path.join(SRC, "services/salary-tax/engine");
const filesIn = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => path.join(dir, f));
const read = (file: string) => ({ file: path.relative(SRC, file).replaceAll("\\", "/"), text: readFileSync(file, "utf8") });
const inside = filesIn(ENGINE).map(read);
const outside = filesIn(SRC).filter((f) => !f.startsWith(ENGINE) && !f.includes(`${path.sep}generated${path.sep}`)).map(read);
/** Without comments: they may name what the code must not use. */
const code = (text: string) => text.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/(^|\s)\/\/.*$/gm, "");
const offenders = (files: typeof inside, pattern: RegExp) => files.filter((f) => pattern.test(code(f.text))).map((f) => f.file);

describe("the payroll engine", () => {
  it("is found by this test", () => {
    expect(inside.length).toBeGreaterThan(15);
    expect(outside.length).toBeGreaterThan(300);
  });
  it("imports nothing but its own folder and zod", () => {
    for (const { file, text } of inside) for (const [, from] of text.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)) expect(from === "zod" || /^\.\/[a-z-]+\.js$/.test(from), `${file}: ${from}`).toBe(true);
  });
  it("reads no clock, chance, environment or network", () => expect(offenders(inside, /\bDate\b|Math\.random|\bprocess\b|\bfetch\b|\bglobalThis\b|\brequire\(|\bprisma\b|Intl\b/i)).toEqual([]));
  // Without its texts too.
  const bare = inside.map(({ file, text }) => ({ file, text: code(text).replaceAll(/"[^"\n]*"/g, '""') }));
  it("uses no floating point", () => {
    // Whole days in dates.ts may be divided and floored; no amount goes there.
    expect(offenders(bare, /parseFloat|toFixed|\b\d+\.\d+\b/)).toEqual([]);
    expect(offenders(bare, /Math\.(round|floor|ceil|trunc)/).filter((f) => !f.endsWith("/dates.ts"))).toEqual([]);
    expect(offenders(bare.filter((f) => f.file.endsWith("/dates.ts")), /Paise|money\.js/)).toEqual([]);
  });
  it("holds no rate, ceiling or slab", () => {
    // Amounts and rates are texts in a rule. A text made of digits in the engine can only be a unit of rounding or a zero for padding.
    const texts = inside.flatMap(({ file, text }) => [...code(text).matchAll(/"(\d+(?:[./]\d+)?)"/g)].map(([, value]) => `${file}: ${value}`));
    expect(texts.filter((t) => !/: (?:0|0\.01|1|10)$/.test(t))).toEqual([]);
    const large = bare.flatMap(({ file, text }) => [...text.matchAll(/\b(\d[\d_]{3,})n?\b/g)].map(([, value]) => `${file}: ${value}`));
    expect(large.filter((t) => !/(?:(?:money|dates)\.ts: )|(?:rule-values\.ts: 1000$)/.test(t))).toEqual([]);
  });
});

describe("the example rules", () => {
  it("can't come in through the engine's door", () => expect(Object.keys(engine).filter((k) => /example/i.test(k))).toEqual([]));
  it("are not named anywhere in the app", () => {
    expect(offenders(inside.filter((f) => !f.file.endsWith("/rule-book.ts")), /openExampleRuleBook|payroll-example/)).toEqual([]);
    expect(offenders(outside, /openExampleRuleBook|payroll-example/)).toEqual([]);
  });
});

describe("the app", () => {
  it("comes in through the engine's one door", () => {
    expect(offenders(outside, /salary-tax\/engine\/index\.js|\.\/engine\/index\.js/).length).toBeGreaterThan(5);
    expect(offenders(outside, /engine\/(?!index\.js)[a-z-]+\.js/)).toEqual([]);
  });
  // Loading makes drafts. Nothing else may take a researched value for a rule.
  it("reads the researched values in one place, to offer them as drafts", () => expect(offenders(outside, /rule-drafts\.js/)).toEqual(["services/salary-tax/rules.service.ts"]));
  it("holds no rate of its own outside those drafts", () => {
    const own = outside.filter((f) => f.file.startsWith("services/hr-salary/") || (f.file.startsWith("services/salary-tax/") && !f.file.endsWith("/rule-drafts.ts")));
    expect(own.length).toBeGreaterThan(10);
    expect(own.flatMap(({ file, text }) => [...code(text).matchAll(/"(\d+(?:\.\d+)?)"/g)].map(([, v]) => `${file}: ${v}`)).filter((t) => !/: (?:0|1|04|09|10)$/.test(t))).toEqual([]);
  });
});
