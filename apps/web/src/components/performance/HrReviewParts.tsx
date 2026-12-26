/** What sits around a review: the score, the work facts, peer feedback, and a finished review as text. */
import { useState } from "react";
import { HR_PERF_MAX_PEERS, HR_PERF_PEER_MIN, type HrPerfEntryView, type HrPerfReviewView, type HrPerfScore, type HrPerfSelfView } from "@timesheet/shared";
import { levelName, ratedGoals, score2 } from "../../lib/hr-perf";
import { hrPerfApi } from "../../services/hr-perf-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { HrSearchPicker, type Picked } from "../people/HrSearchPicker";
import { HrSheet } from "../people/ui";
import { PerfCard, PerfProblem, useAction } from "./HrPerfParts";

function askedWord(a: Readonly<{ answered: boolean | null; declined: boolean | null }>): string {
  if (a.answered) return "Answered";
  return a.declined ? "Declined" : "Waiting";
}

export function ScoreCard({ score, levels, note, index = 0 }: Readonly<{ score: HrPerfScore; levels: number; note: string; index?: number }>) {
  return (
    <PerfCard title="Overall score" index={index}>
      <p className="text-3xl font-extrabold tabular-nums" aria-live="polite">{score2(score.overall)}</p>
      <p className="text-xs text-muted-foreground">{note.replace("{levels}", String(levels))}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Goals</dt>
        <dd className="text-right font-semibold tabular-nums">{score2(score.goals)}</dd>
        <dt className="text-muted-foreground">Competencies</dt>
        <dd className="text-right font-semibold tabular-nums">{score2(score.competencies)}</dd>
      </dl>
    </PerfCard>
  );
}

export function WorkFactsCard({ entry, index = 1 }: Readonly<{ entry: HrPerfEntryView; index?: number }>) {
  const facts = entry.workFacts;
  if (!facts) return null;
  return (
    <PerfCard title="Work in this period" index={index}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Tickets closed</dt>
        <dd className="text-right font-semibold tabular-nums">{facts.ticketsClosed}</dd>
        <dt className="text-muted-foreground">Closed on time</dt>
        <dd className="text-right font-semibold tabular-nums">{facts.onTimeRate === null ? "-" : `${facts.onTimeRate}%`}</dd>
        <dt className="text-muted-foreground">Approved hours</dt>
        <dd className="text-right font-semibold tabular-nums">{facts.approvedHours.toLocaleString("en-US")}</dd>
      </dl>
      <p className="text-xs text-muted-foreground">For context only.</p>
    </PerfCard>
  );
}

function peerLine(entry: HrPerfEntryView): string {
  const peers = entry.peers!;
  if (peers.shown === "HIDDEN_UNTIL_DUE") return "Answers are shown after the due date.";
  if (peers.shown === "TOO_FEW") return `Fewer than ${peers.minimum} people answered, so no answer is shown.`;
  if (peers.received === null) return "";
  return peers.asked ? `${peers.received} of ${peers.asked.length} received` : `${peers.received} received`;
}

export function PeerCard({ entry, onEntry, reload, index = 2 }: Readonly<{ entry: HrPerfEntryView; onEntry: (next: HrPerfEntryView) => void; reload: () => unknown; index?: number }>) {
  const [reading, setReading] = useState(false);
  const action = useAction();
  const peers = entry.peers;
  if (!peers) return null;
  const asked = peers.asked ?? [];
  const ids = asked.map((a) => a.person.id);
  const save = (next: string[], done?: () => void) =>
    action.run(
      () => hrPerfApi.peers(entry.id, entry.version, next),
      (view) => {
        done?.();
        onEntry(view);
      }
    );
  const first = peers.answers[0];
  return (
    <PerfCard title="Peer feedback" index={index}>
      <p className="text-sm">{peerLine(entry)}</p>
      {first && <p className="break-words text-sm">{`“${first.strengths}”`}</p>}
      {peers.answers.length > 0 && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setReading(true)}>Read all</Button>}
      {peers.asked && (
        <ul aria-label="People asked" className="grid gap-1">
          {asked.map((a) => (
            <li key={a.person.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0 break-words">{a.person.name}</span>
              <span className="flex items-center gap-1">
                {a.answered !== null && <Badge variant={a.answered ? "success" : "muted"}>{askedWord(a)}</Badge>}
                {entry.can.askPeers && !peers.anonymous && a.answered === false && (
                  <Button type="button" variant="ghost" className="min-h-[44px]" disabled={action.busy} aria-label={`Stop asking ${a.person.name}`} onClick={() => save(ids.filter((x) => x !== a.person.id))}>Remove</Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {entry.can.askPeers && ids.length < HR_PERF_MAX_PEERS && <AskPeers entry={entry} ids={ids} busy={action.busy} onAsk={(added, done) => save([...ids, ...added], done)} />}
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      <HrSheet open={reading} onOpenChange={setReading} title="Peer feedback">
        <ul className="grid gap-4">
          {peers.answers.map((answer, i) => (
            <li key={i} className="grid gap-1 border-b border-border pb-3 text-sm last:border-0">
              {answer.by && <p className="font-semibold">{answer.by.name}</p>}
              <p className="text-xs text-muted-foreground">Does well</p>
              <p className="whitespace-pre-wrap break-words">{answer.strengths}</p>
              <p className="text-xs text-muted-foreground">Could do better</p>
              <p className="whitespace-pre-wrap break-words">{answer.improvements}</p>
            </li>
          ))}
        </ul>
      </HrSheet>
    </PerfCard>
  );
}

/**
 * Who else to ask. An anonymous round takes its minimum number at once, so people are collected here until there are
 * enough; after that, and in a named round, they are asked one at a time.
 */
function AskPeers({ entry, ids, busy, onAsk }: Readonly<{ entry: HrPerfEntryView; ids: string[]; busy: boolean; onAsk: (added: string[], done: () => void) => void }>) {
  const [chosen, setChosen] = useState<Picked[]>([]);
  const peers = entry.peers!;
  const needed = peers.anonymous ? (peers.minimum ?? HR_PERF_PEER_MIN.min) : 1;
  const collecting = ids.length < needed && needed > 1;
  const taken = [entry.person.id, entry.reviewer?.id, ...ids, ...chosen.map((p) => p.id)];
  const search = async (q: string) => (await hrPerfApi.people(q)).filter((p) => !taken.includes(p.id));
  const add = (person: Picked | null) => setChosen((now) => (person ? [...now, person] : []));
  const ready = chosen.length > 0 && ids.length + chosen.length >= needed;
  const room = ids.length + chosen.length < HR_PERF_MAX_PEERS;
  const one = chosen.length === 1 && !collecting ? chosen[0]! : null;
  return (
    <>
      {collecting && <p className="text-sm">{`Choose at least ${needed} people. Their names are never shown with their answers.`}</p>}
      {collecting && chosen.length > 0 && (
        <ul aria-label="People to ask" className="grid gap-1">
          {chosen.map((p) => (
            <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0 break-words">{p.name}</span>
              <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Remove ${p.name}`} disabled={busy} onClick={() => setChosen(chosen.filter((x) => x.id !== p.id))}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      {room && <HrSearchPicker label="Ask someone for feedback" value={one} onChange={add} searchKey="perf-people" search={search} help={peers.anonymous ? "Feedback is anonymous. People can be added but not taken off." : undefined} />}
      {(collecting || chosen.length > 0) && (
        <Button type="button" className="min-h-[44px] justify-self-start" disabled={busy || !ready} onClick={() => onAsk(chosen.map((p) => p.id), () => setChosen([]))}>Ask for feedback</Button>
      )}
    </>
  );
}

function Text({ label, value }: Readonly<{ label: string; value: string }>) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <h3 className="text-xs font-semibold text-muted-foreground">{label}</h3>
      <p className="whitespace-pre-wrap break-words text-sm">{value}</p>
    </div>
  );
}

/** A review as written, for whoever may read it and not change it. */
export function ReviewRead({ entry, self, review }: Readonly<{ entry: HrPerfEntryView; self?: HrPerfSelfView; review?: HrPerfReviewView }>) {
  const content = (self ?? review)!.content;
  const goals = ratedGoals(entry);
  const line = (rating: number | null) => (rating === null ? "Not rated" : `${rating} · ${levelName(entry.scale, rating)}`);
  return (
    <>
      {goals.length > 0 && (
        <PerfCard title="Goals">
          <ul className="grid divide-y divide-border">
            {goals.map((g) => {
              const given = content.goals.find((x) => x.goalId === g.id);
              return (
                <li key={g.id} className="grid gap-1 py-2 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 break-words text-sm font-semibold">{g.title}</p>
                    <Badge variant="secondary">{line(given?.rating ?? null)}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{`Weight ${g.weight}%`}</p>
                  {given?.comment && <p className="whitespace-pre-wrap break-words text-sm">{given.comment}</p>}
                </li>
              );
            })}
          </ul>
        </PerfCard>
      )}
      {entry.competencies.length > 0 && (
        <PerfCard title="Competencies" index={1}>
          <ul className="grid divide-y divide-border">
            {entry.competencies.map((c) => (
              <li key={c.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <p className="min-w-0 break-words text-sm font-semibold">{c.name}</p>
                <Badge variant="secondary">{line(content.competencies.find((x) => x.competencyId === c.id)?.rating ?? null)}</Badge>
              </li>
            ))}
          </ul>
        </PerfCard>
      )}
      <PerfCard title="Comments" index={2}>
        {self && (
          <>
            <Text label="Highlights" value={self.content.highlights} />
            <Text label="Support that would help" value={self.content.support} />
          </>
        )}
        {review && (
          <>
            <Text label="Strengths" value={review.content.strengths} />
            <Text label="What to improve" value={review.content.improvements} />
            <Text label="Development" value={review.content.development} />
            {review.content.promotion?.suggested && <Text label="Promotion suggested" value={review.content.promotion.note || "Yes"} />}
          </>
        )}
      </PerfCard>
    </>
  );
}
