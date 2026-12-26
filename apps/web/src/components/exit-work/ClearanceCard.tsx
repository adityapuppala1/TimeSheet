/** Clearance: one sign-off per area. What is open and what is done are both read live by the server. */
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Check, Circle, CircleCheck, ListChecks, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  HR_CLEARANCE_AREA_LABELS,
  HR_CLEARANCE_STATE_LABELS,
  hrClearanceClearSchema,
  hrClearanceReopenSchema,
  type HrClearanceAreaView,
  type HrClearanceItem,
  type HrExitWork,
  canChangeHrSettings
} from "@timesheet/shared";
import { CLEARANCE_TONES, ITEM_LINK_LABELS, exitMessage, itemText, needsClearNote, signerLine } from "../../lib/hr-exit-work";
import { fieldErrors } from "../../lib/hr-organisation";
import { hrSettingsHref } from "../../lib/hr-settings-section";
import { runInBackground } from "../../lib/run-in-background";
import { cn } from "../../lib/utils";
import { hrExitWorkApi, hrExitWorkKey, refreshExitWork } from "../../services/hr-exit-work-api";
import { useAuthStore } from "../../store/auth";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { Tag, WorkCard } from "./exit-ui";

/** Writes of the exit page: the answer is the page. A refusal keeps what was typed and reads the page again. */
export function useWorkWrite(exitId: string) {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (write: () => Promise<HrExitWork>, done: string): Promise<boolean> => {
    setPending(true);
    setProblem(null);
    try {
      qc.setQueryData(hrExitWorkKey(exitId), await write());
      toast.success(done);
      refreshExitWork(qc);
      return true;
    } catch (e) {
      setProblem(exitMessage(e));
      runInBackground(qc.invalidateQueries({ queryKey: hrExitWorkKey(exitId) }));
      return false;
    } finally {
      setPending(false);
    }
  };
  return { run, pending, problem, clear: () => setProblem(null) };
}

function ItemLine({ item, done }: Readonly<{ item: HrClearanceItem; done: boolean }>) {
  const Icon = done ? CircleCheck : Circle;
  const linked = item.link !== null && !done;
  return (
    <li className={cn("flex min-w-0 items-start gap-2 text-sm", linked && "max-md:py-3")}>
      <Icon className={done ? "mt-0.5 h-4 w-4 shrink-0 text-success" : "mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"} aria-hidden="true" />
      <span className="min-w-0 break-words">
        <span className="sr-only">{done ? "Done: " : "Open: "}</span>
        {itemText(item)}
        {item.link && !done && (
          // 44px to press, without making the line of text higher.
          <Link to={item.link} className="focus-ring -my-3.5 ml-2 inline-flex min-h-[44px] items-center rounded text-xs font-semibold text-primary hover:underline">
            <span className="rounded-full bg-primary/10 px-2 py-0.5">{ITEM_LINK_LABELS[item.kind]}</span>
          </Link>
        )}
      </span>
    </li>
  );
}

/** Open lines first (hollow circle), then what is already done (tick). */
export function AreaItems({ area }: Readonly<{ area: HrClearanceAreaView }>) {
  const empty = area.items.length === 0 && area.state === "OPEN";
  return (
    <>
      {empty && <p className="text-sm text-muted-foreground">Nothing is open. It can be signed off.</p>}
      {area.items.length + area.done.length > 0 && (
        <ul className="grid min-w-0 gap-1 sm:pl-10">
          {area.items.map((item) => (
            <ItemLine key={`open:${item.kind}:${item.id}`} item={item} done={false} />
          ))}
          {area.done.map((item) => (
            <ItemLine key={`done:${item.kind}:${item.id}`} item={item} done />
          ))}
        </ul>
      )}
    </>
  );
}

type Ask = { kind: "clear" | "reopen"; area: HrClearanceAreaView } | null;

function NoteSheet({ ask, needed, seen, exitId, onClose }: Readonly<{ ask: NonNullable<Ask>; needed: boolean; seen: number; exitId: string; onClose: () => void }>) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const write = useWorkWrite(exitId);
  const name = HR_CLEARANCE_AREA_LABELS[ask.area.area];
  const reopen = ask.kind === "reopen";
  const submit = async () => {
    const body = { seen, note };
    const parsed = reopen ? hrClearanceReopenSchema.safeParse(body) : hrClearanceClearSchema.safeParse(body);
    if (!parsed.success) return setError(fieldErrors(parsed.error.issues).note);
    if (!reopen && needed && !parsed.data.note) return setError("Write a note: say what is still open, or why you sign for them.");
    setError(undefined);
    const send = reopen ? () => hrExitWorkApi.reopen(exitId, ask.area.area, parsed.data) : () => hrExitWorkApi.clear(exitId, ask.area.area, parsed.data);
    if (await write.run(send, reopen ? "Opened again." : "Signed off.")) onClose();
  };
  return (
    <HrSheetForm title={reopen ? `Reopen ${name}` : `Sign off ${name}`} action={reopen ? "Reopen" : "Sign off"} onClose={onClose} saving={write.pending} problem={write.problem} onSubmit={() => runInBackground(submit())}>
      <HrField label={reopen ? "Why is it open again?" : "Note"} required={reopen || needed} error={error}>
        {(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </HrField>
    </HrSheetForm>
  );
}

export function ClearanceCard({ work, canConfigure }: Readonly<{ work: HrExitWork; canConfigure: boolean }>) {
  const me = useAuthStore((s) => s.user?.id);
  // Exit settings are in Workspace settings, which a super admin and an HR Admin can open.
  const settingsLink = useAuthStore((s) => canChangeHrSettings(s.user)) && canConfigure;
  const [ask, setAsk] = useState<Ask>(null);
  const write = useWorkWrite(work.exitId);
  if (work.areas.length === 0) {
    return (
      <HrEmptyState
        icon={ListChecks}
        title="Clearance was not started for this exit"
        description="Clearance is switched off, or this exit was accepted before it was switched on. The settlement date still works."
        action={
          (work.can.startClearance || settingsLink) && (
            <div className="flex flex-wrap justify-center gap-2">
              {work.can.startClearance && (
                <Button className="min-h-[44px]" disabled={write.pending} onClick={() => runInBackground(write.run(() => hrExitWorkApi.startClearance(work.exitId, work.seen), "Clearance started."))}>
                  Start clearance
                </Button>
              )}
              {settingsLink && (
                <Button asChild variant="outline" className="min-h-[44px]">
                  <Link to={hrSettingsHref("exits")}>Exit settings</Link>
                </Button>
              )}
              {write.problem && <p role="alert" className="w-full text-sm text-destructive">{write.problem}</p>}
            </div>
          )
        }
      />
    );
  }
  const { done, total } = work.cleared;
  return (
    <WorkCard title="Clearance" order={1} badge={<Tag tone={done === total ? "success" : "warning"}>{`${done} of ${total} cleared`}</Tag>}>
      <ul className="grid min-w-0 divide-y divide-border">
        {work.areas.map((area) => {
          const name = HR_CLEARANCE_AREA_LABELS[area.area];
          return (
            <li key={area.area} className="grid min-w-0 gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {name}
                    <Tag tone={CLEARANCE_TONES[area.state]}>{HR_CLEARANCE_STATE_LABELS[area.state]}</Tag>
                  </p>
                  <p className="break-words text-xs text-muted-foreground">{signerLine(area)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {area.can.remind && (
                    <Button variant="outline" className="min-h-[44px]" aria-label={`Remind ${name}`} disabled={write.pending} onClick={() => runInBackground(write.run(() => hrExitWorkApi.remind(work.exitId, area.area, area.seen), "Reminder sent."))}>
                      <Bell className="h-4 w-4" aria-hidden="true" />
                      Remind
                    </Button>
                  )}
                  {area.can.clear && (
                    <Button variant="outline" className="min-h-[44px]" aria-label={`Sign off ${name}`} onClick={() => setAsk({ kind: "clear", area })}>
                      <Check className="h-4 w-4" aria-hidden="true" />
                      Sign off
                    </Button>
                  )}
                  {area.can.reopen && (
                    <Button variant="outline" className="min-h-[44px]" aria-label={`Reopen ${name}`} onClick={() => setAsk({ kind: "reopen", area })}>
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Reopen
                    </Button>
                  )}
                </div>
              </div>
              <AreaItems area={area} />
              {area.note && <p className="break-words text-xs text-muted-foreground">{`Note from ${name}: “${area.note}”`}</p>}
            </li>
          );
        })}
      </ul>
      {write.problem && <p role="alert" className="text-sm text-destructive">{write.problem}</p>}
      {ask && <NoteSheet ask={ask} needed={needsClearNote(ask.area, me)} seen={ask.area.seen} exitId={work.exitId} onClose={() => setAsk(null)} />}
    </WorkCard>
  );
}
