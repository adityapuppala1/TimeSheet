import type { HolidayMoment } from "./welcome-moments.js";

/**
 * The phone Home on a person's own birthday or work anniversary, and on a holiday. Types of GET /attendance/celebrations/my-day.
 * The answer holds the person's own occasion only: nothing about who else has one, and never an age.
 */
export const MY_DAY_DESIGNS = ["candles", "card", "balloons", "sky"] as const;
export type MyDayDesign = (typeof MY_DAY_DESIGNS)[number];

/** Palette and details of a design: 0..11. */
export const MY_DAY_VARIATIONS = 12;

export interface MyDayOccasion {
  kind: "BIRTHDAY" | "ANNIVERSARY";
  design: MyDayDesign;
  variation: number;
  /** Anniversaries only. */
  years?: number;
  /** One short sentence of the person's greeting, without its opening "Happy …". */
  line: string;
  /** The whole greeting, for the card. */
  note: string;
  wishCount: number;
}

export interface MyDay {
  /** Today as the Celebrations module counts it, "YYYY-MM-DD". */
  date: string;
  /** Empty on every other day. Both occasions on one day come with two different designs. */
  own: MyDayOccasion[];
  /** Today's holiday of the person's own calendar, shown after their own occasion. */
  holiday: MyDayHoliday | null;
}

/** `recipe` has passed the checker and has its year filled in. */
export type MyDayHoliday = HolidayMoment;
