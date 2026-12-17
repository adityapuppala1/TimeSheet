/**
 * WHAT: the subject id of a workspace-scope HR change request (plan 7 D5). A workspace request (PAYROLL_REOPEN is the
 * first) is about the whole workspace, not a person, so its `subjectUserId` is this constant. It is never a valid User
 * id: user ids are UUIDs (pinned by hr-change-workspace-scope.test.ts), and the engine refuses a person-scope request
 * naming it with the same 404 as an unknown person.
 *
 * The pending key keeps its form, `<kind>:workspace:<field>`, so there is one pending request per (kind, field).
 */
export const HR_WORKSPACE_SUBJECT_ID = "workspace";

/** True for the workspace subject id, in any letter case (a MySQL `_ci` compare would match it too). */
export function isWorkspaceSubject(id: string): boolean {
  return typeof id === "string" && id.toLowerCase() === HR_WORKSPACE_SUBJECT_ID;
}
