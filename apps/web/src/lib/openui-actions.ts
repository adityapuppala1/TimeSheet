/**
 * OpenUI action allowlist: what a generated button may do. ONE place, explicit, and pure.
 *
 * SECURITY MODEL. The model writes the layout, so every action name, target and form value is
 * untrusted input. This module:
 *  - maps each action name to exactly one thing: a fixed in-app path (client navigation only), a
 *    react-query refresh, or ONE existing API endpoint that already enforces auth, permission, data
 *    scope and tenant (the tenant is the request Host / database; a foreign id simply is not there);
 *  - accepts targets only in the typed shape "kind:<uuid>", so a target can never become a URL, a
 *    path segment with "/" or "..", or a query string; ids are also URL-encoded when used;
 *  - never builds a navigation path from model text except a validated uuid, so there is no open
 *    redirect: every path starts with "/app/" and is a constant;
 *  - returns null for anything unknown, which the caller logs and ignores.
 * The server endpoint is the authority; this module only stops the client from being a confused
 * deputy that sends a request the person did not see and confirm.
 */
import type { OpenUiAction } from "@timesheet/shared";

export type OpenUiTargetKind = "timesheet" | "leave" | "ticket";

export interface OpenUiTarget {
  kind: OpenUiTargetKind;
  id: string;
}

export interface OpenUiRequest {
  method: "post" | "patch";
  /** Relative to the API base, e.g. /timesheets/<id>/approve. */
  url: string;
  body: Record<string, unknown>;
}

export type OpenUiPlan =
  | { kind: "navigate"; path: string }
  | { kind: "refresh" }
  | {
      kind: "mutate";
      title: string;
      description: string;
      confirmLabel: string;
      destructive: boolean;
      /** When set, the confirm dialog asks for a note and the request is built from it. */
      noteLabel?: string;
      /** The record the request will hit. The confirm dialog loads it from the server and shows
       *  those facts (never the model's card text), and stays disabled until it has. */
      subject: OpenUiTarget & { kind: "timesheet" | "leave" };
      build: (note: string) => OpenUiRequest;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: ReadonlySet<string> = new Set<OpenUiTargetKind>(["timesheet", "leave", "ticket"]);

/** "timesheet:<uuid>" -> { kind, id }; anything else (URLs, paths, bare words) -> null. */
export function parseOpenUiTarget(raw: unknown): OpenUiTarget | null {
  if (typeof raw !== "string" || raw.length > 80) return null;
  const at = raw.indexOf(":");
  if (at < 0) return null;
  const kind = raw.slice(0, at).trim().toLowerCase();
  const id = raw.slice(at + 1).trim();
  if (!KINDS.has(kind) || !UUID.test(id)) return null;
  return { kind: kind as OpenUiTargetKind, id: id.toLowerCase() };
}

const enc = encodeURIComponent;

/** The allowlist. Every key is an OpenUiAction; a name not listed here is not wired. */
const RESOLVERS: Partial<Record<OpenUiAction, (target: OpenUiTarget | null) => OpenUiPlan | null>> = {
  open_timesheet: () => ({ kind: "navigate", path: "/app/timesheet" }),
  open_approvals: () => ({ kind: "navigate", path: "/app/approvals" }),
  open_leave: () => ({ kind: "navigate", path: "/app/attendance/leave/requests" }),
  open_ticket: (t) => (t?.kind === "ticket" ? { kind: "navigate", path: `/app/tickets?open=${enc(t.id)}` } : null),
  refresh: () => ({ kind: "refresh" }),
  approve: (t) => {
    if (t?.kind === "timesheet") {
      return {
        kind: "mutate", title: "Approve this timesheet entry?", description: "The entry is approved as you, exactly as from the Approvals page.",
        confirmLabel: "Approve", destructive: false, subject: { kind: t.kind, id: t.id },
        build: () => ({ method: "patch", url: `/timesheets/${enc(t.id)}/approve`, body: {} })
      };
    }
    if (t?.kind === "leave") {
      return {
        kind: "mutate", title: "Approve this leave request?", description: "The request is approved as you, exactly as from the leave inbox.",
        confirmLabel: "Approve", destructive: false, subject: { kind: t.kind, id: t.id },
        build: () => ({ method: "post", url: `/leave/inbox/${enc(t.id)}/decision`, body: { decision: "APPROVE" } })
      };
    }
    return null;
  },
  reject: (t) => {
    if (t?.kind === "timesheet") {
      return {
        kind: "mutate", title: "Reject this timesheet entry?", description: "The submitter sees your reason.",
        confirmLabel: "Reject", destructive: true, subject: { kind: t.kind, id: t.id }, noteLabel: "Reason",
        build: (note) => ({ method: "patch", url: `/timesheets/${enc(t.id)}/reject`, body: { reason: note } })
      };
    }
    if (t?.kind === "leave") {
      return {
        kind: "mutate", title: "Reject this leave request?", description: "The requester sees your note.",
        confirmLabel: "Reject", destructive: true, subject: { kind: t.kind, id: t.id }, noteLabel: "Note",
        build: (note) => ({ method: "post", url: `/leave/inbox/${enc(t.id)}/decision`, body: { decision: "REJECT", note } })
      };
    }
    return null;
  },
  submit_timesheet: (t) =>
    t?.kind === "timesheet"
      ? {
          kind: "mutate", title: "Submit this timesheet entry for approval?", description: "It goes to your approver, exactly as from the timesheet page.",
          confirmLabel: "Submit", destructive: false, subject: { kind: "timesheet", id: t.id },
          build: () => ({ method: "post", url: `/timesheets/${enc(t.id)}/submit`, body: {} })
        }
      : null
};

/** Action names that do something. The renderer disables every other button. */
export const WIRED_OPENUI_ACTIONS: ReadonlySet<string> = new Set(Object.keys(RESOLVERS));

/** Map a button press to a plan, or null (unknown action, missing or malformed target). */
export function resolveOpenUiAction(event: { action: unknown; target?: unknown }): OpenUiPlan | null {
  if (typeof event.action !== "string" || !Object.prototype.hasOwnProperty.call(RESOLVERS, event.action)) return null;
  const resolver = RESOLVERS[event.action as OpenUiAction];
  if (!resolver) return null;
  return resolver(event.target === undefined ? null : parseOpenUiTarget(event.target));
}
