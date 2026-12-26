/** Final settlement, position and letters of one exit. A part the reader has no right to is null and not drawn. */
import { Check, FileText, UserPlus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { type HrExitLetter, type HrExitSettlement, type HrExitWork, HR_SETTLEMENT_STATE_LABELS } from "@timesheet/shared";
import { SETTLEMENT_TONES, figuresText, monthDay, settlementHeading, settlementRule, shortDay, weekShortDay } from "../../lib/hr-exit-work";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitWorkApi } from "../../services/hr-exit-work-api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { NoteBox, Tag, WorkCard } from "./exit-ui";
import { useWorkWrite } from "./ClearanceCard";

function Row({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </>
  );
}

const signedText = (s: HrExitSettlement) => (s.signedOffAt ? `${s.signedOffBy?.name}, ${shortDay(s.signedOffAt)}` : s.signedOffBy?.name);

/** Paid: the two days and who signed. Not yet: where the figures and the money are. */
function SettlementFacts({ s }: Readonly<{ s: HrExitSettlement }>) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 text-sm">
      {s.paidOn && s.dueOn && <Row label="Due">{weekShortDay(s.dueOn)}</Row>}
      {s.paidOn && <Row label="Paid">{weekShortDay(s.paidOn)}</Row>}
      {!s.paidOn && (
        <Row label="Figures">
          <Tag tone={s.status === "SIGNED_OFF" ? "success" : "warning"}>{figuresText(s)}</Tag>
        </Row>
      )}
      {s.signedOffBy && <Row label="Figures signed off by">{signedText(s)}</Row>}
      {s.paidOn && s.paidBy && <Row label="Paid day set by">{s.paidBy.name}</Row>}
      {!s.paidOn && (
        <Row label="Money">
          <Tag tone="warning">Not paid yet</Tag>
        </Row>
      )}
    </dl>
  );
}

export function SettlementCard({ work }: Readonly<{ work: HrExitWork }>) {
  const id = useId();
  const [paid, setPaid] = useState("");
  const [error, setError] = useState<string | null>(null);
  const write = useWorkWrite(work.exitId);
  const s = work.settlement;
  if (!s) return null;
  const save = async (paidOn: string | null) => {
    if (paidOn === "") return setError("Choose the day the money went out.");
    setError(null);
    if (await write.run(() => hrExitWorkApi.setPaid(work.exitId, work.seen, paidOn), paidOn ? "Paid day saved." : "Paid day taken back.")) setPaid("");
  };
  return (
    <WorkCard title="Final settlement" order={2} badge={<Tag tone={SETTLEMENT_TONES[s.state]}>{HR_SETTLEMENT_STATE_LABELS[s.state]}</Tag>}>
      <p className="break-words text-2xl font-bold">{settlementHeading(s)}</p>
      {!s.paidOn && <p className="text-xs text-muted-foreground">{settlementRule(s, work.today)}</p>}
      <SettlementFacts s={s} />
      {s.can.setPaid && !s.paidOn && (
        <form
          noValidate
          className="grid min-w-0 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(save(paid));
          }}
        >
          <Label htmlFor={id}>Paid on</Label>
          <Input id={id} type="date" className="min-h-[44px]" value={paid} aria-invalid={error ? true : undefined} aria-describedby={`${id}-help`} onChange={(e) => setPaid(e.target.value)} />
          <p id={`${id}-help`} className="text-xs text-muted-foreground">The day the money went out. Not a future day.</p>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div>
            <Button type="submit" className="min-h-[44px]" disabled={write.pending}>
              <Check className="h-4 w-4" aria-hidden="true" />
              Set the paid day
            </Button>
          </div>
        </form>
      )}
      {s.can.setPaid && s.paidOn && (
        <div>
          <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => runInBackground(save(null))}>
            Take back the paid day
          </Button>
        </div>
      )}
      {write.problem && <p role="alert" className="text-sm text-destructive">{write.problem}</p>}
      {!s.paidOn && <NoteBox>Open clearance does not stop the settlement. No amount is stored or worked out here.</NoteBox>}
    </WorkCard>
  );
}

export function PositionCard({ work }: Readonly<{ work: HrExitWork }>) {
  const p = work.position;
  if (!p) return null;
  return (
    <WorkCard title="Position" order={3}>
      {p.code ? (
        <p className="break-words text-sm">
          <span className="font-semibold">{p.vacant ? `${p.code} is vacant.` : `${p.code} is still held.`}</span> {[p.title, work.department].filter(Boolean).join(", ")}.
        </p>
      ) : (
        <p className="break-words text-sm">They hold no position. A replacement request names the person.</p>
      )}
      {p.vacantFrom && <p className="text-xs text-muted-foreground">{`Vacant from ${monthDay(p.vacantFrom)}.`}</p>}
      {p.requisition && (
        <Link to={`/app/hiring/requisitions/${encodeURIComponent(p.requisition.id)}`} className="focus-ring inline-flex min-h-[44px] w-fit items-center rounded text-sm font-medium text-primary hover:underline">
          {`${p.requisition.code} already asks for a replacement`}
        </Link>
      )}
      {!p.requisition && p.requestPath && (
        <div>
          <Button asChild variant="outline" className="min-h-[44px]">
            <Link to={p.requestPath}>
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              Start a replacement request
            </Link>
          </Button>
        </div>
      )}
      {p.why && <p className="text-xs text-muted-foreground">{p.why}</p>}
    </WorkCard>
  );
}

const LETTER_NAMES = { RELIEVING: "Relieving letter", EXPERIENCE: "Experience letter" } as const;

function letterLine(l: HrExitLetter): string {
  if (l.letter?.issuedAt) {
    const by = l.letter.issuedBy ? ` by ${l.letter.issuedBy.name}` : "";
    return `Issued ${shortDay(l.letter.issuedAt)}${by} · ${l.letter.code}`;
  }
  if (l.letter) return `Draft · ${l.letter.code}`;
  return l.why ?? "Not made yet";
}

export function LettersCard({ work }: Readonly<{ work: HrExitWork }>) {
  if (!work.letters) return null;
  return (
    <WorkCard title="Letters" order={4}>
      <ul className="grid min-w-0 divide-y divide-border">
        {work.letters.map((l) => {
          const open = l.letter ? l.can.open : l.can.make;
          return (
            <li key={l.kind} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 items-start gap-2">
                <FileText className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-sm font-medium">{LETTER_NAMES[l.kind]}</p>
                  <p className="break-words text-xs text-muted-foreground">{letterLine(l)}</p>
                </div>
              </div>
              {open && (
                <Button asChild variant="outline" className="min-h-[44px]">
                  <Link to={`/app/people/exits/${encodeURIComponent(work.exitId)}/letters?kind=${l.kind}`} aria-label={`${l.letter ? "Open" : "Make"} ${LETTER_NAMES[l.kind].toLowerCase()}`}>
                    {l.letter ? "Open" : "Make"}
                  </Link>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </WorkCard>
  );
}
