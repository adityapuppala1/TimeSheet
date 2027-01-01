/** One survey for HR: its questions, how many have answered, what can be done now, and the results. It never says who has answered. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { HR_SURVEY_BREAKDOWN_LABELS, hrSurveyAnsweredText, type HrSurveyView } from "@timesheet/shared";
import { fromLocalMoment, longDateTime, toLocalMoment } from "../../lib/local-moment";
import { runInBackground } from "../../lib/run-in-background";
import { HR_SURVEYS_KEY, hrSurveysApi } from "../../services/hr-surveys-api";
import { PlainText } from "../announcements/PlainText";
import { MediaGallery } from "../rich/MediaGallery";
import { NotTold } from "../rich/TagFilter";
import { HrProblem } from "../hiring/HrConflict";
import { Facts, Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";
import { PromiseBadge, SurveyPromise } from "./SurveyPromise";
import { SurveyQuestions } from "./SurveyQuestions";
import { SurveyResults } from "./SurveyResults";
import { SurveyStateBadge } from "./SurveyStateBadge";

export function SurveyDetail({ id, onClose, onEdit }: Readonly<{ id: string; onClose: () => void; onEdit: (s: HrSurveyView) => void }>) {
  const q = useQuery({ queryKey: [...HR_SURVEYS_KEY, "one", id], queryFn: () => hrSurveysApi.get(id), retry: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={q.data?.title ?? "Survey"} className="sm:w-[min(44rem,100vw)]">
      <Load q={q} fallback="The survey could not be loaded.">{(s) => <Body s={s} onEdit={onEdit} onClose={onClose} />}</Load>
    </HrSheet>
  );
}

type Ask = "publish" | "close" | "remove" | "remind";
const opensLine = (s: HrSurveyView) => (s.opensAt && new Date(s.opensAt) > new Date() ? `It opens on ${longDateTime(s.opensAt)}.` : "It opens at once.");
const nameLine = (s: HrSurveyView) => (s.anonymous ? "It is anonymous." : "HR will see who answered what.");
const ASKS: Record<Ask, (s: HrSurveyView) => { title: string; body: string; action: string }> = {
  publish: (s) => ({ title: "Publish this survey?", body: `${opensLine(s)} It is for: ${s.audience.text}. ${nameLine(s)} Once it is open, the questions can't be changed.`, action: "Publish" }),
  close: () => ({ title: "Close this survey now?", body: "Nobody can answer any more, and it can't be opened again. The results show after this.", action: "Close" }),
  remove: () => ({ title: "Delete this survey?", body: "This cannot be undone.", action: "Delete" }),
  remind: () => ({ title: "Send a reminder now?", body: "It goes to everybody who has not answered. You do not see who that is.", action: "Send reminder" })
};
const DONE = { publish: "Published.", close: "Closed.", remove: "Deleted." };
/** An anonymous survey does not say how many: that is how many have not answered. */
function remindedText(n: number | null): string {
  if (n === null) return "A reminder went to those who have not answered.";
  return n === 1 ? "1 person was reminded." : `${n} people were reminded.`;
}
type Result = HrSurveyView | number | null | void;

function Body({ s, onEdit, onClose }: Readonly<{ s: HrSurveyView; onEdit: (s: HrSurveyView) => void; onClose: () => void }>) {
  const qc = useQueryClient();
  const [asked, setAsked] = useState<Ask | null>(null);
  const [extending, setExtending] = useState(false);
  const write = useHrWrite<Result>();
  const reload = () => runInBackground(qc.invalidateQueries({ queryKey: HR_SURVEYS_KEY }));
  const work: Record<Ask, () => Promise<Result>> = {
    publish: () => hrSurveysApi.publish(s.id, s.version),
    close: () => hrSurveysApi.close(s.id, s.version),
    remove: () => hrSurveysApi.remove(s.id, s.version),
    remind: () => hrSurveysApi.remind(s.id)
  };
  const go = (ask: Ask) => {
    setAsked(null);
    write.run(work[ask], (result) => {
      toast.success(ask === "remind" ? remindedText(result as number | null) : DONE[ask]);
      if (ask === "remove") onClose();
      reload();
    });
  };
  const words = asked && ASKS[asked](s);
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2"><SurveyStateBadge state={s.state} /><PromiseBadge anonymous={s.anonymous} /></div>
      <Facts rows={[["For", s.audience.text], ["Answered", s.counts ? hrSurveyAnsweredText(s.counts) : "Not open yet"], ["Opens", s.opensAt ? longDateTime(s.opensAt) : "When it is published"], ["Closes", s.closesAt ? longDateTime(s.closesAt) : "Not set"], ["Split of the results", HR_SURVEY_BREAKDOWN_LABELS[s.breakdown]]]} />
      <div className="flex min-w-0 flex-wrap gap-2">
        {s.can.publish && <Button className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("publish")}>Publish</Button>}
        {s.can.edit && <Button variant="outline" className="min-h-[44px]" onClick={() => onEdit(s)}>Edit</Button>}
        {s.can.remind && <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("remind")}>Remind now</Button>}
        {s.can.extend && <Button variant="outline" className="min-h-[44px]" aria-expanded={extending} onClick={() => setExtending(!extending)}>Keep it open longer</Button>}
        {s.can.close && <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("close")}>Close now</Button>}
        {s.can.remove && <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("remove")}>Delete</Button>}
      </div>
      {extending && s.can.extend && <Extend s={s} pending={write.pending} onSave={(at) => write.run(() => hrSurveysApi.extend(s.id, s.version, at), () => { setExtending(false); toast.success("Saved."); reload(); })} />}
      <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />
      {s.counts && <SurveyResults s={s} />}
      <section aria-label="What people see" className="grid min-w-0 gap-3 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">What people see</h3>
        <MediaGallery media={s.media} />
        {s.intro && <PlainText text={s.intro} rich={{ people: s.people, tagHref: (tag) => `/app/people/surveys?tag=${encodeURIComponent(tag)}` }} />}
        <NotTold people={s.people} />
        <SurveyPromise anonymous={s.anonymous} />
        <SurveyQuestions questions={s.questions} value={{}} anonymous={s.anonymous} />
      </section>
      {words && asked && <HrConfirmDialog open title={words.title} body={words.body} action={words.action} onConfirm={() => go(asked)} onClose={() => setAsked(null)} />}
    </div>
  );
}

function Extend({ s, pending, onSave }: Readonly<{ s: HrSurveyView; pending: boolean; onSave: (closesAt: string) => void }>) {
  const [end, setEnd] = useState(toLocalMoment(s.closesAt));
  const at = fromLocalMoment(end);
  const later = at !== null && s.closesAt !== null && at > s.closesAt;
  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <HrField label="Closes on" help="Only later than now set.">{(p) => <Input {...p} type="datetime-local" className="min-h-[44px]" min={toLocalMoment(s.closesAt)} value={end} onChange={(e) => setEnd(e.target.value)} />}</HrField>
      <Button className="min-h-[44px] justify-self-start" disabled={!later || pending} onClick={() => at && onSave(at)}>Save</Button>
    </div>
  );
}
