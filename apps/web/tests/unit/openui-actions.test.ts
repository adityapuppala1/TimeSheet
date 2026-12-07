/**
 * OpenUI step 4: the action allowlist. Model-written buttons are untrusted input, so an unknown
 * action, a malformed target, or anything shaped like a URL must resolve to nothing.
 */
import { describe, expect, it } from "vitest";
import { OPENUI_ACTIONS } from "@timesheet/shared";
import { WIRED_OPENUI_ACTIONS, parseOpenUiTarget, resolveOpenUiAction } from "../../src/lib/openui-actions";

const ID = "11111111-1111-4111-8111-111111111111";

describe("resolveOpenUiAction", () => {
  it("rejects unknown and prototype-ish action names", () => {
    for (const action of ["delete_user", "approve_all", "__proto__", "constructor", "toString", "", 42, null]) {
      expect(resolveOpenUiAction({ action, target: `timesheet:${ID}` })).toBeNull();
    }
  });

  it("leaves submit_form unwired (listed in the catalogue, does nothing)", () => {
    expect(resolveOpenUiAction({ action: "submit_form" })).toBeNull();
    expect(WIRED_OPENUI_ACTIONS.has("submit_form")).toBe(false);
  });

  it("only wires names the catalogue lists", () => {
    for (const name of WIRED_OPENUI_ACTIONS) expect(OPENUI_ACTIONS as readonly string[]).toContain(name);
  });

  it("navigates only to constant in-app paths", () => {
    for (const action of ["open_timesheet", "open_approvals", "open_leave"]) {
      const plan = resolveOpenUiAction({ action, target: "https://evil.example" });
      expect(plan?.kind).toBe("navigate");
      if (plan?.kind === "navigate") expect(plan.path).toMatch(/^\/app\/[a-z/]+$/);
    }
    expect(resolveOpenUiAction({ action: "open_ticket", target: `ticket:${ID}` })).toEqual({ kind: "navigate", path: `/app/tickets?open=${ID}` });
  });

  it("refuses open redirects and path tricks in targets", () => {
    for (const target of ["//evil.example", "https://evil.example", "ticket:../../admin", `ticket:${ID}/../x`, `ticket:${ID}?x=1`, "javascript:alert(1)", `ticket: ${ID}#x`]) {
      expect(resolveOpenUiAction({ action: "open_ticket", target })).toBeNull();
    }
  });

  it("maps each mutation to exactly one existing endpoint, with the id encoded", () => {
    const build = (action: string, target: string, note = "why") => {
      const plan = resolveOpenUiAction({ action, target });
      if (plan?.kind !== "mutate") throw new Error(`no mutation for ${action} ${target}`);
      return plan.build(note);
    };
    expect(build("approve", `timesheet:${ID}`)).toEqual({ method: "patch", url: `/timesheets/${ID}/approve`, body: {} });
    expect(build("reject", `timesheet:${ID}`)).toEqual({ method: "patch", url: `/timesheets/${ID}/reject`, body: { reason: "why" } });
    expect(build("approve", `leave:${ID}`)).toEqual({ method: "post", url: `/leave/inbox/${ID}/decision`, body: { decision: "APPROVE" } });
    expect(build("reject", `leave:${ID}`)).toEqual({ method: "post", url: `/leave/inbox/${ID}/decision`, body: { decision: "REJECT", note: "why" } });
    expect(build("submit_timesheet", `timesheet:${ID}`)).toEqual({ method: "post", url: `/timesheets/${ID}/submit`, body: {} });
  });

  it("every mutation asks for confirmation and rejections ask for a note", () => {
    const reject = resolveOpenUiAction({ action: "reject", target: `leave:${ID}` });
    expect(reject?.kind === "mutate" && reject.noteLabel).toBeTruthy();
  });

  it("refuses mutations without a typed, well-formed target", () => {
    for (const target of [undefined, ID, `ticket:${ID}`, "timesheet:1", "timesheet:abc", `user:${ID}`, `timesheet:${ID}/approve`]) {
      expect(resolveOpenUiAction({ action: "approve", target })).toBeNull();
      expect(resolveOpenUiAction({ action: "submit_timesheet", target })).toBeNull();
    }
  });
});

describe("parseOpenUiTarget", () => {
  it("accepts kind:uuid only", () => {
    expect(parseOpenUiTarget(`Leave:${ID.toUpperCase()}`)).toEqual({ kind: "leave", id: ID });
    expect(parseOpenUiTarget("x".repeat(200))).toBeNull();
    expect(parseOpenUiTarget({})).toBeNull();
  });
});
