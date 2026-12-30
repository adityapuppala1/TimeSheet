/**
 * WHAT: everything this device has to remember so that nobody can deceive it: its own two public keys, the person's three, and the pins with
 * "compared" and "They don't match". All of it is ONE sealed row, made together with the store (`Vault.open`).
 *
 * WHY ONE ROW. With a row for each, a missing one looked like "never happened": whoever cleared one table made a stranger of a compared person,
 * and turned the check of the own keys off. Now it is all there, or Private chat stops with the code DAMAGED. What can't be seen here: the whole
 * row put back to an older state (section 11 of the plan, risk 7).
 *
 * USE: `Olm` holds the only one. In this tab nobody else writes it, and `change` lets one change finish before the next one reads. A tab that was
 * frozen may still write, or be written over: so a change is written only over the row that it was made from.
 */
import type { DeviceKeys, OwnKeys } from "./olm";
import type { Pin } from "./pins";
import { PrivateProblem } from "./problem";
import { RowChanged, TRUST, type Seen, type Vault } from "./vault";

export interface TrustRow {
  /** Of this device, as the library made them the first time. Another pair later: the library's store was lost. */
  device?: DeviceKeys;
  /** Of the person. Missing until this device has set up or joined. */
  own?: OwnKeys;
  /** By person. A list, because an id may be any word, also one that an object has already. */
  pins: [person: string, pin: Pin][];
}

export class Trust {
  private queue: Promise<unknown> = Promise.resolve();

  /** `mustHold`: throws CLOSED when this tab has lost the lock (olm.ts). */
  constructor(
    private readonly rows: Pick<Vault, "look" | "write">,
    private readonly mustHold: () => Promise<void>
  ) {}

  async read(): Promise<TrustRow> {
    return (await this.look()).row;
  }

  /**
   * `next` gets the row as it is now, and gives back the new one, or the same one when there is nothing to write. It is called again, with the
   * newer row, when another tab wrote in between.
   */
  change(next: (row: TrustRow) => TrustRow): Promise<void> {
    const change = this.queue.then(async () => {
      while (!(await this.changeOnce(next)));
    });
    this.queue = change.catch(() => undefined);
    return change;
  }

  /** false: the row was written by another tab after it was read here, and nothing was done. */
  private async changeOnce(next: (row: TrustRow) => TrustRow): Promise<boolean> {
    const { row: before, seen } = await this.look();
    // After the read: whoever took the lock before it may have written this row already, and whoever takes it later changes what was `seen`.
    await this.mustHold();
    const after = next(before);
    if (after === before) return true;
    try {
      await this.rows.write([{ ...TRUST, value: after, seen }]);
      return true;
    } catch (error) {
      if (error instanceof RowChanged) return false;
      throw error;
    }
  }

  private async look(): Promise<{ row: TrustRow; seen: Seen }> {
    const { value: row, seen } = await this.rows.look<TrustRow>(TRUST.kind, TRUST.id);
    if (!row) throw new PrivateProblem("DAMAGED");
    return { row, seen };
  }
}
