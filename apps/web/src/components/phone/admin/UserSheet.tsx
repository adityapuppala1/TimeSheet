/** One person: what the account is, and everything that can be done to it, the dangerous things last. */
import { Check, KeyRound, LogOut, Mail, Network, RotateCcw, ScanFace, ShieldCheck, Tag, Trash2, UserCog, X } from "lucide-react";
import type { rowActionLocks } from "../../../utils/user-admin";
import { fileUrl, type UserRow } from "../../../services/api";
import { initialsFor } from "../../AccountMenu";
import { Avatar, AvatarFallback, AvatarImage } from "../../ui/avatar";
import { AccountTypeBadge } from "../../users/AccountType";
import { accountTypeLabels } from "@timesheet/shared";
import { Note, PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import { AdminSheet } from "./AdminSheet";
import { roleWord, STATUS_WORD } from "./user-words";

export interface UserActions {
  edit: (user: UserRow) => void;
  resendWelcome: (user: UserRow) => void;
  resending: (id: string) => boolean;
  toggleStatus: (user: UserRow) => void;
  resetPassword: (user: UserRow) => void;
  signOut: (user: UserRow) => void;
  remove: (user: UserRow) => void;
}

type Locks = ReturnType<typeof rowActionLocks>;

interface Props {
  user: UserRow | null;
  locks: Locks | null;
  times: { seen: string; first: string; last: string } | null;
  actions: UserActions;
  onClose: () => void;
}

function Facts({ user, times }: Readonly<{ user: UserRow; times: NonNullable<Props["times"]> }>) {
  const facts: [string, string][] = [
    ["Job title", user.designation ?? "Not set"],
    ["Department", user.department ?? "Not set"],
    ["Reports to", user.manager?.name ?? "No manager"],
    ["Presence", times.seen],
    ["First sign in", times.first],
    ["Last sign in", times.last]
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

function Body({ user, locks, times, actions, onClose }: Readonly<{ user: UserRow; locks: Locks; times: NonNullable<Props["times"]>; actions: UserActions; onClose: () => void }>) {
  const then = (act: (user: UserRow) => void) => () => {
    onClose();
    act(user);
  };
  const photo = fileUrl(user.avatarUrl);
  const active = user.status === "ACTIVE";
  const others = user.heldRoles.filter((r) => r !== user.role.name);
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Avatar className="pa-face">
          {photo ? <AvatarImage src={photo} alt="" /> : null}
          <AvatarFallback>{initialsFor(user.name)}</AvatarFallback>
        </Avatar>
        <Pill tone={active ? "good" : "warn"}>{STATUS_WORD[user.status]}</Pill>
        <AccountTypeBadge type={user.accountType} />
      </div>
      {locks.reason && <Note tone="warn">{locks.reason}</Note>}
      <PhoneList label="Role and account">
        <PhoneItem icon={ShieldCheck} title="Role" text={others.length ? `${roleWord(user.role.name)}. Can also switch to ${others.map(roleWord).join(", ")}` : roleWord(user.role.name)} />
        <PhoneItem icon={Tag} title="Account type" text={accountTypeLabels[user.accountType ?? "EMPLOYEE"]} />
        <PhoneItem icon={ScanFace} title="Face verification" text={user.faceVerificationRequired ? "Required for this person" : "Not required for this person"} />
        <PhoneItem icon={locks.edit ? Network : UserCog} title={locks.edit ? "View details" : "Edit details"} text="Role, team, account type and the rest" onClick={then(actions.edit)} />
      </PhoneList>
      <Facts user={user} times={times} />
      <PhoneList label="Sign-in">
        <PhoneItem icon={Mail} title="Resend welcome email" disabled={locks.resendWelcome || actions.resending(user.id)} onClick={() => actions.resendWelcome(user)} />
        <PhoneItem icon={RotateCcw} title="Reset password" disabled={locks.resetPassword} onClick={then(actions.resetPassword)} />
        <PhoneItem icon={LogOut} title="Sign out everywhere" disabled={locks.signOut} onClick={then(actions.signOut)} />
        <PhoneItem icon={KeyRound} title="Email" text={user.email} />
      </PhoneList>
      <PhoneSection title="Stop access">
        <PhoneList>
          <PhoneItem icon={active ? X : Check} tone={active ? "warn" : "good"} title={active ? "Deactivate" : "Activate"} disabled={locks.toggleStatus} onClick={then(actions.toggleStatus)} />
          <PhoneItem icon={Trash2} tone="bad" title={<span className="pa-danger">Delete user</span>} disabled={locks.remove} onClick={then(actions.remove)} />
        </PhoneList>
      </PhoneSection>
    </>
  );
}

export function UserSheet({ user, locks, times, actions, onClose }: Readonly<Props>) {
  return (
    <AdminSheet open={Boolean(user)} onClose={onClose} title={user?.name} text={user?.email}>
      {user && locks && times && <Body user={user} locks={locks} times={times} actions={actions} onClose={onClose} />}
    </AdminSheet>
  );
}
