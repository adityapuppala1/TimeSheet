/** Email channels in the phone design: the matrix as folding lists. The switch is the category, the roles stand in a sheet. */
import { ChevronRight, Loader2, Users } from "lucide-react";
import type { RoleName } from "@timesheet/shared";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Switch } from "../../ui/switch";
import "./settings.css";

export interface MailRow {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  saving: boolean;
  /** One for each role: whether it receives this email. */
  receives: boolean[];
}
export interface MailRole {
  role: RoleName;
  label: string;
  /** Receives every category. */
  all: boolean;
}
export interface MailGroup {
  name: string;
  open: boolean;
  muted: number;
  rows: MailRow[];
}

interface Props {
  groups: MailGroup[];
  roles: MailRole[];
  readOnly: boolean;
  onFold: (name: string) => void;
  onSwitch: (key: string, on: boolean) => void;
  onCell: (key: string, role: RoleName, receives: boolean) => void;
  onColumn: (role: RoleName, receives: boolean) => void;
  /** The email whose sheet is open, and whether the roles' sheet is. */
  picked: string | null;
  onPick: (key: string | null) => void;
  columns: boolean;
  onColumns: (open: boolean) => void;
}

const counts = (group: MailGroup) => `${group.rows.length} emails` + (group.muted ? `, ${group.muted} muted` : "");

function who(row: MailRow, roles: MailRole[]): string {
  const on = roles.filter((_, i) => row.receives[i]);
  if (on.length === roles.length) return "All roles";
  if (on.length === 0) return "No role receives it";
  return on.length <= 2 ? on.map((r) => r.label).join(", ") : `${on.length} of ${roles.length} roles`;
}

function Row({ row, roles, readOnly, onSwitch, onWho }: Readonly<{ row: MailRow; roles: MailRole[]; readOnly: boolean; onSwitch: Props["onSwitch"]; onWho: () => void }>) {
  return (
    <li className="phone-mail-row">
      <div className="min-w-0 flex-1">
        <span className="phone-item-title">{row.label}</span>
        <button type="button" className="phone-mail-who focus-ring" aria-haspopup="dialog" aria-label={`${row.label}: ${who(row, roles)}. About it and who receives it`} onClick={onWho}>
          <Users aria-hidden="true" className="size-4 shrink-0" />{who(row, roles)}
        </button>
      </div>
      {row.saving && <Loader2 aria-hidden="true" className="mt-1.5 size-4 animate-spin text-muted-foreground" />}
      <Switch checked={row.enabled} disabled={readOnly} onCheckedChange={(on) => onSwitch(row.key, on)} aria-label={`${row.label}: email on or off for everyone`} />
    </li>
  );
}

function RoleLine({ label, control }: Readonly<{ label: string; control: React.ReactNode }>) {
  return <label className="phone-mail-role">{label}{control}</label>;
}

export function PhoneEmailChannels({ groups, roles, readOnly, onFold, onSwitch, onCell, onColumn, picked, onPick: setPicked, columns, onColumns: setColumns }: Readonly<Props>) {
  const row = groups.flatMap((g) => g.rows).find((r) => r.key === picked);
  return (
    <div className="phone-mail">
      <Button type="button" variant="outline" onClick={() => setColumns(true)}>
        <Users className="h-4 w-4" aria-hidden="true" />A role, for every email
      </Button>
      {groups.map((group) => (
        <section key={group.name} className="grid gap-2">
          <h3>
            <button type="button" className="phone-mail-group focus-ring" aria-expanded={group.open} onClick={() => onFold(group.name)}>
              <ChevronRight aria-hidden="true" />
              <span>{group.name}</span>
              <span>{counts(group)}</span>
            </button>
          </h3>
          {group.open && (
            <ul className="phone-list">
              {group.rows.map((r) => <Row key={r.key} row={r} roles={roles} readOnly={readOnly} onSwitch={onSwitch} onWho={() => setPicked(r.key)} />)}
            </ul>
          )}
        </section>
      ))}

      <Dialog open={!!row} onOpenChange={(open) => !open && setPicked(null)}>
        {row && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{row.label}</DialogTitle>
              <DialogDescription>{row.description}</DialogDescription>
            </DialogHeader>
            {!row.enabled && <p className="text-sm text-muted-foreground">This email is off for everyone. Switch it on to choose who receives it.</p>}
            <div>
              {roles.map((r, i) => (
                <RoleLine key={r.role} label={r.label} control={<Checkbox checked={row.receives[i]} disabled={readOnly || !row.enabled} onCheckedChange={(on) => onCell(row.key, r.role, on === true)} />} />
              ))}
            </div>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={columns} onOpenChange={setColumns}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>A role, for every email</DialogTitle>
            <DialogDescription>On: the role receives every category. Off: it receives none of them.</DialogDescription>
          </DialogHeader>
          <div>
            {roles.map((r) => (
              <RoleLine key={r.role} label={r.label} control={<Switch checked={r.all} disabled={readOnly} onCheckedChange={(on) => onColumn(r.role, on)} />} />
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
