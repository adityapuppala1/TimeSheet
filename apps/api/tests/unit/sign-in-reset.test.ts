/**
 * Programme phase 7 D18: whoever sets another person's password, or changes their sign-in address, could sign in as them, so that
 * write also shuts the account's private HR reports. This pins which files may set a password at all: a new one fails here until
 * somebody decides whether it is for the person themselves.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { signInResetBy } from "../../src/services/sign-in-reset.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../src");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "generated") return [];
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".ts") ? [full] : [];
  });
/** Writes of a password beside mustChangePassword, which only a change of an existing account sets. */
const changes = walk(SRC).flatMap((file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => /data: \{.*passwordHash.*mustChangePassword/.test(line))
    .map((line) => ({ file: relative(SRC, file).split(sep).join("/"), locks: line.includes("...signInResetBy(") }))
);

describe("a sign-in reset by somebody else", () => {
  it("locks unless the person did it themselves; the platform's console has no person in the workspace", () => {
    const now = new Date();
    expect(signInResetBy("admin", "asha", now)).toEqual({ signInResetByOtherAt: now });
    expect(signInResetBy(null, "asha", now)).toEqual({ signInResetByOtherAt: now });
    expect(signInResetBy("asha", "asha", now)).toEqual({});
  });

  it("nothing ever changes or removes what investigations go by, and one file writes it", () => {
    const files = walk(SRC).map((file) => ({ name: relative(SRC, file).split(sep).join("/"), text: readFileSync(file, "utf8") }));
    const named = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.name);
    expect(named(/INTO\s+\\?`SignInChange/i)).toEqual(["services/sign-in-record.ts"]);
    expect(named(/signInChange\.(?:create|update|upsert|delete)|(?:UPDATE|FROM|TABLE)\s+\\?`?SignInChange/i)).toEqual([]);
    // Since when it is kept is written by the migration alone.
    expect(named(/signInRecord\.(?:create|update|upsert|delete)|SignInRecord`/i)).toEqual([]);
    expect(named(/signInResetByOtherAt: null/)).toEqual(["services/hr-private-cases/reports.service.ts"]);
  });

  it("every write that sets somebody's password locks, but the person's own", () => {
    expect(changes.filter((c) => c.locks).map((c) => c.file).sort()).toEqual(["controllers/platform-admin.controller.ts", "controllers/user.controller.ts", "controllers/user.controller.ts"]);
    // Their own change and their own emailed reset; the platform files write the console's own staff (control database), who have no HR records.
    const platform = ["controllers/platform-admin-console.controller.ts", "controllers/platform-admin-console.controller.ts", "services/platform-admin-auth.service.ts", "services/platform-break-glass.service.ts"];
    expect(changes.filter((c) => !c.locks).map((c) => c.file).sort()).toEqual([...platform, "services/auth.service.ts", "services/auth.service.ts"].sort());
  });
});
