/**
 * Roles & access in the phone design: one role at a time, what it can and cannot use in plain rows, and the full list of
 * permissions (with its switches) one tap away. The choices, their warnings and the save are the card's own.
 */
import { Check, ListChecks, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { ACCESS_ROLE_LABELS, type AccessCell, type RoleName } from "@timesheet/shared";
import { ACCESS_COLUMN_ROLES, ACCESS_MODULES } from "../../access/access-model";
import { Button } from "../../ui/button";
import { Chips, PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./admin.css";

interface Props {
  role: RoleName;
  onRole: (role: RoleName) => void;
  cellFor: (column: string, key: string) => AccessCell;
  changed: (column: string, key: string) => boolean;
  onDetails: (key: string, column?: string) => void;
  /** What can be done to the whole role. */
  actions: ReactNode;
  all: boolean;
  onAll: (all: boolean) => void;
}

const USABLE = new Set(["on", "always_on", "partly"]);
const word = (role: RoleName) => ACCESS_ROLE_LABELS[role].toLowerCase();
const aRole = (role: RoleName) => (/^[aeiou]/.test(word(role)) ? `An ${word(role)}` : `A ${word(role)}`);

function Modules({ p, usable }: Readonly<{ p: Props; usable: boolean }>) {
  const list = ACCESS_MODULES.filter((m) => USABLE.has(p.cellFor(p.role, m.key).state) === usable);
  if (list.length === 0) return <p className="phone-card text-sm text-muted-foreground">{usable ? "Nothing." : "Nothing is closed to this role."}</p>;
  return (
    <PhoneList>
      {list.map((m) => {
        const cell = p.cellFor(p.role, m.key);
        const notes = [cell.state === "partly" ? "Only some parts" : null, cell.reason ?? null, p.changed(p.role, m.key) ? "Changed, not saved" : null];
        return (
          <PhoneItem key={m.key} icon={usable ? Check : X} tone={usable ? "good" : "bad"} title={m.title} text={notes.filter(Boolean).join(". ") || undefined} onClick={() => p.onDetails(m.key, p.role)} />
        );
      })}
    </PhoneList>
  );
}

export function PhoneAccess(p: Readonly<Props>) {
  const page = useRef<HTMLDivElement>(null);
  // The chosen role can stand past the edge of its row.
  useEffect(() => {
    const chosen = page.current?.querySelector<HTMLElement>('.phone-chips [aria-pressed="true"]');
    const row = chosen?.parentElement;
    if (chosen && row) row.scrollLeft = chosen.offsetLeft - row.offsetLeft - (row.clientWidth - chosen.offsetWidth) / 2;
  }, [p.role]);
  return (
    <div className="pa-page" ref={page}>
      <Chips<RoleName> label="Role" value={p.role} onChange={p.onRole} options={ACCESS_COLUMN_ROLES.map((r) => ({ value: r, label: ACCESS_ROLE_LABELS[r] }))} />
      {p.actions}
      <Button variant="outline" className="pa-wide" aria-expanded={p.all} onClick={() => p.onAll(!p.all)}>
        <ListChecks className="h-4 w-4" aria-hidden="true" />
        {p.all ? "Back to the short view" : "See and change all permissions"}
      </Button>
      {!p.all && (
        <>
          <PhoneSection title={`${aRole(p.role)} can use`}>
            <Modules p={p} usable />
          </PhoneSection>
          <PhoneSection title={`${aRole(p.role)} cannot use`}>
            <Modules p={p} usable={false} />
          </PhoneSection>
        </>
      )}
    </div>
  );
}
