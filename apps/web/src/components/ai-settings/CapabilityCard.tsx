/**
 * One capability: what it does, whether it runs and how it has been used, with "what it reads" and
 * the autonomy ladder behind "Details". The reason a switch is locked and the reason a level is
 * capped in force stay on the face of the card, because both explain why it is not doing what was
 * asked.
 */
import { AlertTriangle, Bot, ChevronDown, Lock } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { cn } from "../../lib/utils";
import type { AutonomyEntry, AutonomyLevel } from "../../services/api";
import { Badge } from "../ui/badge";
import { Switch } from "../ui/switch";
import { actsAlone, hasFailures, isOn, usageLine } from "./capability-filters";

const LADDER: Array<{ level: AutonomyLevel; label: string; blurb: string }> = [
  { level: "SUGGEST", label: "Suggest", blurb: "A person applies each change." },
  { level: "AUTO_APPLY", label: "Apply, reversible", blurb: "Applies its own, you review or undo." },
  { level: "AUTONOMOUS", label: "Act freely", blurb: "Acts on its own, inside its limits." }
];

export const LEVEL_RANK: Record<AutonomyLevel, number> = { SUGGEST: 0, AUTO_APPLY: 1, AUTONOMOUS: 2 };

export interface CapabilityCardProps {
  row: AutonomyEntry;
  readOnly: boolean;
  aiEnabled: boolean;
  busy: boolean;
  /** The server's message from the last save of this card that failed. */
  problem: string | null;
  onSwitch: (enabled: boolean, option?: string) => void;
  onLevel: (level: AutonomyLevel) => void;
}

/** A fixed template writes the weekly summary when AI is off, so its switch does not wait for AI (the server agrees). */
export const WORKS_WITHOUT_AI: ReadonlySet<string> = new Set(["attendance_weekly_summary"]);

/** Turning off always works; turning on needs AI to be on (unless it works without) and nothing locking the capability. */
function switchDisabled(props: CapabilityCardProps, checked: boolean): boolean {
  if (props.readOnly || props.busy) return true;
  const needsAi = !props.aiEnabled && !WORKS_WITHOUT_AI.has(props.row.capability);
  return !checked && (needsAi || props.row.lockedReason !== null);
}

/** A 44px target around the switch; a label passes its clicks on to the button inside. */
function TargetSwitch({ checked, disabled, label, onChange }: Readonly<{ checked: boolean; disabled: boolean; label: string; onChange: (v: boolean) => void }>) {
  return (
    <label className={cn("flex h-11 min-w-11 shrink-0 items-center justify-center", !disabled && "cursor-pointer")}>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={label} />
    </label>
  );
}

function MainSwitch(props: CapabilityCardProps) {
  const { row } = props;
  if (row.control === null) {
    return (
      <Badge variant="muted" className="shrink-0">
        No switch
      </Badge>
    );
  }
  if (row.options.length > 0) return null;
  return <TargetSwitch checked={row.enabled} disabled={switchDisabled(props, row.enabled)} label={`Enable ${row.title}`} onChange={(v) => props.onSwitch(v)} />;
}

function Options(props: CapabilityCardProps) {
  const { row } = props;
  if (row.control === null || row.options.length === 0) return null;
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {row.options.map((option) => (
        <li key={option.key} className="flex items-center gap-3 px-3 py-1.5">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium">{option.label}</p>
            <p className="text-[11px] leading-snug text-muted-foreground">{option.hint}</p>
          </div>
          <TargetSwitch
            checked={option.enabled}
            disabled={switchDisabled(props, option.enabled)}
            label={`Enable ${row.title}: ${option.label}`}
            onChange={(v) => props.onSwitch(v, option.key)}
          />
        </li>
      ))}
    </ul>
  );
}

function Ladder({ row, readOnly, aiEnabled, busy, onLevel }: Readonly<CapabilityCardProps>) {
  const on = isOn(row);
  const frozen = readOnly || !aiEnabled || busy || !on;
  return (
    <div className={cn("grid gap-1 sm:grid-cols-3", !on && "opacity-50")} role="radiogroup" aria-label={`${row.title} autonomy`}>
      {LADDER.map((rung) => {
        const locked = LEVEL_RANK[rung.level] > LEVEL_RANK[row.maxLevel];
        const selected = row.requestedLevel === rung.level;
        return (
          <button
            key={rung.level}
            type="button"
            role="radio"
            aria-checked={selected}
            // aria-disabled, not disabled, so a locked rung stays in the tab order and its reason
            // is reachable.
            aria-disabled={locked || frozen}
            onClick={() => !locked && !frozen && onLevel(rung.level)}
            className={cn(
              "focus-ring min-h-11 rounded-md border px-2 py-1.5 text-left transition motion-reduce:transition-none",
              selected && !locked ? "border-primary bg-primary/5" : "border-border",
              locked ? "cursor-not-allowed bg-muted/40" : "hover:border-primary/60"
            )}
          >
            <span className="flex items-center gap-1 text-[11px] font-medium">
              {locked && <Lock className="h-2.5 w-2.5 shrink-0" aria-hidden />}
              {rung.label}
              {row.effectiveLevel === rung.level && !locked && <span className="ml-auto text-[9px] uppercase text-primary">now</span>}
            </span>
            <span className="mt-0.5 block text-[10px] leading-tight text-muted-foreground">{rung.blurb}</span>
          </button>
        );
      })}
    </div>
  );
}

function Details(props: CapabilityCardProps) {
  const { row } = props;
  return (
    <div className="grid gap-2.5 border-t border-border pt-2.5">
      {row.reads && (
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">What it reads</p>
          <p className="text-xs leading-5">{row.reads}</p>
        </div>
      )}
      <Ladder {...props} />
      {/* The server's own sentence, never this screen's paraphrase of a rule it does not own. */}
      {row.ceilingReason && LEVEL_RANK[row.maxLevel] < LEVEL_RANK.AUTONOMOUS && (
        <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
          <Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          <span>{row.ceilingReason}</span>
        </p>
      )}
    </div>
  );
}

function Flags({ row }: Readonly<{ row: AutonomyEntry }>) {
  return (
    <>
      {actsAlone(row) && <Badge variant="info">Acts on its own</Badge>}
      {row.actsOnUntrustedInput && (
        <Badge variant="outline" className="gap-1 font-normal">
          <AlertTriangle className="h-3 w-3" aria-hidden />
          Outside text
        </Badge>
      )}
      {hasFailures(row) && <Badge variant="destructive">Failing</Badge>}
      {/* A capability owned by a named teammate says so, so lowering a level here is not a surprise there. */}
      {row.claimedBy && (
        <Link to="/app/agents" className="focus-ring inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary hover:bg-primary/20">
          <Bot className="h-3 w-3" aria-hidden />
          {row.claimedBy.emoji} {row.claimedBy.name} uses this
        </Link>
      )}
    </>
  );
}

export function CapabilityCard(props: Readonly<CapabilityCardProps>) {
  const { row, problem } = props;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <article aria-label={row.title} data-capability={row.capability} className={cn("grid min-w-0 content-start gap-2 rounded-lg border border-border p-3", isOn(row) ? "bg-card" : "bg-muted/20")}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h5 className="text-sm font-semibold break-words">{row.title}</h5>
          <p className="text-xs leading-5 text-muted-foreground">{row.description}</p>
        </div>
        <MainSwitch {...props} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
        <Flags row={row} />
      </div>
      <Options {...props} />
      {row.lockedReason && (
        <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
          <Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          <span>{row.lockedReason}</span>
        </p>
      )}
      {row.clampedReason && row.requestedLevel !== row.effectiveLevel && (
        <p className="text-[11px] leading-snug text-warning-ink">
          Set to {row.requestedLevel.replace("_", " ").toLowerCase()}, but only suggesting — {row.clampedReason}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        {row.usage && <p className="min-w-0 text-[11px] text-muted-foreground">{usageLine(row.usage)}</p>}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`Details of ${row.title}`}
          className="focus-ring ml-auto inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-primary hover:bg-muted"
        >
          Details
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      <div id={panelId} hidden={!open}>
        {open && <Details {...props} />}
      </div>
    </article>
  );
}
