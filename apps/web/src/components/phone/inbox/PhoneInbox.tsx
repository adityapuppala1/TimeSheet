/**
 * The inbox on a phone: the list by day, a message on the whole screen (beside the list from 640px), and the day's brief folded.
 * What is asked for and what is changed stays in pages/Inbox.tsx.
 */
import { ArrowRight, BellOff, Check, CheckCheck, CircleAlert, Inbox as InboxIcon, Loader2, Sparkles, Undo2 } from "lucide-react";
import { Link } from "react-router";
import type { DailyBrief, InboxEntry, InboxFilterValue } from "../../../services/api";
import { useMediaQuery } from "../../../lib/use-media-query";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Skeleton } from "../../ui/skeleton";
import { Chips, Note, PhoneHead, PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import { byDay, markOf } from "./group";
import { categoryLabel, EMPTY_COPY, relative, SNOOZES, when } from "./words";
import "./inbox.css";

type Patch = { handled?: boolean; read?: boolean; snoozeUntil?: string | null };

export interface PhoneInboxProps {
  filters: { value: InboxFilterValue; label: string; count?: number }[];
  filter: InboxFilterValue;
  onFilter: (filter: InboxFilterValue) => void;
  unread: number;
  unhandled: number;
  onHandleAll: () => void;
  clearing: boolean;
  brief?: DailyBrief;
  briefLoading: boolean;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  shown: InboxEntry[];
  left: number;
  onMore: () => void;
  selected: InboxEntry | null;
  /** The message opened on a phone; null when the list is on the screen. */
  opened: InboxEntry | null;
  busy: boolean;
  onOpen: (item: InboxEntry) => void;
  onClose: () => void;
  onChange: (item: InboxEntry, patch: Patch) => void;
}

const isSnoozed = (item: InboxEntry) => Boolean(item.snoozedUntil && new Date(item.snoozedUntil) > new Date());

export default function PhoneInbox(p: Readonly<PhoneInboxProps>) {
  const wide = useMediaQuery("(min-width: 640px)");
  const list = (
    <div className="min-w-0">
      {byDay(p.shown).map((group) => (
        <PhoneSection key={group.label} title={group.label}>
          <ul className="phone-list">
            {group.items.map((item) => {
              const mark = markOf(item.category);
              const Icon = mark.icon;
              return (
                <li key={item.id} id={`inbox-row-${item.id}`} data-inbox-row className="pi-row" data-selected={wide && p.selected?.id === item.id ? "" : undefined} data-done={item.handledAt ? "" : undefined}>
                  <button type="button" className="phone-item focus-ring" aria-current={wide && p.selected?.id === item.id ? "true" : undefined} onClick={() => p.onOpen(item)}>
                    <span className="phone-tile" data-tone={mark.tone}><Icon aria-hidden="true" /></span>
                    <span className="pi-body min-w-0 flex-1">
                      <span className="phone-item-title">
                        {!item.readAt && <><span className="pi-unread" aria-hidden="true" /><span className="sr-only">New. </span></>}
                        {item.title}
                      </span>
                      <span className="phone-item-text">{item.body}</span>
                      <span className="phone-item-text">
                        {[categoryLabel(item.category), relative(item.createdAt), item.repeats > 1 ? `×${item.repeats}` : null, isSnoozed(item) ? `until ${when(item.snoozedUntil!)}` : null].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="pi-do focus-ring"
                    disabled={p.busy}
                    aria-label={`${item.handledAt ? "Reopen" : "Done"}: ${item.title}`}
                    onClick={() => p.onChange(item, { handled: !item.handledAt })}
                  >
                    {item.handledAt ? <Undo2 aria-hidden="true" /> : <Check aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </PhoneSection>
      ))}
      {p.left > 0 && (
        <Button type="button" variant="outline" className="mt-4 min-h-12 w-full" onClick={p.onMore}>
          Show more ({p.left} left)
        </Button>
      )}
    </div>
  );

  return (
    <div className="pi-page">
      <PhoneHead
        title="Inbox"
        text={p.unread ? `${p.unread} new` : "Nothing new"}
        end={
          p.unhandled > 0 ? (
            <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={p.clearing} onClick={p.onHandleAll}>
              {p.clearing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCheck className="h-4 w-4" aria-hidden="true" />}
              Mark all done
            </Button>
          ) : undefined
        }
      />
      <div data-tour="inbox-brief">
        <Brief data={p.brief} loading={p.briefLoading} />
      </div>
      <div className="mt-3">
        <Chips label="Inbox filters" value={p.filter} onChange={p.onFilter} options={p.filters} />
      </div>

      {p.failed && (
        <div className="mt-3">
          <Note tone="bad" icon={CircleAlert} action={<button type="button" onClick={p.onRetry}>Retry</button>}>Your inbox could not be loaded.</Note>
        </div>
      )}
      {p.loading && (
        <div className="mt-4 grid gap-2" aria-busy="true" aria-label="Loading your inbox">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      )}
      {!p.loading && !p.failed && p.shown.length === 0 && (
        <div className="phone-card mt-4 grid justify-items-center gap-2 text-center">
          <InboxIcon aria-hidden="true" className="size-6 text-primary" />
          <p className="font-semibold">{EMPTY_COPY[p.filter].title}</p>
          <p className="text-sm text-muted-foreground">{EMPTY_COPY[p.filter].body}</p>
        </div>
      )}

      {p.shown.length > 0 && (
        <div className={wide ? "pi-split" : undefined}>
          {list}
          {wide && p.selected && (
            <section className="phone-card pi-message" aria-label="Message">
              <h2 className="text-base font-bold">{p.selected.title}</h2>
              <Message item={p.selected} busy={p.busy} onChange={p.onChange} />
            </section>
          )}
        </div>
      )}

      <Dialog open={!wide && Boolean(p.opened)} onOpenChange={(open) => !open && p.onClose()}>
        {p.opened && (
          <DialogContent className="pi-sheet" data-phone-sheet="search">
            <div className="pi-message">
              <DialogHeader className="text-left">
                <DialogTitle className="leading-snug">{p.opened.title}</DialogTitle>
                <DialogDescription>{categoryLabel(p.opened.category)}, {when(p.opened.createdAt)}</DialogDescription>
              </DialogHeader>
              <Message item={p.opened} busy={p.busy} onChange={p.onChange} headed />
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function Message({ item, busy, onChange, headed }: Readonly<{ item: InboxEntry; busy: boolean; onChange: PhoneInboxProps["onChange"]; /** The kind and time already stand above it. */ headed?: boolean }>) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {!headed && <span>{categoryLabel(item.category)}, {when(item.createdAt)}</span>}
        {item.handledAt && <Pill tone="good" icon={Check}>Done</Pill>}
        {isSnoozed(item) && <Pill>Snoozed until {when(item.snoozedUntil!)}</Pill>}
      </div>
      <p className="whitespace-pre-line">{item.body}</p>
      {item.bodies.length > 1 && (
        <details>
          <summary>{item.repeats} notices in this entry, {item.bodies.length} different messages</summary>
          <ul className="grid gap-2">
            {item.bodies.slice(1).map((body) => (
              <li key={body} className="whitespace-pre-line border-l-2 border-border pl-2 text-sm text-muted-foreground">{body}</li>
            ))}
          </ul>
        </details>
      )}
      <div className="pi-acts">
        {item.link && (
          <Button asChild>
            <Link to={item.link}>Open it<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
          </Button>
        )}
        <Button type="button" variant="outline" disabled={busy} onClick={() => onChange(item, { handled: !item.handledAt })}>
          {item.handledAt ? <Undo2 className="h-4 w-4" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
          {item.handledAt ? "Reopen" : "Done"}
        </Button>
        {isSnoozed(item) && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => onChange(item, { snoozeUntil: null })}>
            <BellOff className="h-4 w-4" aria-hidden="true" />Un-snooze
          </Button>
        )}
      </div>
      {!isSnoozed(item) && (
        <div role="group" aria-label="Snooze">
          <p className="mb-2 text-sm font-semibold">Snooze until</p>
          <div className="pi-acts">
            {SNOOZES.map((s) => (
              <Button key={s.label} type="button" variant="outline" disabled={busy} onClick={() => onChange(item, { snoozeUntil: s.at().toISOString() })}>
                {s.label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function Brief({ data, loading }: Readonly<{ data?: DailyBrief; loading: boolean }>) {
  if (loading) return <Skeleton className="h-14" />;
  if (!data) return null;
  const need = data.sections.filter((s) => s.tone === "attention").length;
  return (
    <details className="pi-brief">
      <summary className="focus-ring">
        <Sparkles aria-hidden="true" />
        <span>Today's brief: {data.allClear ? "nothing is waiting on you" : `${need} to look at`}</span>
      </summary>
      <PhoneList label="Today's brief">
        {[...data.sections].sort((a, b) => Number(b.tone === "attention") - Number(a.tone === "attention")).map((s) => (
          <PhoneItem key={s.key} title={s.label} text={s.detail ?? undefined} end={<Pill tone={s.tone === "attention" ? "warn" : "plain"}>{s.count}</Pill>} to={s.link ?? undefined} />
        ))}
      </PhoneList>
      <p className="pt-2">Counted from the pages behind each line. Nothing here is generated.</p>
    </details>
  );
}
