/** One application on a phone: where it stands, its sections behind chips, and the next step at the foot. */
import { useState, type ReactNode } from "react";
import type { HrPipelineStage } from "@timesheet/shared";
import { Enter } from "../../ui/enter";
import { Chips, PhoneFoot } from "../kit";
import { MoreActs } from "./HireActs";
import "./hire.css";

export type CandidateTab = "now" | "about" | "history" | "privacy";
const PARTS: { value: CandidateTab; label: string }[] = [
  { value: "now", label: "Overview" },
  { value: "about", label: "Details" },
  { value: "history", label: "History" },
  { value: "privacy", label: "Privacy" }
];

export function StageBar({ stages, current, note }: Readonly<{ stages: HrPipelineStage[]; current: number; note?: string }>) {
  const at = Math.min(current, stages.length - 1);
  const name = current >= stages.length ? "All stages done" : `${stages[at]?.name ?? "No stage"}, ${at + 1} of ${stages.length}`;
  return (
    <div className="grid gap-2">
      <div aria-hidden="true" className="hire-bar">
        {stages.map((s, i) => <i key={s.id} data-on={i <= current ? "" : undefined} />)}
      </div>
      <p className="text-sm font-semibold">{[name, note].filter(Boolean).join(" · ")}</p>
    </div>
  );
}

interface Sections {
  work: ReactNode;
  answers: ReactNode;
  history: ReactNode;
  about: ReactNode;
  privacy: ReactNode;
}

/** A section of the page. Off the phone it is not a box at all; on it, it stays mounted while another one is read. */
function Part({ on, hidden, children }: Readonly<{ on: boolean; hidden: boolean; children: ReactNode }>) {
  return <div hidden={on && hidden} className={on ? "grid min-w-0 gap-4" : "contents"}>{children}</div>;
}

/** One tree for both widths, so that what is typed or open survives a turn of the phone. */
export function CandidateSections({ phone, work, answers, history, about, privacy }: Readonly<Sections & { phone: boolean }>) {
  const [shown, setShown] = useState<CandidateTab>("now");
  const column = phone ? "contents" : "grid min-w-0 gap-4";
  return (
    <>
      {phone && <Chips label="Section" value={shown} onChange={setShown} options={PARTS} />}
      <Enter delay={0.1} className={phone ? "grid min-w-0 gap-4" : "grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]"}>
        <div className={column}>
          <Part on={phone} hidden={shown !== "now"}>{work}</Part>
          <Part on={phone} hidden={shown !== "about"}>{answers}</Part>
          <Part on={phone} hidden={shown !== "history"}>{history}</Part>
        </div>
        <div className={column}>
          <Part on={phone} hidden={shown !== "about"}>{about}</Part>
          <Part on={phone} hidden={shown !== "privacy"}>{privacy}</Part>
        </div>
      </Enter>
    </>
  );
}

/** The next step, the refusal and the rest, at the foot. With nothing to do there is no foot. */
export function CandidateFoot({ title, reject, next, rest, hasRest }: Readonly<{ title: string; reject: ReactNode; next: ReactNode; rest: ReactNode; hasRest: boolean }>) {
  if (!reject && !next && !hasRest) return null;
  return (
    <PhoneFoot>
      {reject}
      {hasRest && <MoreActs title={title}>{rest}</MoreActs>}
      {next}
    </PhoneFoot>
  );
}
