/**
 * No setting of Buddy Chat may promise something that nothing stands behind: each is read by the server, or marked "not yet", which no save can switch on.
 * settings.ts doesn't count: it stores every setting alike.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUDDY_AI_SWITCHES, BUDDY_ALERT_SETTING_KEYS, BUDDY_KIND_SETTING, BUDDY_NOT_READY, BUDDY_SETTING_KEYS, type BuddySettingKey } from "@timesheet/shared";

const folder = fileURLToPath(new URL("../../src/services/buddy/", import.meta.url));
const code = readdirSync(folder, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && file !== "settings.ts")
  .map((file) => readFileSync(folder + file, "utf8").replace(/(?:\/\*[\s\S]*?\*\/)|(?:\/\/.*$)/gm, ""))
  .join("\n");

/** Settings the server reaches through a table of the shared package: the table, as the code reads it. */
const THROUGH: [keys: readonly string[], read: string][] = [
  [Object.values(BUDDY_KIND_SETTING), "settings[BUDDY_KIND_SETTING["],
  [Object.values(BUDDY_AI_SWITCHES), "settings[BUDDY_AI_SWITCHES["]
];
/** Not a switch of its own: it says who approves investigations. */
const BELONGS_TO: Partial<Record<BuddySettingKey, BuddySettingKey>> = { investigationApproverIds: "investigationsEnabled" };

/** Private chat is built, and still marked: only a trial gets past the mark until an outside team has reviewed it (services/buddy/private/mode.ts). */
const BUILT_AND_MARKED: readonly BuddySettingKey[] = ["privateChats"];

const isRead = (key: string): boolean => new RegExp(`\\.${key}\\b`).test(code) || THROUGH.some(([keys, read]) => keys.includes(key) && code.includes(read));
const isLater = (key: BuddySettingKey): boolean => BUDDY_NOT_READY[BELONGS_TO[key] ?? key] !== undefined;

describe("every setting of Buddy Chat", () => {
  it.each(BUDDY_SETTING_KEYS)("%s has an effect, or is marked as not yet", (key) => {
    expect(isRead(key) || isLater(key)).toBe(true);
  });
  it.each(BUDDY_ALERT_SETTING_KEYS)("%s decides about an alert", (key) => {
    expect(isRead(key) || code.includes(`: "${key}"`)).toBe(true);
  });
  it("what is marked as not yet is not half built: then the mark has to go", () => {
    expect(BUDDY_SETTING_KEYS.filter((key) => isLater(key) && isRead(key))).toEqual(BUILT_AND_MARKED);
  });
});
