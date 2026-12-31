/**
 * WHAT: the Templates tab of the Email templates screen — ~70 template cards grouped by product
 * area, with live search, area chips, a status filter and a sort.
 * WHY: a flat grid of seventy near-identical cards made every edit a scroll-and-squint hunt. Areas
 * come from `lib/email-template-categories.ts` (derived from the key's prefix, so a new template
 * joins its group without anyone updating a list).
 * HOW: filtering is pure and client-side (the list is small and already loaded); `useDeferredValue`
 * keeps typing smooth while the grid re-renders. `/` focuses the search from anywhere on the page.
 * WHO renders it: `pages/EmailTemplates.tsx`.
 */
import {
  Briefcase,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock,
  CreditCard,
  Folder,
  KeyRound,
  LogOut,
  Mail,
  Minus,
  Newspaper,
  PencilLine,
  ScanFace,
  Search,
  Send,
  Ticket,
  TrendingDown,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
  Workflow,
  X,
  type LucideIcon
} from "lucide-react";
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  EMAIL_TEMPLATE_CATEGORIES,
  SORT_LABEL,
  STATUS_FILTER_LABEL,
  categoryLabel,
  categoryOf,
  countByCategory,
  filterTemplates,
  groupByCategory,
  type EmailTemplateCategoryId,
  type TemplateSort,
  type TemplateStatusFilter
} from "../../lib/email-template-categories";
import { usePhoneFrame } from "../../lib/phone-look";
import { cn } from "../../lib/utils";
import type { EmailTemplateRow, EmailTemplateVolumeRow } from "../../services/api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent } from "../ui/card";
import { EmptyState } from "../ui/empty-state";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";

export const CATEGORY_ICON: Record<EmailTemplateCategoryId, LucideIcon> = {
  account: KeyRound,
  billing: CreditCard,
  timesheets: ClipboardCheck,
  attendance: Clock,
  leave: CalendarDays,
  people: Users,
  hiring: Briefcase,
  joining: UserPlus,
  exits: LogOut,
  pay: Wallet,
  tickets: Ticket,
  face: ScanFace,
  digests: Newspaper,
  operations: Workflow,
  other: Folder
};

interface EmailTemplateBrowserProps {
  templates: EmailTemplateRow[] | undefined;
  loading: boolean;
  volumeByKey: Map<string, EmailTemplateVolumeRow>;
  volumeLoading: boolean;
  onOpen: (row: EmailTemplateRow) => void;
}

export function EmailTemplateBrowser({ templates, loading, volumeByKey, volumeLoading, onOpen }: EmailTemplateBrowserProps) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<EmailTemplateCategoryId | "all">("all");
  const [status, setStatus] = useState<TemplateStatusFilter>("all");
  const [sort, setSort] = useState<TemplateSort>("category");
  const phone = usePhoneFrame();
  // On the phone the areas start folded: a hundred templates in one column is nothing to look through.
  const [collapsed, setCollapsed] = useState<Set<EmailTemplateCategoryId>>(() => new Set(phone ? EMAIL_TEMPLATE_CATEGORIES.map((c) => c.id) : []));
  const searchRef = useRef<HTMLInputElement>(null);
  const deferredSearch = useDeferredValue(search);

  // "/" jumps to the search box, the same shortcut most list screens on the web use. Ignored while
  // the user is typing somewhere else, so it never eats a slash in a form field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      // Never reach behind an open dialog (the template editor) for a box the user cannot see.
      if (target?.closest('[role="dialog"]') || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const rows = useMemo(() => templates ?? [], [templates]);
  const volumeOf = useMemo(() => (key: string) => volumeByKey.get(key), [volumeByKey]);
  const filtered = useMemo(
    () => filterTemplates(rows, { search: deferredSearch, category, status, sort }, volumeOf),
    [rows, deferredSearch, category, status, sort, volumeOf]
  );
  const chipCounts = useMemo(() => countByCategory(rows, { search: deferredSearch, status }, volumeOf), [rows, deferredSearch, status, volumeOf]);
  const chipTotal = Array.from(chipCounts.values()).reduce((sum, n) => sum + n, 0);
  const grouped = sort === "category";
  const sections = useMemo(() => (grouped ? groupByCategory(filtered) : []), [grouped, filtered]);
  const isFiltered = search.trim() !== "" || category !== "all" || status !== "all";
  // A search must never hide its own hits inside a collapsed group.
  const isCollapsed = (id: EmailTemplateCategoryId) => !deferredSearch.trim() && collapsed.has(id);
  const allCollapsed = sections.length > 0 && sections.every((s) => collapsed.has(s.category.id));

  let view: "loading" | "empty" | "grouped" | "flat" = grouped ? "grouped" : "flat";
  if (loading) view = "loading";
  else if (filtered.length === 0) view = "empty";

  const resetFilters = () => {
    setSearch("");
    setCategory("all");
    setStatus("all");
  };
  const toggleSection = (id: EmailTemplateCategoryId) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const card = (row: EmailTemplateRow) => (
    <TemplateCard
      key={row.key}
      row={row}
      needle={deferredSearch}
      volume={volumeByKey.get(row.key)}
      volumeLoading={volumeLoading}
      onOpen={() => onOpen(row)}
    />
  );

  return (
    <div className="grid min-w-0 gap-4">
      <Card>
        <CardContent className="grid gap-3 p-3 sm:p-4">
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                ref={searchRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && search) {
                    e.preventDefault();
                    setSearch("");
                  }
                }}
                placeholder="Search by name, description, variable or area…"
                aria-label="Search email templates"
                className="h-10 pr-16 pl-9"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    searchRef.current?.focus();
                  }}
                  className="absolute top-1/2 right-2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Clear search"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 rounded border border-border bg-muted px-1.5 text-[10px] font-medium text-muted-foreground sm:block">
                  /
                </kbd>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 md:flex">
              <Select value={status} onValueChange={(v) => setStatus(v as TemplateStatusFilter)}>
                <SelectTrigger className="h-10 w-full md:w-[160px]" aria-label="Filter by status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(STATUS_FILTER_LABEL) as TemplateStatusFilter[]).map((value) => (
                    <SelectItem key={value} value={value}>{STATUS_FILTER_LABEL[value]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={sort} onValueChange={(v) => setSort(v as TemplateSort)}>
                <SelectTrigger className="h-10 w-full md:w-[160px]" aria-label="Sort templates"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(SORT_LABEL) as TemplateSort[]).map((value) => (
                    <SelectItem key={value} value={value}>{SORT_LABEL[value]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* One row that scrolls sideways on a phone rather than a wall of wrapped chips; wraps
              normally once there is room. */}
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 md:flex-wrap md:overflow-visible md:pb-0" role="group" aria-label="Filter by area">
            <CategoryChip label="All" count={chipTotal} active={category === "all"} onClick={() => setCategory("all")} />
            {EMAIL_TEMPLATE_CATEGORIES.map((c) => {
              const count = chipCounts.get(c.id) ?? 0;
              if (c.id === "other" && count === 0 && category !== "other") return null;
              return (
                <CategoryChip
                  key={c.id}
                  label={c.label}
                  icon={CATEGORY_ICON[c.id]}
                  count={count}
                  active={category === c.id}
                  onClick={() => setCategory(category === c.id ? "all" : c.id)}
                />
              );
            })}
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <p aria-live="polite">
          {loading ? "Loading templates…" : `Showing ${filtered.length} of ${rows.length} templates`}
          {category !== "all" && <> in <span className="font-medium text-foreground">{categoryLabel(category)}</span></>}
        </p>
        <div className="flex items-center gap-1">
          {isFiltered && (
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              <X className="h-3.5 w-3.5" />Clear filters
            </Button>
          )}
          {grouped && sections.length > 1 && !deferredSearch.trim() && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(sections.map((s) => s.category.id)))}
            >
              {allCollapsed ? "Expand all" : "Collapse all"}
            </Button>
          )}
        </div>
      </div>

      {view === "loading" && (
        <div className={GRID}>
          {Array.from({ length: 6 }).map((_, i) => (
            <Card key={`s-${i}`}>
              <CardContent className="grid gap-2 pt-6">
                <Skeleton className="h-8 w-8 rounded-md" />
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {view === "empty" && (
        <EmptyState
          icon={Mail}
          title="No template matches"
          description="Try a shorter search, another area, or a different status."
          action={<Button variant="outline" size="sm" onClick={resetFilters}>Clear search and filters</Button>}
        />
      )}
      {view === "grouped" && (
        <div data-tour="templates-list" className="grid gap-5">
          {sections.map(({ category: section, rows: sectionRows }) => {
            const Icon = CATEGORY_ICON[section.id];
            const open = !isCollapsed(section.id);
            const panelId = `email-template-group-${section.id}`;
            const customized = sectionRows.filter((r) => r.hasOverride).length;
            return (
              <section key={section.id} className="grid gap-2.5" aria-label={section.label}>
                <button
                  type="button"
                  onClick={() => toggleSection(section.id)}
                  aria-expanded={open}
                  aria-controls={panelId}
                  className="flex min-w-0 items-center gap-3 rounded-lg px-1 py-1 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-semibold tracking-tight">{section.label}</span>
                      <Badge variant="muted" className="tabular-nums">{sectionRows.length}</Badge>
                      {customized > 0 && <span className="text-[11px] text-muted-foreground">{customized} customized</span>}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{section.description}</span>
                  </span>
                  <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")} aria-hidden />
                </button>
                {open && (
                  <div id={panelId} className={GRID}>
                    {sectionRows.map(card)}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      {view === "flat" && (
        <div data-tour="templates-list" className={GRID}>
          {filtered.map(card)}
        </div>
      )}
    </div>
  );
}

/** Columns fit the space, not a breakpoint table: one on a phone, up to four on a wide monitor. */
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,17.5rem),1fr))] gap-3";

function CategoryChip({
  label,
  icon: Icon,
  count,
  active,
  onClick
}: {
  label: string;
  icon?: LucideIcon;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      disabled={count === 0 && !active}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:border-primary/40 hover:bg-muted"
      )}
    >
      {Icon && <Icon className="h-3.5 w-3.5" aria-hidden />}
      {label}
      <span className={cn("tabular-nums", active ? "opacity-90" : "text-muted-foreground")}>{count}</span>
    </button>
  );
}

function TemplateCard({
  row,
  needle,
  volume,
  volumeLoading,
  onOpen
}: {
  row: EmailTemplateRow;
  needle: string;
  volume?: EmailTemplateVolumeRow;
  volumeLoading: boolean;
  onOpen: () => void;
}) {
  const id = categoryOf(row.key);
  const Icon = CATEGORY_ICON[id];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2.5 rounded-lg border border-border bg-card p-3.5 text-left shadow-xs transition hover:border-primary/40 hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <div className="flex items-start gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary" title={categoryLabel(id)}>
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="truncate font-semibold tracking-tight" title={row.key}><Highlight text={row.key} needle={needle} /></p>
            {!row.enabled && <Badge variant="warning" className="shrink-0">Disabled</Badge>}
          </div>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground"><Highlight text={row.description} needle={needle} /></p>
        </div>
        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {row.hasOverride ? (
          <Badge variant="info" className="gap-1"><PencilLine className="h-3 w-3" />Customized</Badge>
        ) : (
          <Badge variant="muted">Defaults</Badge>
        )}
        <SendVolumeBadge volume={volume} loading={volumeLoading} />
      </div>
      {row.variables.length > 0 && (
        <p className="truncate text-[11px] text-muted-foreground" title={row.variables.map((v) => `{{${v}}}`).join(" · ")}>
          {row.variables.map((v) => `{{${v}}}`).join(" · ")}
        </p>
      )}
    </button>
  );
}

/** Marks each search word where it appears. Words are regex-escaped — the search box is free text. */
function Highlight({ text, needle }: { text: string; needle: string }): ReactNode {
  const words = needle.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return text;
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  const parts = text.split(pattern);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-sm bg-warning/30 text-inherit">{part}</mark>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    )
  );
}

/**
 * Send count + today-vs-yesterday direction, on the template card itself.
 *
 * Deliberately shows the absolute delta, not a percent: yesterday is zero for most templates on
 * most days, and "+100%" off a base of one send is noise dressed up as a signal.
 */
function SendVolumeBadge({ volume, loading }: { volume?: EmailTemplateVolumeRow; loading: boolean }) {
  if (loading) return <Skeleton className="h-5 w-20 rounded-full" />;
  if (!volume) return null;

  const delta = volume.today - volume.yesterday;
  const Icon = delta > 0 ? TrendingUp : delta < 0 ? TrendingDown : Minus;
  const sharedNote = volume.shared
    ? ` Shared with ${volume.sharedWith.join(", ")}: EmailLog records the notification category (${volume.sources.join(", ")}), which covers both templates, so this total counts them together.`
    : "";

  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={`${volume.total} logged send(s) — ${volume.sent} delivered, ${volume.failed} failed, ${volume.test} test. Today ${volume.today} vs yesterday ${volume.yesterday}.${sharedNote}`}
    >
      <Badge variant="muted" className="gap-1">
        <Send className="h-3 w-3" />
        {volume.total.toLocaleString()} sent
      </Badge>
      {volume.failed > 0 && <Badge variant="destructive">{volume.failed.toLocaleString()} failed</Badge>}
      <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-muted-foreground">
        <Icon className="h-3 w-3 shrink-0" />
        <span className={delta === 0 ? undefined : "text-foreground"}>{delta > 0 ? `+${delta}` : delta}</span>
      </span>
      {volume.shared && <Badge variant="warning">shared</Badge>}
    </span>
  );
}
