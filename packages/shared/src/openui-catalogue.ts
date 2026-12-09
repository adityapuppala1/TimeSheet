/**
 * The OpenUI Lang component catalogue for Ask AI - ONE definition, two consumers.
 *
 * WHY HERE: the API generates the model's prompt from this catalogue and the web renders it. Two
 * copies would drift (the model emits a prop the renderer never heard of). The factory takes the
 * `defineComponent`/`createLibrary` pair as arguments so this package needs no React and no
 * OpenUI dependency: the API passes lang-core's with stub renderers, the web passes react-lang's
 * with real ones.
 *
 * ARGUMENTS ARE POSITIONAL in OpenUI Lang: the order of the keys below IS the call signature the
 * model is taught. Reorder one and every stored answer renders wrong. Add new props at the end.
 *
 * Numbers: charts and KPIs carry only what the model was handed. The prompt says so; the renderer
 * cannot enforce it, which is why the API prompt repeats the rule.
 */
import { z } from "zod/v4";

export const OPENUI_COMPONENT_NAMES = [
  "Kpi", "KpiRow", "BarChart", "LineChart", "DataTable", "Callout", "Button", "ActionBar", "ApprovalCard", "FormField", "Stack"
] as const;
export type OpenUiComponentName = (typeof OPENUI_COMPONENT_NAMES)[number];

/** The fence the model wraps a program in inside its markdown answer. */
export const OPENUI_FENCE = "openui";

/** The only input types a FormField may draw. Anything else (file, password, hidden...) is "text". */
export const OPENUI_FIELD_KINDS = ["text", "number", "date"] as const;
export type OpenUiFieldKind = (typeof OPENUI_FIELD_KINDS)[number];
export function clampOpenUiFieldKind(kind: unknown): OpenUiFieldKind {
  return typeof kind === "string" && (OPENUI_FIELD_KINDS as readonly string[]).includes(kind) ? (kind as OpenUiFieldKind) : "text";
}

/** Action names the model may attach to buttons. A name outside this list is rendered disabled.
 *  What each one DOES lives in ONE place, the web allowlist (apps/web/src/lib/openui-actions.ts);
 *  a name listed here but not mapped there (submit_form) renders disabled and is ignored. Adding a
 *  value is safe (enums are not positional); removing one breaks stored answers. */
export const OPENUI_ACTIONS = [
  "open_timesheet", "open_approvals", "open_ticket", "open_leave", "approve", "reject", "submit_form", "refresh", "submit_timesheet"
] as const;

/** Targets are typed keys, never URLs: "timesheet:<uuid>", "leave:<uuid>", "ticket:<uuid>". */
export const OPENUI_TARGET_HINT = 'Typed id from a tool result: "timesheet:<id>", "leave:<id>" or "ticket:<id>"';
export type OpenUiAction = (typeof OPENUI_ACTIONS)[number];

type Define = (config: { name: string; props: any; description: string; component: any }) => any;
type Create = (input: { components: any[]; componentGroups?: any[]; root?: string }) => any;

/** Components that only make sense with a typed timesheet/leave id to act on. */
export const OPENUI_APPROVAL_COMPONENTS: readonly OpenUiComponentName[] = ["ApprovalCard", "FormField"];
/** Actions that need a typed timesheet/leave id (or a form) to do anything. */
export const OPENUI_APPROVAL_ACTIONS: readonly OpenUiAction[] = ["approve", "reject", "submit_form", "submit_timesheet"];

/**
 * `omit` trims the catalogue for a PROMPT only (the API leaves out components the asker has no
 * tool to feed). The web renderer calls this without options, so it always knows every component
 * and every stored answer still renders.
 */
export interface OpenUiLibraryOptions {
  omitComponents?: readonly OpenUiComponentName[];
  omitActions?: readonly OpenUiAction[];
}

export function buildOpenUiLibrary(
  deps: { defineComponent: Define; createLibrary: Create },
  renderers: Record<OpenUiComponentName, unknown>,
  options: OpenUiLibraryOptions = {}
) {
  const { defineComponent, createLibrary } = deps;
  const omitted = new Set<string>(options.omitComponents ?? []);
  const omittedActions = new Set<string>(options.omitActions ?? []);
  const actions = OPENUI_ACTIONS.filter((a) => !omittedActions.has(a)) as unknown as [OpenUiAction, ...OpenUiAction[]];
  const def = (name: OpenUiComponentName, description: string, props: z.ZodObject) =>
    defineComponent({ name, description, props, component: renderers[name] });

  const Kpi = def("Kpi", "One headline number with a label.", z.object({
    label: z.string(), value: z.string().describe("Formatted number copied from tool results"), hint: z.string().optional()
  }));
  const KpiRow = def("KpiRow", "A row of Kpi tiles.", z.object({ items: z.array(Kpi.ref) }));
  const chartProps = () => z.object({
    title: z.string(),
    labels: z.array(z.string()),
    values: z.array(z.number()).describe("Same length as labels; numbers from tool results only")
  });
  const BarChart = def("BarChart", "Bar chart of one series.", chartProps());
  const LineChart = def("LineChart", "Line chart of one series over ordered labels.", chartProps());
  const DataTable = def("DataTable", "A table. Each row has one string per column.", z.object({
    columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number()])))
  }));
  const Callout = def("Callout", "A highlighted note.", z.object({
    variant: z.enum(["info", "success", "warning", "danger"]), title: z.string(), text: z.string().optional()
  }));
  const Button = def("Button", "A button that fires a named action. Never a link.", z.object({
    label: z.string(), action: z.enum(actions), variant: z.enum(["primary", "secondary", "danger"]).optional(),
    target: z.string().optional().describe(OPENUI_TARGET_HINT)
  }));
  const ActionBar = def("ActionBar", "A row of Buttons.", z.object({ buttons: z.array(Button.ref) }));
  const ApprovalCard = def("ApprovalCard", "A pending item with approve and reject buttons.", z.object({
    title: z.string(), summary: z.string(), target: z.string().describe(OPENUI_TARGET_HINT)
  }));
  const FormField = def("FormField", "A labelled input whose value is sent with the next button action.", z.object({
    label: z.string(), name: z.string(), kind: z.enum(OPENUI_FIELD_KINDS).optional(), placeholder: z.string().optional()
  }));

  const keep = <T extends { name: string }>(list: T[]): T[] => list.filter((c) => !omitted.has(c.name));
  const children = [
    { name: "Kpi", ref: Kpi.ref }, { name: "KpiRow", ref: KpiRow.ref }, { name: "BarChart", ref: BarChart.ref }, { name: "LineChart", ref: LineChart.ref },
    { name: "DataTable", ref: DataTable.ref }, { name: "Callout", ref: Callout.ref }, { name: "ActionBar", ref: ActionBar.ref },
    { name: "ApprovalCard", ref: ApprovalCard.ref }, { name: "FormField", ref: FormField.ref }, { name: "Button", ref: Button.ref }
  ].filter((c) => !omitted.has(c.name)).map((c) => c.ref);
  const Stack = def("Stack", "Vertical or horizontal layout of other components. Always the root.", z.object({
    children: z.array(z.union(children as [any, any, ...any[]])),
    direction: z.enum(["column", "row"]).optional()
  }));

  return createLibrary({
    root: "Stack",
    components: keep([Kpi, KpiRow, BarChart, LineChart, DataTable, Callout, Button, ActionBar, ApprovalCard, FormField, Stack]),
    componentGroups: [
      { name: "Layout", components: ["Stack"], notes: ["- Stack is always the root: root = Stack([...])."] },
      { name: "Numbers", components: ["Kpi", "KpiRow", "BarChart", "LineChart", "DataTable"] },
      { name: "Feedback", components: ["Callout"] },
      { name: "Actions", components: ["Button", "ActionBar", "ApprovalCard", "FormField"].filter((n) => !omitted.has(n)), notes: ["- Buttons only name an action; nothing runs until the person presses one."] }
    ]
  });
}

/** Rules appended to the generated prompt. Kept here so the web test can pin them too. */
export const OPENUI_PROMPT_RULES = [
  "Every number, label and row comes from a tool result in THIS conversation. Never estimate, round up, or invent a figure; if a tool returned nothing, say so in markdown instead of drawing it.",
  "WHEN TO DRAW: this workspace has rich layouts switched on, so they are the DEFAULT for any answer that carries counts, totals, hours, percentages, a breakdown, a status list or rows of records. For those, draw a program INSTEAD of a markdown table, a ```chart fence or a > [!WARNING] callout (use Kpi/KpiRow for headline numbers, BarChart/LineChart for series, DataTable for rows, Callout for caveats). Use plain markdown only for how-to steps, definitions and short one-line answers.",
  "Put the program in a fenced block opened with ```openui and closed with ```. Write a one- or two-sentence markdown lead-in outside the fence.",
  "Inside the JSON answer string the fence is escaped like everything else: \"markdown\": \"1 change is in flight.\\n\\n```openui\\nroot = Stack([k])\\nk = KpiRow([Kpi(\\\"In flight\\\", \\\"1\\\")])\\n```\\n\"",
  "Use at most one program per answer.",
  "Buttons only use the listed action names. Never put URLs or code in a Button.",
  "approve, reject and submit_timesheet need a typed target copied from a tool result (timesheet:<id> or leave:<id>); open_ticket needs ticket:<id>. Nothing runs until the person confirms."
];

/** The last rule, minus approvals: what the prompt says when no allowed tool returns typed
 *  timesheet/leave ids, so approve/reject/submit_* and ApprovalCard/FormField are left out. */
export const OPENUI_PROMPT_RULES_NO_APPROVALS = [
  ...OPENUI_PROMPT_RULES.slice(0, -1),
  "open_ticket needs a typed target copied from a tool result (ticket:<id>). Nothing runs until the person presses it."
];
