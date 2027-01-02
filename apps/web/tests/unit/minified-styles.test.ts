/**
 * The build makes the styles smaller with Lightning CSS, which loses "translate", "rotate" or "scale" when the same rule also says "transform".
 * A rule that takes back a centring by Tailwind's translate classes then works in development and does nothing in production: bottom sheets stood half off
 * a phone's screen in 9.1.0. Write one of them, never both.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { transform } from "lightningcss";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "../../src");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");
const rule = (file: string, start: string) => {
  const out = transform({ filename: file, code: Buffer.from(read(file)), minify: true }).code.toString();
  const at = out.indexOf(start);
  expect(at, `${start} is gone from ${file}`).toBeGreaterThan(-1);
  return out.slice(at, out.indexOf("}", at));
};

describe("styles as the build leaves them", () => {
  it.each([
    ["phone-frame.css", "[data-phone-sheet=small]{"],
    ["phone-frame.css", "[data-phone-sheet=search]{"],
    ["phone-states.css", ".phone-update{inset"]
  ])("%s %s still takes back the centring", (file, start) => {
    expect(rule(file, start)).toMatch(/[;{]translate:none/);
  });

  it("no rule writes transform beside translate, rotate or scale", () => {
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".css"));
    expect(files.length).toBeGreaterThan(5);
    const says = (body: string, name: string) => new RegExp(`(?:^|[;\\s])${name}:`).test(body);
    const lost = files.flatMap((f) =>
      [...read(f).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\{([^{}]*)\}/g)]
        .map((m) => m[1] ?? "")
        .filter((body) => says(body, "transform") && ["translate", "rotate", "scale"].some((name) => says(body, name)))
        .map((body) => `${f}: ${body.trim().slice(0, 80)}`)
    );
    expect(lost).toEqual([]);
  });
});
