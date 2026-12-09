/**
 * Which record the person is looking at, for Ask AI's page context ("is this ticket blocked?").
 *
 * Derived from the URL first — the route is the one thing every page already agrees on, and a page
 * that opens a record in a drawer puts its id in the query string (`/app/tickets?open=<id>`). The
 * server re-checks every claim against the list screens' access rules, so this never needs to be
 * right about permissions, only about which record is on screen.
 *
 * `?context=<kind>:<id>` carries the same thing into the full Ask AI page from the side panel.
 *
 * Pages whose selection is not in the URL (Sprints, Projects, Users, Team, Attendance → Team) PUBLISH
 * the record they show through `usePublishAskContext` (store/ask-page-context.ts). A published record
 * counts only on the path it was published from, so it never follows the person to another page.
 */
import type { AskPageContext } from "../services/api";

const KINDS: ReadonlyArray<AskPageContext["kind"]> = ["project", "sprint", "ticket", "person"];
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const PAGE_CONTEXT_LABEL: Record<AskPageContext["kind"], string> = {
  ticket: "This ticket",
  project: "This project",
  sprint: "This sprint",
  person: "This person"
};

export function parseContextParam(value: string | null): AskPageContext | null {
  if (!value) return null;
  const [kind, id] = value.split(":");
  if (!KINDS.includes(kind as AskPageContext["kind"]) || !id || !ID.test(id)) return null;
  return { kind: kind as AskPageContext["kind"], id };
}

export const contextParam = (ctx: AskPageContext) => `${ctx.kind}:${ctx.id}`;

/** What a page published as "the record on screen", and the path it was on at the time. */
export interface PublishedAskContext {
  path: string;
  context: AskPageContext;
}

/** A published record, if it is well-formed and from THIS path (pure; exported for the unit test). */
export function publishedFor(pathname: string, published: PublishedAskContext | null | undefined): AskPageContext | null {
  if (!published || published.path !== pathname) return null;
  const { kind, id } = published.context;
  return KINDS.includes(kind) && ID.test(id) ? { kind, id } : null;
}

export function pageContextFrom(pathname: string, search: string, published?: PublishedAskContext | null): AskPageContext | null {
  const params = new URLSearchParams(search);
  const explicit = parseContextParam(params.get("context"));
  if (explicit) return explicit;
  const open = params.get("open");
  if (pathname.startsWith("/app/tickets") && open && ID.test(open)) return { kind: "ticket", id: open };
  return publishedFor(pathname, published);
}
