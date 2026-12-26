/**
 * WHAT: an approver's waiting list that the server may refuse because the feature is off (403).
 * WHY: with punch-in taken from a role, the browser no longer reads the switches from today's punch status,
 * so it asks the list itself; "off" comes back as an empty list that is marked, never as an error.
 */
export interface ApproverQueue<T> {
  total: number;
  items: T[];
  off?: boolean;
}

export async function orOff<T>(read: Promise<{ data: ApproverQueue<T> }>): Promise<ApproverQueue<T>> {
  try {
    return (await read).data;
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 403) return { total: 0, items: [], off: true };
    throw error;
  }
}
