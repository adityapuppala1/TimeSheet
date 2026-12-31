/** The sky and the greeting of this hour, on the device's own clock. The phone app's start page has the same list (mobile/www/app.js): change them together. */
export type Sky = "night" | "dawn" | "day" | "dusk";

const DAY: ReadonlyArray<readonly [until: number, sky: Sky, greeting: string]> = [
  [5, "night", "Good evening"],
  [9, "dawn", "Good morning"],
  [12, "day", "Good morning"],
  [17, "day", "Good afternoon"],
  [20, "dusk", "Good evening"],
  [24, "night", "Good evening"]
];

export function skyAt(hour: number): { sky: Sky; greeting: string } {
  const [, sky, greeting] = DAY.find(([until]) => hour < until) ?? DAY[0];
  return { sky, greeting };
}
