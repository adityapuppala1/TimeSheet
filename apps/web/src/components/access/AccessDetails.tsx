/**
 * WHAT: what one module does, what it is connected to, and which pages and emails it covers, for the chosen column.
 * The connected modules are buttons, so a chain of "needs" can be followed without losing the place.
 */
import { ArrowRight } from "lucide-react";
import { accessChildren, accessEntry, accessTitle, dependents, type AccessCell, type AccessEntry } from "@timesheet/shared";
import { useMediaQuery } from "../../lib/use-media-query";
import { cn } from "../../lib/utils";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { StateChip, STATE_LOOK } from "./AccessCellView";
import type { MatrixColumn } from "./AccessMatrix";

export interface AccessDetailsProps {
  /** null = closed. */
  entryKey: string | null;
  column: string;
  columns: readonly MatrixColumn[];
  onColumn: (column: string) => void;
  cellFor: (column: string, key: string) => AccessCell;
  onOpen: (key: string) => void;
  onClose: () => void;
  /** A page address in words, when the app knows it. */
  pageName: (page: string) => string;
}

const emailName = (key: string) => {
  const words = key.replace(/^hr\./, "HR ").replace(/[._]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const unique = <T,>(values: readonly T[]) => [...new Set(values)];

function Linked({ items, props, empty }: Readonly<{ items: Array<{ key: string; note?: string }>; props: AccessDetailsProps; empty?: string }>) {
  if (items.length === 0) return empty ? <p className="text-sm text-muted-foreground">{empty}</p> : null;
  return (
    <ul className="grid gap-1">
      {items.map((item) => {
        const state = props.cellFor(props.column, item.key).state;
        return (
          <li key={`${item.key}-${item.note ?? ""}`}>
            <button type="button" onClick={() => props.onOpen(item.key)} className="focus-ring flex min-h-[44px] w-full min-w-0 items-center gap-2 rounded-md border border-border px-2 py-1 text-left hover:bg-muted">
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-medium">{accessTitle(item.key)}</span>
                {item.note && <span className="block text-xs text-muted-foreground">{item.note}</span>}
              </span>
              <StateChip state={state} />
              <span className="sr-only">{STATE_LOOK[state].long}</span>
              <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Section({ title, children }: Readonly<{ title: string; children: React.ReactNode }>) {
  return (
    <section className="grid min-w-0 gap-1.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Body({ entry, props }: Readonly<{ entry: AccessEntry; props: AccessDetailsProps }>) {
  const children = accessChildren(entry.key);
  const family = [entry, ...children];
  const cell = props.cellFor(props.column, entry.key);
  // A module's parts lean on each other; only what is outside the module says anything here.
  const own = new Set(family.map((e) => e.key));
  const needs = unique(family.flatMap((e) => e.needs))
    .filter((key) => !own.has(key))
    .map((key) => ({ key }));
  const works = family
    .flatMap((e) => e.worksWith)
    .filter((w) => !own.has(w.key))
    .map((w) => ({ key: w.key, note: `Without it: ${w.loses}` }));
  const { needsIt, worksWithIt } = dependents(entry.key);
  const pages = unique(family.flatMap((e) => e.pages));
  const emails = unique(family.flatMap((e) => e.emails));
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="access-details-column">Shown for</Label>
        <Select value={props.column} onValueChange={props.onColumn}>
          <SelectTrigger id="access-details-column" className="min-h-[44px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {props.columns.map((c) => (
              <SelectItem key={c.key} value={c.key}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className={cn("flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-2")}>
          <StateChip state={cell.state} />
          <p className="min-w-0 text-sm">{cell.reason ?? STATE_LOOK[cell.state].long}</p>
        </div>
      </div>
      <Section title="Needs">
        <Linked items={needs} props={props} empty="Nothing else: it works on its own." />
      </Section>
      {needsIt.length > 0 && (
        <Section title="Stops without it">
          <Linked items={needsIt.map((key) => ({ key }))} props={props} />
        </Section>
      )}
      {works.length > 0 && (
        <Section title="Works with">
          <Linked items={works} props={props} />
        </Section>
      )}
      {worksWithIt.length > 0 && (
        <Section title="Others lose something without it">
          <Linked items={worksWithIt.map((w) => ({ key: w.key, note: w.loses }))} props={props} />
        </Section>
      )}
      {children.length > 0 && (
        <Section title="Its parts">
          <Linked items={children.map((c) => ({ key: c.key, note: c.summary }))} props={props} />
        </Section>
      )}
      <Section title="Pages it covers">
        {pages.length === 0 && <p className="text-sm text-muted-foreground">No page of its own: it shows inside other pages.</p>}
        <ul className="grid gap-0.5 text-sm">
          {unique(pages.map(props.pageName)).map((name) => (
            <li key={name} className="break-words">
              {name}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Emails it covers">
        {emails.length === 0 && <p className="text-sm text-muted-foreground">No emails.</p>}
        <ul className="grid gap-0.5 text-sm">
          {emails.map((key) => (
            <li key={key} className="break-words">
              {emailName(key)}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

export function AccessDetails(props: Readonly<AccessDetailsProps>) {
  const phone = useMediaQuery("(max-width: 639px)");
  const entry = props.entryKey ? accessEntry(props.entryKey) : undefined;
  return (
    <Sheet open={Boolean(entry)} onOpenChange={(open) => !open && props.onClose()}>
      <SheetContent side={phone ? "bottom" : "right"} className={cn("overflow-y-auto", phone ? "max-h-[85dvh] rounded-t-2xl" : "w-full max-w-md")}>
        {entry && (
          <>
            <SheetHeader className="mb-4 text-left">
              <SheetTitle>{accessTitle(entry.key)}</SheetTitle>
              <SheetDescription>{entry.summary}</SheetDescription>
            </SheetHeader>
            <Body entry={entry} props={props} />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
