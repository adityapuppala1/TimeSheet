import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { withoutUserSecrets } from "../../src/utils/user-secrets.js";

describe("withoutUserSecrets", () => {
  it("drops the password hash and the two-factor secrets, keeping everything else", () => {
    const row = { id: "u1", email: "a@x.io", mfaEnabled: true, passwordHash: "$2b$...", mfaSecret: "enc:1", mfaPendingSecret: "enc:2", mfaLastStep: 99 };
    expect(withoutUserSecrets(row)).toEqual({ id: "u1", email: "a@x.io", mfaEnabled: true });
    expect(row.passwordHash).toBe("$2b$..."); // the input is not mutated
  });

  it("the user controller never sends a raw user row", () => {
    const src = fs.readFileSync(new URL("../../src/controllers/user.controller.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/res\.json\(user\)/);
    expect(src).not.toMatch(/passwordHash: _passwordHash/);
    expect(src.match(/withoutUserSecrets\(/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
