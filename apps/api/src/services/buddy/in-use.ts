/** Workspaces in which somebody used Buddy Chat since this server started. What happens elsewhere in the app asks this first, so that a
 *  workspace without Buddy Chat costs nothing, not even a query. */
const inUse = new Set<string>();

export const rememberBuddyInUse = (orgId: string): void => {
  inUse.add(orgId);
};
export const isBuddyInUse = (orgId: string): boolean => inUse.has(orgId);
