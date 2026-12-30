/** The product as `vite build` makes it: nobody loads the library who has not opened Private chat. Files only, so one browser is enough. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const LIBRARY = /matrix_sdk_crypto|OlmMachine|matrix-org/;
type Chunk = { file: string; imports?: string[]; dynamicImports?: string[]; isEntry?: boolean };

/** What is loaded together with the page, without anybody asking for more. */
function loadedAtOnce(dist: string) {
  const manifest: Record<string, Chunk> = JSON.parse(readFileSync(join(dist, ".vite/manifest.json"), "utf8"));
  const found = new Set<string>();
  const visit = (key: string) => {
    if (found.has(manifest[key].file)) return;
    found.add(manifest[key].file);
    manifest[key].imports?.forEach(visit);
  };
  Object.keys(manifest).filter((key) => manifest[key].isEntry).forEach(visit);
  return [...found];
}

test("the library is in no file that the app loads at the start, and the page doesn't name it", ({ browserName }) => {
  test.skip(browserName !== "chromium", "reads files only");
  const dist = join(import.meta.dirname, "dist/app");
  expect(existsSync(join(dist, "index.html"))).toBe(true);
  const atOnce = loadedAtOnce(dist);
  expect(atOnce.length).toBeGreaterThan(0);
  for (const file of atOnce) expect(LIBRARY.test(readFileSync(join(dist, file), "utf8")), file).toBe(false);
  expect(readFileSync(join(dist, "index.html"), "utf8")).not.toMatch(LIBRARY);
  // It may be in a file of its own, which only Private chat asks for.
  const holding = readdirSync(join(dist, "assets")).filter((name) => name.endsWith(".js") && LIBRARY.test(readFileSync(join(dist, "assets", name), "utf8")));
  console.log("files of the product that hold the library:", holding.join(" ") || "none yet");
  expect(readdirSync(join(import.meta.dirname, "dist/pages/assets")).some((name) => name.endsWith(".wasm"))).toBe(true);
});
