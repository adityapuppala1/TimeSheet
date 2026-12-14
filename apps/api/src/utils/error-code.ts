/**
 * What a log line may say about an error on an HR-confidential path: its code (Prisma `P2034`, an
 * SMTP `EAUTH`) or, failing that, its class name. Never the message, which can carry an address, a
 * name or the text of a query.
 */
export function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" || typeof code === "number") return String(code);
  return error instanceof Error ? error.name : "unknown";
}
