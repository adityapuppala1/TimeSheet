/**
 * The renderers for the shared OpenUI catalogue, built on the app's own UI kit so a generated
 * layout looks like the rest of the product (tokens, dark mode, 44px touch targets).
 * The component NAMES and PROPS live in @timesheet/shared; this file only draws them.
 */
import { useState, type ReactNode } from "react";
import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { Bar, BarChart as RBarChart, CartesianGrid, LabelList, Line, LineChart as RLineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import { buildOpenUiLibrary, clampOpenUiFieldKind, type OpenUiComponentName } from "@timesheet/shared";
import { WIRED_OPENUI_ACTIONS } from "../../../lib/openui-actions";
import { Button as UiButton } from "../../ui/button";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { StatCard } from "../../ui/stat-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { cn } from "../../../lib/utils";
import { useOpenUiActions } from "./action-context";

type R = (args: { props: any; renderNode: (node: unknown) => ReactNode }) => ReactNode;

function gridCols(n: number): string {
  if (n >= 4) return "grid-cols-2 lg:grid-cols-4";
  return n === 3 ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2";
}

function Chart({ title, labels, values, kind }: { title: string; labels: string[]; values: number[]; kind: "bar" | "line" }) {
  // The model sometimes sends mismatched arrays; draw the pairs that exist rather than NaN bars.
  const data = labels.slice(0, values.length).map((label, i) => ({ label, value: values[i] }));
  const common = { data, margin: { top: 16, right: 12, bottom: 0, left: 0 } };
  // Recharts 2 finds axes by walking its direct children: a Fragment hides them all (the chart then
  // draws bars with no axes, grid or tooltip), so these are plain elements spread into each chart.
  const tick = { fontSize: 11, fill: "hsl(var(--muted-foreground))" };
  const axes = [
    <CartesianGrid key="g" strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />,
    <XAxis key="x" dataKey="label" tick={tick} axisLine={false} tickLine={false} interval={kind === "bar" ? 0 : "preserveStartEnd"} />,
    <YAxis key="y" tick={tick} axisLine={false} tickLine={false} width={34} />,
    <Tooltip key="t" cursor={{ fill: "hsl(var(--muted) / 0.4)" }} contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", background: "hsl(var(--popover))", color: "hsl(var(--popover-foreground))", fontSize: 12 }} />
  ];
  return (
    <figure className="rounded-lg border border-border p-3">
      <figcaption className="mb-2 text-xs font-semibold text-foreground">{title}</figcaption>
      <div className="h-56 w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          {kind === "bar" ? (
            <RBarChart {...common}>{axes}<Bar dataKey="value" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]}><LabelList dataKey="value" position="top" style={{ fontSize: 11, fill: "hsl(var(--foreground))" }} /></Bar></RBarChart>
          ) : (
            <RLineChart {...common}>{axes}<Line type="monotone" dataKey="value" stroke="hsl(var(--primary))" strokeWidth={2} dot={{ r: 2.5 }} /></RLineChart>
          )}
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

const CALLOUT_ICON = { info: Info, success: CheckCircle2, warning: AlertTriangle, danger: XCircle } as const;
const KNOWN_ACTIONS = WIRED_OPENUI_ACTIONS;
const BUTTON_VARIANT = { primary: "default", secondary: "outline", danger: "destructive" } as const;

function ActionButton({ label, action, variant = "primary", target }: { label: string; action: string; variant?: keyof typeof BUTTON_VARIANT; target?: string }) {
  const { emit } = useOpenUiActions();
  return (
    <UiButton type="button" variant={BUTTON_VARIANT[variant]} disabled={!KNOWN_ACTIONS.has(action)} onClick={() => emit({ action, target })}>
      {label}
    </UiButton>
  );
}

function Field({ label, name, kind, placeholder }: { label: string; name: string; kind?: unknown; placeholder?: string }) {
  const { setValue } = useOpenUiActions();
  const [value, set] = useState("");
  const id = `openui-field-${name}`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type={clampOpenUiFieldKind(kind)} value={value} placeholder={placeholder} onChange={(e) => { set(e.target.value); setValue(name, e.target.value); }} />
    </div>
  );
}

const renderers: Record<OpenUiComponentName, R> = {
  Kpi: ({ props }) => <StatCard label={props.label} value={props.value} hint={props.hint} />,
  KpiRow: ({ props, renderNode }) => <div className={cn("grid gap-2", gridCols(props.items?.length ?? 0))}>{renderNode(props.items)}</div>,
  BarChart: ({ props }) => <Chart title={props.title} labels={props.labels} values={props.values} kind="bar" />,
  LineChart: ({ props }) => <Chart title={props.title} labels={props.labels} values={props.values} kind="line" />,
  DataTable: ({ props }) => (
    <div className="max-w-full overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader><TableRow>{props.columns.map((c: string, i: number) => <TableHead key={i}>{c}</TableHead>)}</TableRow></TableHeader>
        <TableBody>
          {props.rows.map((row: Array<string | number>, r: number) => (
            <TableRow key={r}>{row.map((cell, c) => <TableCell key={c}>{String(cell)}</TableCell>)}</TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  ),
  Callout: ({ props }) => {
    const Icon = CALLOUT_ICON[props.variant as keyof typeof CALLOUT_ICON] ?? Info;
    return (
      <Alert variant={props.variant === "danger" ? "destructive" : props.variant}>
        <Icon />
        <AlertTitle>{props.title}</AlertTitle>
        {props.text && <AlertDescription>{props.text}</AlertDescription>}
      </Alert>
    );
  },
  Button: ({ props }) => <ActionButton label={props.label} action={props.action} variant={props.variant} target={props.target} />,
  ActionBar: ({ props, renderNode }) => <div className="flex flex-wrap gap-2">{renderNode(props.buttons)}</div>,
  ApprovalCard: ({ props }) => (
    <div className="grid gap-2 rounded-lg border border-border bg-card p-3">
      <p className="text-sm font-semibold">{props.title}</p>
      <p className="text-sm text-muted-foreground">{props.summary}</p>
      <div className="flex flex-wrap gap-2">
        <ActionButton label="Approve" action="approve" target={props.target} />
        <ActionButton label="Reject" action="reject" variant="danger" target={props.target} />
      </div>
    </div>
  ),
  FormField: ({ props }) => <Field label={props.label} name={props.name} kind={props.kind} placeholder={props.placeholder} />,
  Stack: ({ props, renderNode }) => <div className={cn("flex min-w-0 gap-3", props.direction === "row" ? "flex-col sm:flex-row sm:flex-wrap" : "flex-col")}>{renderNode(props.children)}</div>
};

export const openUiLibrary = buildOpenUiLibrary({ defineComponent: defineComponent as never, createLibrary: createLibrary as never }, renderers);
