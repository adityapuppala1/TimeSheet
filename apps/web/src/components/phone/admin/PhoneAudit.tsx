/** The audit log in the phone design: a list by day, the filters in a sheet, and one entry with what the desktop's row shows. */
import { History, Search, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import type { AuditEntry } from "../../../services/api";
import { pressedOn } from "../../../lib/audit-from";
import { QueryError } from "../../QueryState";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { Skeleton } from "../../ui/skeleton";
import { PhoneItem, PhoneList, PhoneSection } from "../kit";
import { AdminSheet } from "./AdminSheet";

const STEP = 30;
/** As many as the page asks the server for. */
const LIMIT = 200;

export function usePhoneAuditUi() {
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(STEP);
  const [open, setOpen] = useState<string | null>(null);
  const [filtering, setFiltering] = useState(false);
  return { search, setSearch, shown, setShown, open, setOpen, filtering, setFiltering };
}

interface Props {
  ui: ReturnType<typeof usePhoneAuditUi>;
  rows: AuditEntry[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  action: string;
  entity: string;
  actions: string[];
  entities: string[];
  onAction: (value: string) => void;
  onEntity: (value: string) => void;
}

const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const actorOf = (row: AuditEntry) => row.actor?.name ?? "System";

function byDay(rows: AuditEntry[]): [string, AuditEntry[]][] {
  const days = new Map<string, AuditEntry[]>();
  for (const row of rows) days.set(dayOf(row.createdAt), [...(days.get(dayOf(row.createdAt)) ?? []), row]);
  return [...days];
}

function matching(rows: AuditEntry[], search: string): AuditEntry[] {
  const term = search.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter((r) => [actorOf(r), r.actor?.email, r.action, r.entity, r.entityId].join(" ").toLowerCase().includes(term));
}

function Days({ p }: Readonly<{ p: Props }>) {
  if (p.failed) return <QueryError what="the audit log" onRetry={p.onRetry} />;
  if (p.loading) return <div className="grid gap-2" aria-busy="true" aria-label="Loading the audit log">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>;
  const found = matching(p.rows, p.ui.search);
  if (found.length === 0) return <p className="phone-card text-sm text-muted-foreground">No audit entries match the filters.</p>;
  return (
    <>
      {byDay(found.slice(0, p.ui.shown)).map(([day, rows]) => (
        <PhoneSection key={day} title={day}>
          <PhoneList>
            {rows.map((r) => <PhoneItem key={r.id} icon={History} tone="plain" title={r.action} text={`${timeOf(r.createdAt)}, ${actorOf(r)}, ${r.entity}`} onClick={() => p.ui.setOpen(r.id)} />)}
          </PhoneList>
        </PhoneSection>
      ))}
      {found.length > p.ui.shown && <Button variant="outline" className="pa-wide" onClick={() => p.ui.setShown(p.ui.shown + STEP)}>{`Show more, ${found.length - p.ui.shown} left`}</Button>}
      {p.rows.length >= LIMIT && <p className="text-sm text-muted-foreground">{`These are the latest ${LIMIT}. Filter to reach older entries of one kind.`}</p>}
    </>
  );
}

function Entry({ row }: Readonly<{ row: AuditEntry }>) {
  const pressed = [pressedOn(row.actorLabel)].filter((where) => where !== null);
  const facts: [string, string][] = [
    ["When", new Date(row.createdAt).toLocaleString()],
    ["Who", actorOf(row)],
    ["Email", row.actor?.email ?? "None"],
    ...pressed.map((where): [string, string] => ["Pressed on", where]),
    ["Entity", row.entity],
    ["Entity ID", row.entityId ?? "None"]
  ];
  return (
    <dl className="pa-facts">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Filter({ id, label, value, any, options, onChange }: Readonly<{ id: string; label: string; value: string; any: string; options: string[]; onChange: (v: string) => void }>) {
  return (
    <div className="pa-field">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{any}</SelectItem>
          {options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export function PhoneAudit(p: Readonly<Props>) {
  const row = p.rows.find((r) => r.id === p.ui.open) ?? null;
  const set = [p.action, p.entity].filter((v) => v !== "all").length;
  return (
    <div className="pa-page">
      <div className="pa-search">
        <Search aria-hidden="true" />
        <Input type="search" aria-label="Search actor, entity, entity ID" placeholder="Person, entity or ID" value={p.ui.search} onChange={(e) => p.ui.setSearch(e.target.value)} />
      </div>
      <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => p.ui.setFiltering(true)}>
        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
        {set ? `Filters, ${set} on` : "Filters"}
      </Button>
      <Days p={p} />
      <AdminSheet open={Boolean(row)} onClose={() => p.ui.setOpen(null)} title={row?.action}>
        {row && <Entry row={row} />}
      </AdminSheet>
      <AdminSheet open={p.ui.filtering} onClose={() => p.ui.setFiltering(false)} title="Filters">
        <Filter id="pa-action" label="Action" any="All actions" value={p.action} options={p.actions} onChange={p.onAction} />
        <Filter id="pa-entity" label="Entity" any="All entities" value={p.entity} options={p.entities} onChange={p.onEntity} />
        <div className="pa-acts">
          <Button variant="outline" disabled={set === 0} onClick={() => { p.onAction("all"); p.onEntity("all"); }}>Reset</Button>
          <Button onClick={() => p.ui.setFiltering(false)}>Show entries</Button>
        </div>
      </AdminSheet>
    </div>
  );
}
