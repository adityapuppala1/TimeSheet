/**
 * The seam between config/prisma.ts's write hook and Ask AI's document index. prisma.ts must not
 * import services (they import prisma.ts), so the index registers its scheduler here at boot.
 * Before registration — tests, scripts, the control plane — a write simply notifies nobody.
 */
type Listener = (ticketId: string) => void;
let listener: Listener | null = null;

export function setDocSourceWriteListener(fn: Listener | null): void {
  listener = fn;
}

export function notifyDocSourceWrite(ticketId: unknown): void {
  if (!listener || typeof ticketId !== "string" || !ticketId) return;
  try {
    listener(ticketId);
  } catch (error) {
    console.warn("[ai-doc-index] write hook failed:", (error as Error).message);
  }
}
