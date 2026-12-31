/** Goals in the phone design: a ring and a number for each, key results under their objective, one goal at a time in a sheet. */
import { Plus, Target } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { GoalRow } from "../../../services/api";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog";
import { Figures, PhoneFoot, PhoneHead, Pill, type Tone } from "../kit";
import "./self.css";

const HEALTH: Record<string, { label: string; tone: Tone }> = {
  ON_TRACK: { label: "On track", tone: "good" },
  AT_RISK: { label: "At risk", tone: "warn" },
  OFF_TRACK: { label: "Off track", tone: "bad" }
};

export function ringWords(goal: Pick<GoalRow, "effectiveProgressPct" | "measurement" | "override">): { pct: number | null; words: string } {
  if (goal.measurement.unavailable && !goal.override) return { pct: null, words: "Not measurable yet" };
  const pct = goal.effectiveProgressPct;
  return pct === null ? { pct: null, words: "No percentage" } : { pct, words: `${pct}% done` };
}

function Ring({ pct }: Readonly<{ pct: number | null }>) {
  const round = 2 * Math.PI * 20;
  return (
    <span className="self-ring" aria-hidden="true">
      <svg viewBox="0 0 48 48">
        <circle cx="24" cy="24" r="20" />
        {pct !== null && <circle cx="24" cy="24" r="20" strokeDasharray={round} strokeDashoffset={round * (1 - Math.min(100, Math.max(0, pct)) / 100)} />}
      </svg>
      {pct === null ? "–" : `${pct}%`}
    </span>
  );
}

function Row({ goal, when, child, onOpen }: Readonly<{ goal: GoalRow; when: string; child: boolean; onOpen: (id: string) => void }>) {
  const health = goal.measurement.health ? HEALTH[goal.measurement.health] : null;
  const { pct, words } = ringWords(goal);
  return (
    <li>
      <button type="button" className={child ? "phone-item focus-ring self-key-result" : "phone-item focus-ring"} aria-haspopup="dialog" onClick={() => onOpen(goal.id)}>
        <Ring pct={pct} />
        <span className="min-w-0 flex-1">
          <span className="phone-item-title">{goal.title}</span>
          <span className="phone-item-text">{`${words} · ${when}`}</span>
          {health && <Pill tone={health.tone}>{health.label}</Pill>}
        </span>
      </button>
    </li>
  );
}

interface Props {
  objectives: GoalRow[];
  byParent: Map<string, GoalRow[]>;
  rows: GoalRow[];
  stats: { total: number; measured: number; atRisk: number; offTrack: number };
  when: (goal: GoalRow) => string;
  /** The goal as the desktop draws it, with its buttons. */
  card: (goal: GoalRow) => ReactNode;
  loading: boolean;
  onNew?: () => void;
  /** What stands when the list could not be read. */
  failed?: ReactNode;
}

export function PhoneGoals({ objectives, byParent, rows, stats, when, card, loading, onNew, failed }: Readonly<Props>) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = rows.find((g) => g.id === openId);
  return (
    <div className="grid min-w-0 gap-3">
      <PhoneHead title="Goals" text={rows.length > 0 ? `${stats.measured} of ${stats.total} measured, not typed` : undefined} />
      {loading && <div aria-busy="true" aria-label="Loading goals" className="h-48 animate-pulse rounded-xl bg-muted" />}
      {failed}
      {rows.length > 0 && <Figures of={[{ value: stats.total, label: "Active" }, { value: stats.atRisk, label: "At risk" }, { value: stats.offTrack, label: "Off track" }]} />}
      {!loading && !failed && rows.length === 0 && (
        <div className="phone-card grid justify-items-center gap-2 text-center">
          <Target className="h-6 w-6 text-primary" aria-hidden="true" />
          <p className="font-medium">No goals yet</p>
          <p className="text-sm text-muted-foreground">Goals and their key results show here, with their progress.</p>
        </div>
      )}
      {objectives.map((objective) => (
        <ul key={objective.id} className="phone-list" data-tour="goals-list">
          <Row goal={objective} when={when(objective)} child={false} onOpen={setOpenId} />
          {(byParent.get(objective.id) ?? []).map((kr) => <Row key={kr.id} goal={kr} when={when(kr)} child onOpen={setOpenId} />)}
        </ul>
      ))}
      {onNew && (
        <PhoneFoot>
          <Button className="self-wide" onClick={onNew}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New goal
          </Button>
        </PhoneFoot>
      )}
      <Dialog open={Boolean(open)} onOpenChange={(o) => !o && setOpenId(null)}>
        <DialogContent className="self-sheet">
          <DialogTitle className="sr-only">{open?.title}</DialogTitle>
          <DialogDescription className="sr-only">The goal and what you can do with it</DialogDescription>
          {open && card(open)}
        </DialogContent>
      </Dialog>
    </div>
  );
}
