/** What is typed after `buddy:private-after-restore` (services/buddy/private/after-restore.ts). Anything it doesn't understand must stop it: it deletes. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { parseAfterRestoreArgs } from "../../src/services/buddy/private/after-restore.js";

const NOW = new Date("2027-03-01T10:00:00Z");
const parse = (...argv: string[]) => parseAfterRestoreArgs(argv, NOW);

it("without a word it only counts, in every workspace", () => {
  expect(parse()).toEqual({ apply: false, workspace: null, until: NOW });
});
it("takes one workspace, a time and --apply, in any order", () => {
  expect(parse("--apply", "--until=2027-03-01T09:00Z", "--workspace=acme-2")).toEqual({ apply: true, workspace: "acme-2", until: new Date("2027-03-01T09:00:00Z") });
  expect(parse("--until=2027-03-01T10:30+05:30")!.until).toEqual(new Date("2027-03-01T05:00:00Z"));
});
it.each([
  ["--aply"], ["apply"], ["--apply=no"], ["--apply", "--apply"], ["--workspace"], ["--workspace="], ["--workspace", "acme"], ["--workspace=a", "--workspace=b"], ["--workspace=Acme's"],
  ["--until"], ["--until="], ["--until=2027-03-01"], ["--until=2027-03-01T09:00"], ["--until=2027-13-01T09:00Z"], ["--until=2027-03-01T10:00:01Z"], ["--until=yesterday"], ["--help"]
])("does nothing for %s %s", (...argv) => {
  expect(parse(...argv.filter((arg) => arg !== undefined))).toBeNull();
});
it("has its line in package.json", () => {
  const { scripts } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "..", "..", "package.json"), "utf8")) as { scripts: Record<string, string> };
  expect(scripts["buddy:private-after-restore"]).toBe("tsx scripts/buddy-private-after-restore.ts");
});
