/** Why a waiting request is the reader's to decide when it is not simply their report's. */
export interface DecidesAs {
  /** Set when they stand in for the approver. */
  onBehalfOf?: string | null;
  /** Their own request, and nobody else could decide it. */
  soleDecider?: boolean;
}

export function decidesAsLine(row: DecidesAs): string | null {
  if (row.soleDecider) return "Yours: nobody else can decide this";
  return row.onBehalfOf ? "You are deciding on behalf of their approver." : null;
}
