/**
 * `npm run test:private -w apps/web [-- <arguments of Playwright>]`: types, build, then Chromium, Firefox and WebKit side by side.
 * One browser: `-- --project=webkit`. The output of each is in test-results/<browser>.log.
 */
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "./build.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../../..");
const node = (file, args) => execFileSync(process.execPath, [resolve(root, "node_modules", file), ...args], { cwd: here, stdio: "inherit" });

node("typescript/bin/tsc", ["-p", "../../../../packages/shared/tsconfig.json"]);
node("typescript/bin/tsc", ["-p", "tsconfig.json"]);
build();

const given = process.argv.slice(2);
const one = given.find((argument) => argument.startsWith("--project="))?.split("=")[1];
const rest = given.filter((argument) => !argument.startsWith("--project="));
mkdirSync(resolve(here, "test-results"), { recursive: true });
const browsers = one ? [one] : ["chromium", "firefox", "webkit"];
// Before any of them starts: each looks for tests in every folder, and falls over one that another run is just taking away.
for (const browser of browsers) rmSync(resolve(here, "test-results", browser), { recursive: true, force: true });

const results = await Promise.all(
  browsers.map(
    (browser) =>
      new Promise((done) => {
        const log = createWriteStream(resolve(here, `test-results/${browser}.log`));
        const run = spawn(process.execPath, [resolve(root, "node_modules/@playwright/test/cli.js"), "test", `--project=${browser}`, ...rest], { cwd: here, env: { ...process.env, PRIVATE_RUN: browser } });
        for (const stream of [run.stdout, run.stderr]) {
          stream.pipe(log, { end: false });
          stream.pipe(process.stdout, { end: false });
        }
        run.on("close", (code) => {
          log.end();
          done({ browser, code });
        });
      })
  )
);
for (const { browser, code } of results) console.log(`${browser}: ${code === 0 ? "passed" : "FAILED"}`);
process.exitCode = results.every(({ code }) => code === 0) ? 0 : 1;
