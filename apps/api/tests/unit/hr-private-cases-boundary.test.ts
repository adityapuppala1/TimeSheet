/**
 * Programme phase 7 D13, D16: nothing outside services/hr-private-cases/ reads a private report. This names every file that mentions
 * one at all, and why; a new one fails until somebody looks at it. The behaviour is proved with a real database in
 * tests/integration/hr-support.integration.test.ts.
 */
import express from "express";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { redactUrlForLog } from "../../src/utils/log-redact.js";

const samples = vi.hoisted(() => [] as unknown[]);
vi.mock("../../src/services/api-telemetry.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  telemetryEnabled: () => true,
  enqueueApiRequestSample: (sample: unknown) => samples.push(sample)
}));

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../src");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "generated") return [];
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".ts") ? [full] : [];
  });
const rel = (file: string) => relative(SRC, file).split(sep).join("/");
const HOME = "services/hr-private-cases/";
const outside = walk(SRC).filter((file) => !rel(file).startsWith(HOME));
const having = (pattern: RegExp) => outside.filter((file) => pattern.test(readFileSync(file, "utf8"))).map(rel).sort();

beforeEach(() => {
  samples.length = 0;
});

describe("who may touch a private report", () => {
  it("only these files outside the module name its tables", () => {
    const code = (file: string) => readFileSync(file, "utf8").split("\n").filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line)).join("\n");
    expect(outside.filter((file) => /(?:\.hr|\bHr)(?:PrivateCase\w*|PrivateSettings|CommitteeMember)\b/.test(code(file))).map(rel).sort()).toEqual([
      // The storage meter adds up bytes, with no person.
      "services/hr-documents/document-quota.ts",
      // The name a file's key is wrapped under.
      "services/hr-documents/document-store.ts",
      // The key ring rotates sealed columns, by id.
      "services/hr-rekey.service.ts",
      // Says that the person's record does not cover them.
      "services/hr-retention/subject-inventory.ts",
      // The names a value is sealed under.
      "services/hr-support/seal.ts"
    ]);
  });

  it("only these files import the module", () => {
    expect(having(/from "[^"]*hr-private-cases\/[^"]*"/)).toEqual([
      // The committee's settings page.
      "controllers/hr-help.controller.ts",
      "controllers/hr-private-cases.controller.ts",
      // "Pass to HR" on a report in Buddy Chat raises a case as the reviewer, and reads none.
      "services/buddy/reports/hr.ts",
      // Which kinds can be reported, and who is on the committee: known to everyone.
      "services/hr-helpdesk/cases.service.ts",
      // The worker.
      "services/hr-support/ticks.ts"
    ]);
  });

  it("reading a report asks who the person is, never which role or key they hold: a super admin who takes on an HR role still sees none", () => {
    for (const name of ["reports.service.ts", "records.ts", "private-rules.ts"]) {
      const code = readFileSync(join(SRC, HOME, name), "utf8");
      expect(code, name).not.toMatch(/actor\.(?:role|permissions)|SUPER_ADMIN|HR_ADMIN|permissions\.HR_|canChangeHr|canViewHrms|hasPermission/);
    }
    // The committee's own page is the one place a key counts, and it lists members and settings only.
    const committee = readFileSync(join(SRC, HOME, "committee.ts"), "utf8");
    expect(committee.match(/may\(actor/g)).toHaveLength(1);
  });

  it("the module writes no audit row about a report, only about the committee", () => {
    const audits = walk(join(SRC, HOME)).flatMap((file) => [...readFileSync(file, "utf8").matchAll(/audit(?:Tx)?\([^"]*"([^"]+)"/g)].map(([, action]) => `${rel(file)}: ${action}`));
    expect(audits).toEqual(["services/hr-private-cases/committee.ts: hr.committee_changed"]);
  });

  it("nothing of it is logged but a code: no id, and no message of an error", () => {
    const logs = walk(join(SRC, HOME)).flatMap((file) => [...readFileSync(file, "utf8").matchAll(/console\.\w+\((.*)\);/g)].map(([, args]) => args));
    expect(logs.length).toBeGreaterThan(0);
    for (const args of logs) expect(args).toMatch(/^`\$\{LOG\} [a-z ]+: \$\{(?:codeOf|errorCodeOf)\(error\)\}`$/);
  });
});

describe("what the server says about a request", () => {
  it("request telemetry, which admins read, never holds one", async () => {
    const { recordApiRequest } = await import("../../src/middleware/request-telemetry.js");
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { tenant: { orgId: "o" }, user: { id: "u-1" } });
      next();
    });
    app.use(recordApiRequest);
    app.use((_req, res) => {
      res.json({});
    });
    for (const path of ["/api/hr/private-cases", "/api/hr/private-cases/people", "/api/HR/Private-Cases/3f0c", "//api//hr/private-cases/3f0c/files/9"]) await request(app).post(path);
    const seen = () => JSON.stringify(samples).toLowerCase();
    expect(seen()).not.toContain("private-cases");
  });

  it("a logged address loses the report's id and what was done with it", () => {
    for (const path of ["/api/hr/private-cases/3f0c-aa/files/9-bb?x=1", "/api/hr/private-cases/3f0c-aa/let-in", "/API/HR/PRIVATE-CASES/3f0c-aa"]) {
      expect(redactUrlForLog(path)).not.toMatch(/3f0c|9-bb|let-in/);
    }
  });
});
