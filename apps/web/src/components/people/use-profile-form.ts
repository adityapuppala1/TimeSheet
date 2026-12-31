/**
 * What is typed into the Personal and Contact fields. When the record is read again, a field nobody has touched takes the new
 * value, so that Save does not send an old one over a colleague's change. A touched field keeps what was typed.
 */
import type { HrAddress, HrEmergencyContact, HrProfileView } from "@timesheet/shared";
import { useEffect, useRef, useState } from "react";
import { EMPTY_ADDRESS } from "../../lib/hr-profile";

export const NONE = "none";

export type ContactRow = HrEmergencyContact & { rid: string };
let contactSeq = 0;
export const withRid = (c: HrEmergencyContact): ContactRow => ({ ...c, rid: `c${++contactSeq}` });
export const stripRid = ({ rid: _rid, ...c }: ContactRow): HrEmergencyContact => c;

export interface ProfileForm {
  personalEmail: string;
  bloodGroup: string;
  maritalStatus: string;
  nationality: string;
  notice: string;
  current: HrAddress;
  permanent: HrAddress;
  contacts: ContactRow[];
}
export type ProfileSeed = Omit<ProfileForm, "contacts"> & { contacts: HrEmergencyContact[] };
type Tab = "personal" | "contact";

const TAB_KEYS: Record<Tab, ReadonlyArray<keyof ProfileForm>> = {
  personal: ["personalEmail", "bloodGroup", "maritalStatus", "nationality", "notice"],
  contact: ["current", "permanent", "contacts"]
};
const ALL_KEYS = [...TAB_KEYS.personal, ...TAB_KEYS.contact];

export function profileSeed(view: HrProfileView): ProfileSeed {
  return {
    personalEmail: view.personalEmail ?? "",
    bloodGroup: view.bloodGroup ?? NONE,
    maritalStatus: view.maritalStatus ?? NONE,
    nationality: view.nationality ?? "",
    notice: view.noticePeriodDays === null ? "" : String(view.noticePeriodDays),
    current: view.currentAddress ?? EMPTY_ADDRESS,
    permanent: view.permanentAddress ?? EMPTY_ADDRESS,
    contacts: view.emergencyContacts
  };
}

/** Empty and missing are the same, and spaces around a value do not count. */
const key = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (typeof x === "string" ? x.trim() : (x ?? "")));
const typed = (form: ProfileForm, k: keyof ProfileForm) => (k === "contacts" ? form.contacts.map(stripRid) : form[k]);

export function reseed(form: ProfileForm, before: ProfileSeed, after: ProfileSeed, force: ReadonlyArray<keyof ProfileForm> = []): ProfileForm {
  const next: Record<string, unknown> = { ...form };
  for (const k of ALL_KEYS) {
    const untouched = key(before[k]) !== key(after[k]) && key(typed(form, k)) === key(before[k]);
    if (force.includes(k) || untouched) next[k] = k === "contacts" ? after.contacts.map(withRid) : after[k];
  }
  return next as unknown as ProfileForm;
}

export function holdsEdits(form: ProfileForm, seed: ProfileSeed, tab: Tab): boolean {
  return TAB_KEYS[tab].some((k) => key(typed(form, k)) !== key(seed[k]));
}

const firstForm = (view: HrProfileView): ProfileForm => ({ ...profileSeed(view), contacts: view.emergencyContacts.map(withRid) });

export function useProfileForm(userId: string, view: HrProfileView) {
  const [form, setForm] = useState<ProfileForm>(() => firstForm(view));
  const seeded = useRef({ userId, seed: profileSeed(view) });
  // After a save the saved tab is taken from the record whole: the server may have tidied what was typed.
  const saved = useRef<Tab | null>(null);
  useEffect(() => {
    const before = seeded.current;
    const after = profileSeed(view);
    seeded.current = { userId, seed: after };
    const savedKeys = saved.current ? TAB_KEYS[saved.current] : [];
    saved.current = null;
    // Another person's record: nothing typed for the last one may stay.
    const force = before.userId === userId ? savedKeys : ALL_KEYS;
    setForm((f) => reseed(f, before.seed, after, force));
  }, [userId, view]);
  const set =
    <K extends keyof ProfileForm>(k: K) =>
    (value: ProfileForm[K] | ((old: ProfileForm[K]) => ProfileForm[K])) =>
      setForm((f) => ({ ...f, [k]: typeof value === "function" ? value(f[k]) : value }));
  const markSaved = (tab: Tab) => {
    saved.current = tab;
  };
  return { form, set, markSaved };
}
