/** From a transaction that has committed to the connections open on this server. It imports nothing, because tx.ts, which everything of
 *  Buddy Chat goes through, uses it. Other servers find the event in the table (room.ts). */
let onCommit: ((orgId: string) => void) | null = null;

/** null: nobody is connected here. */
export function listenForCommits(listener: ((orgId: string) => void) | null): void {
  onCommit = listener;
}
export function announceCommit(orgId: string): void {
  onCommit?.(orgId);
}
