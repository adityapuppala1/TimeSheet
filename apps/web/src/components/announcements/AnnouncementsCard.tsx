/** The Home card: news somebody has not read, or has to confirm. It shows nothing when there is none, or the module is off. */
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Megaphone } from "lucide-react";
import { Link } from "react-router";
import type { HrMyAnnouncement } from "@timesheet/shared";
import { useModuleAllowed } from "../../lib/module-access";
import { useHrmsStatus } from "../../lib/use-hrms";
import { longDate } from "../../lib/local-moment";
import { HR_MY_ANNOUNCEMENTS_KEY, hrAnnouncementsApi } from "../../services/hr-announcements-api";
import { Badge } from "../ui/badge";
import { Thumb } from "../rich/Thumb";

const SHOWN = 3;
const waits = (a: HrMyAnnouncement) => !a.read || (a.needsConfirm && a.confirmedAt === null);

export function AnnouncementsCard() {
  const allowed = useModuleAllowed("announcements.read");
  const on = useHrmsStatus()?.enabled.announcements === true;
  const mine = useQuery({ queryKey: HR_MY_ANNOUNCEMENTS_KEY, queryFn: hrAnnouncementsApi.mine, enabled: allowed && on, staleTime: 5 * 60_000, retry: false });
  const waiting = (mine.data?.items ?? []).filter(waits);
  if (waiting.length === 0) return null;
  const more = waiting.length - SHOWN;
  return (
    <section aria-label="Announcements" className="min-w-0 rounded-lg border bg-card p-3">
      <div className="mb-1 flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-medium"><Megaphone className="h-4 w-4 text-primary" aria-hidden="true" />News from HR</h2>
        <Link to="/app/announcements" className="focus-ring inline-flex min-h-[44px] items-center gap-1 rounded-sm text-sm font-medium text-primary hover:underline">
          {more > 0 ? `See ${more} more` : "See all"}
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
      <ul className="grid min-w-0 divide-y divide-border">
        {waiting.slice(0, SHOWN).map((a) => (
          <li key={a.id} className="min-w-0">
            <Link to={`/app/announcements?open=${a.id}`} className="focus-ring flex min-h-[44px] min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded py-2 hover:underline">
              <Thumb media={a.media} />
              <span className="min-w-0 flex-1 basis-40 break-words text-sm font-medium">{a.title}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">{longDate(a.publishedAt)}<ReadBadge item={a} /></span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** In words: what is still to do about this one. */
export function ReadBadge({ item }: Readonly<{ item: HrMyAnnouncement }>) {
  if (item.changedSince) return <Badge variant="warning">Changed, please confirm</Badge>;
  if (item.needsConfirm) return item.confirmedAt === null ? <Badge variant="warning">Please confirm</Badge> : <Badge variant="success">Confirmed</Badge>;
  return item.read ? <Badge variant="muted">Read</Badge> : <Badge variant="info">New</Badge>;
}
