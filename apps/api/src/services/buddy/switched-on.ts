/** Workspaces this server has seen with Buddy Chat switched on. Every read of the settings says so (settings.ts), and the app asks for its
 *  status whenever somebody opens it, so the checks of dashboard/watch.ts need no list of their own: where nobody switched it on, nothing
 *  is asked of any database. What was on before this server started is learned once (dashboard/learn.ts). */
const known = new Map<string, boolean>();
/** Called when it is off now and was on before. */
let wentOff: ((orgId: string) => void) | null = null;
export function whenSwitchedOff(then: (orgId: string) => void): void {
  wentOff = then;
}

export function rememberSwitch(orgId: string, enabled: boolean): void {
  const before = known.get(orgId);
  known.set(orgId, enabled);
  if (before === true && !enabled) wentOff?.(orgId);
}
export const switchedOn = (): string[] => [...known].filter(([, on]) => on).map(([orgId]) => orgId);
/** On or off: the settings were read since this server started. */
export const switchIsKnown = (orgId: string): boolean => known.has(orgId);
