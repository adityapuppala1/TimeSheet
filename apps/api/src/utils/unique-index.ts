/** The unique index a P2002 names: meta.target, or through the MariaDB driver adapter meta.driverAdapterError.cause.constraint.
 *  Index and column names only, never the message (it quotes the value). Empty when it names none. */
export function uniqueIndexNames(error: unknown): string[] {
  const meta = (error as { meta?: { target?: unknown; driverAdapterError?: { cause?: { constraint?: { index?: unknown; fields?: unknown } } } } } | null)?.meta;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  return [meta?.target, constraint?.index, constraint?.fields].flat().filter((v): v is string => typeof v === "string");
}

export const isUniqueViolation = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "P2002";
