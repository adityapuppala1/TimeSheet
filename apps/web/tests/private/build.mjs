/** Builds the test pages and the product itself, into dist/ beside this file, with `.gz` files as scripts/precompress.mjs makes them. */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

const here = import.meta.dirname;
const web = resolve(here, "../..");
const vite = resolve(web, "../../node_modules/vite/bin/vite.js");
const run = (args) => execFileSync(process.execPath, [vite, "build", "--logLevel", "error", ...args], { cwd: web, stdio: "pipe" });

export function buildPages(to = "pages") {
  run(["--config", resolve(here, "vite.config.ts"), "--outDir", resolve(here, "dist", to)]);
  const assets = resolve(here, "dist", to, "assets");
  for (const name of readdirSync(assets)) if (/\.(js|wasm|css)$/.test(name)) writeFileSync(resolve(assets, `${name}.gz`), gzipSync(readFileSync(resolve(assets, name)), { level: 9 }));
}

/** The product itself. */
export const buildApp = (to = "app") => run(["--outDir", resolve(here, "dist", to), "--emptyOutDir", "--manifest"]);

export function build() {
  buildPages();
  // To see that the library is not in what everybody loads (bundle.spec.ts).
  buildApp();
}
