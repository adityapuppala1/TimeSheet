/** Made-up people, three for each turn, so that no turn finds a chat that another one began. */
export const TURNS = ["chromium", "firefox", "webkit"] as const;
export type BrowserName = (typeof TURNS)[number];
export interface Person {
  name: string;
  email: string;
}
const NAMES = [["Asha Rao", "Ben Okoro", "Chen Li"], ["Asha Nair", "Ben Costa", "Chen Wu"], ["Asha Iyer", "Ben Moss", "Chen Tan"]];
export const cast = (turn: BrowserName): { asha: Person; ben: Person; chen: Person } => {
  const [asha, ben, chen] = NAMES[TURNS.indexOf(turn)].map((name) => ({ name, email: `${name.toLowerCase().replace(" ", ".")}@timesheet.local` }));
  return { asha, ben, chen };
};
/** Writes in the ordinary chat, and has a mark in the name: whatever a list, a notice or a backup says of this person has to be found. */
export const PLANTED = "planted@timesheet.local";
export const ADMIN = "superadmin@timesheet.local";
/** Turn n is by itself on Asha's first device in its own browser, and the others are on the two others. */
export const othersThan = (turn: BrowserName) => [1, 2].map((step) => TURNS[(TURNS.indexOf(turn) + step) % 3]);
