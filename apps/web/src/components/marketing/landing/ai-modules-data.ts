/**
 * WHAT: the lines of "What AI does in every module" (`#ai-modules`), as data, so a claim can be audited
 * without reading JSX. One array, one entry per area, one `// registry:` comment per line naming the
 * capability in `apps/api/src/services/ai-capability.registry.ts` (or the worker / controller) that the
 * line is worded from. Each line says what that entry's own `description` says, and no more.
 *
 * PLAN PILLS ARE DERIVED. A line carries `gate`, a boolean on `PLAN_TIER_LIMITS`; the pill is computed by
 * `pillFor` (tier-gates.ts) from the same constant the API enforces. A line with no `gate` is available on
 * every plan, so it prints no pill. Gates were checked at the call site, not guessed from the title:
 *  - the proposal-based planning copilot (plan breakdown, requirements) asserts `aiPmCopilotEnabled`
 *    (ai-proposal.controller.ts:45, requirements-doc.controller.ts:64);
 *  - the attendance summary and insights need `attendanceAiInsightsEnabled` (attendance-settings.controller.ts:7);
 *  - face review needs face verification (`faceVerificationEnabled`);
 *  - the HR policy draft needs the HR-policy capability (`hrPoliciesEnabled`, hr-policy-ai-draft.service.ts);
 *  - the company-policy draft needs the documents module (`hrmsDocumentsEnabled`);
 *  - the leadership update needs `practiceUpdateEnabled` (practice-update.controller.ts:46).
 *  - Fix schedule conflicts and Rebalance workload deliberately carry NO copilot gate: they reach no model
 *    (ai-proposal.controller.ts:360 and :403), so no pill is printed for them.
 *
 * `kind: "ai"` reaches a model; `kind: "rules"` is arithmetic or a fixed schedule with no model at all, and
 * the page labels it so. Nothing here claims a saving, a percentage or a time.
 */
import type { CapabilityGate } from "./tier-gates";

export type AiModuleKind = "ai" | "rules";

export interface AiModuleLine {
  /** The sentence on the page. */
  text: string;
  kind: AiModuleKind;
  /** The plan entitlement, when the capability is gated; omitted when every plan has it. */
  gate?: CapabilityGate;
}

export interface AiModuleArea {
  id: string;
  area: string;
  /** `landing-acc-N`, 1 to 6. */
  acc: 1 | 2 | 3 | 4 | 5 | 6;
  lines: AiModuleLine[];
}

export const AI_MODULES: AiModuleArea[] = [
  {
    id: "timesheets",
    area: "Timesheets",
    acc: 1,
    lines: [
      // registry: weekly_digest ("Writes each person a recap of their week"); weekly-digest.worker.ts:257 sends it Monday 10:00
      { kind: "ai", text: "Writes each person a recap of their week, with the numbers counted from the database" },
      // registry: standup ("Phrases your own recent activity as a short stand-up you can paste into a channel")
      { kind: "ai", text: "Phrases your recent activity as a stand-up you can paste into a channel" },
      // registry: writing_assistant ("Rewrites a passage on request") and text_refine ("Tidies grammar and clarity in something you are writing")
      { kind: "ai", text: "Tidies grammar and clarity in what you are writing, on request" },
      // daily-reminder.worker.ts:30-38 (email people who have not logged today at the hour the admin sets; escalate next business day). No model.
      { kind: "rules", text: "Reminds anyone who has not logged today, and tells their manager the next business day" }
    ]
  },
  {
    id: "tickets",
    area: "Tickets",
    acc: 3,
    lines: [
      // registry: triage ("Sets type, priority and module on a new ticket")
      { kind: "ai", text: "Sets type, priority and module on a new ticket" },
      // registry: duplicate_detection ("Flags tickets that look like ones already open")
      { kind: "ai", text: "Flags tickets that look like ones already open" },
      // registry: comment_summary ("Condenses a long ticket discussion")
      { kind: "ai", text: "Condenses a long ticket discussion into a short summary" },
      // registry: stale_ticket_nudge ("Suggests a next action on a ticket nobody has touched")
      { kind: "ai", text: "Suggests a next action on a ticket nobody has touched" },
      // registry: assignee_suggestion_explanation ("Explains a ranking that was computed from open and resolved counts")
      { kind: "ai", text: "Explains who to assign, from a ranking counted from open and resolved tickets" }
    ]
  },
  {
    id: "projects",
    area: "Projects",
    acc: 5,
    lines: [
      // registry: plan_breakdown ("Proposes child tasks for an epic, with estimates and dependencies"); every row is accepted or rejected
      { kind: "ai", text: "Proposes child tasks for an epic, with estimates and dependencies, for you to accept or reject", gate: "aiPmCopilotEnabled" },
      // registry: requirements_interview + requirements_doc_generate ("Turns an interview transcript into a structured PRD/BRD")
      { kind: "ai", text: "Interviews you about an idea, then turns the transcript into a structured PRD or BRD", gate: "aiPmCopilotEnabled" },
      // registry: schedule_adjustment ("Moves items whose explicit dates contradict their dependencies ... Uses no AI")
      { kind: "rules", text: "Fixes schedule conflicts: moves items whose dates contradict their dependencies to the earliest the plan allows" },
      // registry: assignment_rebalance ("Moves bookings off people over capacity and onto people with room. Uses no AI")
      { kind: "rules", text: "Rebalances workload from the figures, moving bookings off people over capacity" },
      // registry: practice_update ("Writes the leadership update's executive summary, risks, priorities and decisions around figures counted from this workspace")
      { kind: "ai", text: "Writes the weekly leadership update around figures counted from your projects", gate: "practiceUpdateEnabled" }
    ]
  },
  {
    id: "attendance",
    area: "Attendance",
    acc: 2,
    lines: [
      // registry: attendance_weekly_summary ("Words a manager's Monday summary of their direct reports' last week from figures computed in code")
      { kind: "ai", text: "Words a manager's Monday summary of last week from figures computed in code", gate: "attendanceAiInsightsEnabled" },
      // registry: attendance_insights ("Phrases attendance aggregates as suggestions. The figures are computed in code")
      { kind: "ai", text: "Phrases attendance patterns as suggestions; it points at a pattern and never acts on one", gate: "attendanceAiInsightsEnabled" },
      // registry: face_review_summary ("Assesses a flagged verification attempt for an administrator")
      { kind: "ai", text: "Lays out the evidence on a flagged face verification for an administrator, who decides", gate: "faceVerificationEnabled" },
      // registry: face_policy_copilot ("Explains a recommended match threshold that was computed from real scores")
      { kind: "ai", text: "Explains a recommended match threshold that was computed from real scores", gate: "faceVerificationEnabled" }
    ]
  },
  {
    id: "hr",
    area: "HR",
    acc: 4,
    lines: [
      // registry: hr_policy_import_draft ("Reads an uploaded HR policy document and drafts the policy file ... Nothing is applied until a super admin checks the draft")
      { kind: "ai", text: "Drafts the HR policy file from an uploaded document; nothing applies until a super admin checks it", gate: "hrPoliciesEnabled" },
      // registry: company_policy_draft ("Restructures an uploaded policy file into the standard policy layout ... the AI never publishes")
      { kind: "ai", text: "Restructures an uploaded policy into the standard layout; only HR publishes", gate: "hrmsDocumentsEnabled" },
      // registry: celebration_messages ("Writes the birthday and work-anniversary messages ... given a first name, the occasion and years of service")
      { kind: "ai", text: "Writes birthday and anniversary messages from a first name and years of service, never a birth date" },
      // workers/hr-document-expiry.worker.ts:45 (08:15; reminds the person and HR 30 and 7 days before expiry). No model.
      { kind: "rules", text: "Reminds the person and HR 30 and 7 days before an HR document expires", gate: "hrmsDocumentsEnabled" }
    ]
  },
  {
    id: "platform",
    area: "Platform",
    acc: 6,
    lines: [
      // registry: ci_failure_triage ("Reads a failing build's log and posts a severity and likely root cause")
      { kind: "ai", text: "Reads a failing build's log and posts a severity and likely root cause" },
      // registry: pr_review_summary ("Summarises an opened PR and posts it as a ticket comment")
      { kind: "ai", text: "Summarises an opened pull request as a ticket comment" },
      // registry: security_finding_triage ("Judges an ingested scanner finding as real or a false positive")
      { kind: "ai", text: "Judges a scanner finding as real or a false positive" },
      // registry: email_failure_triage ("Explains a group of failed sends ... the grouping and counts are computed deterministically")
      { kind: "ai", text: "Explains a group of failed emails: what the SMTP rejection means and what to do" },
      // registry: ask_ai ("Answers a question about the workspace from tickets you can already see"); ai-chat-admin-tools.ts (read-only; spend, mail, security, service health are super-admin only)
      { kind: "ai", text: "Ask AI answers from what you can already open; admins can ask about spend, mail, security and service health, read-only" }
    ]
  }
];
