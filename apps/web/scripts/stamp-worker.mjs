#!/usr/bin/env node
/**
 * Writes a hash of dist/offline.html into dist/sw.js, run after `vite build` and before precompress. A changed offline page then makes a changed worker, which
 * every browser fetches at its next visit, and which removes the old page. An unchanged one leaves the worker as it is.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "../dist");
const worker = path.join(dist, "sw.js");
const MARK = "__STAMP__";

const before = fs.readFileSync(worker, "utf8");
if (!before.includes(MARK)) {
  console.error(`[stamp-worker] ${MARK} is missing in sw.js`);
  process.exit(1);
}
const stamp = createHash("sha256").update(fs.readFileSync(path.join(dist, "offline.html"))).digest("hex").slice(0, 12);
fs.writeFileSync(worker, before.replaceAll(MARK, stamp));
console.log(`[stamp-worker] ${stamp}`);
