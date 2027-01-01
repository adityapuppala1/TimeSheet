/** One announcement for HR: the text, who it is for, who has read it, and what can be done with it now. */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { hrAnnouncementPeopleFilters, type HrAnnouncementPeopleFilter, type HrAnnouncementRow, type HrAnnouncementView } from "@timesheet/shared";
import { longDateTime } from "../../lib/local-moment";
import { runInBackground } from "../../lib/run-in-background";
import { HR_ANNOUNCEMENTS_KEY, hrAnnouncementsApi } from "../../services/hr-announcements-api";
import { HrProblem } from "../hiring/HrConflict";
import { HrPager } from "../hiring/HrPager";
import { Facts, Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { PersonLine } from "../support/support-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { PlainText } from "./PlainText";
import { MediaGallery } from "../rich/MediaGallery";
import { NotTold } from "../rich/TagFilter";
import { StateBadge } from "./StateBadge";

export function AnnouncementDetail({ id, onClose, onEdit }: Readonly<{ id: string; onClose: () => void; onEdit: (a: HrAnnouncementView) => void }>) {
  const key = [...HR_ANNOUNCEMENTS_KEY, "one", id];
  const q = useQuery({ queryKey: key, queryFn: () => hrAnnouncementsApi.get(id), retry: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={q.data?.title ?? "Announcement"} className="sm:w-[min(40rem,100vw)]">
      <Load q={q} fallback="The announcement could not be loaded.">{(a) => <Body a={a} onEdit={onEdit} onClose={onClose} />}</Load>
    </HrSheet>
  );
}

type Ask = "publish" | "withdraw" | "remove" | "remind";
type Outcome = HrAnnouncementView | number | void;
const ASKS: Record<Ask, (a: HrAnnouncementView) => { title: string; body: string; action: string }> = {
  publish: (a) => ({ title: "Publish this announcement?", body: `${publishLine(a)} It is for: ${a.audience.text}. ${a.sendEmail ? "A notice and an email go out." : "A notice goes out, without an email."}`, action: "Publish" }),
  withdraw: () => ({ title: "Withdraw this announcement?", body: "Nobody can read it any more. Messages that went out stay in people's inboxes. This cannot be undone.", action: "Withdraw" }),
  remove: () => ({ title: "Delete this draft?", body: "This cannot be undone.", action: "Delete" }),
  remind: () => ({ title: "Send a reminder now?", body: "It goes to everybody who has not confirmed and had no message about it in the last day.", action: "Send reminder" })
};
const publishLine = (a: HrAnnouncementView) => (a.publishAt && new Date(a.publishAt) > new Date() ? `It starts on ${longDateTime(a.publishAt)}.` : "People see it at once.");
const remindedText = (n: number) => (n === 1 ? "1 person was reminded." : `${n} people were reminded.`);

function Body({ a, onEdit, onClose }: Readonly<{ a: HrAnnouncementView; onEdit: (a: HrAnnouncementView) => void; onClose: () => void }>) {
  const qc = useQueryClient();
  const [asked, setAsked] = useState<Ask | null>(null);
  const write = useHrWrite<Outcome>();
  const reload = () => runInBackground(qc.invalidateQueries({ queryKey: HR_ANNOUNCEMENTS_KEY }));
  const work: Record<Ask, () => Promise<Outcome>> = {
    publish: () => hrAnnouncementsApi.publish(a.id, a.version),
    withdraw: () => hrAnnouncementsApi.withdraw(a.id, a.version),
    remove: () => hrAnnouncementsApi.remove(a.id, a.version),
    remind: () => hrAnnouncementsApi.remind(a.id)
  };
  const said: Record<Ask, (r: Outcome) => string> = { publish: () => "Published.", withdraw: () => "Withdrawn.", remove: () => "Deleted.", remind: (n) => remindedText(Number(n)) };
  const go = (ask: Ask) => {
    setAsked(null);
    write.run(work[ask], (result) => {
      toast.success(said[ask](result));
      if (ask === "remove") onClose();
      reload();
    });
  };
  const words = asked === null ? null : ASKS[asked](a);
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <StateBadge state={a.state} />
        {a.needsConfirm && <Badge variant="outline">Asks to confirm</Badge>}
      </div>
      <MediaGallery media={a.media} />
      <PlainText text={a.body} rich={{ people: a.people, tagHref: (tag) => `/app/people/announcements?tag=${encodeURIComponent(tag)}` }} />
      <NotTold people={a.people} />
      <Facts rows={[["For", a.audience.text], ["Written by", a.author], ["Shown from", a.publishAt ? longDateTime(a.publishAt) : "When it is published"], ["Shown until", a.expiresAt ? longDateTime(a.expiresAt) : "It is withdrawn"], ["Email", a.sendEmail ? "Yes" : "No"]]} />
      <div className="flex min-w-0 flex-wrap gap-2">
        {a.can.publish && <Button className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("publish")}>Publish</Button>}
        {a.can.edit && <Button variant="outline" className="min-h-[44px]" onClick={() => onEdit(a)}>Edit</Button>}
        {a.can.remind && <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("remind")}>Remind now</Button>}
        {a.can.withdraw && <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("withdraw")}>Withdraw</Button>}
        {a.can.remove && <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("remove")}>Delete</Button>}
      </div>
      <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />
      {a.counts && <People a={a} counts={a.counts} />}
      {words && asked && <HrConfirmDialog open title={words.title} body={words.body} action={words.action} onConfirm={() => go(asked)} onClose={() => setAsked(null)} />}
    </div>
  );
}

const has = (n: number) => (n === 1 ? "has" : "have");
const FILTERS: Record<HrAnnouncementPeopleFilter, string> = { ALL: "Everybody", NOT_READ: "Have not read it", NOT_CONFIRMED: "Have not confirmed it" };
function People({ a, counts }: Readonly<{ a: HrAnnouncementView; counts: NonNullable<HrAnnouncementRow["counts"]> }>) {
  const [show, setShow] = useState<HrAnnouncementPeopleFilter>("ALL");
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: [...HR_ANNOUNCEMENTS_KEY, "people", a.id, show, page], queryFn: () => hrAnnouncementsApi.people(a.id, show, page), placeholderData: keepPreviousData, retry: false });
  const filters = hrAnnouncementPeopleFilters.filter((f) => f !== "NOT_CONFIRMED" || a.needsConfirm);
  return (
    <section aria-label="Who has read it" className="grid min-w-0 gap-3 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Who has read it</h3>
      <p className="text-sm">{[`${counts.read} of ${counts.people} ${has(counts.read)} read it`, a.needsConfirm && `${counts.confirmed} ${has(counts.confirmed)} confirmed`].filter(Boolean).join(", ")}.</p>
      <HrField label="Show">
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={show} onChange={(e) => { setShow(e.target.value as HrAnnouncementPeopleFilter); setPage(1); }}>
            {filters.map((f) => <option key={f} value={f}>{FILTERS[f]}</option>)}
          </select>
        )}
      </HrField>
      <Load q={q} fallback="The list could not be loaded.">
        {(people) => (
          <>
            {people.items.length === 0 && <p className="text-sm text-muted-foreground">Nobody.</p>}
            <ul className="grid min-w-0 divide-y divide-border">
              {people.items.map((p) => (
                <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                  <PersonLine name={p.name} sub={p.department ?? undefined} />
                  <PersonState readAt={p.readAt} confirmedAt={p.confirmedAt} asks={a.needsConfirm} />
                </li>
              ))}
            </ul>
            <HrPager page={page} total={people.total} size={people.pageSize} onPage={setPage} />
          </>
        )}
      </Load>
    </section>
  );
}

function PersonState({ readAt, confirmedAt, asks }: Readonly<{ readAt: string | null; confirmedAt: string | null; asks: boolean }>) {
  if (confirmedAt) return <Badge variant="success">{`Confirmed ${longDateTime(confirmedAt)}`}</Badge>;
  if (readAt) return <Badge variant={asks ? "warning" : "muted"}>{asks ? "Read, not confirmed" : `Read ${longDateTime(readAt)}`}</Badge>;
  return <Badge variant="outline">Not read</Badge>;
}
