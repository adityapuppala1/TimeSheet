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
import { OPENUI_COMPONENT_NAMES, OPENUI_PROMPT_RULES, buildOpenUiLibrary, type OpenUiComponentName } from "@timesheet/shared";

let cached: string | null = null;

/** The catalogue prompt. Built once per process: it depends on nothing but the shared catalogue. */
export function buildOpenUiCataloguePrompt(): string {
  if (cached) return cached;
  const stubs = Object.fromEntries(OPENUI_COMPONENT_NAMES.map((name) => [name, null])) as Record<OpenUiComponentName, unknown>;
  const library = buildOpenUiLibrary({ defineComponent: defineComponent as never, createLibrary: createLibrary as never }, stubs);
  const prompt: string = library.prompt({
    // Not "optional": phrased that way, and placed after the markdown-table and ```chart guidance,
    // the model never chose it (every recorded exchange came back {program:false}).
    preamble: "RICH LAYOUTS ARE ON. For numbers, breakdowns and lists of records, draw the answer with OpenUI Lang inside the \"markdown\" answer; this replaces markdown tables and ```chart for those answers.",
    additionalRules: OPENUI_PROMPT_RULES,
    examples: [
      'root = Stack([kpis, chart, act])\nkpis = KpiRow([Kpi("Hours this week", "31.5"), Kpi("Pending approvals", "3")])\nchart = BarChart("Hours by project", ["Apollo", "Borealis"], [12, 7])\nact = ActionBar([Button("Open timesheet", "open_timesheet")])'
    ]
  });
  cached = prompt;
  return prompt;
}

/** The text to append to the Ask AI prompt, or "" when the workspace has not opted in. */
export function openUiPromptBlock(settings: { openUiEnabled?: boolean | null }): string {
  return settings.openUiEnabled === true ? buildOpenUiCataloguePrompt() : "";
}
