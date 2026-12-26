/** /app/exit-work ("Leavers") and one leaver, for managers and area people: only their parts (mockup screen 1, IT view). */
import { useQuery } from "@tanstack/react-query";
import { Check, Circle, CircleCheck, DoorOpen, Lock } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { AreaItems, useWorkWrite } from "../components/exit-work/ClearanceCard";
import { NoteBox, PersonHeader, Tag, WorkCard } from "../components/exit-work/exit-ui";
import { SettlementCard } from "../components/exit-work/SideCards";
import { errorStatus } from "../components/joining/use-hr-write";
import { HrField, HrLoadError } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { PersonAvatar } from "../components/attendance/attendance-ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import {
  HR_CLEARANCE_AREA_LABELS,
  HR_CLEARANCE_STATE_LABELS,
  HR_EXIT_WORK_PAGE_SIZE,
  HR_SETTLEMENT_STATE_LABELS,
  hrClearanceClearSchema,
  type HrClearanceAreaView,
  type HrExitWork,
  type HrExitWorkRow
} from "@timesheet/shared";
import { CLEARANCE_TONES, SETTLEMENT_TONES, isMyArea, leaverLine, nameList, needsClearNote, shortDay, weekDay } from "../lib/hr-exit-work";
import { runInBackground } from "../lib/run-in-background";
import { HR_EXIT_WORK_KEY, hrExitWorkApi, hrExitWorkKey } from "../services/hr-exit-work-api";
import { useAuthStore } from "../store/auth";

function waitsFor(row: HrExitWorkRow): string {
  const parts = row.areas.map((a) => HR_CLEARANCE_AREA_LABELS[a]);
  if (row.handover) parts.push("Handover");
  return parts.join(", ");
}

export function ExitWorkListPage() {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: [...HR_EXIT_WORK_KEY, "list", "MINE", page], queryFn: () => hrExitWorkApi.list("MINE", page), retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Leavers" icon={DoorOpen} description="What you have to do for people who are leaving." />
      {q.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading leavers" />}
      {q.isError && <HrLoadError error={q.error} fallback="The list could not be loaded." onRetry={() => q.refetch()} />}
      {q.data && q.data.items.length === 0 && <HrEmptyState icon={CircleCheck} title="Nothing is waiting for you" description="You will see a leaver here when there is something for you to do." />}
      {q.data && <LeaverRows items={q.data.items} />}
      {q.data && q.data.total > HR_EXIT_WORK_PAGE_SIZE && <Pager page={page} total={q.data.total} size={HR_EXIT_WORK_PAGE_SIZE} onPage={setPage} />}
    </div>
  );
}

export function Pager({ page, total, size, onPage }: Readonly<{ page: number; total: number; size: number; onPage: (page: number) => void }>) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Button variant="outline" className="min-h-[44px]" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <p className="text-xs text-muted-foreground">{`Page ${page} of ${Math.max(1, Math.ceil(total / size))}`}</p>
      <Button variant="outline" className="min-h-[44px]" disabled={page * size >= total} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

/** Also the Clearance and Settlement tabs of People > Exits. */
export function LeaverRows({ items, hr = false }: Readonly<{ items: HrExitWorkRow[]; hr?: boolean }>) {
  return (
    <ul className="grid min-w-0 gap-2">
      {items.map((row, i) => (
        <li key={row.exitId} {...revealProps(i, "flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 shadow-xs")}>
          <div className="flex min-w-0 items-center gap-3">
            <PersonAvatar name={row.person.name} avatarUrl={row.person.avatarUrl} className="h-9 w-9" />
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold">{row.person.name}</p>
              <p className="break-words text-xs text-muted-foreground">{`${row.designation} · last working day ${shortDay(row.lastWorkingDate)}`}</p>
              {waitsFor(row) && <p className="text-xs">{`Waiting for you: ${waitsFor(row)}`}</p>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {row.cleared.total > 0 && <Tag tone={row.cleared.done === row.cleared.total ? "success" : "warning"}>{`${row.cleared.done} of ${row.cleared.total} cleared`}</Tag>}
            {row.settlement && <Tag tone={SETTLEMENT_TONES[row.settlement.state]}>{HR_SETTLEMENT_STATE_LABELS[row.settlement.state]}</Tag>}
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link to={hr ? `/app/people/exits/${encodeURIComponent(row.exitId)}` : `/app/exit-work/${encodeURIComponent(row.exitId)}`} aria-label={`Open ${row.person.name}`}>Open</Link>
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ExitWorkPage() {
  const { exitId = "" } = useParams();
  const me = useAuthStore((s) => s.user?.id);
  const q = useQuery({ queryKey: hrExitWorkKey(exitId), queryFn: () => hrExitWorkApi.work(exitId), retry: false });
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading" />;
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) {
    return <HrEmptyState icon={Lock} title="We could not find this page" description="It may not exist, or you may not have access to it. Both look the same on purpose." action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/my-work">Go to my work</Link></Button>} />;
  }
  if (!q.data) return <HrLoadError error={q.error} fallback="This page could not be loaded." onRetry={() => q.refetch()} />;
  return <Leaver work={q.data} me={me} />;
}

function Leaver({ work, me }: Readonly<{ work: HrExitWork; me: string | undefined }>) {
  const mine = work.areas.filter((a) => isMyArea(a, me));
  const others = work.areas.filter((a) => !isMyArea(a, me));
  const names = nameList(mine.map((a) => HR_CLEARANCE_AREA_LABELS[a.area]), "and");
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader
        title={`Leaving: ${work.person.name}`}
        icon={DoorOpen}
        description={[names && `Your area: ${names}`, `last working day ${weekDay(work.lastWorkingDate)}`].filter(Boolean).join(" · ")}
        actions={work.handover ? <Button asChild variant="outline" className="min-h-[44px]"><Link to={`/app/exit-work/${encodeURIComponent(work.exitId)}/handover`}>Handover list</Link></Button> : undefined}
      />
      <PersonHeader person={work.person} line={leaverLine(work)} />
      {work.areas.length === 0 && !work.handover && !work.settlement && <HrEmptyState icon={CircleCheck} title="Nothing is waiting for you" description="There is no part of this exit for you to do." />}
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 gap-4">
          {mine.map((area) => (
            <MyArea key={area.area} work={work} area={area} me={me} />
          ))}
        </div>
        <div className="grid min-w-0 gap-4">
          {others.length > 0 && (
            <WorkCard title={mine.length > 0 ? "Other areas" : "Clearance"}>
              <ul className="grid min-w-0 divide-y divide-border">
                {others.map((a) => (
                  <li key={a.area} className="flex items-center gap-2 py-2 text-sm">
                    {a.state === "OPEN" ? <Circle className="h-4 w-4" aria-hidden="true" /> : <CircleCheck className="h-4 w-4" aria-hidden="true" />}
                    <span className="font-medium">{HR_CLEARANCE_AREA_LABELS[a.area]}</span>
                    <span className="text-muted-foreground">{HR_CLEARANCE_STATE_LABELS[a.state]}</span>
                  </li>
                ))}
              </ul>
            </WorkCard>
          )}
          <SettlementCard work={work} />
        </div>
      </div>
    </div>
  );
}

function MyArea({ work, area, me }: Readonly<{ work: HrExitWork; area: HrClearanceAreaView; me: string | undefined }>) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const write = useWorkWrite(work.exitId);
  const needed = needsClearNote(area, me);
  const name = HR_CLEARANCE_AREA_LABELS[area.area];
  const owners = nameList(area.owners.map((o) => (o.id === me ? "You" : o.name)), "and");
  const sign = async () => {
    const parsed = hrClearanceClearSchema.safeParse({ seen: area.seen, note });
    if (!parsed.success) return setError(parsed.error.issues[0].message);
    if (needed && !parsed.data.note) return setError("Write a note: say what is still open.");
    setError(undefined);
    if (await write.run(() => hrExitWorkApi.clear(work.exitId, area.area, parsed.data), "Signed off.")) setNote("");
  };
  return (
    <WorkCard title={`Your part: ${name}`}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          {name}
          <Tag tone={CLEARANCE_TONES[area.state]}>{HR_CLEARANCE_STATE_LABELS[area.state]}</Tag>
        </p>
        <p className="break-words text-xs text-muted-foreground">{owners}</p>
      </div>
      <AreaItems area={area} />
      {area.note && <NoteBox>{area.note}</NoteBox>}
      {area.can.clear && (
        <form
          noValidate
          className="grid min-w-0 gap-2 border-t border-border pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(sign());
          }}
        >
          <HrField label={needed ? "Note (needed, something is still open)" : "Note"} required={needed} error={error}>
            {(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </HrField>
          <div>
            <Button type="submit" className="min-h-[44px]" disabled={write.pending}>
              <Check className="h-4 w-4" aria-hidden="true" />
              {needed ? "Sign off with a note" : "Sign off"}
            </Button>
          </div>
        </form>
      )}
      {write.problem && <p role="alert" className="text-sm text-destructive">{write.problem}</p>}
    </WorkCard>
  );
}
