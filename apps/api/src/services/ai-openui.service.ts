/**
 * OpenUI Lang for Ask AI: builds the catalogue prompt and decides whether it is sent at all.
 *
 * WHY A FLAG: the catalogue adds roughly two thousand tokens to every Ask AI call and changes how
 * answers look, so it is a per-workspace opt-in (GlobalAISettings.openUiEnabled, default off). Off
 * means the prompt is byte-for-byte what it was before.
 *
 * The component definitions live in @timesheet/shared so the prompt and the renderer cannot drift.
 */
import { createLibrary, defineComponent } from "@openuidev/lang-core";
import {
  OPENUI_APPROVAL_ACTIONS,
  OPENUI_APPROVAL_COMPONENTS,
  OPENUI_COMPONENT_NAMES,
  OPENUI_PROMPT_RULES,
  OPENUI_PROMPT_RULES_NO_APPROVALS,
  buildOpenUiLibrary,
  type OpenUiComponentName
} from "@timesheet/shared";

const cached = new Map<boolean, string>();

/**
 * The catalogue prompt. Built once per process per variant: it depends on nothing but the shared
 * catalogue and whether approvals are in play.
 *
 * `approvals` is the hook for tools that return typed timesheet/leave ids (a future my_approvals):
 * without one, ApprovalCard, FormField and the approve/reject/submit_* actions have nothing to act
 * on, so the prompt leaves them out (the web renderer keeps them all). See openUiPromptBlock.
 */
export function buildOpenUiCataloguePrompt(opts: { approvals?: boolean } = {}): string {
  const approvals = opts.approvals === true;
  const hit = cached.get(approvals);
  if (hit) return hit;
  const stubs = Object.fromEntries(OPENUI_COMPONENT_NAMES.map((name) => [name, null])) as Record<OpenUiComponentName, unknown>;
  const library = buildOpenUiLibrary(
    { defineComponent: defineComponent as never, createLibrary: createLibrary as never },
    stubs,
    approvals ? {} : { omitComponents: OPENUI_APPROVAL_COMPONENTS, omitActions: OPENUI_APPROVAL_ACTIONS }
  );
  const prompt: string = library.prompt({
    // Not "optional": phrased that way, and placed after the markdown-table and ```chart guidance,
    // the model never chose it (every recorded exchange came back {program:false}).
    preamble: "RICH LAYOUTS ARE ON. For numbers, breakdowns and lists of records, draw the answer with OpenUI Lang inside the \"markdown\" answer; this replaces markdown tables and ```chart for those answers.",
    additionalRules: approvals ? OPENUI_PROMPT_RULES : OPENUI_PROMPT_RULES_NO_APPROVALS,
    examples: [
      'root = Stack([kpis, chart, act])\nkpis = KpiRow([Kpi("Hours this week", "31.5"), Kpi("Pending approvals", "3")])\nchart = BarChart("Hours by project", ["Apollo", "Borealis"], [12, 7])\nact = ActionBar([Button("Open timesheet", "open_timesheet")])'
    ]
  });
  cached.set(approvals, prompt);
  return prompt;
}

/** The text to append to the Ask AI prompt, or "" when the workspace has not opted in. `approvals`
 *  is true only when a tool this asker may use returns typed timesheet:/leave: ids. */
export function openUiPromptBlock(settings: { openUiEnabled?: boolean | null }, opts: { approvals?: boolean } = {}): string {
  return settings.openUiEnabled === true ? buildOpenUiCataloguePrompt(opts) : "";
}
