/** A joining task leads to where it is done, and only one's own open ones are asked for on Home. */
import { describe, expect, it } from "vitest";
import { actionPath } from "../../src/components/joining/ChecklistActionLink";
import { myDocumentPath, myJoiningTasks } from "../../src/lib/joining-tasks";

const item = (over: { subject?: string; kind?: string; status?: string; document?: string | null }) =>
  ({ kind: over.kind ?? "ONBOARDING", subject: { id: over.subject ?? "me" }, task: { status: over.status ?? "PENDING", documentRequirement: over.document ? { typeName: "PAN card", state: over.document } : null } }) as never;

describe("joining tasks", () => {
  it("lead to the upload while the document is not checked, and only for one's own", () => {
    expect(myDocumentPath(item({ document: "missing" }), "me")).toBe("/app/profile?tab=documents");
    expect(myDocumentPath(item({ document: "verified" }), "me")).toBeNull();
    expect(myDocumentPath(item({ document: "missing", subject: "other" }), "me")).toBeNull();
    expect(myDocumentPath(item({}), "me")).toBeNull();
  });

  it("are the person's own open joining tasks", () => {
    const items = [item({}), item({ kind: "OFFBOARDING" }), item({ subject: "other" }), item({ status: "DONE" })];
    expect(myJoiningTasks(items, "me")).toHaveLength(1);
  });

  it("open the bank tab for bank details", () => {
    expect(actionPath("DETAILS", { id: "me" }, "mine", { id: "me", hrView: false })).toBe("/app/profile?tab=bank-ids");
  });
});
