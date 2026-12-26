/** A workspace in GRACE: known to people who sign in, unknown to a door that only a working workspace has. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const resolve = vi.fn();
vi.mock("../../src/middleware/tenant.js", () => ({ resolveActiveOrgBySlug: (...a: unknown[]) => resolve(...a) }));
vi.mock("../../src/config/prisma.js", () => ({ getTenantClient: async () => ({}) }));
vi.mock("../../src/utils/encryption.js", () => ({ decryptSecret: () => "mysql://nowhere" }));
const { withOrgTenant } = await import("../../src/config/with-org-tenant.js");

const org = (status: string) => ({ id: "o1", slug: "sample", status, database: { encryptedDsn: "x" } });
beforeEach(() => resolve.mockReset());

describe("withOrgTenant", () => {
  it.each(["ACTIVE", "GRACE"])("runs in a workspace that is %s", async (status) => {
    resolve.mockResolvedValue(org(status));
    await expect(withOrgTenant("sample", async () => "done")).resolves.toBe("done");
  });

  it("asked for a working workspace, says 404 to one in GRACE and runs nothing", async () => {
    const work = vi.fn(async () => "done");
    resolve.mockResolvedValue(org("GRACE"));
    await expect(withOrgTenant("sample", work, undefined, { workingOnly: true })).rejects.toMatchObject({ statusCode: 404 });
    expect(work).not.toHaveBeenCalled();
    resolve.mockResolvedValue(org("ACTIVE"));
    await expect(withOrgTenant("sample", work, undefined, { workingOnly: true })).resolves.toBe("done");
  });
});
