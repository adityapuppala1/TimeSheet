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
import type { AIFeatureToggle } from "./ai.service.js";

/** Ordered weakest to strongest. Comparison is by index, so the order here IS the ladder. */
export const AUTONOMY_LADDER: readonly AiAutonomyLevel[] = ["SUGGEST", "AUTO_APPLY", "AUTONOMOUS"] as const;

export function levelRank(level: AiAutonomyLevel): number {
  const i = AUTONOMY_LADDER.indexOf(level);
  // An unrecognised level is treated as the floor rather than throwing. A capability whose stored
  // level this build does not understand must degrade to "propose only", never to "do anything".
  return i === -1 ? 0 : i;
}

export interface AiCapabilitySpec {
  /** Stable id, stored in AiCapabilityPolicy.capability. Matches the `feature` string the
   *  capability logs to AIUsageLog wherever one exists, so usage and policy can be joined. */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /**
   * The existing GlobalAISettings boolean that must already be on. Reusing it rather than adding a
   * second switch is deliberate — see the schema comment on aiAutonomyEnabled.
   *
   * NULL for a capability that reaches no model. Not every entry here is AI: the rebalance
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
const CAPABILITIES: ReadonlyArray<AiCapabilitySpec> = [
  // ── Reads and writes nothing. Already unattended today (cron-driven), so naming them
  //    AUTONOMOUS costs nothing and is what makes the ladder truthful rather than decorative.
  {
    id: "weekly_digest",
    title: "Weekly digest",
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
    title: "Fix schedule conflicts",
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
    title: "Risk mitigation",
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
    title: "Instantiate a blueprint",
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
    title: "Rebalance workload",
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
    description: "Answers a question about the workspace from tickets you can already see.",
    featureToggle: "workspaceSearchEnabled",
    maxLevel: "SUGGEST",
    ceilingReason: "It answers questions and takes no action, so there is nothing above this rung for it to do.",
    actsOnUntrustedInput: true,
    tools: []
  },
  {
    id: "email_intake",
    title: "Email intake",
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
    description:
      "Restructures an uploaded policy file (PDF or Word) into the standard policy layout (purpose, scope, policy, procedure, responsibilities, exceptions, review) and lists the sections the file does not cover. HR edits the draft and publishes it; the AI never publishes.",
    // Gated by the AI master switch and the budget (preflight), and by the HR configure permission and the documents module.
    featureToggle: null,
    maxLevel: "SUGGEST",
    ceilingReason: "A published policy asks every person in scope to accept it, so only HR publishes, after reviewing the draft.",
    actsOnUntrustedInput: true,
    tools: []
  },

  // ── Celebrations (V28).
  {
    id: "celebration_messages",
    title: "Celebration messages",
    description:
      "Writes the birthday and work-anniversary messages on the Celebrations page, once per occasion. It is given a first name, the occasion and years of service, never a birth date or an age; with AI off, hand-written templates are used.",
    // Gated by celebrationsEnabled (GlobalAttendanceSettings) plus the AI master switch and budget,
    // not by a GlobalAISettings column.
    featureToggle: null,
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

  // ── Operations diagnostics.
  {
    id: "email_failure_triage",
    title: "Email failure diagnosis",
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
