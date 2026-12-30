/** May this person send files now, as far as it is not about one chat? The switch and the plan are in the settings already (gate.ts), the role is asked here. */
import { BUDDY_FILE_TYPES, BUDDY_KIND_SETTING, buddyFileEnding, type BuddyFileProblem, type BuddyFileType, type BuddySettings } from "@timesheet/shared";
import { AppError } from "../../../middleware/error.js";
import { hasModule } from "../../module-access.service.js";
import type { BuddyCaller, BuddyUser } from "../gate.js";

export function assertMayFiles(user: BuddyUser, caller: BuddyCaller): void {
  if (!caller.settings.filesEnabled) throw new AppError(403, "Sending files is switched off for this workspace.", { code: "BUDDY_FILES_OFF" });
  if (!hasModule(user, "buddy.files")) throw new AppError(403, "Your role can't send files.", { code: "BUDDY_FILES_ROLE" });
}

/** Whether the workspace takes a file of this name. */
export function typeOf(settings: BuddySettings, name: string): BuddyFileType | BuddyFileProblem {
  const type = BUDDY_FILE_TYPES[buddyFileEnding(name)] as BuddyFileType | undefined;
  if (!type) return "TYPE";
  if (!settings[BUDDY_KIND_SETTING[type.kind]]) return "KIND_OFF";
  return type.macros && !settings.allowMacros ? "MACROS" : type;
}
/** Of a file that was taken earlier: do the settings of now still allow it? null: yes. By its name, because macros are a matter of the ending. */
export function problemNow(settings: BuddySettings, name: string): BuddyFileProblem | null {
  const type = typeOf(settings, name);
  return typeof type === "string" ? type : null;
}
