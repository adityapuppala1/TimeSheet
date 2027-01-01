/** /app/announcements: the news meant for me. Opening one counts as read; some ask to be confirmed. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Megaphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { HrMyAnnouncement, HrMyAnnouncements } from "@timesheet/shared";
import { ReadBadge } from "../components/announcements/AnnouncementsCard";
import { PlainText } from "../components/announcements/PlainText";
import { MediaGallery } from "../components/rich/MediaGallery";
import { TagFilter } from "../components/rich/TagFilter";
import { Thumb } from "../components/rich/Thumb";
import { Load } from "../components/joining/joining-ui";
import { useHrWrite } from "../components/joining/use-hr-write";
import { HrProblem } from "../components/hiring/HrConflict";
import { HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { toast } from "../components/ui/toaster";
import { longDateTime } from "../lib/local-moment";
import { runInBackground } from "../lib/run-in-background";
import { HR_MY_ANNOUNCEMENTS_KEY, hrAnnouncementsApi } from "../services/hr-announcements-api";

function summary(mine: HrMyAnnouncements | undefined): string {
  if (!mine || mine.items.length === 0) return "News from HR.";
  const parts = [mine.unread > 0 && `${mine.unread} not read`, mine.toConfirm > 0 && `${mine.toConfirm} to confirm`].filter(Boolean);
  return parts.length === 0 ? "You have read everything." : `${parts.join(", ")}.`;
}

export function AnnouncementsPage() {
  const q = useQuery({ queryKey: HR_MY_ANNOUNCEMENTS_KEY, queryFn: hrAnnouncementsApi.mine, retry: false });
  const [params, setParams] = useSearchParams();
  const wanted = params.get("open");
  const tag = params.get("tag");
  const tagged = useQuery({ queryKey: [...HR_MY_ANNOUNCEMENTS_KEY, "tag", tag], queryFn: () => hrAnnouncementsApi.mineTagged(tag!), enabled: tag !== null, retry: false });
  // Read and confirmed are kept with the whole list, so that is where the newest of each one is.
  const shownOf = (all: HrMyAnnouncements) => (tag === null ? all.items : (tagged.data?.items ?? []).map((i) => all.items.find((a) => a.id === i.id) ?? i));
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Announcements" icon={Megaphone} description={summary(q.data)} />
      <Load q={q} fallback="The announcements could not be loaded.">
        {(mine) =>
          mine.items.length === 0 ? (
            <HrEmptyState title="There is no news" description="When HR publishes something for you, it shows here and on Home." />
          ) : (
            <div className="mx-auto grid w-full min-w-0 max-w-3xl gap-3">
              {tag !== null && <TagFilter tag={tag} onClear={() => setParams({}, { replace: true })} />}
              {tag !== null && tagged.data?.items.length === 0 && <HrEmptyState title="No news with this hashtag" description="Remove the filter to see all of it." />}
              {tag !== null && tagged.isError && <p role="alert" className="text-sm text-destructive">The filtered list could not be loaded.</p>}
              <ul className="grid min-w-0 gap-3">
                {shownOf(mine).map((item, i) => (
                  <li key={item.id} {...revealProps(i, "min-w-0")}>
                    <Item item={item} startOpen={item.id === wanted} />
                  </li>
                ))}
              </ul>
            </div>
          )
        }
      </Load>
    </div>
  );
}

function Item({ item, startOpen }: Readonly<{ item: HrMyAnnouncement; startOpen: boolean }>) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(startOpen);
  const place = useRef<HTMLElement>(null);
  const read = useHrWrite<HrMyAnnouncements>();
  const confirm = useHrWrite<HrMyAnnouncements>("It could not be confirmed. Try again.");
  const keep = (next: HrMyAnnouncements) => qc.setQueryData(HR_MY_ANNOUNCEMENTS_KEY, next);
  const toRead = open && !item.read;
  useEffect(() => {
    if (toRead) read.run(() => hrAnnouncementsApi.read(item.id), keep);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it is opened
  }, [toRead, item.id]);
  useEffect(() => {
    if (startOpen) place.current?.scrollIntoView?.({ block: "start" });
  }, [startOpen]);
  const bodyId = `announcement-${item.id}`;
  const waits = item.needsConfirm && item.confirmedAt === null;
  return (
    <article ref={place} className={`${HR_CARD_CLASS} scroll-mt-20`}>
      <h2 className="min-w-0">
        <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)} className="focus-ring flex min-h-[48px] w-full min-w-0 items-center gap-3 rounded text-left">
          {!open && <Thumb media={item.media} />}
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className={`break-words text-base ${item.read ? "font-medium" : "font-semibold"}`}>{item.title}</span>
            <span className="text-xs font-normal text-muted-foreground">{longDateTime(item.publishedAt)}</span>
          </span>
          <ReadBadge item={item} />
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
      </h2>
      <div id={bodyId} hidden={!open} className="grid min-w-0 gap-3">
        {open && <MediaGallery media={item.media} />}
        <PlainText text={item.body} rich={{ people: item.people, tagHref: (t) => `/app/announcements?tag=${encodeURIComponent(t)}` }} />
        {item.expiresAt && <p className="text-xs text-muted-foreground">{`Shown until ${longDateTime(item.expiresAt)}`}</p>}
        {waits && (
          <div className="grid min-w-0 gap-2 border-t border-border pt-3">
            <p className="text-sm">{item.changedSince ? "HR changed this after you confirmed it. Please read it again and confirm." : "HR asks you to confirm that you have read this."}</p>
            <Button className="min-h-[44px] justify-self-start" disabled={confirm.pending} onClick={() => confirm.run(() => hrAnnouncementsApi.confirm(item.id, item.round), (next) => { keep(next); toast.success("Confirmed."); })}>
              {confirm.pending ? "Saving..." : "I have read this"}
            </Button>
            <HrProblem text={confirm.problem} onReload={confirm.conflict ? () => runInBackground(qc.invalidateQueries({ queryKey: HR_MY_ANNOUNCEMENTS_KEY })) : undefined} />
          </div>
        )}
        {item.confirmedAt && <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />{`You confirmed this on ${longDateTime(item.confirmedAt)}.`}</p>}
      </div>
    </article>
  );
}
