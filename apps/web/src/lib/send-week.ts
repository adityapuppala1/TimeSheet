/** Sends draft entries one after the other (there is no bulk route for it) and says at the end what was not sent, and why. */
export async function sendEach<Entry>(entries: readonly Entry[], send: (entry: Entry) => Promise<unknown>, name: (entry: Entry) => string): Promise<{ sent: number; failed: string[] }> {
  const failed: string[] = [];
  for (const entry of entries) {
    try {
      await send(entry);
    } catch (error) {
      const why = (error as { response?: { data?: { message?: string } } }).response?.data?.message ?? "it could not be sent";
      failed.push(`${name(entry)}: ${why}`);
    }
  }
  return { sent: entries.length - failed.length, failed };
}

export const entriesWord = (count: number): string => `${count} ${count === 1 ? "entry" : "entries"}`;
