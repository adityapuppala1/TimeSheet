/** The daylight on the globe of the sign-in page: where the sun stands, and the outline of the lit half as it is seen from above a meridian. */
const RAD = Math.PI / 180;

/** Where the sun stands straight above, in degrees. Good to about half a degree, which no eye sees here. */
export function sunAt(date: Date): { lat: number; lon: number } {
  const day = (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86_400_000;
  const year = ((2 * Math.PI) / 365.25) * (day - 80);
  const lat = 23.44 * Math.sin(year);
  // The sun runs up to a quarter of an hour ahead of the clock or behind it.
  const ahead = 9.87 * Math.sin(2 * year) - 7.53 * Math.cos(year) - 1.5 * Math.sin(year);
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + ahead;
  return { lat, lon: near((720 - minutes) / 4) };
}

/** The same longitude between -180 and 180. */
export const near = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;

/** The lit part of a globe of radius `r` seen from above the equator at `lon`: half of its rim, and the edge of the night as half an ellipse. */
export function litPart(sun: { lat: number; lon: number }, lon: number, r: number): { d: string; turn: number } {
  const beside = near(sun.lon - lon) * RAD;
  const up = Math.sin(sun.lat * RAD);
  const right = Math.cos(sun.lat * RAD) * Math.sin(beside);
  const toUs = Math.cos(sun.lat * RAD) * Math.cos(beside);
  return {
    d: `M0 ${-r}A${r} ${r} 0 0 1 0 ${r}A${(Math.abs(toUs) * r).toFixed(1)} ${r} 0 0 ${toUs > 0 ? 1 : 0} 0 ${-r}z`,
    turn: Math.atan2(-up, right) / RAD
  };
}
