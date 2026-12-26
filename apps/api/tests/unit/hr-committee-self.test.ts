/** Nobody puts themselves on a committee that is set up already, and the refusal names who can do it: another super admin. */
import { expect, it, vi } from "vitest";

const kind = "POSH";
const tx = vi.hoisted(() => ({
  $executeRaw: async () => 0,
  $queryRaw: async () => [],
  user: { findFirst: async ({ where }: { where: { id: string } }) => ({ id: where.id }) },
  hrCommitteeMember: { findMany: async () => ["a", "b"].map((personId) => ({ personId, everKinds: ["POSH"] })), create: vi.fn() }
}));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { ...tx, $transaction: async (run: (db: unknown) => unknown) => run(tx) } }));

const { addCommitteeMember } = await import("../../src/services/hr-private-cases/committee.js");

it("adding oneself is refused with what to do about it", async () => {
  const root = { id: "root", role: "SUPER_ADMIN", permissions: ["hr:config"] };
  await expect(addCommitteeMember(root as never, { personId: "root", externalName: "", role: "MEMBER", kinds: [kind] })).rejects.toMatchObject({
    statusCode: 403,
    code: "HR_COMMITTEE_SELF",
    message: "Another super admin has to do this for you."
  });
  expect(tx.hrCommitteeMember.create).not.toHaveBeenCalled();
});
