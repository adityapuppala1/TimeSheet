/**
 * WHAT: every AI capability in this product, and the most authority each one is ever allowed to
 * hold — regardless of what a workspace asks for.
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE:
 *
 *   AN AUTONOMY LEVEL IS A CEILING THE CODE SETS AND AN ADMINISTRATOR LOWERS,
 *   NEVER ONE AN ADMINISTRATOR RAISES.
 *
 * `AiCapabilityPolicy.level` is what the workspace asked for. `maxLevel` below is what the product
 * permits. The effective level is the minimum of the two, recomputed on every read — so a row
 * written by an older release, or edited by hand in MySQL, cannot outrank the code that has to
 * defend it.
 *
 * WHY THE CEILINGS ARE HERE AND NOT IN THE DATABASE: a ceiling that a workspace can edit is not a
 * ceiling. These are product decisions about what this software will do unattended, and they
 * belong in a file that ships and is reviewed, next to the reason for each one.
 *
 * WHY EVERY CEILING CARRIES A `ceilingReason`: the settings UI renders the higher rungs greyed out
 * with that sentence underneath, rather than hiding them. The absence of an option is worth far
 * more when you can point an auditor at it and it explains itself. "This product will never
 * approve a timesheet unattended, and here is the screen that says so" is the single most valuable
 * thing this ladder produces.
 *
 * WHO READS THIS: `ai-autonomy.service.ts` (resolution + clamping), the settings routes, and — for
 * the tool allowlist — the agent runtime.
 */
import type { AiAutonomyLevel } from "@prisma/client";
import type { BUDDY_AI_SETTINGS, HrAiFeature, HrmsModule } from "@timesheet/shared";
import type { AIFeatureToggle } from "./ai.service.js";

/** Ordered weakest to strongest. Comparison is by index, so the order here IS the ladder. */
export const AUTONOMY_LADDER: readonly AiAutonomyLevel[] = ["SUGGEST", "AUTO_APPLY", "AUTONOMOUS"] as const;

export function levelRank(level: AiAutonomyLevel): number {
  const i = AUTONOMY_LADDER.indexOf(level);
  // An unrecognised level is treated as the floor rather than throwing. A capability whose stored
  // level this build does not understand must degrade to "propose only", never to "do anything".
  return i === -1 ? 0 : i;
}

/** The groups of the AI tab's "Capabilities & autonomy" section. */
export const AI_CAPABILITY_AREAS = ["tickets", "planning", "changes", "engineering", "writing", "reports", "identity", "attendance", "people", "hiring", "chat"] as const;
export type AiCapabilityArea = (typeof AI_CAPABILITY_AREAS)[number];

/** A switch that lives outside GlobalAISettings. "aiInsights" stands for the three audiences of attendance_insights. */
export type AiModuleSwitch =
  /** `modules`: the People modules the helper works in; it cannot be switched on while one of them is off or not in the plan. */
  | { readonly source: "hrms"; readonly key: HrAiFeature; readonly modules: readonly HrmsModule[] }
  | { readonly source: "attendance"; readonly key: "aiInsights" | "aiAttendanceSummaryEnabled" }
  /** A setting of Buddy Chat. */
  | { readonly source: "buddy"; readonly key: (typeof BUDDY_AI_SETTINGS)[number] };

export interface AiCapabilitySpec {
  /** Stable id, stored in AiCapabilityPolicy.capability. Matches the `feature` string the
   *  capability logs to AIUsageLog wherever one exists, so usage and policy can be joined. */
  readonly id: string;
  readonly title: string;
  readonly area: AiCapabilityArea;
  /** One plain sentence or two for the settings screen: what it reads and what it never reads. Null where nobody has written one. */
  readonly reads: string | null;
  /** Its on/off switch when that is not a GlobalAISettings column (then `featureToggle` is null). */
  readonly moduleSwitch?: AiModuleSwitch;
  /** The AIUsageLog.feature its calls are logged under, when that is not the id. Null: it never calls a model. */
  readonly usageFeature?: string | null;
  readonly description: string;
  /**
   * The existing GlobalAISettings boolean that must already be on. Reusing it rather than adding a
   * second switch is deliberate — see the schema comment on aiAutonomyEnabled.
   *
   * NULL for a capability that reaches no model, or whose switch belongs to its module (`moduleSwitch`). Not every entry here is AI: the rebalance
   * producer is pure arithmetic over the workload figures, so gating it on an AI toggle would mean
   * switching off AI stopped a feature that never used any. It still sits in this registry, because
   * "how much may this act on its own" is the same question whatever computes the answer.
   */
  readonly featureToggle: AIFeatureToggle | null;
  /** THE CEILING. The highest level a SUPER_ADMIN may select for this capability. */
  readonly maxLevel: AiAutonomyLevel;
  /** Rendered next to the disabled rungs. Null only when maxLevel is AUTONOMOUS. */
  readonly ceilingReason: string | null;
  /** True when this capability's INPUT is authored outside the workspace — inbound email, a chat
   *  message, a PR body, a scanner finding, a CI log. Everything so marked is capped below
   *  AUTONOMOUS, and the agent runtime additionally clamps a run that has touched such content. */
  readonly actsOnUntrustedInput: boolean;
  /** MCP tool names this capability may call, enforced through the same `isToolEnabled` predicate
   *  that already backs both `tools/list` and `tools/call`. Empty means it calls no tools. */
  readonly tools: readonly string[];
}

/**
 * WHY SO MANY CEILINGS ARE `SUGGEST`, stated once rather than repeated twenty times:
 *
 * This database holds the hours people are paid for. The blast radius of a wrong autonomous action
 * is not a bad suggestion someone ignores — it is a payroll record, an approval somebody is deemed
 * to have given, or an email that has already left the building. None of those have an undo, and
 * a product that cannot undo an action should not take it without being asked.
 */
const BUDDY_CEILING = "What people write in a chat can hold instructions meant for the AI, so it only ever answers the person who asked. It sends nothing and creates nothing.";

const CAPABILITIES: ReadonlyArray<AiCapabilitySpec> = [
  // ── Reads and writes nothing. Already unattended today (cron-driven), so naming them
  //    AUTONOMOUS costs nothing and is what makes the ladder truthful rather than decorative.
  {
    id: "weekly_digest",
    title: "Weekly digest",
    area: "reports",
    reads: null,
    description: "Writes each person a recap of their week. Sends email; changes no records.",
    featureToggle: "weeklyDigestEnabled",
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "security_weekly_digest",
    title: "Security weekly digest",
    area: "reports",
    reads: null,
    description: "Org-wide security recap to admins. Sends email; changes no records.",
    featureToggle: "securityWeeklyDigestEnabled",
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "bug_pattern_digest",
    title: "Bug pattern digest",
    area: "reports",
    reads: null,
    description: "Monthly \"what keeps breaking\" correlation. Sends email; changes no records.",
    featureToggle: "bugPatternDigestEnabled",
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "practice_update",
    title: "Weekly practice update",
    area: "reports",
    reads: "Reads project names, codes and the figures counted from this workspace. Never the text of a ticket or an email.",
    description:
      "Writes the leadership update's executive summary, risks, priorities and decisions around figures counted from this workspace. Sends email; changes no records.",
    featureToggle: "practiceUpdateEnabled",
    // AUTONOMOUS, on the same reasoning as the three digests above: it writes prose around numbers
    // somebody else counted, sends an email, and touches no record. It is ALREADY unattended when a
    // super admin switches the Monday cadence on (practice-update.worker.ts), so any lower ceiling
    // here would describe a product that does not exist.
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    // Everything it reads was authored inside this workspace: project names and codes, and progress
    // and risk lines this server composed from counts. No ticket bodies, no inbound email — the
    // narrative prompt is built by narrativeInputs(), which is the whole list.
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "status_report",
    title: "Stakeholder status report",
    area: "reports",
    reads: null,
    description:
      "Turns project counts into a written update. As an agent run it may also READ tickets to ground what it writes — it still changes no records.",
    featureToggle: "statusReportEnabled",
    // Was AUTONOMOUS while it only read pre-aggregated counts. Giving it ticket-reading tools
    // moved it into the untrusted-input class — titles and bodies can be born from inbound email —
    // and the invariant test enforcing "so marked, capped below AUTONOMOUS" caught the mismatch
    // immediately, which is that test doing its job. Losing the top rung is the honest price of
    // the richer reports.
    maxLevel: "AUTO_APPLY",
    ceilingReason:
      "As an agent it reads ticket text, which can arrive by email from outside the workspace — and text a stranger authored should buy as little authority as possible, even for a report.",
    actsOnUntrustedInput: true,
    /** Read-only, deliberately: the first capability through the model-driven loop writes nothing,
     *  so a bad decision costs a wasted step, never a record. */
    tools: ["list_projects", "search_tickets", "get_ticket"]
  },
  {
    id: "project_risk_narrative",
    title: "Project risk narrative",
    area: "planning",
    reads: null,
    description: "Explains a risk score that was computed arithmetically. Never sets the score.",
    featureToggle: "projectRiskAgentEnabled",
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "change_draft_assist",
    title: "Draft a change's blocking sections",
    area: "changes",
    reads: null,
    description:
      "Drafts the justification, implementation, backout, test and communication plans a change owes before it can be submitted. Every section is a proposal row somebody accepts or rejects.",
    featureToggle: "changeDraftAssistEnabled",
    // SUGGEST, permanently. This is the only capability in the module that can put words into the
    // record an approver reads, and the backout plan is the single most consequential field here.
    maxLevel: "SUGGEST",
    ceilingReason:
      "It drafts the sections an approver relies on, including the backout plan. A person accepts each one — a draft nobody wrote is worse than a blank field, because a blank field is honest.",
    // Its context is derived from linked tickets, and some of that ORIGINATED outside the workspace:
    // an emailed ticket's title, a scanner's repository string. Marked accordingly rather than
    // argued about later.
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "change_conflict_brief",
    title: "Change scheduling conflicts",
    area: "changes",
    reads: null,
    description: "Reads the conflicts already computed for a change's window and says which one matters. Moves nothing.",
    featureToggle: "changeConflictBriefEnabled",
    // It reports on arithmetic somebody else did. Nothing is rescheduled, and the conflicts are
    // found by comparing dates, not by the model — so there is nothing here for autonomy to break.
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "change_pir_assist",
    title: "Draft a post-implementation review",
    area: "changes",
    reads: null,
    description: "Drafts the review from what was recorded while the change ran — the failed steps, the failed tests, the outcome.",
    featureToggle: "changePirAssistEnabled",
    // A PIR is usually written because something went wrong, and its author should be the person
    // accountable for it. A model writing one unreviewed produces a record of a failure nobody stood
    // behind — worse than no record, because it looks like one.
    maxLevel: "SUGGEST",
    ceilingReason:
      "A post-implementation review is the record of how a change went, most often when it went badly. The person accountable for it should be the one who signs it.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "change_risk_narrative",
    title: "Change risk narrative",
    area: "changes",
    reads: "Reads the change's own risk assessment and its stored score. Never pull requests, build logs or comments.",
    description: "Explains a change's computed risk score in prose for its approver. Never sets the score, and never approves.",
    featureToggle: "changeRiskNarrativeEnabled",
    // AUTONOMOUS for the same reason its project-shaped sibling is: it writes nothing. The score is
    // a stored column computed from weighted parameters; this only turns it into a sentence. What is
    // NOT reachable at any level is the approval itself — that is not a ceiling on this capability,
    // it is the absence of any capability that can do it.
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    // Sees the change's own assessment and its stored score. No PR bodies, no CI logs, no comments —
    // everything it reads was typed by somebody inside this workspace.
    actsOnUntrustedInput: false,
    tools: []
  },

  // ── Plan-shaped changes. Reversible, scoped to a project, and reviewed row by row — the
  //    capabilities the proposal envelope was actually built for.
  {
    id: "schedule_adjustment",
    usageFeature: null,
    title: "Fix schedule conflicts",
    area: "planning",
    reads: null,
    description:
      "Moves items whose explicit dates contradict their dependencies to the earliest dates the plan allows. Uses no AI — the solver already knows the answer.",
    featureToggle: null,
    maxLevel: "AUTO_APPLY",
    ceilingReason:
      "Dates on a plan are commitments people read. It can apply its own corrections when you allow it, but it will not run unattended on a schedule.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "risk_mitigation",
    usageFeature: null,
    title: "Risk mitigation",
    area: "planning",
    reads: null,
    description:
      "When the schedule already runs past the committed end date, proposes realigning the project's planned end with what the plan actually says. Uses no AI — the risk score is arithmetic.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason:
      "A planned end date is a commitment made to people outside the plan. Moving it is a conversation, not a correction — so this only ever proposes, whatever the workspace asks for.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "blueprint_instantiate",
    usageFeature: null,
    title: "Instantiate a blueprint",
    area: "planning",
    reads: null,
    description:
      "Stamps a saved blueprint into a project as a reviewed change set — every item and dependency a row to accept or reject. Uses no AI — expansion is arithmetic.",
    featureToggle: null,
    maxLevel: "AUTO_APPLY",
    ceilingReason:
      "Creates real work items people are assigned to, exactly like a plan breakdown. It can apply its own change set when you allow it, but it will not run unattended on a schedule.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "assignment_rebalance",
    usageFeature: null,
    title: "Rebalance workload",
    area: "planning",
    reads: null,
    description: "Moves bookings off people over capacity and onto people with room. Uses no AI — the figures are arithmetic.",
    featureToggle: null,
    maxLevel: "AUTO_APPLY",
    ceilingReason:
      "Moving somebody's work to somebody else is a management act. It can apply its own moves when you allow it, but it will not run unattended on a schedule.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "plan_breakdown",
    title: "Break work down",
    area: "planning",
    reads: null,
    description: "Proposes child tasks for an epic, with estimates and dependencies.",
    featureToggle: "planBreakdownEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason:
      "Creates real work items people are assigned to. It can apply its own change set when you allow it, but it will not run unattended on a schedule.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "requirements_interview",
    title: "Requirements interview",
    area: "planning",
    reads: null,
    description: "Asks the next best question while gathering a project idea's requirements, one turn at a time.",
    featureToggle: "requirementsStudioEnabled",
    // Same rung as Ask AI, and the same reason: it asks questions and records answers on a
    // document that is still a draft. There is nothing above this rung for it to do.
    maxLevel: "SUGGEST",
    ceilingReason: "It only asks questions and records answers on a document still being drafted, so there is nothing above this rung for it to do.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "requirements_doc_generate",
    title: "Generate requirements document",
    area: "planning",
    reads: null,
    description: "Turns an interview transcript into a structured PRD/BRD.",
    featureToggle: "requirementsStudioEnabled",
    // Same reasoning as Draft a change's blocking sections: this becomes the document a project's
    // tickets, goals and timeline get seeded from. Words a person is going to rely on for real
    // planning should not be written unreviewed, however the interview transcript that produced
    // them was gathered.
    maxLevel: "SUGGEST",
    ceilingReason:
      "This becomes the document a project's tickets, goals and timeline get seeded from — the same reason a change's draft sections are capped here.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "requirements_import_analyze",
    title: "Import existing requirements doc",
    area: "planning",
    reads: null,
    description: "Reads an uploaded PRD/BRD and proposes which interview answers it already covers.",
    featureToggle: "requirementsStudioEnabled",
    // Same reasoning as the interview and doc-generate capabilities above: nothing it proposes is
    // written to the document until a person reviews and confirms it.
    maxLevel: "SUGGEST",
    ceilingReason:
      "Nothing it proposes is written to the document until a person reviews and confirms it — same reason the interview itself is capped here.",
    // Unlike its two siblings above, this one reads an arbitrary uploaded file's contents rather
    // than only authenticated-user-typed interview answers — the same threat class as duplicate
    // detection below.
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "duplicate_detection",
    title: "Duplicate detection",
    area: "tickets",
    reads: null,
    description: "Flags tickets that look like ones already open.",
    featureToggle: "duplicateDetectionEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "Linking two tickets as duplicates changes what people think is already handled.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "assignee_suggestion_explanation",
    title: "Assignee suggestion",
    area: "tickets",
    reads: null,
    description: "Explains a ranking that was computed from open and resolved counts.",
    featureToggle: "assigneeSuggestionAiEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "Assigning work to a named person is a decision with an owner.",
    actsOnUntrustedInput: false,
    tools: []
  },

  // ── Reads text somebody outside this workspace wrote. Capped below AUTONOMOUS on principle.
  {
    id: "triage",
    title: "Ticket triage",
    area: "tickets",
    reads: null,
    description: "Sets type, priority and module on a new ticket.",
    featureToggle: "autoTriageEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason:
      "Triage reads whatever the reporter wrote, and tickets arrive by email from outside the workspace. Text a stranger authored should buy as little authority as possible.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "ci_failure_triage",
    title: "CI failure triage",
    area: "engineering",
    reads: null,
    description: "Reads a failing build's log and posts a severity and likely root cause.",
    featureToggle: "ciFailureTriageEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "CI logs are attacker-reachable text — anything printed by a test run ends up in the prompt.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "security_finding_triage",
    title: "Security finding triage",
    area: "engineering",
    reads: null,
    description: "Judges an ingested scanner finding as real or a false positive.",
    featureToggle: "findingTriageEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "A finding's title and body come from an external scanner and can contain anything, including a leaked secret.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "pr_review_summary",
    title: "Pull request summary",
    area: "engineering",
    reads: null,
    description: "Summarises an opened PR and posts it as a ticket comment.",
    featureToggle: "aiPrReviewSummaryEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "A pull request body and diff are authored outside this workspace.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "pr_inline_review",
    title: "Pull request inline review",
    area: "engineering",
    reads: null,
    description: "Posts line-level review comments on a PR.",
    featureToggle: "aiPrInlineReviewEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "Review comments are published to GitHub, outside this workspace. Nothing that leaves the building can be taken back, so it is never applied unattended.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "chat_triage",
    title: "Chat message triage",
    area: "tickets",
    reads: null,
    description: "Turns a Slack/Teams/Chat message into a titled, classified ticket.",
    featureToggle: "chatIngestionEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "Chat messages are authored outside the workspace by whoever can post in the channel.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "comment_summary",
    title: "Comment thread summary",
    area: "tickets",
    reads: null,
    description: "Condenses a long ticket discussion.",
    featureToggle: "commentSummaryEnabled",
    maxLevel: "AUTO_APPLY",
    ceilingReason: "Ticket comments can include text forwarded from outside the workspace.",
    actsOnUntrustedInput: true,
    tools: []
  },

  {
    id: "standup",
    title: "Personal stand-up",
    area: "reports",
    reads: null,
    description: "Phrases your own recent activity as a short stand-up you can paste into a channel.",
    featureToggle: "statusReportEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "A stand-up is written in the first person and sent to a team as if the person wrote it. The same argument as Refine with AI applies, only louder: nothing that speaks AS somebody may post on its own.",
    actsOnUntrustedInput: false,
    tools: []
  },

  // ── Text a person is about to put their name on. Suggestion only, always.
  {
    id: "text_refine",
    title: "Refine with AI",
    area: "writing",
    reads: null,
    description: "Tidies grammar and clarity in something you are writing.",
    featureToggle: "writingAssistantEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "This edits words somebody is about to sign their name to — a timesheet description an approver reads, or a comment attributed to you. Replacing them without being asked is the one thing it must never do.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "writing_assistant",
    title: "Writing assistant",
    area: "writing",
    reads: null,
    description: "Rewrites a passage on request.",
    featureToggle: "writingAssistantEnabled",
    maxLevel: "SUGGEST",
    ceilingReason: "Same reason as Refine with AI: these are your words, under your name.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "ask_ai",
    title: "Ask AI",
    area: "tickets",
    reads: null,
    description: "Answers a question about the workspace from tickets you can already see.",
    featureToggle: "workspaceSearchEnabled",
    maxLevel: "SUGGEST",
    ceilingReason: "It answers questions and takes no action, so there is nothing above this rung for it to do.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "email_intake",
    // It asks the ticket triage call (classifyTicket), so its calls are logged there and cannot be told apart.
    usageFeature: "triage",
    title: "Email intake",
    area: "tickets",
    reads: null,
    description: "Turns an inbound email into a ticket.",
    featureToggle: "emailIngestionEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "This is the front door for text written by strangers. It already caps how much a model's own confidence can suppress human review, and raising its authority would undo that.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "stale_ticket_nudge",
    title: "Stale ticket nudge",
    area: "tickets",
    reads: null,
    description: "Suggests a next action on a ticket nobody has touched.",
    featureToggle: "staleTicketNudgeEnabled",
    maxLevel: "SUGGEST",
    ceilingReason: "The nudge is delivered by email and notification. Anything that leaves the workspace cannot be taken back.",
    actsOnUntrustedInput: true,
    tools: []
  },

  // ── Identity. Deliberately the most constrained thing in the product.
  {
    id: "face_review_summary",
    title: "Identity review summary",
    area: "identity",
    reads: "Reads the outcome, score, time, device and network signals of recent checks, the person's name and role, and their logged hours. Never a captured image or face data.",
    description: "Assesses a flagged verification attempt for an administrator.",
    featureToggle: "faceReviewSummaryEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "This concerns whether a specific person is who they say they are. A machine may lay out the evidence; it does not get to decide, and it never acts on the conclusion.",
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "face_policy_copilot",
    title: "Identity policy copilot",
    area: "identity",
    reads: null,
    description: "Explains a recommended match threshold that was computed from real scores.",
    featureToggle: "facePolicyCopilotEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "The match threshold is the bar identity verification has to clear. Anything that could lower it unattended could lower the bar on its own audit.",
    actsOnUntrustedInput: false,
    tools: []
  },

  // ── Attendance (V17 A6).
  {
    id: "attendance_insights",
    title: "Attendance insights",
    area: "attendance",
    reads: "Reads attendance counts, rates and dates. Never names: people and teams are numbered, and small groups are left out.",
    moduleSwitch: { source: "attendance", key: "aiInsights" },
    description: "Phrases attendance aggregates as suggestions. The figures are computed in code; it only words them.",
    // Gated per audience by GlobalAttendanceSettings (aiInsightsSelf/Manager/Org) plus the
    // attendanceAiInsightsEnabled plan entitlement, not by a GlobalAISettings column.
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It describes how people work. A machine may point at a pattern; it never acts on one.",
    actsOnUntrustedInput: false,
    tools: []
  },

  {
    id: "attendance_weekly_summary",
    title: "Weekly team attendance summary",
    area: "attendance",
    reads: "Reads counts and rates, with people only as P1, P2 and so on. Never a name or anything somebody typed. Without AI (off, over budget or not in the plan) a fixed template writes the summary.",
    moduleSwitch: { source: "attendance", key: "aiAttendanceSummaryEnabled" },
    description:
      "Words a manager's Monday summary of their direct reports' last week from figures computed in code. People reach it only as P1, P2 ...; with AI off or over budget, a fixed template is used.",
    // Gated by aiAttendanceSummaryEnabled (GlobalAttendanceSettings), the attendanceAiInsightsEnabled
    // plan entitlement, the AI master switch and the budget, not by a GlobalAISettings column.
    featureToggle: null,
    // AUTONOMOUS on the digests' terms: prose around numbers this server counted, for one manager,
    // changing no record. It already runs unattended by design (Monday 08:00, attendance-ai-summary.service.ts),
    // so a lower ceiling would describe a product that does not exist. Its links are checked against a
    // fixed route allowlist in code, so the model cannot point anywhere new.
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    // Its input is counts, rates and the labels P1, P2 ...: no name, no free text anyone typed, nothing
    // authored outside this workspace (attendance-ai-summary.ts#promptFacts is the whole list).
    actsOnUntrustedInput: false,
    tools: []
  },

  {
    id: "hr_policy_import_draft",
    title: "HR policy draft from a document",
    area: "attendance",
    reads: "Reads the policy document you upload. Never people's records, and the document is not stored.",
    description:
      "Reads an uploaded HR policy document and drafts the policy file (leave types, holiday calendars, attendance and leave settings), with the sentence each value came from. Nothing is applied until a super admin checks the draft and runs the normal preview and apply.",
    // Gated by the AI master switch, the budget and the plan's attendance, leave and HR-policy
    // capabilities (hr-policy-ai-draft.service.ts), not by a GlobalAISettings column.
    featureToggle: null,
    // Same rung and reason as requirements_import_analyze: it proposes, a person reviews, and only the
    // existing preview → apply path writes. The policy decides leave balances and pay, so the draft is
    // never applied by the machine.
    maxLevel: "SUGGEST",
    ceilingReason:
      "The policy decides leave balances and pay. The draft is applied only after a super admin has checked it, through the same preview and apply as an uploaded policy file.",
    // An arbitrary uploaded file: the same threat class as the requirements import.
    actsOnUntrustedInput: true,
    tools: []
  },

  {
    id: "company_policy_draft",
    title: "Company policy draft from a file",
    area: "people",
    reads: "Reads the policy file you upload. Never people's records, and the file is not stored unless HR publishes it.",
    description:
      "Restructures an uploaded policy file (PDF or Word) into the standard policy layout (purpose, scope, policy, procedure, responsibilities, exceptions, review) and lists the sections the file does not cover. HR edits the draft and publishes it; the AI never publishes.",
    // Gated by the AI master switch and the budget (preflight), and by the HR configure permission and the documents module.
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "A published policy asks every person in scope to accept it, so only HR publishes, after reviewing the draft.",
    actsOnUntrustedInput: true,
    tools: []
  },

  {
    id: "hr_department_match",
    title: "Department and designation matching",
    area: "people",
    reads: "Reads only the unmatched department and designation texts and the names of your departments and designations. No people and no counts. It only suggests a match; HR confirms each one.",
    moduleSwitch: { source: "hrms", key: "DEPARTMENT_MATCH", modules: ["core"] },
    description:
      "Suggests which department or designation an unmatched text on people's records means. It is given only those texts and the official names, never a person or a count, and only for texts the built-in rules could not match. HR confirms every match.",
    // Gated by its own switch in the AI tab (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "A match decides whose department head approves what, so HR confirms every one.",
    // The texts are typed by many people and imported from other systems.
    actsOnUntrustedInput: true,
    tools: []
  },

  {
    id: "hr_job_description",
    title: "Job description draft",
    area: "hiring",
    reads: "Reads the title, department name, employment type, experience and skills. Never the reason for the role, a person, budget or pay. The requester edits the text.",
    moduleSwitch: { source: "hrms", key: "JOB_DESCRIPTION", modules: ["hiring"] },
    description:
      "Drafts a job description for a requisition from its title, department, employment type, years of experience and skills. It is never given the justification, a person, the budget or pay. The requester edits the text before it is used.",
    // Gated by its own switch in the AI tab (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "Candidates read a job description as the company's own words, so a person reviews every one.",
    // The title, department and skills are typed by the requester.
    actsOnUntrustedInput: true,
    tools: []
  },

  // Hiring. Gated, like the two above, by their own switches (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
  {
    id: "hr_resume_fill",
    title: "Form details from a résumé",
    area: "hiring",
    reads: "Reads the résumé's text to fill in the application form, which the person checks before sending; candidates can use it on the careers page.",
    moduleSwitch: { source: "hrms", key: "RESUME_FILL", modules: ["hiring"] },
    description:
      "Copies name, contact details, present job and years of experience from an uploaded résumé into the application form. The person checks and sends the form themselves. Nothing is stored by the reading, and only words that stand in the résumé are kept.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "An application says what a person says about themselves, so they check every field before it is sent.",
    // A file from anybody on the internet.
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_resume_evidence",
    title: "Skills in a résumé",
    area: "hiring",
    reads: "When someone asks, quotes where the résumé supports each must-have skill, with names, contact details and colleges removed first; it gives no score.",
    moduleSwitch: { source: "hrms", key: "RESUME_EVIDENCE", modules: ["hiring"] },
    description:
      "When someone on the hiring team asks, points to the words in a résumé that mention each must-have skill, with page and line. Name, contact details, age, gender, marital status, religion, nationality, address and schools are removed first. It gives no score, order or advice.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "Whether a person is right for a job is decided by people. The machine may show where the résumé says something; it never compares, moves or rejects anyone.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_candidate_update",
    title: "Candidate update draft",
    area: "hiring",
    reads: "Drafts a short status email from the first name, job title, stage and days waiting, which the recruiter edits and sends.",
    moduleSwitch: { source: "hrms", key: "CANDIDATE_UPDATE", modules: ["hiring"] },
    description:
      "Drafts a short status email to a candidate from their first name, the job title, the stage and the days waiting. It is never given a reason, a note or a result. The recruiter edits and sends it.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "The candidate reads it as the company's word, so a person reviews and sends every one.",
    // The first name is typed by the candidate.
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_interview_questions",
    title: "Interview questions",
    area: "hiring",
    reads: "Reads the job title, the experience range and the skills the round still has to cover. Nothing about the candidate. Suggests two questions a skill.",
    moduleSwitch: { source: "hrms", key: "INTERVIEW_QUESTIONS", modules: ["hiring"] },
    description:
      "Suggests two questions for each skill of an interview round that nobody has seen evidence of yet. It is given the job title, the years of experience and the skills, and nothing about the person. Nothing is stored.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "What a person is asked decides what they can show, so the interviewer chooses every question.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_interview_notes",
    title: "Interview notes in order",
    area: "hiring",
    reads: "Reads the interviewer's own notes, with names and contact details removed. The interviewer puts the text in by hand; it never sets a rating or a recommendation.",
    moduleSwitch: { source: "hrms", key: "INTERVIEW_NOTES", modules: ["hiring"] },
    description:
      "Puts an interviewer's own rough notes into short sentences, without the candidate's name and contact details. An answer with a number that is not in the notes is refused. It never sees or sets a rating or a recommendation.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "Feedback about a person is the interviewer's own word. The text is shown beside the form, and they put it in themselves.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_offer_wording",
    title: "Offer letter wording",
    area: "hiring",
    reads: "Reads the letter with its blanks still empty. Never the candidate's name or the pay.",
    moduleSwitch: { source: "hrms", key: "OFFER_WORDING", modules: ["hiring"] },
    description:
      "Rewords an offer letter or a template with its placeholders, never a filled letter. A letter that holds an amount is refused, and so is an answer that changes a placeholder.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "An offer letter binds the company, so a person reads it, it is approved, and a person sends it.",
    actsOnUntrustedInput: true,
    tools: []
  },

  {
    id: "hr_goal_wording",
    title: "Goal wording",
    area: "people",
    reads: "Reads the goal's title, measure and category. Numbers and dates it does not know stay as gaps for the person to fill in.",
    moduleSwitch: { source: "hrms", key: "GOAL_WORDING", modules: ["performance"] },
    description: "Words a goal a person is writing for themselves more clearly. It sees that goal only, and leaves a gap where a number or a date is missing instead of adding one.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "A goal is an agreement between two people, so the person decides on every word.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_review_comment",
    title: "Review comment draft",
    area: "people",
    reads: "Reads the goals, check-ins, the submitted self review and work facts, with names removed. Never ratings, feedback from others, leave or attendance.",
    moduleSwitch: { source: "hrms", key: "REVIEW_COMMENT", modules: ["performance"] },
    description:
      "Drafts sentences for a manager's review from the goals, check-ins, submitted self review and work numbers, each with its source. Names are removed, and it is never given ratings, peer feedback, leave, health or improvement plans.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "A person's work is judged by their manager. The machine never rates, compares or proposes a rating, and the manager edits every sentence.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_review_gaps",
    title: "Gaps in a review",
    area: "people",
    reads: "Reads the goals and the reviewer's own comments, and points to goals that have no comment. Nothing else.",
    moduleSwitch: { source: "hrms", key: "REVIEW_GAPS", modules: ["performance"] },
    description: "Tells a manager which of their own draft comments has no result, number, date or example. It answers with codes from a fixed list and never sees a rating.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It only points at the wording of a draft. What to write stays with the manager.",
    actsOnUntrustedInput: true,
    tools: []
  },

  // HR support. Gated by their own switches (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
  {
    id: "hr_policy_answer",
    title: "Answers from company policies",
    area: "people",
    reads: "Reads the question and the current policies that apply to the person asking. Every answer quotes the policy; without one it offers to ask HR.",
    moduleSwitch: { source: "hrms", key: "POLICY_ANSWERS", modules: ["helpdesk"] },
    description:
      "Answers an employee's question from the published policies that apply to them, with the policy, section and exact words for each fact. Without words it can point to, it says so and offers to ask HR. Questions that sound like a private or health matter are not sent.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "The policy itself is what counts. The answer only shows where to read it, and nothing is decided or stored.",
    // A question from anybody in the company, and uploaded policy files.
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_case_reply",
    title: "HR reply draft",
    area: "people",
    reads: "Reads the case's subject, text and shown messages, and your policies. Never private reports, notes or files. HR edits and sends.",
    moduleSwitch: { source: "hrms", key: "CASE_REPLY", modules: ["helpdesk"] },
    description:
      "Drafts a reply to an HR request from its category, subject, details and the messages the employee can see, and from the policies that apply to them. Emails, phone, bank and ID numbers are removed first. Internal notes, files, private reports and categories where AI is off are never read.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "The employee reads it as HR's word, so a person on the HR desk edits and sends every one.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_case_category",
    title: "Category for an HR request",
    area: "people",
    reads: "Reads the text being typed and the names of your categories. The person can choose another one.",
    moduleSwitch: { source: "hrms", key: "CASE_CATEGORY", modules: ["helpdesk"] },
    description: "Suggests one of the company's categories while an employee writes a request to HR. It answers with one from the list or with none, and stores nothing.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "The category decides who reads the request, so the person who sends it chooses.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_receipt_fill",
    title: "Expense details from a receipt",
    area: "people",
    reads: "Reads one uploaded receipt for the shop, date, amount and currency. Never a health receipt. The person checks it before sending.",
    moduleSwitch: { source: "hrms", key: "RECEIPT_FILL", modules: ["expenses"] },
    description: "Copies the shop, date, amount and currency from one receipt into an expense for the person to check. Receipts of categories that can show health details are never read.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It is a claim for money, so the person checks every field and sends it themselves.",
    actsOnUntrustedInput: true,
    tools: []
  },

  // Joining. Gated by their own switches (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
  {
    id: "hr_document_photo_check",
    title: "Check of a certificate's photo",
    area: "people",
    reads: "When asked, reads a photo of an education certificate to say whether it is readable and the name matches. Never identity, address, health or bank papers.",
    moduleSwitch: { source: "hrms", key: "DOCUMENT_CHECK", modules: ["onboarding", "documents"] },
    description:
      "When a joiner asks, looks whether the photo of an education certificate can be read and whose name is on it. Photos of ID cards, addresses, bank, pay or health documents are never sent. The joiner sees fixed hints, never the model's words.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It only hints that a photo may need to be taken again. The file is kept either way, and a person in HR checks it.",
    // A photo that a stranger uploads.
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_joining_answers",
    title: "Answers for joiners",
    area: "people",
    reads: "Reads the joiner's question and your joining guides. It answers only what a guide says and quotes it; otherwise it offers to ask HR.",
    moduleSwitch: { source: "hrms", key: "JOINING_ANSWERS", modules: ["onboarding"] },
    description:
      "Answers a joiner's question from the guides and office information that HR wrote, with the guide and its exact words. Without words it can point to, it says that the guides do not say. It is given nothing about the joiner, and stores nothing.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "HR's own guide is what counts, and the joiner can always ask HR instead.",
    actsOnUntrustedInput: true,
    tools: []
  },

  // Leavers. Gated by their own switches (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
  {
    id: "hr_exit_handover",
    title: "Handover notes",
    area: "people",
    reads: "Reads the titles, status and start of the description of the chosen tickets, and project names. Never the leaver's name, reason or last day. Somebody edits and saves each note.",
    moduleSwitch: { source: "hrms", key: "EXIT_HANDOVER", modules: ["offboarding"] },
    description:
      "When asked, drafts a short note for the new owner of chosen tickets and projects, from their title, status, priority and the start of the description. Only what the person who asks may open is sent. Names, emails and phone numbers are removed, and it is never told who leaves or why.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "The new owner works from the note, so the person who hands over edits and saves every one. It never says who should take over.",
    // Ticket text, which can come from an email.
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_exit_themes",
    title: "Themes of exit interviews",
    area: "people",
    reads: "Reads the answers of at least five exit interviews with names removed, and groups them. Never a quote, and nothing is kept.",
    moduleSwitch: { source: "hrms", key: "EXIT_THEMES", modules: ["offboarding"] },
    description:
      "Groups what at least five leavers said in their exit interviews of twelve months. Names are removed, and interviews that sound like a private or health matter are left out. It never quotes anybody, keeps nothing, and never names a group of fewer than five.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It can be wrong about what people meant. HR reads the interviews before anything is changed.",
    actsOnUntrustedInput: true,
    tools: []
  },

  // Announcements and surveys. Gated by their own switches (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
  {
    id: "hr_announcement_wording",
    title: "Wording of announcements",
    area: "people",
    reads: "Reads the text of the announcement HR is writing. Never who it is for or who has read it.",
    moduleSwitch: { source: "hrms", key: "ANNOUNCEMENT_WORDING", modules: ["announcements"] },
    description:
      "When asked, rewords the text HR has written so that it is clearer, shorter or friendlier. It adds no facts: a rewording with a number, a link or an address that is not in the text is dropped.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "The announcement speaks for the company, so HR reads the wording and publishes it. AI never publishes anything.",
    // HR's own text.
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "hr_survey_themes",
    title: "Themes in survey answers",
    area: "people",
    reads: "Reads at least five written answers to one question of a closed survey, with names removed. Never who wrote them, and nothing is kept.",
    moduleSwitch: { source: "hrms", key: "SURVEY_THEMES", modules: ["surveys"] },
    description:
      "Groups what people wrote in their own words, once a survey has closed and at least five answered the question. Names, emails and phone numbers are removed, and answers that sound like a private or health matter are left out. It never quotes anybody and keeps nothing.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It can be wrong about what people meant. HR reads the answers before anything is changed.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "hr_course_draft",
    title: "Course drafts",
    area: "people",
    reads: "Reads the document HR uploads for it. The document is scanned first and not kept.",
    moduleSwitch: { source: "hrms", key: "COURSE_DRAFT", modules: ["training", "learning"] },
    description:
      "When asked, drafts an outline with text lessons, or quiz questions with answers, from a document of the company. Links, addresses and phone numbers that are not in the document are dropped. A draft is in no course and in no quiz until somebody in HR has read it and taken it over, and it goes after 30 days.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It can be wrong about what the document says. Somebody in HR reads the draft, changes it and takes it over.",
    actsOnUntrustedInput: true,
    tools: []
  },

  // HR insights. Gated by their own switches (moduleSwitch: HrmsSettings.aiFeatures), the AI master switch and the budget.
  {
    id: "hr_briefing",
    title: "HR brief and reminder drafts",
    area: "people",
    reads: "Reads the figures already shown on the HR dashboard. No names and no records.",
    moduleSwitch: { source: "hrms", key: "HR_BRIEFING", modules: ["core"] },
    description:
      "Writes up to three sentences about what needs attention on the HR dashboard, and drafts reminders to the people who have to act. It gets counts, due dates and fixed words only, never a name, a department or a category. A sentence with a number or a date it was not given is dropped.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "HR checks the linked lists first. A reminder is sent only when a person sends it.",
    // Counts and fixed words: nothing here was typed by anybody.
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "hr_report_question",
    title: "Questions about HR reports",
    area: "people",
    reads: "Reads the question and the figures on the open page. Never ratings, attrition, cases, expenses or names.",
    moduleSwitch: { source: "hrms", key: "REPORT_QUESTIONS", modules: ["core"] },
    description:
      "Answers a question from the figures on the HR page that is open, with the rows it used. Every number is checked against those rows. Ratings, attrition, HR cases and expenses are never sent, and it says so when the page does not hold the answer.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "It can misread a figure, so the rows behind the answer are shown. It never predicts who will leave and never ranks people.",
    // The question, and job titles and departments in the rows.
    actsOnUntrustedInput: true,
    tools: []
  },

  // ── Celebrations (V28).
  {
    id: "celebration_messages",
    title: "Celebration messages",
    area: "people",
    reads: "Reads a first name, the occasion and the years of service. Never a birth date or an age.",
    description:
      "Writes the birthday and work-anniversary messages on the Celebrations page, once per occasion. It is given a first name, the occasion and years of service, never a birth date or an age; with AI off, hand-written templates are used.",
    // The page itself is celebrationsEnabled (GlobalAttendanceSettings); switchOf keeps this one locked while that is off.
    featureToggle: "celebrationMessagesEnabled",
    // AUTONOMOUS on the digests' terms: it writes a greeting, changes no record, sends nothing, and
    // runs unattended by design (the first page load of the day writes it).
    maxLevel: "AUTONOMOUS",
    ceilingReason: null,
    // false on the same terms as face_review_summary, which puts a person's full name in its prompt:
    // a workspace member's display name is not text authored outside the workspace. Here it is also
    // cut to the first name and to letters only (celebration-messages.ts#safeFirstName) before it is
    // sent, and the answer is checked in code (no age, no year) before it is stored.
    actsOnUntrustedInput: false,
    tools: []
  },
  {
    id: "holiday_welcome_design",
    title: "Holiday designs",
    area: "people",
    reads: "Reads the name of a holiday and the wish an admin typed. Nothing about people.",
    description:
      "Suggests how the phone Home greets people on a holiday: a picture, colours and a short greeting, all chosen from fixed lists and checked. Nobody sees a suggestion until an admin accepts it. Without AI, the designs that come with the app are used.",
    featureToggle: "holidayWelcomeDesignsEnabled",
    maxLevel: "SUGGEST",
    ceilingReason: "A greeting for a holiday can hurt when it is wrong, so an admin looks at every design before anybody else does.",
    // The name of a holiday can come from an imported file.
    actsOnUntrustedInput: true,
    tools: []
  },

  // ── Buddy Chat: runs only when a person asks, on what that person can read, and keeps nothing (services/buddy/ai/).
  {
    id: "buddy_catch_up",
    title: "Summary of missed messages",
    area: "chat",
    reads: "Reads the new messages of one chat that the person can read. Never files or deleted messages.",
    moduleSwitch: { source: "buddy", key: "aiCatchUp" },
    description: "Sums up what somebody missed in a chat. Each point links to its messages. Nothing is kept.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: BUDDY_CEILING,
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "buddy_improve_text",
    title: "Help with a chat message",
    area: "chat",
    reads: "Reads only the text the person is writing.",
    moduleSwitch: { source: "buddy", key: "aiImproveText" },
    description: "Makes a message shorter, clearer or more polite, before it is sent. Nothing is kept.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: BUDDY_CEILING,
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "buddy_translate",
    title: "Translated chat message",
    area: "chat",
    reads: "Reads one message the person chose.",
    moduleSwitch: { source: "buddy", key: "aiTranslate" },
    description: "Shows a message in another language, only to the person who asked. Nothing is kept.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: BUDDY_CEILING,
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "buddy_draft_ticket",
    title: "Ticket draft from a chat",
    area: "chat",
    reads: "Reads the chosen message, its thread and up to 20 messages before it.",
    moduleSwitch: { source: "buddy", key: "aiDraftTicket" },
    description: "Fills in the title and description of a new ticket. The person checks them and creates it.",
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: BUDDY_CEILING,
    actsOnUntrustedInput: true,
    tools: []
  },

  // ── Operations diagnostics.
  {
    id: "email_failure_triage",
    title: "Email failure diagnosis",
    area: "engineering",
    reads: null,
    description:
      "Explains a group of failed sends — what the SMTP rejection means and what to do. The grouping and counts are computed deterministically; it only narrates them.",
    featureToggle: "emailFailureTriageEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "It reads SMTP rejection text authored by external mail servers, and its advice touches transport configuration — a suggestion an admin weighs, never a change it makes itself.",
    // The rejection strings it analyses are written by the RECEIVING mail server, not by anyone
    // in this workspace — the same external-authorship bar the intake capabilities are held to.
    actsOnUntrustedInput: true,
    tools: []
  },

  // ── The measuring stick.
  {
    id: "eval_judge",
    title: "Evaluation judge",
    area: "reports",
    reads: null,
    description: "Decides whether a replayed answer matches the expected one.",
    featureToggle: "aiEvalJudgeEnabled",
    maxLevel: "SUGGEST",
    ceilingReason:
      "This grades the other capabilities. Giving it authority of its own would move the measuring stick along with the thing being measured.",
    actsOnUntrustedInput: false,
    tools: []
  }
];

/** The public, immutable view. */
export const AI_CAPABILITIES: ReadonlyArray<AiCapabilitySpec> = CAPABILITIES;

const BY_ID = new Map(CAPABILITIES.map((c) => [c.id, c]));

/** Undefined for an id this build does not know — callers treat that as SUGGEST, never as a throw:
 *  an unrecognised policy row is a stale row, not a reason to fail a request. */
export function findCapability(id: string): AiCapabilitySpec | undefined {
  return BY_ID.get(id);
}

/**
 * Whether an AGENT RUN can execute this capability unattended.
 *
 * MOST CAPABILITIES IN THIS REGISTRY CANNOT, and that is by design rather than an omission. The
 * registry describes every place a model is used in the product — triage on ticket creation, refine in
 * the editor, the weekly digest — and nearly all of those are invoked INLINE by the feature that owns
 * them, with the request's own context. An agent run is a different thing: a loop with a tool
 * allowlist, a step cap and a cost ceiling, which needs `tools` to work with. A capability with none
 * has nothing for that loop to do.
 *
 * WHY THIS PREDICATE EXISTS RATHER THAN THE RULE BEING WRITTEN OUT WHERE IT IS NEEDED: it was written
 * out, in `agent-run.controller.ts`'s manual-run picker — and NOT in the Workflow Studio's, so the
 * Studio offered all twenty-eight as flow steps and twenty-six of them failed at dispatch with "no
 * runner is implemented". One definition, in the registry that both read.
 *
 * `assignment_rebalance` is named explicitly because it is deterministic: it has no tools and calls no
 * model, and `executeAgentRun` runs it through its own branch.
 */
/**
 * Whether a run of this capability is meaningless without a project to scope it to.
 *
 * The same story as `isAgentRunnable`, found the same way: the rule was written out in the manual-run
 * picker (`needsProject: c.id === "assignment_rebalance"`) and nowhere else, so the flow dispatcher
 * queued rebalance runs with no scope and every one of them failed with "a rebalance run needs a
 * project". One definition, in the registry both read.
 */
export function needsProjectScope(id: string): boolean {
  return id === "assignment_rebalance";
}

export function isAgentRunnable(id: string): boolean {
  if (id === "assignment_rebalance") return true;
  const spec = BY_ID.get(id);
  return Boolean(spec && spec.tools.length > 0 && spec.featureToggle);
}
