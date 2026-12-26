/**
 * Settings an HR Admin sees but does not change (access round, part C): the ones that widen what the HR Admin may see or do, and the AI
 * switches. The lists are shared with the screens (packages/shared/src/hrms.ts SUPER_ADMIN_ONLY_SETTINGS); this is what enforces them.
 *
 * A form is saved whole, so an unchanged value is accepted and a changed one is refused with 403. The value is then LEFT OUT of what is
 * written, so an HR Admin's save can never put back a value a super admin changed a moment before.
 */
import { isDeepStrictEqual } from "node:util";
import { SUPER_ADMIN_ONLY_MESSAGE } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";

export interface SettingsActor {
  id: string;
  /** The ACTIVE role: a super admin working as HR Admin is held to the HR Admin's rules. */
  role?: string;
}

export const superAdminOnly = (fields: readonly string[], message: string = SUPER_ADMIN_ONLY_MESSAGE) => new AppError(403, message, { code: "SETTING_SUPER_ADMIN_ONLY", details: { fields: [...fields] } });

/** `input` as this actor may save it: whole for a super admin, without the reserved keys for anyone else. Throws when one of them was changed. */
export function withoutReservedSettings<T extends object>(actor: SettingsActor, input: T, current: object, reserved: readonly string[]): Partial<T> {
  if (actor.role === "SUPER_ADMIN") return input;
  const stored = current as Record<string, unknown>;
  const sent = Object.entries(input).filter(([key]) => reserved.includes(key));
  const changed = sent.filter(([key, value]) => value !== undefined && !isDeepStrictEqual(value ?? null, stored[key] ?? null)).map(([key]) => key);
  if (changed.length > 0) throw superAdminOnly(changed);
  return Object.fromEntries(Object.entries(input).filter(([key]) => !reserved.includes(key))) as Partial<T>;
}

/**
 * The same for switches that only a super admin turns off (SUPER_ADMIN_ONLY_TO_SWITCH_OFF): turning one on is anybody's who may save the
 * form. An off that is off already is left out of the write, so it can never undo a switch-on that landed a moment before.
 */
export function withoutReservedSwitchOffs<T extends object>(actor: SettingsActor, input: T, current: object, switches: readonly string[]): Partial<T> {
  if (actor.role === "SUPER_ADMIN") return input;
  const stored = current as Record<string, unknown>;
  const off = Object.entries(input).filter(([key, value]) => switches.includes(key) && value === false).map(([key]) => key);
  const turnedOff = off.filter((key) => Boolean(stored[key]));
  if (turnedOff.length > 0) throw superAdminOnly(turnedOff);
  return Object.fromEntries(Object.entries(input).filter(([key]) => !off.includes(key))) as Partial<T>;
}

/** The names of the settings that really change, for an audit row: never a value. */
export function changedSettings(input: object, current: object): string[] {
  const stored = current as Record<string, unknown>;
  return Object.entries(input)
    .filter(([key, value]) => value !== undefined && !isDeepStrictEqual(value === "" ? null : value, stored[key] ?? null))
    .map(([key]) => key);
}
