import { cn } from "./utils";

/** The last rows take the whole width, so no hole is left: two of three tiles share a row, and four instead of three and one. */
export function tileSpan(index: number, count: number): string {
  const alone = count % 2 === 1 && index === count - 1 && count > 1;
  const left = count % 3;
  const wide = (left === 2 && index >= count - 2) || (left === 1 && count > 1 && index >= count - 4);
  return cn(alone && "sm:col-span-2", wide ? "xl:col-span-3" : "xl:col-span-2");
}
