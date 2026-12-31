/** How a change is worded and coloured on a phone. */
import type { ChangeBand, ChangeState } from "@timesheet/shared";
import { CHANGE_RISK_TONE, CHANGE_STATE_TONE } from "../../../lib/change-visuals";
import type { ChangeApprovalRow, ChangeStepStatus, ChangeTestStatus } from "../../../services/api";
import type { Tone } from "../kit";

const BADGE_TONE: Record<string, Tone> = { default: "main", success: "good", warning: "warn", destructive: "bad", info: "info", muted: "plain", secondary: "plain", outline: "plain" };
export const riskTone = (risk: ChangeBand): Tone => BADGE_TONE[CHANGE_RISK_TONE[risk] ?? "muted"] ?? "plain";
export const stateTone = (state: ChangeState): Tone => BADGE_TONE[CHANGE_STATE_TONE[state] ?? "muted"] ?? "plain";
export const approvalTone = (status: ChangeApprovalRow["status"]): Tone => ({ APPROVED: "good", REJECTED: "bad", PENDING: "warn" } as Partial<Record<string, Tone>>)[status] ?? "plain";

export const testTone = (status: ChangeTestStatus): Tone => ({ PASSED: "good", NOT_STARTED: "plain" } as Partial<Record<string, Tone>>)[status] ?? "bad";

export const STEP_STATE: Record<ChangeStepStatus, "done" | "now" | "next"> = { COMPLETED: "done", SKIPPED: "done", IN_PROGRESS: "now", FAILED: "now", NOT_STARTED: "next" };

/** "1 of 2 approved", of the latest round; nothing when nobody was asked. */
export function approvalCount(approvals: readonly Pick<ChangeApprovalRow, "round" | "status">[]): string | null {
  if (approvals.length === 0) return null;
  const round = Math.max(...approvals.map((a) => a.round));
  const now = approvals.filter((a) => a.round === round);
  return `${now.filter((a) => a.status === "APPROVED").length} of ${now.length} approved`;
}

export function windowText(start: string | null | undefined, end: string | null | undefined): string {
  if (!start) return "Not scheduled";
  const stamp = (v: string) => new Date(v).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return end ? `${stamp(start)} – ${stamp(end)}` : stamp(start);
}

/** The words of a rich field. DOMParser runs nothing and loads nothing. */
export function plainText(html: string | null | undefined): string {
  if (!html) return "";
  const spaced = html.replaceAll("</p>", "</p> ").replaceAll("</li>", "</li> ").replaceAll("<br>", " ");
  return (new DOMParser().parseFromString(spaced, "text/html").body.textContent ?? "").trim();
}
