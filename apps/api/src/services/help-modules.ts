/**
 * Which optional parts of the product the asker has, for the help articles (`needs` in @timesheet/shared). Ask AI reads the same
 * articles as the Help page, and each asks its own side: the page what its menu knows, here the check the module itself makes.
 */
import type { HelpModule } from "@timesheet/shared";
import { getBuddyStatus, type BuddyUser } from "./buddy/gate.js";

export async function helpModulesFor(user: BuddyUser): Promise<HelpModule[]> {
  try {
    const buddy = await getBuddyStatus(user);
    return buddy.available || buddy.readOnly ? ["buddy"] : [];
  } catch {
    return []; // Not known: leave the articles out rather than describe what may not be there.
  }
}
