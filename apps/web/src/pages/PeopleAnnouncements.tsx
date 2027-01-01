/** /app/people/announcements: what HR has written, and how many people have read it. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Megaphone, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import type { HrAnnouncementList, HrAnnouncementRow, HrAnnouncementView } from "@timesheet/shared";
import { AnnouncementDetail } from "../components/announcements/AnnouncementDetail";
import { AnnouncementForm } from "../components/announcements/AnnouncementForm";
import { StateBadge } from "../components/announcements/StateBadge";
import { TagFilter } from "../components/rich/TagFilter";
import { HrPager } from "../components/hiring/HrPager";
import { Load } from "../components/joining/joining-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { PhoneItem, PhoneList } from "../components/phone/kit";
import { usePhoneFrame } from "../lib/phone-look";
import { longDateTime } from "../lib/local-moment";
import { HR_ANNOUNCEMENTS_KEY, hrAnnouncementsApi } from "../services/hr-announcements-api";

export function PeopleAnnouncementsPage() {
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<HrAnnouncementView | "new" | null>(null);
  const tag = params.get("tag") ?? undefined;
  const list = useQuery({ queryKey: [...HR_ANNOUNCEMENTS_KEY, "list", page, tag ?? ""], queryFn: () => hrAnnouncementsApi.list(page, tag), placeholderData: keepPreviousData, retry: false });
  const openId = params.get("id");
  const open = (id: string | null) => setParams({ ...(tag && { tag }), ...(id !== null && { id }) }, { replace: true });
  // The first page again when the filter changes.
  const [was, setWas] = useState(tag);
  if (was !== tag) {
    setWas(tag);
    setPage(1);
  }
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="HR announcements"
        icon={Megaphone}
        description="News for everybody, or for some departments, sites or roles."
        actions={list.data?.can.write && <Button className="min-h-[44px]" onClick={() => setForm("new")}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New announcement</Button>}
      />
      {tag && <TagFilter tag={tag} onClear={() => setParams({}, { replace: true })} />}
      <Load q={list} fallback="The announcements could not be loaded.">
        {(found) => <Rows list={found} tagged={tag !== undefined} page={page} onPage={setPage} onOpen={open} />}
      </Load>
      {openId && form === null && <AnnouncementDetail id={openId} onClose={() => open(null)} onEdit={setForm} />}
      {form !== null && <AnnouncementForm item={form === "new" ? null : form} aiHelp={list.data?.aiHelp ?? false} tagChoices={list.data?.items.flatMap((i) => i.tags)} onClose={() => setForm(null)} onSaved={(a) => { setForm(null); open(a.id); }} />}
    </div>
  );
}

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 p-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)_9rem_8rem]";

function Rows({ list, page, tagged, onPage, onOpen }: Readonly<{ list: HrAnnouncementList; tagged: boolean; page: number; onPage: (page: number) => void; onOpen: (id: string) => void }>) {
  const phone = usePhoneFrame();
  if (list.total === 0 && tagged) return <HrEmptyState title="No announcement has this hashtag" description="Remove the filter to see all of them." />;
  if (list.total === 0) return <HrEmptyState title="No announcements yet" description="Write the first one. It stays a draft until you publish it." />;
  if (phone) {
    return (
      <div className="grid min-w-0 gap-3">
        <PhoneList label="Announcements">
          {list.items.map((row) => <PhoneItem key={row.id} title={row.title} text={<>{`${row.audience.text}. Shown from: ${row.publishAt ? longDateTime(row.publishAt) : "When published"}. Read: ${readLine(row)}`}<span className="mt-1 block"><StateBadge state={row.state} /></span></>} onClick={() => onOpen(row.id)} />)}
        </PhoneList>
        <HrPager page={page} total={list.total} size={list.pageSize} onPage={onPage} />
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-3">
      <div className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
        <div aria-hidden="true" className={`${ROW} !hidden border-b border-border text-xs font-medium text-muted-foreground lg:!grid`}>
          <span>Title</span><span>For</span><span>Shown from</span><span>Read</span><span>Status</span>
        </div>
        <ul className="grid min-w-0 grid-cols-1 divide-y divide-border">
          {list.items.map((row) => <Row key={row.id} row={row} onOpen={onOpen} />)}
        </ul>
      </div>
      <HrPager page={page} total={list.total} size={list.pageSize} onPage={onPage} />
    </div>
  );
}

function readLine({ counts, needsConfirm }: HrAnnouncementRow): string {
  if (!counts) return "Not published yet";
  const read = `${counts.read} of ${counts.people}`;
  return needsConfirm ? `${read}, ${counts.confirmed} confirmed` : read;
}

function Row({ row, onOpen }: Readonly<{ row: HrAnnouncementRow; onOpen: (id: string) => void }>) {
  return (
    <li className={ROW}>
      <button type="button" className="focus-ring min-h-[44px] min-w-0 break-words rounded text-left text-sm font-semibold hover:underline" onClick={() => onOpen(row.id)}>{row.title}</button>
      <p className="min-w-0 break-words text-sm text-muted-foreground"><span className="lg:hidden">For: </span>{row.audience.text}</p>
      <p className="min-w-0 text-sm text-muted-foreground"><span className="lg:hidden">Shown from: </span>{row.publishAt ? longDateTime(row.publishAt) : "When published"}</p>
      <p className="min-w-0 text-sm tabular-nums"><span className="text-muted-foreground lg:hidden">Read: </span>{readLine(row)}</p>
      <div><StateBadge state={row.state} /></div>
    </li>
  );
}
